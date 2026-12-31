"""Athena projects (F37 slice 28): the lines Athena writes in a project's overview, and the rules they live under.

The tables are in ``hermes_cli/athena_overview.py``. A change reaches a line only through :func:`apply`, whatever the
model asked for:

- **The user's lines are the user's.** Athena never changes or removes one. What it would do becomes a suggestion
  under the line, which the user accepts or dismisses. The question is treated so even when Athena wrote it: Athena
  writes it once.
- **What the user saved from a message is said once** (F39 slice 16): from the same message Athena adds no line about
  it to that section.
- **What the user took away stays away.** A deleted line, a dismissed suggestion and an undone change are remembered
  (:data:`~hermes_cli.athena_overview.REFUSED`). Something like it is written again only when the user says so in a
  message sent after that.
- **Where a line's facts come from stays with it** (``places``: the HPC, Expedition). An update sees and changes only
  lines whose places its chat has too, and a line it touches gets its chat's places as well.
- **The last update can be undone** (:func:`undo`), exactly: text, place in the list and sources, and lines it removed.
  A line the user changed since stays as the user left it. Only the last one is kept.
- **A deleted chat's words go with it** (:func:`chats_deleted`). Its lines stay and say that their source is gone.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, replace
from typing import Any, Iterable, Optional, Sequence

from hermes_cli.athena_overview import (
    CHANGES,
    LINES,
    READS,
    REFUSED,
    SOURCES,
    SUGGESTIONS,
    TOLD,
    UPDATES,
    Line,
    OverviewRefused,
    Source,
    lines_of,
    places_text,
    remember_refused,
    set_sources,
    touch,
)
from hermes_cli.sqlite_util import write_txn

ROOM = {"question": 1, "now": 4, "decided": 6, "open": 4}
"""Most lines of a section with one of Athena's added; the user may write more."""
MAX_CHARS = 200
"""Most characters of a line of Athena's."""

_STOP = frozenset(
    "the a an of in on for to and or is are was be by with at from as it its this that will not we".split())


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    return re.sub(r"\s+", " ", re.sub(r"[‘’´`]", "'", re.sub(r"[“”]", '"', text))).strip()


def _words(text: str) -> set[str]:
    return {word for word in re.findall(r"[^\W_][\w.%-]*", norm(text)) if word not in _STOP}


def alike(one: str, other: str) -> bool:
    """Whether two lines say much the same: most of the shorter one's words are in the other."""
    a, b = _words(one), _words(other)
    return bool(a and b) and len(a & b) / min(len(a), len(b)) >= 0.7


@dataclass(frozen=True)
class Change:
    """One change the writer asks for, its sources already checked. ``op``: ``add``, ``replace`` or ``remove``;
    ``line``: the id it is about, ``None`` for ``add``."""

    op: str
    section: str
    text: str
    sources: tuple[Source, ...]
    line: Optional[int] = None


@dataclass(frozen=True)
class Applied:
    changed: int
    suggested: int
    refused: tuple[tuple[Change, str], ...]


# ── what may be written ──────────────────────────────────────────────────────


def _taken_away(conn, project_id: str, change: Change, text: str) -> bool:
    """Whether the user took something like ``change`` away, and has not said it again since. ``text``: the line's, for
    a removal."""
    said = max((source.at for source in change.sources if source.typed), default=0.0)
    messages = {source.message for source in change.sources if source.message}
    op = "remove" if change.op == "remove" else "write"
    for section, old, old_messages, at in conn.execute(
            f"SELECT section, text, messages, at FROM {REFUSED} WHERE project_id = ? AND op = ?", (project_id, op)):
        same_source = section == change.section and bool(messages & set(json.loads(old_messages)))
        if (alike(old, text) or (op == "write" and same_source)) and said <= float(at):
            return True
    return False


def _saved_from(line: Line, change: Change) -> bool:
    """Whether ``line`` is what the user saved, or decided, in the words the change rests on (F39 slice 16): one line
    for one thing said, though Athena would say it otherwise."""
    said = {(source.session_id, source.message) for source in line.sources if source.message and not source.path}
    return (line.owner == "user" and line.section == change.section
            and any((source.session_id, source.message) in said for source in change.sources if not source.path)
            and bool(_words(line.text) & _words(change.text)))


