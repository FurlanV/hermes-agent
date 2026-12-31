"""Athena projects (F37 slice 28): which chats Athena reads for a project's overview, when, and with which model.

**Which model.** An administrator chooses the models (athena's client config ``overview.models``); athena's applier
writes them to managed scope, ``athena.overview.models``, in the admin's order (:func:`writer_models`). None chosen:
nothing is read and nothing is sent. For each chat it is the first model that may read it. A chat that used the HPC or
Expedition is read only by a model the administrator also allows there (:func:`chat_places`: the Desktop's marks, F26
slice 16 and F28 slice 44, and the tools the chat called). No such model: the chat is left out.

**Which chats.** A project's chats as the panel lists them: made by a person in the app or a terminal, not hidden, not
archived, not a subagent's, not a scheduled run's. With the Project section on, those in any of its folders
(``hermes_cli/athena_chat_project.py``); else those in its main folder itself. Only what was said while Athena kept this
overview: messages from before, or from while the user had paused it, are read only when the user asks
(:func:`read_earlier`).

**When.** No reading starts while the chat answers. A chat is read when it was quiet for :data:`QUIET_SECONDS`, or
after :data:`MAX_TURNS` turns without such a pause; each message once. One background thread of the gateway process
reads one chat at a time. What was not read when Athena closed is read after the next message in that project, or when
its page is opened. An error changes nothing; the chat is tried again later.

The rows of :data:`~hermes_cli.athena_overview.READS`: a chat's messages after ``since``, up to ``through``, were read;
``pending`` says that there are later ones to read, up to ``until`` when the chat left the project; ``skipped`` that
there are earlier ones that were not read. Times are the messages' own: a compaction gives a message a new row.
"""

from __future__ import annotations

import contextlib
import contextvars
import json
import logging
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator, Optional, Sequence

from hermes_cli.athena_overview import (
    PAUSED,
    READS,
    REFUSED,
    ChatTitles,
    _places,
    ensure_schema,
    lines_of,
    overview_on,
    overview_view,
    places_text,
)
from hermes_cli.athena_chat_access import EXPEDITION, HPC, chat_places
from hermes_cli.athena_overview_writer import TASK, Message, NotRead, Reading, Route, ask, turnless, weight
from hermes_cli.sqlite_util import write_txn

logger = logging.getLogger(__name__)

QUIET_SECONDS = 180.0
MAX_TURNS = 12
MAX_CHARS = 90_000
"""Most characters of new messages in one request; a longer chat is read in parts."""
CONTEXT_MESSAGES = 3
"""How many of the messages read before are given again, to understand the new ones."""
RETRY_SECONDS = 600.0
MAX_TRIES = 3

_PEOPLE = frozenset({"local", "desktop", "gui", "tui", "cli", "acp"})
"""The sources of chats a person has with Athena."""


# ── the models ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Model:
    """A model an administrator chose. ``reads``: the places whose chats it may read. ``provider`` is ``""`` while it
    cannot be reached (a local model, the HPC not connected). ``files``: whether the administrator also lets it read
    files of a project, for its first overview (F39 slice 15)."""

    id: str
    reads: frozenset[str]
    provider: str
    model: str
    files: bool = False


def writer_models() -> Optional[tuple[Model, ...]]:
    """The chosen models in the administrator's order; ``None`` when there is none, or with the row off."""
    if not overview_on():
        return None
    from hermes_cli.athena_folder_sync import _managed_athena
    overview = _managed_athena().get("overview")
    listed = overview.get("models") if isinstance(overview, Mapping) else None
    models = []
    for entry in listed if isinstance(listed, list) else ():
        if isinstance(entry, Mapping) and entry.get("id"):
            reads, provider, model = entry.get("reads"), entry.get("provider"), entry.get("model")
            reached = isinstance(provider, str) and isinstance(model, str) and bool(provider and model)
            places = frozenset(map(str, reads)) if isinstance(reads, list) else frozenset()
            models.append(Model(str(entry["id"]), places, *((str(provider), str(model)) if reached else ("", "")),
                                files=entry.get("files") is True))
    return tuple(models) or None


def _model_for(models: Iterable[Model], places: frozenset[str]) -> Optional[Model]:
    """The first model that may read a chat that used ``places``, one that can be reached before any other."""
    may = [model for model in models if places <= model.reads]
    return next((model for model in may if model.provider), may[0] if may else None)


