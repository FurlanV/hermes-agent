"""Athena projects (F39 slice 15): the first draft of an overview, for a project that has chats or files and none yet.

Athena's plugin ``athena_projects`` shows it on the page a project opens on once, and asks for it here (:func:`begin`).
Nothing in Hermes does. The draft is made of the overview's own parts and goes by its rules:

1. the :data:`FIRST_CHATS` newest of the project's chats are read from their beginning, each by a model an administrator
   allowed for it (:mod:`hermes_cli.athena_overview_reader`). The others stay "earlier chats", for the user to ask for;
2. some of its files **only when the user clicks for it**. :func:`offer` says which files that would be and which model
   would get them, and sends nothing. :func:`read_files` sends those files to that model, in one request
   (:mod:`hermes_cli.athena_overview_files`). It must be one of the models above, and the administrator has to have
   ticked that it may read files too (``overview.file_models``): the tick for chats does not say so. What the files give
   is only added: a line that is there, the user's or from a chat, is not touched.

Without a chosen model, with one that cannot be reached, or while the user paused the overview, nothing is read and
nothing is sent. Every request here is called :data:`TASK`: athena's capture keeps no text of a task with that beginning,
on this computer or on its server.

**The rows of** :data:`~hermes_cli.athena_overview.DRAFTS`: ``state`` is ``reading``, ``done`` or ``failed`` (``why``:
``model``, ``refused``, ``places``, ``folder`` or ``error``), of the chats; ``file_state`` and ``file_why`` the same of the
files, with ``changed`` when what was agreed to is no longer so; ``agreed`` and ``file_model`` what the user agreed to;
``models`` which models were asked about the chats. A draft that was cut off, because Athena closed, goes on when it is
looked at again. ``confirmed``: the user is done with it (:func:`finish`). Until then no chat is told the lines that come
from files.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Sequence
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
from hermes_cli.athena_overview_files import Document, NeverRead, ask, from_elsewhere, read_documents
from hermes_cli.athena_overview_lines import apply
from hermes_cli.athena_overview_writer import PROJECT_TASKS, NotRead, Route, TextRefused, turnless
from hermes_cli.sqlite_util import write_txn

logger = logging.getLogger(__name__)

TASK = f"{PROJECT_TASKS}_start"
FIRST_CHATS = 5
NONE, READING, DONE, FAILED = "none", "reading", "done", "failed"
FILES = "files"
"""In place of a chat's id: the part of the draft that is made from files."""


@dataclass(frozen=True)
class _Draft(reader._Key):
    """The draft of a project from its chats, or from its :data:`FILES`, as the queue knows it."""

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


@dataclass(frozen=True)
class _Row:
    state: str = NONE
    why: str = ""
    chats: int = 0
    models: tuple[str, ...] = ()
    confirmed: bool = False
    file_state: str = NONE
    file_why: str = ""
    file_model: Optional[str] = None
    agreed: tuple[str, ...] = ()
    files: tuple[str, ...] = ()


def _row(conn, project_id: str) -> _Row:
    found = conn.execute(f"SELECT state, why, chats, models, confirmed, file_state, file_why, file_model, agreed, files "
                         f"FROM {DRAFTS} WHERE project_id = ?", (project_id,)).fetchone()
    if found is None:
        return _Row()
    return _Row(str(found[0]), str(found[1]), int(found[2]), tuple(json.loads(found[3])), bool(found[4]), str(found[5]),
                str(found[6]), found[7], tuple(json.loads(found[8])), tuple(json.loads(found[9])))


def _save(conn, project_id: str, **changed: Any) -> None:
    conn.execute(f"INSERT OR IGNORE INTO {DRAFTS} (project_id, state) VALUES (?, ?)", (project_id, NONE))
    for name, value in changed.items():
        stored = json.dumps(value, ensure_ascii=False) if isinstance(value, (list, tuple)) else value
        conn.execute(f"UPDATE {DRAFTS} SET {name} = ? WHERE project_id = ?", (stored, project_id))


# ── what the page asks ───────────────────────────────────────────────────────


