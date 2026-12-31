"""Athena (F38 slices 10 and 26): what a chat holds of the HPC and Expedition, and which chats may read which.

The Desktop marks a chat when one of its requests reaches the HPC or Expedition (F26 slice 16, F28 slice 44), under
``$HERMES_HOME/athena``: a hash of the chat's id, never the id. A mark says that the chat's text may hold data from
there. The text does not stay under that one id, so the mark holds for more than the chat that has it:

- a compressed chat goes on under a new id and counts as one chat with its earlier parts;
- a branch, a subagent and a side agent start from the chat's text (:func:`sources_of`);
- a chat gets its subagents' answers.

A new chat after ``/new`` or a reset starts empty and takes nothing over.

:func:`chat_access` is the one place that decides whether a chat may read another one. A chat that holds data of a
place is read only from a chat that is marked for it too, because only that one is kept on the models allowed there.
A chat always reads itself and its own earlier parts. While a file of marks cannot be read, it reads only those.

Without a mark, as in any Hermes that is not Athena, nothing here changes anything. Later slices add their rules to
:func:`chat_access`.
"""

from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict, defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

from hermes_constants import get_hermes_home, hermes_home_key

HPC, EXPEDITION = "hpc", "expedition"
_MARKS = {HPC: ("hpc-cluster-chats.json", "athena-hpc-cluster-chat:"),
          EXPEDITION: ("expedition-chats.json", "athena-expedition-chat:")}
"""Where the Desktop marks the chats that used each place, and the prefix of a mark's hash (athena
``client/athena_hpc/src/athena_hpc/cluster_chats.py``; a test there keeps them equal)."""

LEFT_OUT = ("Some chats were left out because they used the HPC cluster or Expedition and this chat did not. They can "
            "be read only from a chat that used the same one.")
MARKS_UNREADABLE = ("Other chats were left out: which chats used the HPC cluster or Expedition cannot be read now. "
                    "This chat can still read itself and its own earlier parts.")
CHAT_REFUSED = ("This chat may not read that one: it is not in this profile, or it used the HPC cluster or Expedition "
                "and this chat did not.")
PROFILE_REFUSED = ("Athena does not read another profile's chats: it cannot check which of them used the HPC cluster "
                   "or Expedition.")

_MAX_SOURCES = 1000
_MAX_REMEMBERED = 4096


# ── the marks ────────────────────────────────────────────────────────────────


def _marks() -> Optional[dict[str, frozenset[str]]]:
    """The marks of each place; ``None`` when a file of them is there and cannot be read."""
    found = {}
    for place, (name, _prefix) in _MARKS.items():
        try:
            listed = json.loads((get_hermes_home() / "athena" / name).read_text(encoding="utf-8")).get("chats")
        except FileNotFoundError:
            continue
        except (OSError, ValueError, AttributeError):
            return None
        if not isinstance(listed, list):
            return None
        found[place] = frozenset(mark for mark in listed if isinstance(mark, str))
    return found


def _marked(session_id: str, marks: Mapping[str, frozenset[str]]) -> frozenset[str]:
    return frozenset(place for place, listed in marks.items() if listed and hashlib.sha256(
        f"{_MARKS[place][1]}{session_id}".encode()).hexdigest()[:32] in listed)


def chat_places(session_id: str) -> Optional[frozenset[str]]:
    """The places the Desktop marked the chat with; ``None`` when a mark cannot be read (then nothing is known)."""
    marks = _marks()
    return None if marks is None else _marked(session_id, marks)


# ── what a chat's text came from ─────────────────────────────────────────────


_SAME, _TAKES, _SHARES = "same", "takes", "shares"
"""How a session is tied to the one it came from: it goes on as the same chat, it took over its text, or the text goes
both ways (a subagent's answer goes back)."""


def _ties(record: Any, end_reason: Callable[[str], Optional[str]]) -> list[tuple[str, str]]:
    """The sessions this one's text came from, each with its tie."""
    from persistence.conversation.sessions import BOUNDARY_END_REASONS, SessionLineageKind as Kind
    kind, parent, origin = record.lineage_kind, record.parent_session_id, record.lineage_origin_id
    fork = {Kind.BRANCH: _TAKES, Kind.DELEGATE: _SHARES}.get(kind)
    ties = [(str(origin), fork)] if origin and fork else []
    if parent and parent != origin:  # no fork of its parent: the parent's end says what this one is
        ended = end_reason(str(parent))
        if ended not in BOUNDARY_END_REASONS:
            ties.append((str(parent), _SAME if ended == "compression" else _TAKES))
    return ties


_started_from: OrderedDict[tuple[str, str], str] = OrderedDict()
_known: OrderedDict[tuple[str, str], tuple[str, ...]] = OrderedDict()
_lock = threading.Lock()


def _remember(where: OrderedDict, key: tuple[str, str], value: Any) -> None:
    with _lock:
        where[key] = value
        where.move_to_end(key)
        while len(where) > _MAX_REMEMBERED:
            where.popitem(last=False)


def _key(session_id: str) -> tuple[str, str]:
    return hermes_home_key(get_hermes_home()), session_id


def starts_from(session_id: object, source: object) -> None:
    """Remember that the agent ``session_id`` starts with text of the chat ``source``: a side agent has no stored
    session that would say so, and a subagent gets its own only with its first turn."""
    if isinstance(session_id, str) and isinstance(source, str) and session_id and source and session_id != source:
        _remember(_started_from, _key(session_id), source)
        with _lock:
            _known.pop(_key(session_id), None)


