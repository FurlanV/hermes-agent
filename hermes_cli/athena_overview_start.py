"""Athena projects (F39 slice 15): the first draft of an overview, for a project that has chats or files and none yet.

Athena's plugin ``athena_projects`` shows it on the page a project opens on once, and asks for it here (:func:`begin`).
Nothing in Hermes does. The draft is made of the overview's own parts and goes by its rules:

1. the :data:`FIRST_CHATS` newest of the project's chats are read from their beginning, each by a model an administrator
   allowed for it (:mod:`hermes_cli.athena_overview_reader`). The others stay "earlier chats", for the user to ask for;
2. then some of its files, in one request to the first of those models (:mod:`hermes_cli.athena_overview_files`). What
   they give is only added: a line that is there, the user's or from a chat, is not touched.

Without a chosen model, with one that cannot be reached, or while the user paused the overview, nothing is read and
nothing is sent. Every request here is called :data:`TASK`: athena's capture keeps no text of a task with that beginning,
on this computer or on its server.

**The rows of** :data:`~hermes_cli.athena_overview.DRAFTS`: ``state`` is ``reading``, ``done`` or ``failed`` (``why``:
``model``, ``refused``, ``places``, ``folder`` or ``error``). A draft that was cut off, because Athena closed, goes on
when it is looked at again. ``confirmed``: the user is done with it (:func:`finish`). Until then no chat is told the lines
that come from files.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any, Optional

from hermes_cli import athena_overview_reader as reader
from hermes_cli.athena_chat_access import chat_places
from hermes_cli.athena_overview import (
    DRAFTS,
    LINES,
    READS,
    REFUSED,
    UPDATES,
    ensure_schema,
    lines_of,
    overview_on,
    remember_refused,
    touch,
)
from hermes_cli.athena_overview_files import NeverRead, ask, from_elsewhere, read_documents
from hermes_cli.athena_overview_lines import apply
from hermes_cli.athena_overview_writer import PROJECT_TASKS, NotRead, Route, TextRefused, turnless
from hermes_cli.sqlite_util import write_txn

logger = logging.getLogger(__name__)

TASK = f"{PROJECT_TASKS}_start"
FIRST_CHATS = 5
READING, DONE, FAILED = "reading", "done", "failed"


@dataclass(frozen=True)
class _Draft(reader._Key):
    """The draft of a project, as the queue knows it."""

    never_read: NeverRead = field(compare=False, default=lambda _path: True)


class _Stopped(Exception):
    """The draft ends here. ``why`` is a word of :data:`DRAFTS`; it is kept only while the user waits for the draft."""

    def __init__(self, why: str = "model"):
        super().__init__(why)
        self.why = why


# ── what there is ────────────────────────────────────────────────────────────


def has_brief(conn, project_id: str) -> bool:
    """Whether the project has an overview, or had one whose lines the user took away."""
    ensure_schema(conn)
    return any(conn.execute(f"SELECT 1 FROM {table} WHERE project_id = ? LIMIT 1", (project_id,)).fetchone()
               for table in (LINES, REFUSED))


def contents(conn, project_id: str) -> dict[str, Any]:
    """How many chats and files the project has. ``more_files``: there are more than were counted."""
    from hermes_cli import athena_folder_files as aff
    from hermes_cli import athena_folders as af
    folder = af.project_folder(conn, project_id)
    try:
        files, more = aff.list_own_files(folder.path) if folder is not None else ([], False)
    except ValueError:  # the folder is gone
        files, more = [], False
    return {"chats": len(reader._project_chats(conn, project_id)), "files": len(files), "more_files": more}


def _model(conn, project_id: str) -> str:
    """Whether a draft can be made now: ``off`` (no model chosen, or the row is off), ``paused``, ``waiting`` (it cannot
    be reached) or ``on``."""
    models = reader.writer_models()
    if models is None:
        return "off"
    if reader.is_paused(conn, project_id):
        return "paused"
    return "on" if any(model.provider for model in models) else "waiting"


def _row(conn, project_id: str) -> Any:
    return conn.execute(f"SELECT state, why, chats, files, confirmed FROM {DRAFTS} WHERE project_id = ?",
                        (project_id,)).fetchone()


def _save(conn, project_id: str, state: str, why: str = "", *, chats: int = 0, files: Iterable[str] = ()) -> None:
    conn.execute(f"INSERT INTO {DRAFTS} (project_id, state, why, chats, files) VALUES (?, ?, ?, ?, ?) "
                 "ON CONFLICT(project_id) DO UPDATE SET state = excluded.state, why = excluded.why, "
                 "chats = excluded.chats, files = excluded.files",
                 (project_id, state, why, chats, json.dumps(list(files), ensure_ascii=False)))


# ── what the page asks ───────────────────────────────────────────────────────


def view(conn, project_id: str, never_read: NeverRead) -> dict[str, Any]:
    """The draft now: ``on`` (the row of the overview), ``model`` (:func:`_model`), ``state`` (``none`` before one was
    begun), ``why``, and what it was made from: how many ``chats``, and which ``files``."""
    ensure_schema(conn)
    row = _row(conn, project_id)
    model = _model(conn, project_id)
    if row is not None and row[0] == READING and not row[4]:
        if model == "on":
            _plan(project_id, never_read)
            if not _queue.busy(str(reader._db()), project_id):  # it ended this moment, or fails each time
                row = _row(conn, project_id)
                row = row if row[0] != READING else (FAILED, "error", row[2], row[3])
        else:  # it goes on when it can
            row = (FAILED, "model", row[2], row[3])
    return {"on": overview_on(), "model": model, "state": "none" if row is None else str(row[0]),
            "why": "" if row is None else str(row[1]), "chats": 0 if row is None else int(row[2]),
            "files": [] if row is None else json.loads(row[3])}


def begin(conn, project_id: str, never_read: NeverRead, again: bool = False) -> dict[str, Any]:
    """Begin the draft, unless there is one; ``again``: also when it failed. ``never_read``: which paths hold secrets."""
    ensure_schema(conn)
    if _model(conn, project_id) == "on":
        with write_txn(conn):
            row = _row(conn, project_id)
            if row is None or (again and row[0] == FAILED and not row[4]):
                _save(conn, project_id, READING)
    return view(conn, project_id, never_read)


def finish(conn, project_id: str, empty: bool) -> None:
    """The user looked at the draft: its lines are the overview now, or with ``empty`` those of Athena's go, and are not
    written again. A draft that is still being made ends."""
    ensure_schema(conn)
    now = time.time()
    with write_txn(conn):
        _save_confirmed(conn, project_id)
        conn.execute(f"DELETE FROM {UPDATES} WHERE project_id = ?", (project_id,))  # nothing of it is left to undo
        if not empty:
            return
        conn.execute(f"UPDATE {READS} SET pending = 0, skipped = 1 WHERE project_id = ? AND pending = 1", (project_id,))
        for line in lines_of(conn, project_id):
            if line.owner == "athena":
                remember_refused(conn, project_id, "write", line.section, line.text, line.sources, line.places, now)
                conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line.id,))
        touch(conn, project_id, now)


def _save_confirmed(conn, project_id: str) -> None:
    conn.execute(f"INSERT INTO {DRAFTS} (project_id, state, confirmed) VALUES (?, ?, 1) "
                 f"ON CONFLICT(project_id) DO UPDATE SET confirmed = 1, "
                 f"state = CASE WHEN state = ? THEN ? ELSE state END", (project_id, DONE, READING, DONE))


# ── making it ────────────────────────────────────────────────────────────────


def _plan(project_id: str, never_read: NeverRead) -> None:
    _queue.plan(_Draft(reader._db(), project_id, "", never_read), time.monotonic(), only_new=True)


def _wanted(conn, project_id: str) -> bool:
    """Whether the user still waits for the draft."""
    row = _row(conn, project_id)
    return row is not None and row[0] == READING and not row[4] and not reader.is_paused(conn, project_id)


def _make(key: _Draft) -> None:
    from hermes_cli import projects_db as pdb
    with pdb.connect_closing(key.db_path) as conn, reader.nothing_else_reads(key.project_id):
        ensure_schema(conn)
        if not _wanted(conn, key.project_id):
            return
        chats = 0
        try:
            for session_id in _first_chats(conn, key.project_id):
                chats += _read_chat(conn, reader._Key(key.db_path, key.project_id, session_id))
            files = _read_files(conn, key)
            state, why = DONE, ""
        except _Stopped as stopped:
            state, why, files = FAILED, stopped.why, []
        except Exception as error:  # health: allow BLE001 -- the page says it, and what a file says stays out of the log
            logger.warning("Athena did not draft an overview: %s", type(error).__name__)
            state, why, files = FAILED, "error", []
        with write_txn(conn):
            if _wanted(conn, key.project_id):
                _save(conn, key.project_id, state, why, chats=chats, files=files)


def _first_chats(conn, project_id: str) -> list[str]:
    """The newest chats a chosen model may read and nobody is waiting for an answer in, oldest first: a later one
    corrects what an earlier one said. One that waits to be read, because it was just used, is among them."""
    models = reader.writer_models() or ()
    read = {str(session_id): float(through) for session_id, through in conn.execute(
        f"SELECT session_id, through FROM {READS} WHERE project_id = ? AND skipped = 0", (project_id,))}
    last = {session_id: at for session_id, at in reader._project_chats(conn, project_id)
            if at > read.get(session_id, 0.0) + 1 and not reader.answering(session_id)}
    may = [one for one in sorted(last, key=lambda one: -last[one])
           if (places := chat_places(one)) is not None and reader._model_for(models, places) is not None]
    return sorted(may[:FIRST_CHATS], key=lambda one: last[one])


def _read_chat(conn, key: reader._Key) -> bool:
    if not _wanted(conn, key.project_id):
        raise _Stopped
    this = (key.project_id, key.session_id)
    before = conn.execute(f"SELECT since, through, pending, skipped, turns FROM {READS} "
                          "WHERE project_id = ? AND session_id = ?", this).fetchone()
    reader._queue.hold(str(key.db_path), key.session_id)  # what is left of it is planned again when the page is looked at
    reader.from_the_start(conn, key.project_id, [key.session_id])
    read = False
    try:
        with turnless(key.session_id):
            read = reader.read_chat(key, TASK)
    except NotRead as error:
        raise _Stopped("model") from error
    finally:
        if not read:  # it is again what it was: to be read later, or only when the user asks
            since, through, pending, skipped, turns = before or (0, 0, 0, 1, 0)
            with write_txn(conn):
                conn.execute(f"UPDATE {READS} SET since = ?, through = ?, pending = ?, skipped = ? WHERE project_id = ? "
                             "AND session_id = ? AND pending = 1 AND turns = ?",
                             (since, through, pending, skipped, *this, turns))
    return read


def _route(key: _Draft) -> Optional[Route]:
    """The first of the chosen models that can be reached. It may read the project's files as long as it is chosen and
    the user waits for the draft; hermes asks that in the thread that sends the request."""
    from hermes_cli import projects_db as pdb
    models = reader.writer_models() or ()
    model = reader._model_for(models, frozenset())
    if model is None or not model.provider:
        return None

    def may_read() -> bool:
        with pdb.connect_closing(key.db_path) as conn:
            return model in (reader.writer_models() or ()) and _wanted(conn, key.project_id)
    return Route(model.provider, model.model, reader._base_url(model.provider), may_read, TASK)


def _read_files(conn, key: _Draft) -> list[str]:
    """Add what the project's files say; the paths of those that were read."""
    from hermes_cli import athena_folders as af
    from hermes_cli import projects_db as pdb
    folder, project = af.project_folder(conn, key.project_id), pdb.get_project(conn, key.project_id)
    if folder is None or project is None:
        return []
    with reader._chat_store() as store:
        elsewhere = from_elsewhere(store)
    if elsewhere is None:
        raise _Stopped("places")
    try:
        documents = read_documents(folder.path, key.never_read, elsewhere)
    except ValueError as error:  # it is gone
        raise _Stopped("folder") from error
    if not documents:
        return []
    if not _wanted(conn, key.project_id):
        raise _Stopped
    if (route := _route(key)) is None:
        raise _Stopped("model")
    try:
        with turnless(""):
            changes = ask(route, str(project.name),
                          [line for line in lines_of(conn, key.project_id) if not line.places], documents)
    except TextRefused as error:
        raise _Stopped("refused") from error
    except NotRead as error:
        raise _Stopped("model") from error
    if not route.may_read():
        raise _Stopped
    with write_txn(conn):
        if not _wanted(conn, key.project_id):  # the user went on meanwhile
            raise _Stopped
        apply(conn, key.project_id, None, changes, frozenset(), time.time())
    return [document.path for document in documents]


_queue = reader._Queue(_make, "athena-first-draft")


def wait_idle(timeout: Optional[float] = None) -> bool:
    return _queue.wait_idle(timeout)
