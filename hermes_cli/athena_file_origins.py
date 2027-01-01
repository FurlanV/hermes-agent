"""Athena projects (F39 slice 15): which files of a project may hold data of the HPC or Expedition.

A model that an administrator chose to read a project's files may be one that may not have such data.
:func:`from_elsewhere` says of a file whether it may hold some, from three things:

1. **what was written down when a tool ran** (:func:`after_tool`, hermes's hook ``post_tool_call``), in two tables of
   ``projects.db`` that stay when the chat is deleted. In a chat that may hold such data (its mark, or one of a chat its
   text came from or went to) every file of the projects' folders that changed while a tool ran counts as from there,
   whatever the tool was. A file a chat copied from there counts from the first moment;
2. **what the Desktop's main process copied itself**, one line a file in ``$HERMES_HOME/athena/file-origins.jsonl``;
3. **the tool calls in the chats that are there now**, for files from before this was written down.

**Kept** (:data:`ORIGINS`): the full path and the SHA-256 of the file as it was, so a copy of it and one that was renamed
are found too. No text, and no chat.

**A command and its files** (:data:`WATCHES`). The hook only writes down when a command ran. One background thread then
finds out whether its chat may hold such data, looks through the projects' folders and takes the row away. What was not
looked through yet, because the command goes on in the background, Athena closed, or the folders are too large, holds
back each file that changed in that time.

**What it misses**: what the user's own programs or terminal copy; a file that was changed by hand and then renamed, or
that a chat made outside the projects' folders and the user moved in; what a chat with no mark was told, or read in such
a file, and wrote down; what a command writes while it still runs, and what a program goes on writing that detached itself
from it; on Windows a folder that a command moved here with its old files; and files from before this module whose chat is
deleted. An error while a tool's files are written down is logged, and leaves them to 3.

Nothing here logs a path or what is in a file. With the Project section off nothing is written down.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sqlite3
import stat
import threading
import time
import unicodedata
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from hermes_cli.athena_chat_access import EXPEDITION, HPC, chat_places, places_by_chat, sources_of
from hermes_cli.athena_overview import _places, places_text
from hermes_cli.sqlite_util import write_txn
from hermes_constants import get_hermes_home

logger = logging.getLogger(__name__)

ORIGINS, WATCHES = "athena_file_origins", "athena_file_watches"
_SCHEMA = (
    f"""CREATE TABLE IF NOT EXISTS {ORIGINS} (
    path    TEXT NOT NULL,
    sha256  TEXT NOT NULL DEFAULT '',
    places  TEXT NOT NULL,
    how     TEXT NOT NULL,
    at      REAL NOT NULL,
    PRIMARY KEY (path, sha256)
)""",
    # ``session_id`` and ``process`` only until it is known what the chat may hold and the command has ended.
    f"""CREATE TABLE IF NOT EXISTS {WATCHES} (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT NOT NULL,
    process     TEXT NOT NULL DEFAULT '',
    places      TEXT NOT NULL DEFAULT '',
    since       REAL NOT NULL,
    until       REAL,
    looked      INTEGER NOT NULL DEFAULT 0
)""")
COPIED = "file-origins.jsonl"
"""In ``$HERMES_HOME/athena``: what the Desktop's main process copied to this computer."""
RESULTS = "hpc-results"
"""In a project's folder: where the Desktop puts its copies of files on the HPC."""
BOTH = frozenset({HPC, EXPEDITION})
"""For a file of which only this is known: it is from one of them."""

HASHED_BYTES = 10 * 1024 * 1024
MAX_LOOKED, MAX_SECONDS = 100_000, 30.0
"""How many files the projects' folders are looked through for, and how long."""
BEFORE, AFTER = 2.0, 10.0
"""Seconds around a command: a disk that rounds times, and the time until its files are looked for."""

_PACKAGES = frozenset({"node_modules", "__pycache__", "site-packages", "venv", "renv"})
_ONLY_LOOKS = frozenset({"read_file", "search_files"})
_WRITES = frozenset({"write_file", "patch"})
_NO_FILES = _ONLY_LOOKS | {
    "clarify", "delegate_task", "focus_pane", "gui_tour", "memory", "process_manage", "react_to_message",
    "read_terminal", "read_window_below", "session_search", "set_theme", "show_tip", "skill_view", "skills_list",
    "todo_list", "tool_describe", "tool_search", "vision_analyze", "web_search"}
