"""Athena folders (F18 slices 12 and 32): what an open chat in a managed folder is told on its next message.

A chat's system prompt is built once and then kept, so the provider's prompt cache keeps working (hermes's
prompt-caching rule). The folder's context file (``.hermes.md``, slice 10) reaches a chat only when its prompt is
built. So a change after that reaches an open chat as a note on the user's next message, through hermes's one-shot
per-turn note (``agent._gateway_turn_context_notes``, consumed in ``agent/turn_context.py``). The note rides in the
user message's stored ``api_content``, so later turns replay the same bytes and the cached prefix stays the same.

Each chat in a managed folder has a row (:data:`CHATS`): the folder it was in at its last turn, the last upload it
was told about, and a digest of the system prompt it had then. Before each turn (the ``pre_llm_call`` hook,
``athena_folder_hooks.py``) :func:`turn_note` builds one of two notes:

- **Files added during a chat (slice 12).** ``folders.files.add`` records each upload (:func:`record_uploads`,
  table :data:`UPLOADS`). Uploads to the chat's folder since its last message, still on disk, make one note ("File
  added to this folder: ..."); each file is announced once per chat. A chat seen in a folder for the first time is
  told nothing about files: its prompt was built from the folder's context file. Files the agent writes, and files
  arranged by hand, are not uploads and make no note.
- **A chat that moved (slice 32).** When the chat's folder changed since its last turn and its system prompt did not
  (a route that keeps the prompt: the TUI gateway's ``session.workspace.move`` / ``session.cwd.set``, and the
  agent's ``desktop_project`` tool there), the note says the chat left the old folder and gives the new folder's
  text as its context file has it (name, instructions, file list, within slice 10's limit). When the prompt was
  built again since (the Desktop's path: a move drops the cached agent and the next turn rebuilds the prompt from the
  new working folder), the rebuilt prompt carries the new folder's context file and nothing is added. A chat with no
  row yet whose prompt was built in another working folder (it started outside every managed folder and was moved
  on a route that keeps the prompt) gets the new folder's text the same way. Uploads to the old folder are no longer
  announced to it.

A chat outside any managed folder, with no row, is not written about at all. A chat with no upload and no move gets
no note: its requests are exactly what they were. Only while :func:`hermes_cli.athena_folder_sync.context_files_on`
(an Athena install with row ``F18`` on): the hook is not registered otherwise.
"""

from __future__ import annotations

import hashlib
import logging
import os
import time
from dataclasses import dataclass, replace
from typing import Iterable, Optional

from hermes_cli.sqlite_util import write_txn

logger = logging.getLogger(__name__)

UPLOADS = "athena_folder_uploads"
CHATS = "athena_folder_chats"
NOTE_LIMIT = 19_000
"""Most characters of one note: slice 10's limit for the context file."""

_SCHEMA = (
    f"""CREATE TABLE IF NOT EXISTS {UPLOADS} (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path        TEXT NOT NULL,
    added_at    INTEGER NOT NULL
)""",
    f"""CREATE TABLE IF NOT EXISTS {CHATS} (
    session_id   TEXT PRIMARY KEY,
    project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    seen_upload  INTEGER NOT NULL,
    prompt_hash  TEXT NOT NULL,
    updated_at   INTEGER NOT NULL
)""",
)


def ensure_schema(conn) -> None:
    for statement in _SCHEMA:
        conn.execute(statement)


@dataclass(frozen=True)
class ChatRecord:
    """What a chat was last told: the folder it was in, the last upload it knows of, its system prompt's digest."""

    project_id: str
    seen_upload: int
    prompt_hash: str


def prompt_digest(prompt: Optional[str]) -> str:
    return hashlib.sha256(str(prompt or "").encode("utf-8")).hexdigest()


def record_uploads(conn, project_id: str, paths: Iterable[str]) -> None:
    """Record files just uploaded to a managed folder (paths from ``files/``), for the chats open in it."""
    rows = [(project_id, str(p), int(time.time())) for p in paths if p]
    if not rows:
        return
    ensure_schema(conn)
    with write_txn(conn):
        conn.executemany(f"INSERT INTO {UPLOADS} (project_id, path, added_at) VALUES (?, ?, ?)", rows)


def _last_upload(conn) -> int:
    row = conn.execute(f"SELECT MAX(id) FROM {UPLOADS}").fetchone()
    return int(row[0] or 0)


def _uploads_since(conn, project_id: str, after: int, upto: int) -> list[str]:
    """Paths uploaded to the folder in ``(after, upto]``, oldest first, each once."""
    seen: dict[str, None] = {}
    for (path,) in conn.execute(f"SELECT path FROM {UPLOADS} WHERE project_id = ? AND id > ? AND id <= ? "
                                "ORDER BY id", (project_id, after, upto)):
        seen.setdefault(str(path), None)
    return list(seen)


def chat_record(conn, session_id: str) -> Optional[ChatRecord]:
    ensure_schema(conn)
    row = conn.execute(f"SELECT project_id, seen_upload, prompt_hash FROM {CHATS} WHERE session_id = ?",
                       (session_id,)).fetchone()
    return None if row is None else ChatRecord(str(row[0]), int(row[1]), str(row[2]))