def _base_url(provider: str) -> str:
    """The address of a model provider of the config, as the request itself finds it."""
    from hermes_cli.runtime_provider import _get_named_custom_provider
    entry = _get_named_custom_provider(provider, resolve_credentials=False)
    return str((entry or {}).get("base_url") or "")


def _used(session_id: str, known: str) -> frozenset[str]:
    """The places a chat used, with the ones already ``known`` from the tools it called."""
    return _places(known) | (chat_places(session_id) or frozenset())


# ── the chats ────────────────────────────────────────────────────────────────


@contextlib.contextmanager
def _chat_store() -> Iterator[Any]:
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as store:
        yield store


@contextlib.contextmanager
def chat_titles() -> Iterator[ChatTitles]:
    """A lookup of what the left panel calls a chat: its title, or how it starts while it has none. ``""`` when the
    chats cannot be read. The store is opened with the first question."""
    with contextlib.ExitStack() as stack:
        opened: list[Any] = []
        known: dict[str, Optional[str]] = {}

        def title(session_id: str) -> Optional[str]:
            if session_id not in known:
                try:
                    if not opened:
                        opened.append(stack.enter_context(_chat_store()))
                    chat = opened[0].sessions.summary(session_id, compact_rows=True)
                    known[session_id] = None if chat is None else str(chat.session.title or chat.preview or "")
                except Exception:  # health: allow BLE001 -- a title is a label, never worth a failed answer
                    logger.debug("chat title not read for %s", session_id, exc_info=True)
                    known[session_id] = ""
            return known[session_id]

        yield title


def _readable(record: Any) -> bool:
    """Whether this is a chat a person has, kept where they see it."""
    from persistence.conversation.sessions import SessionLineageKind
    return (record is not None and not record.hidden and not record.archived and record.source in _PEOPLE
            and record.lineage_kind is not SessionLineageKind.DELEGATE)


_NOT_TYPED = ("[Athena notice, not from the user]", "[Continuing toward your standing goal", "[/loop wakeup #",
              "[Heartbeat — ", "[System:", "[System note:", "[ASYNC DELEGATION", "[Background process ",
              "Cronjob Response:", "[IMPORTANT:")
"""How the texts begin that the app or hermes sends as the user, stored without a kind of their own."""
_ATTACHED = ("\n\n--- Context Warnings ---\n", "\n\n--- Attached Context ---\n")
_ADDRESSES = ("path", "url", "file_path", "cluster_path", "local_path")


def _text(content: Any) -> str:
    from session_rules.turns import flatten_message_text
    return str(flatten_message_text(content) or "").strip()


def _typed(row: Any) -> str:
    """What the user typed in a stored user row; ``""`` for one the app or hermes wrote."""
    from agent.conversation_compression import _extract_steer_text_from_message
    from session_rules.turns import describe_skill_invocation, user_originated_turn_view
    if row.observed or (isinstance(row.display_metadata, Mapping) and row.display_metadata.get("model_only")):
        return ""
    wire = row.as_wire_row()
    view = user_originated_turn_view(wire)
    if view is None:
        return ""
    text = _text(view.get("content"))
    if row.display_kind == "steer":
        text = str(_extract_steer_text_from_message(wire) or "")
    asked = row.display_metadata.get("typed_ask") if isinstance(row.display_metadata, Mapping) else None
    skill = describe_skill_invocation(text, " ")
    text = asked.strip() if isinstance(asked, str) and asked.strip() else text if skill is None else skill
    if skill is None and text.startswith(_NOT_TYPED):
        return ""
    for mark in _ATTACHED:
        text = text.split(mark, 1)[0]
    return text.strip()


def _calls(row: Any) -> dict[str, Mapping[str, Any]]:
    """An assistant row's tool calls, their arguments by call id."""
    calls = {}
    for call in row.tool_calls if isinstance(row.tool_calls, list) else ():
        function = call.get("function") if isinstance(call, Mapping) else None
        with contextlib.suppress(TypeError, ValueError):
            arguments = json.loads(function.get("arguments") or "{}") if isinstance(function, Mapping) else {}
            calls[str(call.get("id"))] = arguments if isinstance(arguments, Mapping) else {}
    return calls