def _why_not(conn, project_id: str, change: Change, line: Optional[Line], lines: Sequence[Line], places: frozenset[str],
             leaving: set[int]) -> str:
    """Why ``change`` is not made; ``""`` when it may be."""
    if change.op != "add":
        if line is None:
            return "no such line"
        if not line.places <= places:
            return "a line from another place"
    if _taken_away(conn, project_id, change, line.text if change.op == "remove" and line else change.text):
        return "the user took it away"
    if change.op == "remove":
        return ""
    others = [other for other in lines if other.id not in leaving and (line is None or other.id != line.id)]
    if change.op == "add" and any(_saved_from(other, change) for other in others):
        return "the user saved it"
    if any(norm(other.text) == norm(change.text) or (other.places <= places and alike(other.text, change.text))
           for other in others):
        return "already there"
    if line is not None and norm(line.text) == norm(change.text) and line.section == change.section:
        return "nothing new"
    moves = line is None or line.section != change.section
    if moves and sum(other.section == change.section for other in others) >= ROOM[change.section]:
        return "no room"
    return ""


def _snapshot(line: Optional[Line]) -> Optional[str]:
    if line is None:
        return None
    return json.dumps({"id": line.id, "section": line.section, "position": line.position, "text": line.text,
                       "owner": line.owner, "places": places_text(line.places),
                       "sources": [source.to_json() for source in line.sources]}, ensure_ascii=False, sort_keys=True)


def _same(line: Optional[Line], snapshot: Optional[str]) -> bool:
    """Whether the line still is what ``snapshot`` has, wherever it stands in its section."""
    if line is None or snapshot is None:
        return line is None and snapshot is None
    now, then = json.loads(_snapshot(line) or "{}"), json.loads(snapshot)
    return {**now, "position": 0} == {**then, "position": 0}


def _line(conn, project_id: str, line_id: int) -> Optional[Line]:
    return next((line for line in lines_of(conn, project_id) if line.id == line_id), None)


def _suggest(conn, line: Line, change: Change, places: frozenset[str], update_id: Optional[int]) -> None:
    conn.execute(f"DELETE FROM {SUGGESTIONS} WHERE line_id = ?", (line.id,))
    conn.execute(f"INSERT INTO {SUGGESTIONS} (line_id, update_id, kind, text, sources, places) "
                 "VALUES (?, ?, ?, ?, ?, ?)",
                 (line.id, update_id, "remove" if change.op == "remove" else "replace",
                  "" if change.op == "remove" else change.text,
                  json.dumps([source.to_json() for source in change.sources], ensure_ascii=False), places_text(places)))


def _write(conn, project_id: str, line: Optional[Line], change: Change, places: frozenset[str], now: float) -> int:
    """Add, replace or remove a line of Athena's; the line's id."""
    if change.op == "remove":
        assert line is not None
        conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line.id,))
        return line.id
    if line is None or line.section != change.section:
        position = conn.execute(f"SELECT COALESCE(MAX(position) + 1, 0) FROM {LINES} "
                                "WHERE project_id = ? AND section = ?", (project_id, change.section)).fetchone()[0]
    else:
        position = line.position
    values = (change.section, position, change.text, places_text(places), int(now))
    if line is None:
        line_id = conn.execute(
            f"INSERT INTO {LINES} (section, position, text, places, updated_at, project_id, owner) "
            "VALUES (?, ?, ?, ?, ?, ?, 'athena')", (*values, project_id)).lastrowid
    else:
        line_id = line.id
        conn.execute(f"UPDATE {LINES} SET section = ?, position = ?, text = ?, places = ?, updated_at = ? WHERE id = ?",
                     (*values, line_id))
    set_sources(conn, line_id, change.sources)
    return line_id