def view(conn, project_id: str, never_read: NeverRead) -> dict[str, Any]:
    """The draft now: ``on`` (the row of the overview), ``model`` (:func:`_model`), ``state`` (``none`` before one was
    begun), ``why``, how many ``chats`` it was made from, ``models`` (the ids of those that were asked about them, or the
    one that will be) and ``files`` (which were read). ``file_draft``: whether an administrator lets a model read files
    (``on``), its ``state`` and ``why``, the ``model`` and how many files it was ``asked`` about."""
    ensure_schema(conn)
    model = _model(conn, project_id)
    row = _row(conn, project_id)
    state, why = _now(conn, project_id, never_read, model, "")
    file_state, file_why = _now(conn, project_id, never_read, model, FILES)
    chosen = reader.writer_models() or ()
    first = reader._model_for(chosen, frozenset())
    return {"on": overview_on(), "model": model, "state": state, "why": why, "chats": row.chats,
            "models": list(row.models) or ([first.id] if first is not None else []), "files": list(row.files),
            "file_draft": {"on": any(one.files for one in chosen), "state": file_state, "why": file_why,
                           "model": row.file_model, "asked": len(row.agreed)}}


def _now(conn, project_id: str, never_read: NeverRead, model: str, part: str) -> tuple[str, str]:
    """The state of a part of the draft and why; one that was cut off goes on, when it can."""
    def stored() -> tuple[str, str]:
        row = _row(conn, project_id)
        return (row.file_state, row.file_why) if part else (row.state, row.why)
    state, why = stored()
    if state != READING or _row(conn, project_id).confirmed:
        return state, why
    if model != "on":  # it goes on when it can
        return FAILED, "model"
    key = _plan(project_id, never_read, part)
    if not _queue.has(key):  # it ended this moment, or fails each time
        state, why = stored()
        return (state, why) if state != READING else (FAILED, "error")
    return state, why


def begin(conn, project_id: str, never_read: NeverRead, again: bool = False) -> dict[str, Any]:
    """Begin the draft from the chats, unless there is one; ``again``: also when it failed. ``never_read``: which paths
    hold secrets."""
    ensure_schema(conn)
    if _model(conn, project_id) == "on":
        with write_txn(conn):
            row = _row(conn, project_id)
            if not row.confirmed and (row.state == NONE or (again and row.state == FAILED)):
                _save(conn, project_id, state=READING, why="", chats=0, models=[])
    return view(conn, project_id, never_read)


def offer(conn, project_id: str, never_read: NeverRead) -> Optional[dict[str, Any]]:
    """What one click would send: the ``files``, and the id of the ``model`` that would get their text; ``why`` when
    they cannot be told (``places``, ``folder``). ``None`` when nothing is offered. Nothing is sent here."""
    ensure_schema(conn)
    row, model = _row(conn, project_id), _file_model()
    if model is None or row.confirmed or row.file_state in (READING, DONE) or reader.is_paused(conn, project_id):
        return None
    try:
        files, why = [document.path for document in _documents(conn, project_id, never_read)], ""
    except _Stopped as stopped:
        files, why = [], stopped.why
    return {"model": model.id, "files": files, "why": why} if files or why else None


def read_files(conn, project_id: str, never_read: NeverRead, model: str, files: Sequence[str]) -> dict[str, Any]:
    """The user agreed that ``model`` gets the text of ``files``, as :func:`offer` said them. No other file is sent, and
    no other model is asked."""
    ensure_schema(conn)
    now = _file_model()
    with write_txn(conn):
        row = _row(conn, project_id)
        if not row.confirmed and row.file_state in (NONE, FAILED):
            same = now is not None and now.id == model and not reader.is_paused(conn, project_id)
            _save(conn, project_id, file_state=READING if same else FAILED, file_why="" if same else "changed",
                  file_model=model, agreed=list(files), files=[])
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
    row = _row(conn, project_id)
    _save(conn, project_id, confirmed=1, state=DONE if row.state in (NONE, READING) else row.state,
          file_state=NONE if row.file_state == READING else row.file_state)


# ── making it ────────────────────────────────────────────────────────────────


def _plan(project_id: str, never_read: NeverRead, part: str) -> _Draft:
    key = _Draft(reader._db(), project_id, part, never_read)
    _queue.plan(key, time.monotonic(), only_new=True)
    return key