def _address(arguments: Mapping[str, Any]) -> Optional[str]:
    """The file or page a tool read."""
    for name in _ADDRESSES:
        if isinstance(value := arguments.get(name), str) and value.strip() and value.strip() != ".":
            return value.strip()[:500]
    urls = arguments.get("urls")
    return str(urls[0])[:500] if isinstance(urls, list) and len(urls) == 1 else None


def messages_of(rows: Sequence[Any]) -> tuple[list[Message], frozenset[str]]:
    """The chat's messages as the writer may be given them, and the places whose tools it called."""
    from persistence.conversation.messages import RowVisibility
    messages: list[Message] = []
    arguments: dict[str, Mapping[str, Any]] = {}
    places = set()
    for row in rows:
        if row.visibility is RowVisibility.REWOUND:
            continue
        key, at = str(row.message_uid or row.id), float(row.timestamp or 0)
        if row.role == "user":
            text = _typed(row)
            notice = not text and not row.display_kind and not row.compressed_summary and not row.observed
            if text or (notice and _text(row.content)):
                messages.append(Message(key, "user" if text else "notice", text or _text(row.content), at))
        elif row.role == "assistant":
            arguments.update(_calls(row))
            if row.display_kind != "hidden" and (text := _text(row.content)):
                messages.append(Message(key, "assistant", text, at))
        elif row.role == "tool":
            name = str(row.tool_name or "")
            places |= {place for place in (HPC, EXPEDITION) if name.startswith(f"{place}_")}
            if text := _text(row.content):
                read = _address(arguments.get(str(row.tool_call_id), {}))
                messages.append(Message(key, "tool", text, at, name, read))
    return messages, frozenset(places)


def _parts(messages: Sequence[Message]) -> Iterator[list[Message]]:
    """The messages in parts of at most :data:`MAX_TURNS` turns and :data:`MAX_CHARS`, each beginning at a turn where it
    can."""
    part: list[Message] = []
    turns = size = 0
    for message in messages:
        starts = message.role in ("user", "notice")
        if part and ((starts and turns >= MAX_TURNS) or size + weight(message) > MAX_CHARS):
            yield part
            part, turns, size = [], 0, 0
        part.append(message)
        turns += starts
        size += weight(message)
    if part:
        yield part


# ── what is to be read ───────────────────────────────────────────────────────


@dataclass(frozen=True)
class _Key:
    db_path: Path
    project_id: str
    session_id: str


def is_paused(conn, project_id: str) -> bool:
    return conn.execute(f"SELECT 1 FROM {PAUSED} WHERE project_id = ?", (project_id,)).fetchone() is not None


def pause(conn, project_id: str, paused: bool) -> None:
    """Stop or go on. What was not read when the user paused, and what is said meanwhile, is read only when they ask."""
    ensure_schema(conn)
    with write_txn(conn):
        if paused:
            conn.execute(f"INSERT OR IGNORE INTO {PAUSED} (project_id) VALUES (?)", (project_id,))
            conn.execute(f"UPDATE {READS} SET pending = 0, skipped = 1 WHERE project_id = ? AND pending = 1",
                         (project_id,))
        else:
            conn.execute(f"DELETE FROM {PAUSED} WHERE project_id = ?", (project_id,))
    if paused:
        with _turns_lock:
            for key in [key for key, turn in _turns.items() if turn.project_id == project_id]:
                del _turns[key]


@dataclass(frozen=True)
class _Turn:
    """A chat that is answering: the project it is in, and when its last answer before that ended."""

    project_id: str
    since: float


_turns: dict[tuple[str, str], _Turn] = {}
_turns_lock = threading.Lock()


def answering(session_id: str) -> bool:
    """Whether the chat is in a turn now."""
    with _turns_lock:
        return (str(_db()), session_id) in _turns


_read_elsewhere: set[tuple[str, str]] = set()


@contextlib.contextmanager
def nothing_else_reads(project_id: str) -> Iterator[None]:
    """While the first draft of a project reads its chats (``hermes_cli/athena_overview_start.py``), :func:`resume` plans
    none of them."""
    key = (str(_db()), project_id)
    _read_elsewhere.add(key)
    try:
        yield
    finally:
        _read_elsewhere.discard(key)


def _db() -> Path:
    from hermes_cli import projects_db as pdb
    return pdb.projects_db_path()


def _answered_until(session_id: str) -> float:
    """When the chat's last answer ended."""
    from persistence.conversation.messages import TranscriptRead
    with _chat_store() as store:
        rows = store.messages.read_transcript(session_id, TranscriptRead(limit=60, latest=True))
    return max((float(row.timestamp or 0) for row in rows if row.role != "user"), default=0.0)