"""Tools during which a chat changes no file: they look, wait for the user, or have a chat of their own."""
_UNREAD = "arguments that are no JSON"


def ensure_schema(conn: sqlite3.Connection) -> None:
    for statement in _SCHEMA:
        conn.execute(statement)


# ── writing it down ──────────────────────────────────────────────────────────


def known_as(path: str) -> str:
    """A path as it is compared: where it really is, however it is spelled."""
    return unicodedata.normalize("NFC", os.path.realpath(path)).replace("\\", "/").casefold().rstrip("/")


def _sha256(path: str) -> str:
    """``""`` for a file that is not there, is empty or is larger than :data:`HASHED_BYTES`: then its path is all that is
    known."""
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    try:
        with open(os.open(path, flags), "rb") as opened:
            found = os.fstat(opened.fileno())
            if not stat.S_ISREG(found.st_mode) or not 0 < found.st_size <= HASHED_BYTES:
                return ""
            return hashlib.file_digest(opened, "sha256").hexdigest()
    except OSError:
        return ""


def record(conn: sqlite3.Connection, files: Iterable[str | os.PathLike[str]], places: Iterable[str], how: str) -> None:
    """Remember that these files, or folders with all in them, hold data of ``places``. ``how``: one word, such as
    ``download`` or ``copy``. It only ever holds a file back."""
    ensure_schema(conn)
    rows = [(known_as(os.fspath(file)), _sha256(os.fspath(file))) for file in files]
    with write_txn(conn):
        for path, digest in rows:
            stored = conn.execute(f"SELECT places FROM {ORIGINS} WHERE path = ? AND sha256 = ?", (path, digest)).fetchone()
            of = places_text(frozenset(places) | _places(stored[0] if stored else ""))
            conn.execute(f"INSERT INTO {ORIGINS} (path, sha256, places, how, at) VALUES (?, ?, ?, ?, ?) "
                         "ON CONFLICT(path, sha256) DO UPDATE SET places = excluded.places", (path, digest, of, how, time.time()))


def after_tool(tool_name: str = "", args: Any = None, result: Any = None, session_id: Optional[str] = None,
               duration_ms: float = 0, status: str = "", **_: Any) -> None:
    """Hermes's hook after each tool."""
    from hermes_cli.athena_chat_project import section_on
    if status == "blocked" or not section_on():
        return
    try:
        _write_down(tool_name, args if isinstance(args, Mapping) else {}, result, str(session_id or ""),
                    time.time() - duration_ms / 1000)
    except Exception as error:  # health: allow BLE001 -- fail-open: a tool that ran is not undone by its record
        logger.warning("Athena did not write down where a tool's files came from: %s", type(error).__name__)


def _write_down(name: str, arguments: Mapping[str, Any], result: Any, session_id: str, since: float) -> None:
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_chat_access import _marks
    if name.startswith(("hpc_", "expedition_")):
        answer = _answer(result)
        if answer.get("status") == "downloaded" and isinstance(file := answer.get("local_path"), str):
            with pdb.connect_closing() as conn:
                record(conn, [file], {HPC if name.startswith("hpc_") else EXPEDITION}, "download")
        return
    marks = _marks()
    if name in _NO_FILES or not session_id or (marks is not None and not any(marks.values())):
        return
    process = _answer(result).get("session_id") if name == "terminal" else None
    process = process if isinstance(process, str) else ""
    with pdb.connect_closing() as conn:
        ensure_schema(conn)
        with write_txn(conn):
            conn.execute(f"INSERT INTO {WATCHES} (session_id, process, since, until) VALUES (?, ?, ?, ?)",
                         (session_id, process, since, None if process else time.time()))
    _look_soon()


def _answer(result: Any) -> Mapping[str, Any]:
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except ValueError:
            return {}
    return result if isinstance(result, Mapping) else {}


