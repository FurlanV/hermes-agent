"""Athena (F39 slice 16): one line of a project's overview that the user saves from a chat, with its message as source.

Two ways lead here, and both write a line that is the user's (``owner`` ``user``), so Athena never changes it:

- **Save to project**, under a message (:func:`save`, over ``overview.add``). The user reads the words, may change them
  and picks the section.
- **A decision made in a chat** (:func:`put`), which athena's plugin ``athena_projects`` stores together with the ticket
  and its question. Both are in ``projects.db``, so the plugin calls this inside its own write transaction: all of it is
  stored, or nothing. :func:`take_away` is the same for its undo.

The line has the places of the chat (the HPC, Expedition), so only chats that used the same place are told it
(``hermes_cli/athena_overview.py``). A chat whose places cannot be read now saves nothing. When Athena reads the chat
later it finds the user's line resting on the same message and adds none beside it
(``hermes_cli/athena_overview_lines.py``).
"""

from __future__ import annotations

import time
from collections.abc import Iterable
from typing import Any, Optional

from hermes_cli.athena_folder_context import visible_block
from hermes_cli.athena_overview import (
    LINES,
    MAX_LINE_CHARS,
    MAX_LINES,
    SECTIONS,
    OverviewRefused,
    Source,
    ensure_schema,
    lines_of,
    overview_on,
    places_text,
    remember_refused,
    set_sources,
    touch,
)
from hermes_cli.athena_overview_lines import norm
from hermes_cli.sqlite_util import write_txn

__all__ = ["on", "prepare", "put", "save", "take_away"]

QUOTE_CHARS = 500
"""Most characters of the message that are kept as the line's quote."""


def on() -> bool:
    """Whether the project has an overview: row ``F37d``."""
    return overview_on()


def prepare(conn) -> None:
    """Make the overview's tables. Before a transaction that calls :func:`put` or :func:`take_away`."""
    ensure_schema(conn)


def _one_line(text: Any) -> str:
    """As a line of the overview is stored: one line without invisible characters."""
    return " ".join(visible_block(str(text or "")).split())


def put(conn, project_id: str, section: str, text: str, *, session_id: str, message: str, quote: str, at: float,
        places: Iterable[str], now: float, typed: bool = True) -> tuple[str, Optional[int]]:
    """Add a line of the user's at the end of ``section``, inside the caller's transaction. ``added`` with the line's
    id; ``there`` with the id of the line that says the same already; ``full`` when the section has no room."""
    text = _one_line(text)
    lines = [line for line in lines_of(conn, project_id) if line.section == section]
    same = next((line for line in lines if norm(line.text) == norm(text)), None)
    if same is not None:
        return "there", same.id
    if len(lines) >= MAX_LINES:
        return "full", None
    position = max((line.position for line in lines), default=-1) + 1
    line_id = int(conn.execute(
        f"INSERT INTO {LINES} (project_id, section, position, text, owner, places, updated_at) "
        "VALUES (?, ?, ?, ?, 'user', ?, ?)",
        (project_id, section, position, text, places_text(places), int(now))).lastrowid)
    set_sources(conn, line_id, [Source("chat", session_id, message, quote=quote[:QUOTE_CHARS], typed=typed, at=at)])
    touch(conn, project_id, now)
    return "added", line_id


def take_away(conn, project_id: str, line_id: int, text: str, now: float) -> bool:
    """Take a line of :func:`put` out again, inside the caller's transaction, and remember that Athena must not write it
    from that message. A line the user changed since stays; ``False`` then, and when it is gone already."""
    line = next((line for line in lines_of(conn, project_id) if line.id == line_id), None)
    if line is None or line.text != _one_line(text) or line.owner != "user":
        return False
    remember_refused(conn, project_id, "write", line.section, line.text, line.sources, line.places, now)
    conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line_id,))
    touch(conn, project_id, now)
    return True


# ── Save to project ──────────────────────────────────────────────────────────


def _refused(reason: str, message: str, section: str = "") -> OverviewRefused:
    return OverviewRefused(message, reason=f"overview_{reason}", section=section)


def _message(chat: Any, row: Any, newest: Any, starts: str, text: str) -> Any:
    """The message of ``chat`` that the window shows at ``row``. For one written since the chat was opened the window
    knows no row: then it is the newest one of the role ``newest`` that has the words ``starts``. Of an answer in several
    parts, the one ``text`` is from."""
    from hermes_cli.athena_chat_reading import keys_at
    said = [message for message in chat.messages if message.role in ("user", "assistant")]
    if row is None:
        return next((message for message in reversed(said)
                     if message.role == newest and starts in norm(message.text)), None)
    keys = keys_at(chat.session_id, int(row))
    there = [message for message in said if message.key in keys]
    return next((message for message in there if text in norm(message.text)), there[-1] if there else None)


def save(conn, project_id: str, section: Any, text: Any, *, session_id: Any, row: Any = None, newest: Any = None,
         starts: Any = None, now: Optional[float] = None) -> int:
    """Store what the user saves under a message of a chat of this project; the line's id. Raises
    :class:`OverviewRefused` when it is not stored."""
    from hermes_cli.athena_chat_project import project_of
    from hermes_cli.athena_chat_reading import chat_of
    if section not in SECTIONS or section == "question":
        raise ValueError("A message is saved under Now, Decided or Open.")
    line = _one_line(text)
    if not line:
        raise ValueError("There is nothing to save.")
    if len(line) > MAX_LINE_CHARS:
        raise _refused("too_long", f"A line is limited to {MAX_LINE_CHARS} characters ({len(line)} given).", section)
    chat = chat_of(str(session_id or ""))
    if chat is None or project_of(conn, chat.cwd) != project_id:
        raise _refused("no_message", "This chat is not in the project any more.")
    if chat.places is None:
        raise _refused("no_places", "Athena cannot tell now which data this chat holds, so nothing was saved. "
                                    "Try again.")
    message = _message(chat, row, newest, norm(str(starts or "")), norm(line))
    if message is None:
        raise _refused("no_message", "This message is not in the chat any more.")
    moment = time.time() if now is None else now
    ensure_schema(conn)
    with write_txn(conn):
        state, line_id = put(conn, project_id, section, line, session_id=chat.session_id, message=message.key,
                             quote=message.text, at=message.at, places=chat.places, now=moment,
                             typed=message.role == "user")
        if state == "there":
            raise _refused("there", f"{SECTIONS[section]} has this line already.", section)
        if state == "full" or line_id is None:
            raise _refused("too_many", f"{SECTIONS[section]} has {MAX_LINES} lines, which is the most it can have.",
                           section)
    return line_id
