"""Athena folders (F18 slice 11): a managed folder's instructions, kept in the project store.

The user writes instructions for a folder on its page. They are stored here, in ``projects.db`` beside the project
(its own table, :data:`TABLE`, made on first use and removed with the project), and written into the folder's
context file (``hermes_cli/athena_folder_context.py``). The store is the only source: the context file is never read
back (decision 6 of the F18 plan), so text changed in the file is replaced by the stored text at the next write.

Rules when the user saves (:func:`set_instructions`):

- line breaks become ``\\n``, invisible and control characters are left out, and each line loses its trailing spaces;
- at most :data:`~hermes_cli.athena_folder_context.MAX_INSTRUCTIONS_CHARS` characters
  (:class:`InstructionsRefused`, ``reason: instructions_too_long``);
- hermes's own context scan (``approval.threat_patterns.scan_for_threats``) must pass them: one match makes hermes drop
  the *whole* context file, file list included, so such text is refused when saved (``reason: instructions_blocked``,
  with the pattern ids and the first line that matches on its own), and the page tells the user which line to change.
  "Do not tell the user ..." and "You must report ..." are examples slice 02 found.

Empty instructions remove the stored text; the context file then has no instructions section.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from hermes_cli.athena_folder_context import MAX_INSTRUCTIONS_CHARS, threats, visible_block
from hermes_cli.sqlite_util import write_txn

TABLE = "athena_folder_instructions"

_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    text        TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
)
"""


class InstructionsRefused(ValueError):
    """Instructions that are not stored: too long, or text hermes would refuse in a context file."""

    def __init__(self, message: str, *, reason: str, findings: Optional[list[str]] = None, line: str = ""):
        super().__init__(message)
        self.reason = reason
        self.findings = list(findings or [])
        self.line = line

    def data(self) -> dict[str, Any]:
        return {"reason": self.reason, "findings": self.findings, "line": self.line}


def ensure_schema(conn) -> None:
    conn.execute(_SCHEMA)


def normalize(text: Any) -> str:
    """The text as it is stored: ``\\n`` line breaks, no invisible or control characters, no trailing spaces."""
    return visible_block(str(text or "")).strip()


def first_refused_line(text: str) -> str:
    """The first line hermes's scan refuses on its own, ``""`` when only lines together match."""
    return next((line.strip() for line in text.split("\n") if line.strip() and threats(line)), "")


def check(text: str) -> None:
    """Raise :class:`InstructionsRefused` when ``text`` (normalized) may not be stored."""
    if len(text) > MAX_INSTRUCTIONS_CHARS:
        raise InstructionsRefused(f"Instructions are limited to {MAX_INSTRUCTIONS_CHARS} characters "
                                  f"({len(text)} given).", reason="instructions_too_long")
    found = threats(text)
    if found:
        line = first_refused_line(text)
        where = f": {line!r}" if line else ""
        raise InstructionsRefused(f"The agent would get no project context file with these instructions{where}",
                                  reason="instructions_blocked", findings=found, line=line)


def get_instructions(conn, project_id: str) -> str:
    """The folder's stored instructions, ``""`` when none."""
    ensure_schema(conn)
    row = conn.execute(f"SELECT text FROM {TABLE} WHERE project_id = ?", (project_id,)).fetchone()
    return "" if row is None else str(row[0])


def set_instructions(conn, project_id: str, text: Any) -> str:
    """Store the folder's instructions (normalized and checked, :func:`check`) and return them as stored; empty text
    removes them. Only for a project with a folder (``ValueError`` otherwise)."""
    from hermes_cli import athena_folders as af
    if af.project_folder(conn, project_id) is None:
        raise ValueError("This project has no folder, so it has no instructions.")
    value = normalize(text)
    check(value)
    ensure_schema(conn)
    with write_txn(conn):
        if value:
            conn.execute(f"INSERT INTO {TABLE} (project_id, text, updated_at) VALUES (?, ?, ?) "
                         "ON CONFLICT(project_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at",
                         (project_id, value, int(time.time())))
        else:
            conn.execute(f"DELETE FROM {TABLE} WHERE project_id = ?", (project_id,))
    return value


def instructions_view(conn, project_id: str) -> dict[str, Any]:
    """``{instructions, refused}``: the stored text, and the pattern ids hermes's scan matches in it now (empty when
    it loads; non-empty only for text stored before hermes's patterns changed, which the context file leaves out)."""
    text = get_instructions(conn, project_id)
    return {"instructions": text, "refused": threats(text) if text else []}