# ── looking for the files of a command ───────────────────────────────────────


@dataclass(frozen=True)
class _Watch:
    id: int
    session_id: str
    process: str
    places: frozenset[str]
    since: float
    until: Optional[float]
    looked: bool

    def has(self, changed: Iterable[float]) -> bool:
        return any(self.since - BEFORE <= at <= (self.until + AFTER if self.until is not None else at) for at in changed)


def _watches(conn: sqlite3.Connection) -> list[_Watch]:
    return [_Watch(int(row[0]), str(row[1]), str(row[2]), _places(row[3]), float(row[4]),
                   None if row[5] is None else float(row[5]), bool(row[6]))
            for row in conn.execute(f"SELECT id, session_id, process, places, since, until, looked FROM {WATCHES}")]


def _look_soon() -> None:
    from hermes_cli.athena_overview_reader import _db, _Key
    _queue_of_looks().plan(_Key(_db(), "", ""), time.monotonic())


_queue: Any = None
_lock = threading.Lock()


def _queue_of_looks() -> Any:
    global _queue
    from hermes_cli.athena_overview_reader import _Queue
    with _lock:
        if _queue is None:
            _queue = _Queue(lambda key: _look_from(key.db_path), "athena-file-origins")
        return _queue


def wait_idle(timeout: Optional[float] = None) -> bool:
    return _queue_of_looks().wait_idle(timeout)


def _look_from(db_path: Path) -> None:
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_overview_reader import _chat_store
    with pdb.connect_closing(db_path) as conn, _chat_store() as store:
        if (held := places_by_chat(store)) is not None:
            look(conn, store, held)


_looking = threading.Lock()


def look(conn: sqlite3.Connection, store: Any, held: Mapping[str, frozenset[str]]) -> None:
    """Find the files of the commands that were written down. ``held``: the places of each chat of ``store``."""
    ensure_schema(conn)
    with _looking:
        waiting = []
        for watch in (watch for watch in _watches(conn) if not watch.looked):
            places = watch.places or held.get(watch.session_id) or _marked(watch.session_id, store)
            if places:
                waiting.append(_Watch(watch.id, watch.session_id, watch.process, places, watch.since,
                                      watch.until or _ended(watch.process), False))
            else:
                with write_txn(conn):
                    conn.execute(f"DELETE FROM {WATCHES} WHERE id = ?", (watch.id,))
        if not waiting:
            return
        found, whole = _changed(_folders(conn), waiting)
        for places, files in found.items():
            record(conn, files, places, "command")
        with write_txn(conn):
            for watch in waiting:
                if whole and watch.until is not None:
                    conn.execute(f"DELETE FROM {WATCHES} WHERE id = ?", (watch.id,))
                else:  # one that still runs is looked at again; of large folders the times are what is known
                    conn.execute(f"UPDATE {WATCHES} SET places = ?, until = ?, looked = ? WHERE id = ?",
                                 (places_text(watch.places), watch.until, int(watch.until is not None), watch.id))


def _marked(session_id: str, store: Any) -> frozenset[str]:
    """The places of a chat by its own marks: one that is not stored yet, or was deleted. A mark outlives its chat."""
    return _none.union(*(BOTH if (places := chat_places(source)) is None else places
                         for source in sources_of(session_id, store)))


def _ended(process: str) -> Optional[float]:
    """When a command in the background ended; ``None`` while it runs. One that nobody knows any more has."""
    from terminal_backends.process_registry import process_registry
    known = process_registry.get(process)
    if known is None:
        return time.time()
    return (known.exited_at or time.time()) if known.exited else None


def _folders(conn: sqlite3.Connection) -> list[str]:
    """The folders of every project on this computer, without those inside another."""
    from hermes_cli import projects_db as pdb
    listed = {os.path.realpath(folder.path) for project in pdb.list_projects(conn, include_archived=True)
              for folder in project.folders}
    return sorted(one for one in listed if not any(other != one and Path(one).is_relative_to(other) for other in listed))


def _times(found: os.stat_result) -> tuple[float, float]:
    """When a file was written, and when it came: ``tar`` and ``cp -p`` give it its old time of writing."""
    return found.st_mtime, found.st_ctime