def turn_starts(session_id: str, cwd: Optional[str]) -> None:
    """Before a turn: nothing of this chat is read now, and what follows belongs to the project it is in."""
    path = _db()
    _queue.hold(str(path), session_id)
    with _turns_lock:
        stopped = _turns.pop((str(path), session_id), None)  # a turn that never ended
    if writer_models() is None or not path.exists():
        return
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_sync import folder_at
    with pdb.connect_closing() as conn:
        ensure_schema(conn)
        folder = folder_at(conn, cwd) if cwd else None
        project_id = folder.project_id if folder is not None else None
        left = (session_id, project_id)
        in_another = "session_id = ? AND project_id IS NOT ? AND pending = 1 AND until IS NULL"
        moved = conn.execute(f"SELECT 1 FROM {READS} WHERE {in_another}", left).fetchone() is not None
        if not moved and (project_id is None or is_paused(conn, project_id)):
            return
        since = _answered_until(session_id)
        if moved:  # what was said in the project it left is still that project's to read
            with write_txn(conn):
                conn.execute(f"UPDATE {READS} SET until = ? WHERE {in_another}", (since, *left))
        if project_id is None or is_paused(conn, project_id):
            return
    turn = stopped if stopped is not None and stopped.project_id == project_id else _Turn(project_id, since)
    with _turns_lock:
        _turns[str(path), session_id] = turn


def turn_ends(session_id: str) -> None:
    """After a turn: plan to read what the chat said, once it is quiet."""
    path = _db()
    with _turns_lock:
        turn = _turns.pop((str(path), session_id), None)
    if writer_models() is None or not path.exists():
        return
    from hermes_cli import projects_db as pdb
    with pdb.connect_closing(path) as conn:
        ensure_schema(conn)
        if turn is not None and not is_paused(conn, turn.project_id):
            with _chat_store() as store:
                readable = _readable(store.sessions.get(session_id))
            if readable:
                turns = _count(conn, session_id, turn)
                _queue.plan(_Key(path, turn.project_id, session_id),
                            time.monotonic() + (0 if turns >= MAX_TURNS else QUIET_SECONDS))
        resume(conn, turn.project_id if turn is not None else None, session_id)


def _count(conn, session_id: str, turn: _Turn) -> int:
    """Add the turn to what is to be read of its chat; how many turns that is now."""
    with write_txn(conn):
        row = conn.execute(f"SELECT through, pending, turns, until FROM {READS} "
                           "WHERE project_id = ? AND session_id = ?", (turn.project_id, session_id)).fetchone()
        if row is not None and row[1] and row[3] is None:
            turns = int(row[2]) + 1
            conn.execute(f"UPDATE {READS} SET turns = ? WHERE project_id = ? AND session_id = ?",
                         (turns, turn.project_id, session_id))
            return turns
        joined = row is not None and turn.since <= float(row[0])  # nothing was said between what was read and this turn
        conn.execute(
            f"INSERT INTO {READS} (project_id, session_id, since, through, pending, turns, skipped) "
            "VALUES (?, ?, ?, ?, 1, 1, ?) ON CONFLICT(project_id, session_id) DO UPDATE SET "
            "since = CASE WHEN ? THEN since ELSE excluded.since END, through = MAX(through, excluded.through), "
            "until = NULL, pending = 1, turns = 1, skipped = CASE WHEN ? THEN skipped ELSE 1 END",
            (turn.project_id, session_id, turn.since, turn.since, int(turn.since > 0), int(joined), int(joined)))
        return 1


def resume(conn, project_id: Optional[str], session_id: str = "") -> None:
    """Plan what was left unread of the project and of the chat, as far as a model can be asked: Athena closed before,
    no model could be reached, or the chat moved to another project."""
    models = writer_models()
    if models is None:
        return
    for project, session, places in conn.execute(
            f"SELECT project_id, session_id, places FROM {READS} WHERE pending = 1 "
            f"AND (project_id IS ? OR session_id = ?) AND project_id NOT IN (SELECT project_id FROM {PAUSED})",
            (project_id, session_id)).fetchall():
        if (str(_db()), str(project)) in _read_elsewhere:
            continue
        model = _model_for(models, _used(str(session), places))
        if model is not None and model.provider:
            _queue.plan(_Key(_db(), str(project), str(session)), time.monotonic() + QUIET_SECONDS, only_new=True)