def _wanted(conn, project_id: str, part: str = "") -> bool:
    """Whether the user still waits for the draft, or for its :data:`FILES`."""
    row = _row(conn, project_id)
    return ((row.file_state if part else row.state) == READING and not row.confirmed
            and not reader.is_paused(conn, project_id))


def _make(key: _Draft) -> None:
    from hermes_cli import projects_db as pdb
    with pdb.connect_closing(key.db_path) as conn, reader.nothing_else_reads(key.project_id):
        ensure_schema(conn)
        if not _wanted(conn, key.project_id, key.session_id):
            return
        made: dict[str, Any] = {}
        try:
            (_read_files if key.session_id else _read_chats)(conn, key, made)
            state, why = DONE, ""
        except _Stopped as stopped:
            state, why = FAILED, stopped.why
        except Exception as error:  # health: allow BLE001 -- the page says it, and what a file says stays out of the log
            logger.warning("Athena did not draft an overview: %s", type(error).__name__)
            state, why = FAILED, "error"
        ended = {"file_state": state, "file_why": why} if key.session_id else {"state": state, "why": why}
        with write_txn(conn):
            if _wanted(conn, key.project_id, key.session_id):
                _save(conn, key.project_id, **made, **ended)


def _read_chats(conn, key: _Draft, made: dict[str, Any]) -> None:
    """Read the first chats; ``made``: how many were read, and which models were asked."""
    made |= {"chats": 0, "models": []}

    def asked(model: str) -> None:
        if model not in made["models"]:
            made["models"].append(model)
    for session_id in _first_chats(conn, key.project_id):
        made["chats"] += _read_chat(conn, reader._Key(key.db_path, key.project_id, session_id), asked)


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


def _read_chat(conn, key: reader._Key, asked: Callable[[str], None]) -> bool:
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
            read = reader.read_chat(key, TASK, asked)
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


def _file_model() -> Optional[reader.Model]:
    """The first of the chosen models that may read files too and can be reached."""
    return next((model for model in reader.writer_models() or () if model.files and model.provider), None)


def _route(key: _Draft, model: reader.Model) -> Route:
    """``model``, for as long as it is chosen for files and the user waits for the draft; hermes asks that in the thread
    that sends the request."""
    from hermes_cli import projects_db as pdb

    def may_read() -> bool:
        with pdb.connect_closing(key.db_path) as conn:
            return model in (reader.writer_models() or ()) and _wanted(conn, key.project_id, FILES)
    return Route(model.provider, model.model, reader._base_url(model.provider), may_read, TASK)


def _documents(conn, project_id: str, never_read: NeverRead, only: Optional[Sequence[str]] = None) -> list[Document]:
    from hermes_cli import athena_folders as af
    folder = af.project_folder(conn, project_id)
    if folder is None:
        return []
    with reader._chat_store() as store:
        elsewhere = from_elsewhere(store, folder.path)
    if elsewhere is None:
        raise _Stopped("places")
    try:
        return read_documents(folder.path, never_read, elsewhere, only)
    except ValueError as error:  # it is gone
        raise _Stopped("folder") from error


def _read_files(conn, key: _Draft, made: dict[str, Any]) -> None:
    """Add what the files say that the user agreed to; ``made``: the paths of those that were read."""
    from hermes_cli import projects_db as pdb
    row, project, model = _row(conn, key.project_id), pdb.get_project(conn, key.project_id), _file_model()
    if model is None or model.id != row.file_model:
        raise _Stopped("changed")
    documents = _documents(conn, key.project_id, key.never_read, row.agreed)
    if project is None or not documents:
        raise _Stopped("changed")
    if not _wanted(conn, key.project_id, FILES):
        raise _Stopped
    route = _route(key, model)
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
        if not _wanted(conn, key.project_id, FILES):  # the user went on meanwhile
            raise _Stopped
        apply(conn, key.project_id, None, changes, frozenset(), time.time())
    made["files"] = [document.path for document in documents]


_queue = reader._Queue(_make, "athena-first-draft")


def wait_idle(timeout: Optional[float] = None) -> bool:
    return _queue.wait_idle(timeout)