def sources_of(session_id: str, store: Any = None) -> tuple[str, ...]:
    """The chat and every chat whose text it may hold: the earlier parts of a compressed chat, what a branch was made
    of, the chat a subagent or a side agent works for, and theirs. A mark on any of them holds for this chat.
    ``store`` is an open store of the active profile; without one it is opened to read. Raises when it cannot be read."""
    if (known := _known.get(_key(session_id))) is not None:
        return known
    if store is not None or not (get_hermes_home() / "state.db").exists():
        return _walk(session_id, store)
    from persistence_assembly import open_persistence_reader
    with open_persistence_reader(get_hermes_home()) as opened:
        return _walk(session_id, opened)


def _walk(session_id: str, store: Any) -> tuple[str, ...]:
    records: dict[str, Any] = {}

    def record(sid: str) -> Any:
        if sid not in records:
            records[sid] = None if store is None else store.sessions.get(sid)
        return records[sid]

    found, waiting = dict.fromkeys([session_id]), [session_id]
    while waiting and len(found) < _MAX_SOURCES:
        sid = waiting.pop()
        started = _started_from.get(_key(sid))
        ties = [] if record(sid) is None else _ties(record(sid), lambda parent: getattr(record(parent), "end_reason", None))
        for source in (*([started] if started else ()), *(source for source, _tie in ties)):
            if source not in found:
                found[source] = None
                waiting.append(source)
    # A stored session names what it came from once and for all; an open parent may still end with a reset.
    if record(session_id) is not None and all(
            row is None or row.end_reason for sid, row in records.items() if sid != session_id):
        _remember(_known, _key(session_id), tuple(found))
    return tuple(found)


# ── who may read which chat ──────────────────────────────────────────────────


@dataclass(frozen=True)
class ChatAccess:
    """The chats one chat may read. ``note`` says that some were left out, without a name or a number."""

    readable: tuple[str, ...]
    left_out: int
    note: str

    def may_read(self, session_id: str) -> bool:
        return session_id in self.readable


def chat_access(reader: Optional[str], store: Any) -> Optional[ChatAccess]:
    """Which chats of ``store`` the chat ``reader`` may read (``None``: a reader with no chat, taken as one without a
    mark); ``None`` when no chat is marked, so every chat may read every other."""
    marks = _marks()
    if marks is not None and not any(marks.values()):
        return None
    ended, flows, same = _tied(store)
    closed = set(ended)
    if marks is not None:
        holds = {place for source in (sources_of(reader, store) if reader else ()) for place in _marked(source, marks)}
        closed = _reached([sid for sid in closed | set(flows) if _marked(sid, marks) - holds], flows)
    own = _reached([reader], same) if reader else set()
    readable = tuple(sid for sid in ended if sid in own or sid not in closed)
    return ChatAccess(readable, len(ended) - len(readable), LEFT_OUT if marks is not None else MARKS_UNREADABLE)


def _tied(store: Any) -> tuple[dict[str, Any], dict[str, set[str]], dict[str, set[str]]]:
    """Every session of ``store`` with its end reason, which ones the text of each went to, and which are one chat."""
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    rows = [entry.session for entry in store.sessions.list_sessions(
        SessionQuery(include_children=True, include_archived=True, include_hidden=True, include_subagents=True,
                     project_compression_tips=False), SessionWindow(limit=None), compact_rows=True)]
    ended = {str(row.session_id): row.end_reason for row in rows}
    same, flows = defaultdict(set), defaultdict(set)
    for row in rows:
        sid = str(row.session_id)
        for source, tie in _ties(row, ended.get):
            flows[source].add(sid)
            if tie != _TAKES:
                flows[sid].add(source)
            if tie == _SAME:
                same[source].add(sid)
                same[sid].add(source)
    return ended, flows, same


def places_by_chat(store: Any) -> Optional[dict[str, frozenset[str]]]:
    """The places whose data each chat of ``store`` may hold, by the marks and by what its text came from; ``None``
    while a mark cannot be read. A chat that is not there is not in it."""
    marks = _marks()
    if marks is None:
        return None
    ended, flows, _same = _tied(store)
    reached = {place: _reached([sid for sid in {*ended, *flows} if place in _marked(sid, marks)], flows)
               for place, listed in marks.items() if listed}
    return {sid: frozenset(place for place, chats in reached.items() if sid in chats) for sid in ended}


def _reached(starts: Iterable[str], edges: Mapping[str, set[str]]) -> set[str]:
    found, waiting = set(starts), list(starts)
    while waiting:
        for sid in edges.get(waiting.pop(), ()):
            if sid not in found:
                found.add(sid)
                waiting.append(sid)
    return found


def other_profile_closed(home: Path) -> bool:
    """Whether the chats of the profile at ``home`` are closed to the active one: another profile's, where chats are
    marked (in Athena, or with a file of marks in either)."""
    active = get_hermes_home()
    if hermes_home_key(home) == hermes_home_key(active):
        return False
    from hermes_cli.athena_folder_sync import _managed_athena
    return _managed_athena().get("brand") is True or any(
        (Path(folder) / "athena" / name).exists() for folder in (active, home) for name, _prefix in _MARKS.values())