def _changed(folders: Iterable[str], watches: Sequence[_Watch]) -> tuple[dict[frozenset[str], list[str]], bool]:
    """The files that changed while a command ran, by their places, and whether every folder was looked through."""
    found: dict[frozenset[str], list[str]] = {}
    until, left = time.monotonic() + MAX_SECONDS, MAX_LOOKED
    waiting = [(folder, _none) for folder in folders if os.path.isdir(folder)]
    whole = True
    while waiting:
        folder, came = waiting.pop()
        try:
            with os.scandir(folder) as opened:
                entries = list(opened)
            here = _of(watches, _times(os.stat(folder))[:1])
        except OSError:
            whole = False
            continue
        left -= len(entries)
        if left < 0 or time.monotonic() > until:
            return found, False
        for entry in entries:
            try:
                times = _times(entry.stat(follow_symlinks=False))
                is_folder = entry.is_dir(follow_symlinks=False) and not entry.is_junction()
            except OSError:
                continue
            if is_folder and not entry.name.startswith(".") and entry.name not in _PACKAGES:
                # Moved here or made here by the command: what is in it has its old times, and came all the same.
                waiting.append((entry.path, came | (_of(watches, times[1:]) & here)))
            elif entry.is_file(follow_symlinks=False) and (places := came | _of(watches, times)):
                found.setdefault(places, []).append(entry.path)
    return found, whole


_none: frozenset[str] = frozenset()


def _of(watches: Iterable[_Watch], times: Iterable[float]) -> frozenset[str]:
    times = tuple(times)
    return _none.union(*(watch.places for watch in watches if watch.has(times)))


# ── what is known of a file ──────────────────────────────────────────────────


@dataclass
class Elsewhere:
    """Whether a file of a project may hold data of the HPC or Expedition: call it with the file's path."""

    root: str
    origins: dict[str, frozenset[str]] = field(default_factory=dict)
    contents: dict[str, frozenset[str]] = field(default_factory=dict)
    watches: Sequence[_Watch] = ()
    written: dict[str, frozenset[str]] = field(default_factory=dict)
    commands: Sequence[tuple[str, frozenset[str]]] = ()

    def __call__(self, path: str) -> bool:
        return bool(self.places(path))

    def places(self, path: str) -> frozenset[str]:
        """The places whose data the file may hold; empty for a file that holds none."""
        end = _end(path)
        found = frozenset({HPC}) if RESULTS in end.split("/")[:-1] else _none
        for one, places in self.written.items():
            # Either may be the longer one: a chat names a file from its own working folder, or from the top of the disk.
            if _same_end(one, end):
                found |= places
        name = end.rpartition("/")[2]
        found = found.union(*(places for command, places in self.commands if name in command))
        if not self.root:
            return found.union(*(places for one, places in self.origins.items() if _same_end(one.lstrip("/"), end)))
        return found | self._known(os.path.join(self.root, *path.split("/")))

    def _known(self, full: str) -> frozenset[str]:
        at = known_as(full)
        found = self.origins.get(at, _none)
        while (above := at.rpartition("/")[0]) and above != at:
            at = above
            found |= self.origins.get(at, _none)
        if self.contents and (digest := _sha256(full)):
            found |= self.contents.get(digest, _none)
        if self.watches:
            try:
                found |= _of(self.watches, _times(os.stat(full)))
            except OSError:
                return BOTH
        return found


def _end(path: str) -> str:
    """A path as it is compared without its folder: with ``/``, without what stands before a relative one."""
    parts = [part for part in path.strip().replace("\\", "/").casefold().split("/") if part not in ("", ".", "..")]
    return "/".join(parts)


def _same_end(one: str, other: str) -> bool:
    return one == other or one.endswith(f"/{other}") or other.endswith(f"/{one}")