def _project_chats(conn, project_id: str) -> list[tuple[str, float]]:
    """The project's chats as the panel lists them, each with when something was last said in it."""
    from hermes_cli import athena_folders as af
    from hermes_cli.athena_chat_project import section_on
    from hermes_cli.athena_folder_sync import _key
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    if section_on():
        return _chats_by_the_rule(conn, project_id)
    folder = af.project_folder(conn, project_id)
    if folder is None:
        return []
    with _chat_store() as store:
        rows = store.sessions.list_sessions(SessionQuery(cwd_prefix=folder.path, min_message_count=1),
                                            SessionWindow(limit=None, offset=0), compact_rows=True)
    return [(str(row.session.session_id), float(row.last_active or 0)) for row in rows
            if row.session.source in _PEOPLE and row.session.cwd and _key(row.session.cwd) == _key(folder.path)]


def _chats_by_the_rule(conn, project_id: str) -> list[tuple[str, float]]:
    """:func:`_project_chats` with the Project section on: the chats that :mod:`hermes_cli.athena_chat_project` puts in
    the project, wherever in it they work."""
    from hermes_cli.athena_chat_project import chat_projects
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    from tui_gateway import git_probe
    with _chat_store() as store:
        rows = store.sessions.list_sessions(SessionQuery(min_message_count=1),
                                            SessionWindow(limit=None, offset=0), compact_rows=True)
    chats = [(row.session, float(row.last_active or 0)) for row in rows
             if row.session.source in _PEOPLE and row.session.cwd]
    git_probe.warm_roots(str(chat.cwd) for chat, _last in chats)
    projects = chat_projects(conn)
    return [(str(chat.session_id), last) for chat, last in chats
            if projects.of(str(chat.cwd), str(chat.git_repo_root or "")) == project_id]


def _earlier(conn, project_id: str, models: Sequence[Model]) -> list[str]:
    """The chats with something that was not read, is not going to be by itself, and that a chosen model may read."""
    read = {str(row[0]): (bool(row[1]), bool(row[2]), float(row[3])) for row in conn.execute(
        f"SELECT session_id, pending, skipped, through FROM {READS} WHERE project_id = ?", (project_id,))}

    def left(session_id: str, last: float) -> bool:
        pending, skipped, through = read.get(session_id, (False, True, 0.0))
        return skipped or (not pending and last > through + 1)
    ids = [session_id for session_id, last in _project_chats(conn, project_id) if left(session_id, last)]
    return [i for i in ids if (places := chat_places(i)) is not None and _model_for(models, places) is not None]


def from_the_start(conn, project_id: str, session_ids: Iterable[str]) -> None:
    """Whatever was read of these chats before, all of them is to be read."""
    with write_txn(conn):
        conn.executemany(f"INSERT INTO {READS} (project_id, session_id, since, through, pending) "
                         "VALUES (?, ?, 0, 0, 1) ON CONFLICT(project_id, session_id) DO UPDATE SET since = 0, "
                         "through = 0, until = NULL, pending = 1, skipped = 0",
                         [(project_id, session_id) for session_id in session_ids])


def read_earlier(conn, project_id: str) -> None:
    """Read the project's chats from their beginning: the user asked."""
    models = writer_models()
    if models is None or is_paused(conn, project_id):
        return
    ids = _earlier(conn, project_id, models)
    from_the_start(conn, project_id, ids)
    for session_id in ids:
        _queue.plan(_Key(_db(), project_id, session_id), time.monotonic())


def writer_view(conn, project_id: str) -> dict[str, Any]:
    """``OverviewWriter`` of ``tui_gateway/contracts/folders.py``."""
    models = writer_models()
    if models is None:
        return {"state": "off", "working": False, "earlier_chats": 0, "left_out": 0}
    paused = is_paused(conn, project_id)
    left_out = 0
    for session_id, places in conn.execute(
            f"SELECT session_id, places FROM {READS} WHERE project_id = ? AND pending = 1", (project_id,)).fetchall():
        left_out += _model_for(models, _used(str(session_id), places)) is None
    return {"state": "paused" if paused else "on" if any(model.provider for model in models) else "waiting",
            "working": _queue.busy(str(_db()), project_id),
            "earlier_chats": 0 if paused else len(_earlier(conn, project_id, models)), "left_out": left_out}