def _save(conn, session_id: str, project_id: Optional[str], seen_upload: int, prompt_hash: str) -> None:
    with write_txn(conn):
        if project_id is None:
            conn.execute(f"DELETE FROM {CHATS} WHERE session_id = ?", (session_id,))
        else:
            conn.execute(
                f"INSERT INTO {CHATS} (session_id, project_id, seen_upload, prompt_hash, updated_at) "
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET project_id = excluded.project_id, "
                "seen_upload = excluded.seen_upload, prompt_hash = excluded.prompt_hash, "
                "updated_at = excluded.updated_at",
                (session_id, project_id, seen_upload, prompt_hash, int(time.time())))


# ── the notes' text ──────────────────────────────────────────────────────────


def _system_note(body: str) -> str:
    return f"[System note: {body.strip()}]"


def _folder_name(conn, project_id: str) -> str:
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_context import defuse
    project = pdb.get_project(conn, project_id)
    shown, _changed = defuse(" ".join(str(project.name if project else "").split()))
    return shown or "Folder"


def _from_elsewhere(entry, folder):
    """The entry with full paths, for a chat that does not work in the project's main folder."""
    markdown = entry.markdown and os.path.join(folder.path, entry.markdown)
    return replace(entry, root=os.path.join(folder.path, entry.root), markdown=markdown)


def _added_text(conn, folder, paths: list[str], cwd: str) -> str:
    """The note for files uploaded since the chat's last message; ``""`` when none of them is on disk now."""
    from hermes_cli import athena_folder_files as aff
    from hermes_cli.athena_folder_context import ContextEntry, entry_lines
    from hermes_cli.athena_folder_sync import same_folder
    from hermes_cli.athena_folder_texts import context_entries
    files = [f for f in (aff.find_file(folder.path, p, folder.had_files) for p in paths) if f is not None]
    if not files:
        return ""
    entries = ([ContextEntry(f.path, int(f.size), root="") for f in files] if folder.had_files
               else context_entries(conn, folder, files))
    in_main = same_folder(cwd, folder.path)
    if not in_main:
        entries = [_from_elsewhere(entry, folder) for entry in entries]
    lines, left_out = entry_lines(entries, NOTE_LIMIT - 400)
    if len(files) == 1 and lines:
        body = f"File added to this folder: {lines[0][2:]}. Read it with your file tools when a question needs it."
    else:
        where = ("the working folder" if folder.had_files else "`files/`") if in_main else "the project's main folder"
        more = f"\n{left_out} more files were added. List {where} to see every file." if left_out else ""
        body = ("Files added to this folder:\n" + "\n".join(lines) + more
                + "\nRead them with your file tools when a question needs them.")
    return _system_note(body)


def _moved_text(conn, left: Optional[str], folder, cwd: str) -> str:
    """The note for a chat whose folder changed while its system prompt was kept."""
    parts = []
    if left is not None:
        parts.append(f'This chat left the folder "{_folder_name(conn, left)}": its instructions and files no longer '
                     "apply, and files added to it are not announced here.")
    if folder is not None:
        from hermes_cli.athena_folder_context import without_front_matter
        from hermes_cli.athena_folder_sync import context_for
        built = context_for(conn, folder, cwd)
        if built is not None:
            text = without_front_matter(built.text).strip()
            parts.append(f"This chat moved into a folder; its working folder is now {cwd}. Use what follows "
                         f"instead of any earlier folder context.\n\n{text}")
    return _system_note("\n\n".join(parts)) if parts else ""


# ── before a turn ───────────────────────────────────────────────────────────


def turn_note(conn, session_id: str, cwd: Optional[str], prompt: Optional[str], *,
              prompt_elsewhere: bool = False) -> str:
    """The note for the chat ``session_id`` before its next model request, and its row brought up to date.

    ``cwd`` is the chat's working folder now and ``prompt`` its system prompt as this turn sends it;
    ``prompt_elsewhere`` says that prompt was built for another working folder (hermes's own staleness check: its
    ``Current working directory`` line). ``""`` when there is nothing to tell; nothing is written for a chat outside
    any managed folder that has no row."""
    from hermes_cli import athena_folder_files as aff
    from hermes_cli.athena_folder_sync import folder_at
    ensure_schema(conn)
    folder = folder_at(conn, cwd) if cwd and os.path.isdir(cwd) else None
    record = chat_record(conn, session_id)
    if folder is None and record is None:
        return ""
    digest = prompt_digest(prompt)
    last = _last_upload(conn)
    now = folder.project_id if folder is not None else None
    note = ""
    if record is not None and record.project_id == now:
        if aff.disk_folder_present(folder.path):
            note = _added_text(conn, folder, _uploads_since(conn, now, record.seen_upload, last), cwd)
    elif record is not None:  # moved since the last turn: told only when the prompt was kept
        note = _moved_text(conn, record.project_id, folder, cwd) if record.prompt_hash == digest else ""
    elif prompt_elsewhere:  # first turn seen in this folder, with a prompt built in another working folder
        note = _moved_text(conn, None, folder, cwd)
    _save(conn, session_id, now, last, digest)
    return note


def note_for_turn(session_id: Optional[str], cwd: Optional[str], prompt: Optional[str], *,
                  prompt_elsewhere: bool = False) -> str:
    """:func:`turn_note` on this profile's ``projects.db``; ``""`` (and nothing made) when there is none."""
    if not session_id:
        return ""
    from hermes_cli import projects_db as pdb
    if not pdb.projects_db_path().exists():
        return ""
    with pdb.connect_closing() as conn:
        return turn_note(conn, str(session_id), cwd, prompt, prompt_elsewhere=prompt_elsewhere)