def apply(conn, project_id: str, session_id: Optional[str], changes: Iterable[Change], places: frozenset[str],
          now: float) -> Applied:
    """Make the changes read from ``session_id``, a chat that used ``places`` (``None``: from the project's files), as far
    as the rules let them, inside the caller's write transaction. A change that makes a difference to a line replaces the last update as what
    :func:`undo` takes back."""
    order = {"remove": 0, "replace": 1, "add": 2}
    wanted = sorted(changes, key=lambda change: order[change.op])
    leaving = {change.line for change in wanted if change.op != "add" and change.line is not None}
    made: dict[int, Optional[str]] = {}  # each line once, as it was before this update
    suggested: list[int] = []
    refused: list[tuple[Change, str]] = []
    for change in wanted:
        lines = lines_of(conn, project_id)
        line = next((one for one in lines if one.id == change.line), None) if change.line is not None else None
        question = next((one for one in lines if one.section == "question"), None)
        if change.op == "add" and change.section == "question" and question is not None and question.places <= places:
            line, change = question, replace(change, op="replace", line=question.id)
        why = _why_not(conn, project_id, change, line, lines, places, leaving)
        if why:
            refused.append((change, why))
            continue
        together = places | (line.places if line is not None else frozenset())
        if line is not None and (line.owner == "user" or line.section == "question"):
            _suggest(conn, line, change, together, None)
            suggested.append(line.id)
            continue
        made.setdefault(_write(conn, project_id, line, change, together, now), _snapshot(line))
    if made:
        conn.execute(f"DELETE FROM {UPDATES} WHERE project_id = ?", (project_id,))
        update_id = conn.execute(f"INSERT INTO {UPDATES} (project_id, at, session_id) VALUES (?, ?, ?)",
                                 (project_id, int(now), session_id)).lastrowid
        conn.executemany(f"INSERT INTO {CHANGES} (update_id, line_id, before, after) VALUES (?, ?, ?, ?)",
                         [(update_id, line_id, before, _snapshot(_line(conn, project_id, line_id)))
                          for line_id, before in made.items()])
        conn.executemany(f"UPDATE {SUGGESTIONS} SET update_id = ? WHERE line_id = ?",
                         [(update_id, line_id) for line_id in suggested])
        touch(conn, project_id, now)
    return Applied(len(made), len(suggested), tuple(refused))


# ── what the user does with it ───────────────────────────────────────────────


def _restore(conn, project_id: str, snapshot: str) -> None:
    line = json.loads(snapshot)
    conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line["id"],))
    conn.execute(f"INSERT INTO {LINES} (id, project_id, section, position, text, owner, places, updated_at) "
                 "VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
                 (line["id"], project_id, line["section"], line["position"], line["text"], line["owner"],
                  line["places"]))
    set_sources(conn, line["id"], [Source.from_json(source) for source in line["sources"]])


def undo(conn, project_id: str, update_id: int, now: float) -> None:
    """Take back Athena's last update. What it wrote is remembered as taken away, and what it removed as kept."""
    with write_txn(conn):
        last = conn.execute(f"SELECT id FROM {UPDATES} WHERE project_id = ?", (project_id,)).fetchone()
        if last is None or int(last[0]) != update_id:
            raise OverviewRefused("The overview changed since. Nothing was undone.", reason="overview_not_last")
        for line_id, before, after in conn.execute(
                f"SELECT line_id, before, after FROM {CHANGES} WHERE update_id = ? ORDER BY id DESC",
                (update_id,)).fetchall():
            line = _line(conn, project_id, line_id)
            if not _same(line, after):
                continue
            if line is not None:
                remember_refused(conn, project_id, "write", line.section, line.text, line.sources, line.places, now)
                conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line_id,))
            elif before is not None:
                gone = json.loads(before)
                remember_refused(conn, project_id, "remove", gone["section"], gone["text"], (),
                                 frozenset(filter(None, gone["places"].split(","))), now)
            if before is not None:
                _restore(conn, project_id, before)
        conn.execute(f"DELETE FROM {SUGGESTIONS} WHERE update_id = ?", (update_id,))
        conn.execute(f"DELETE FROM {UPDATES} WHERE id = ?", (update_id,))
        touch(conn, project_id, now)