def page_view(conn, project_id: str) -> dict[str, Any]:
    """What ``overview.get`` answers, less the folder. Opening the page also picks up what was left unread."""
    ensure_schema(conn)
    resume(conn, project_id)
    with chat_titles() as chats:
        return {**overview_view(conn, project_id, chats), "writer": writer_view(conn, project_id)}


# ── reading a chat ───────────────────────────────────────────────────────────


def _forget(conn, key: _Key) -> None:
    with write_txn(conn):
        conn.execute(f"DELETE FROM {READS} WHERE project_id = ? AND session_id = ?", (key.project_id, key.session_id))


def _taken_away(conn, project_id: str, places: frozenset[str]) -> list[str]:
    rows = conn.execute(f"SELECT text, places FROM {REFUSED} WHERE project_id = ? AND op = 'write' "
                        "ORDER BY id DESC LIMIT 40", (project_id,)).fetchall()
    return [str(text) for text, stored in rows if _places(stored) <= places][:10]


def _may_read(session_id: str, model: Model, called: frozenset[str]) -> bool:
    """Whether ``model`` may still read the chat: chosen, and allowed where the chat has been by now."""
    models, marked = writer_models(), chat_places(session_id)
    return (models is not None and marked is not None and any(
        chosen.provider == model.provider and chosen.model == model.model and (marked | called) <= chosen.reads
        for chosen in models))


def read_chat(key: _Key, task: str = TASK, asked: Callable[[str], None] = lambda _model: None) -> bool:
    """Read what the chat said since it was last read, and change the overview by it. ``False`` when nothing could be
    asked (no model may read it, or none can be reached). Raises :class:`NotRead` when a request failed. ``task``: what
    the request is called. ``asked`` is told the id of the model, before it is asked."""
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_overview_lines import apply
    from persistence.conversation.messages import TranscriptRead, TranscriptView
    with pdb.connect_closing(key.db_path) as conn:
        models = writer_models()
        ensure_schema(conn)
        row = conn.execute(f"SELECT since, through, until, turns FROM {READS} WHERE project_id = ? AND session_id = ? "
                           "AND pending = 1", (key.project_id, key.session_id)).fetchone()
        if models is None or row is None or is_paused(conn, key.project_id):
            return False
        since, through, until, turns = float(row[0]), float(row[1]), row[2], int(row[3])
        with _chat_store() as store:
            record = store.sessions.get(key.session_id)
            if not _readable(record):
                _forget(conn, key)
                return False
            rows = store.messages.read_transcript(key.session_id, TranscriptRead(view=TranscriptView.DISPLAY))
        messages, called = messages_of(rows)
        marked = chat_places(key.session_id)
        if marked is None:
            return False
        places = marked | called
        with write_txn(conn):
            conn.execute(f"UPDATE {READS} SET places = ? WHERE project_id = ? AND session_id = ?",
                         (places_text(places), key.project_id, key.session_id))
        model = _model_for(models, places)
        if model is None or not model.provider:
            return False
        project = pdb.get_project(conn, key.project_id)
        if project is None:
            return False
        route = Route(model.provider, model.model, _base_url(model.provider),
                      lambda: _may_read(key.session_id, model, called), task)
        last = float(until) if until is not None else float("inf")
        mine = [message for message in messages if since < message.at <= last]
        fresh = [message for message in mine if message.at > through]
        parts = list(_parts(fresh)) if any(message.role == "user" for message in fresh) else []
        if parts:
            asked(model.id)
        for part in parts:
            before = [message for message in mine if message.at < part[0].at][-CONTEXT_MESSAGES:]
            changes = ask(route, Reading(
                project=str(project.name), chat=str(record.title or ""), session_id=key.session_id,
                lines=[line for line in lines_of(conn, key.project_id) if line.places <= places],
                taken_away=_taken_away(conn, key.project_id, places), before=before, new=part))
            now = time.time()
            with write_txn(conn):
                still = conn.execute(f"SELECT through FROM {READS} WHERE project_id = ? AND session_id = ? "
                                     "AND pending = 1", (key.project_id, key.session_id)).fetchone()
                if still is None or float(still[0]) != through or not route.may_read():
                    return False  # paused, deleted, read by another process or not allowed any more: not used
                if changes:
                    apply(conn, key.project_id, key.session_id, changes, places, now)
                through = max(message.at for message in part)
                conn.execute(f"UPDATE {READS} SET through = ? WHERE project_id = ? AND session_id = ?",
                             (through, key.project_id, key.session_id))
        looked_at = max((at for one in rows if (at := float(one.timestamp or 0)) <= last), default=0.0)
        with write_txn(conn):  # a turn that ended meanwhile is still to be read
            conn.execute(f"UPDATE {READS} SET through = MAX(through, ?), pending = (turns != ?), "
                         "turns = MAX(turns - ?, 0) WHERE project_id = ? AND session_id = ?",
                         (looked_at, turns, turns, key.project_id, key.session_id))
        return True