def from_elsewhere(store: Any, root: str = "") -> Optional[Elsewhere]:
    """Whether a file of a project may hold data of the HPC or Expedition; ``None`` while that cannot be known. ``store``:
    the open chats. ``root``: the folder the paths are from. Without it a file is known by the end of its path alone, not
    by its content. Ask it anew before files are read: chats go on."""
    from hermes_cli import projects_db as pdb
    held = places_by_chat(store)
    if held is None:
        return None
    known = Elsewhere(root)
    try:
        with pdb.connect_closing() as conn:
            look(conn, store, held)
            known.watches = _watches(conn)
            stored = [(str(row[0]), str(row[1]), _places(row[2]))
                      for row in conn.execute(f"SELECT path, sha256, places FROM {ORIGINS}")]
        stored += _copied()
    except (OSError, sqlite3.Error):
        return None
    for path, digest, places in stored:
        known.origins[path] = known.origins.get(path, _none) | places
        if digest:
            known.contents[digest] = known.contents.get(digest, _none) | places
    known.written, known.commands = _said(store, held)
    return known


def _copied() -> Iterator[tuple[str, str, frozenset[str]]]:
    """What main copied. A line that was cut off is of a copy that never got its name."""
    try:
        lines = (get_hermes_home() / "athena" / COPIED).read_text(encoding="utf-8", errors="replace").splitlines()
    except FileNotFoundError:
        return
    for line in lines:
        said = _answer(line)
        if isinstance(path := said.get("path"), str) and path:
            places, digest = said.get("places"), said.get("sha256")
            named = BOTH.intersection(filter(lambda one: isinstance(one, str), places if isinstance(places, list) else ()))
            yield known_as(path), digest.lower() if isinstance(digest, str) else "", named or BOTH


# ── what the chats that are there say ────────────────────────────────────────


def _made_calls(row: Any) -> Iterator[tuple[str, Mapping[str, Any]]]:
    """The tools an assistant row called with their arguments, those called through ``tool_call`` too."""
    waiting: list[Any] = [call.get("function") for call in row.tool_calls or () if isinstance(call, Mapping)]
    while waiting:
        call = waiting.pop()
        arguments = call.get("arguments") if isinstance(call, Mapping) else None
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except ValueError:
                arguments = {_UNREAD: arguments}
        if not isinstance(arguments, Mapping):
            continue
        if call.get("name") == "tool_call":
            inner = arguments.get("calls")
            waiting += inner if isinstance(inner, list) else [arguments]
        else:
            yield str(call.get("name") or ""), arguments


def _patched(text: str) -> list[str]:
    return [one or other for one, other in re.findall(
        r"^\*\*\* (?:Add|Update) File: (.+)$|^\*\*\* Move to: (.+)$", text, re.MULTILINE)]


def _named(name: str, arguments: Mapping[str, Any]) -> tuple[set[str], str]:
    """The files on this computer that a call wrote, and the text of a command that may have written others."""
    if name in _ONLY_LOOKS:
        return set(), ""
    if (unread := arguments.get(_UNREAD)) is not None:
        return set(), str(unread)
    if name.startswith(("hpc_", "expedition_")):
        paths = [arguments.get("local_path")] if arguments.get("direction") != "upload" else []
        return {path for path in paths if isinstance(path, str)}, ""
    if name in _WRITES:
        patched = _patched(str(arguments.get("patch") or ""))
        return {path for path in (arguments.get("path"), *patched) if isinstance(path, str)}, ""
    return set(), json.dumps(arguments, ensure_ascii=False)


def _said(store: Any, held: Mapping[str, frozenset[str]]) -> tuple[dict[str, frozenset[str]],
                                                                  list[tuple[str, frozenset[str]]]]:
    """The files the chats with such data say they wrote, and their commands, each with the chat's places."""
    from persistence.conversation.messages import TranscriptRead, TranscriptView
    written: dict[str, frozenset[str]] = {}
    commands: list[tuple[str, frozenset[str]]] = []
    for session_id, places in held.items():
        if not places:
            continue
        for row in store.messages.read_transcript(session_id, TranscriptRead(view=TranscriptView.DISPLAY)):
            for name, arguments in _made_calls(row) if row.role == "assistant" else ():
                paths, command = _named(name, arguments)
                for path in map(_end, paths):
                    written[path] = written.get(path, _none) | places
                if command:
                    commands.append((command.casefold(), places))
    return written, commands