def answer_suggestion(conn, project_id: str, suggestion_id: int, accept: bool, now: float) -> None:
    """Do what a suggestion says, or remember that the user does not want it. One that is gone is refused."""
    with write_txn(conn):
        row = conn.execute(f"SELECT s.line_id, s.kind, s.text, s.sources, s.places FROM {SUGGESTIONS} s "
                           f"JOIN {LINES} l ON l.id = s.line_id WHERE s.id = ? AND l.project_id = ?",
                           (suggestion_id, project_id)).fetchone()
        line = _line(conn, project_id, int(row[0])) if row is not None else None
        if row is None or line is None:
            raise OverviewRefused("This suggestion is no longer there.", reason="overview_no_suggestion")
        kind, text = str(row[1]), str(row[2])
        sources = tuple(Source.from_json(source) for source in json.loads(row[3]))
        places = line.places | frozenset(filter(None, str(row[4]).split(",")))
        conn.execute(f"DELETE FROM {SUGGESTIONS} WHERE id = ?", (suggestion_id,))
        if not accept:
            op = "remove" if kind == "remove" else "write"
            remember_refused(conn, project_id, op, line.section, line.text if kind == "remove" else text, sources,
                             places, now)
            return
        if kind == "remove":
            remember_refused(conn, project_id, "write", line.section, line.text, line.sources, line.places, now)
            conn.execute(f"DELETE FROM {LINES} WHERE id = ?", (line.id,))
        else:
            conn.execute(f"UPDATE {LINES} SET text = ?, owner = 'user', places = ?, updated_at = ? WHERE id = ?",
                         (text, places_text(places), int(now), line.id))
            set_sources(conn, line.id, sources)
        touch(conn, project_id, now)


# ── a deleted chat ───────────────────────────────────────────────────────────


def _without_words(sources: Any, sessions: set[str]) -> Any:
    return [{**source, "quote": None, "gone": True} if source.get("session_id") in sessions else source
            for source in sources]


def chats_deleted(conn, session_ids: Iterable[str]) -> None:
    """The chats are gone: their words leave every line, suggestion and kept change, and the lines say so."""
    sessions = set(session_ids)
    with write_txn(conn):
        for session in sessions:
            conn.execute(f"UPDATE {SOURCES} SET quote = NULL, gone = 1 WHERE session_id = ?", (session,))
            conn.execute(f"DELETE FROM {READS} WHERE session_id = ?", (session,))
            conn.execute(f"DELETE FROM {TOLD} WHERE session_id = ?", (session,))
        for row_id, stored in conn.execute(f"SELECT id, sources FROM {SUGGESTIONS}").fetchall():
            conn.execute(f"UPDATE {SUGGESTIONS} SET sources = ? WHERE id = ?",
                         (json.dumps(_without_words(json.loads(stored), sessions), ensure_ascii=False), row_id))
        for row_id, before, after in conn.execute(f"SELECT id, before, after FROM {CHANGES}").fetchall():
            kept = []
            for snapshot in (before, after):
                line = json.loads(snapshot) if snapshot is not None else None
                kept.append(None if line is None else json.dumps(
                    {**line, "sources": _without_words(line["sources"], sessions)}, ensure_ascii=False, sort_keys=True))
            conn.execute(f"UPDATE {CHANGES} SET before = ?, after = ? WHERE id = ?", (*kept, row_id))


def forget_chat(conn, session_id: str, remove: bool, now: float) -> int:
    """How many lines of Athena's rest on ``session_id`` alone, in any project; with ``remove``, take them away, for
    good (the last update can then no longer be undone where it touched them)."""
    with write_txn(conn):
        found = [(str(project), int(line)) for project, line in conn.execute(
            f"SELECT l.project_id, l.id FROM {LINES} l WHERE l.owner = 'athena' "
            f"AND EXISTS (SELECT 1 FROM {SOURCES} s WHERE s.line_id = l.id AND s.session_id = ?) "
            f"AND NOT EXISTS (SELECT 1 FROM {SOURCES} s WHERE s.line_id = l.id AND s.session_id IS NOT ?)",
            (session_id, session_id)).fetchall()]
        if remove:
            conn.executemany(f"DELETE FROM {LINES} WHERE id = ?", [(line,) for _project, line in found])
            for project in {project for project, _line_id in found}:
                conn.execute(f"DELETE FROM {UPDATES} WHERE project_id = ?", (project,))
                touch(conn, project, now)
    return len(found)