# ── the background thread ────────────────────────────────────────────────────


class _Queue:
    """What is to be read and when, in this process: one thread, made when there is something and gone when there is
    not. ``read`` reads one chat, inside :func:`turnless`; without one, :func:`read_chat`."""

    def __init__(self, read: Optional[Callable[[_Key], object]] = None, name: str = "athena-overview") -> None:
        self._reads, self._name = read, name
        self._cond = threading.Condition()
        self._due: dict[_Key, tuple[float, contextvars.Context]] = {}
        self._running: Optional[_Key] = None
        self._thread: Optional[threading.Thread] = None
        self._tries: dict[_Key, int] = {}

    def plan(self, key: _Key, when: float, *, only_new: bool = False) -> None:
        """Read ``key`` at ``when`` (monotonic), in the caller's profile. ``only_new``: not when it is planned, running,
        or failed too often since its last turn."""
        with self._cond:
            if only_new and (key in self._due or key == self._running or self._tries.get(key, 0) >= MAX_TRIES):
                return
            if not only_new:
                self._tries.pop(key, None)
            self._due[key] = (when, contextvars.copy_context())
            if self._thread is None:
                self._thread = threading.Thread(target=self._work, name=self._name, daemon=True)
                self._thread.start()
            self._cond.notify_all()

    def hold(self, db_path: str, session_id: str) -> None:
        """The chat is answering: what was planned for it waits for the end of that."""
        with self._cond:
            for key in [key for key in self._due if str(key.db_path) == db_path and key.session_id == session_id]:
                del self._due[key]
            self._cond.notify_all()

    def busy(self, db_path: str, project_id: str) -> bool:
        """Whether a chat of the project is being read, or will be at once."""
        soon = time.monotonic() + 1
        with self._cond:
            keys = [key for key, (when, _context) in self._due.items() if when <= soon]
            return any(str(key.db_path) == db_path and key.project_id == project_id
                       for key in (*keys, *((self._running,) if self._running else ())))

    def has(self, key: _Key) -> bool:
        """Whether ``key`` is planned or being read."""
        with self._cond:
            return key in self._due or key == self._running

    def wait_idle(self, timeout: Optional[float] = None) -> bool:
        """Wait until nothing is planned or running (tests); ``True`` when idle."""
        with self._cond:
            return self._cond.wait_for(lambda: not self._due and self._running is None, timeout=timeout)

    def _next(self) -> Optional[tuple[_Key, contextvars.Context]]:
        with self._cond:
            while self._due:
                key, (when, context) = min(self._due.items(), key=lambda item: item[1][0])
                if (left := when - time.monotonic()) <= 0:
                    del self._due[key]
                    self._running = key
                    return key, context
                self._cond.wait(timeout=left)
            self._thread = None
            self._cond.notify_all()
            return None

    def _work(self) -> None:
        while (found := self._next()) is not None:
            key, context = found
            failed = False
            try:
                context.run(self._read, key)
            except NotRead as exc:
                failed = True
                logger.info("Athena did not read a chat (%s): %s", self._name, exc)
            except Exception:  # health: allow BLE001 -- one chat's failure never stops the others
                failed = True
                logger.warning("Athena did not read a chat (%s)", self._name, exc_info=True)
            with self._cond:
                self._running = None
                tries = self._tries[key] = self._tries.get(key, 0) + 1 if failed else 0
                if failed and tries < MAX_TRIES and key not in self._due:
                    self._due[key] = (time.monotonic() + RETRY_SECONDS * tries, context)
                self._cond.notify_all()

    def _read(self, key: _Key) -> None:
        with turnless(key.session_id):
            (self._reads or read_chat)(key)


_queue = _Queue()


def wait_idle(timeout: Optional[float] = None) -> bool:
    return _queue.wait_idle(timeout)
