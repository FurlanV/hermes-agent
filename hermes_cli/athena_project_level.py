"""Athena projects (F39 slice 05): how far Athena may go in the project of a chat, for what runs inside hermes.

The Desktop's main process decides and enforces: it asks before each job and each write to Expedition, and refuses them
where the project says so. It writes what the user chose to ``$HERMES_HOME/athena/project-rules.json`` (its
``project-rules.ts`` says how). Two plugins read it here, and nothing in hermes writes it:

- ``athena_guard`` refuses ``ssh`` to the cluster and Slurm commands in a chat of a project, and asks before a job script
  is written where the project only suggests;
- ``athena_projects`` asks before it moves a ticket there, and starts no plan and no slice of a project the user paused.

**The lower level counts.** The Desktop keeps a note of its own beside that file (``project-note.json``, its
``project-note.ts``): each level again, and the project it last knew each chat in. It signs the note; here only that
there is a signature where there is a key for it is looked at, since the key is the Desktop's alone. A project neither
names, and a level nobody knows, count as ``asks``. A file that is there and cannot be read makes every project
``suggests`` until the user sets its level in the Desktop. A project is paused when either file says so.
"""

from __future__ import annotations

import json
from typing import Any, NamedTuple, Optional

ASKS = "asks"
SUGGESTS = "suggests"
_LEVELS = (SUGGESTS, ASKS)
"""From the least to the most. ``small`` (F39 slice 17) counts as ``asks`` here: which job starts without a question is
the Desktop's alone to decide."""
SMALL = "small"
_MAX_PARENTS = 16


class ChatRule(NamedTuple):
    project_id: str
    name: str
    level: str


class _Kept(NamedTuple):
    """What the Desktop wrote down. ``lost``: some of it is there and cannot be read."""
    lost: bool
    highest: str
    levels: dict[str, str]
    chats: dict[str, str]


def _known(value: object) -> str:
    return SUGGESTS if value == SUGGESTS else ASKS


def _lower(*levels: str) -> str:
    return min(levels, key=_LEVELS.index)


def _read(name: str) -> Optional[dict[str, Any]]:
    """A file of the Desktop's; ``{}`` when it is not there, ``None`` when it cannot be read."""
    from hermes_constants import get_hermes_home
    try:
        read = json.loads((get_hermes_home() / "athena" / name).read_text(encoding="utf-8"))
        return read if read["v"] == 1 and isinstance(read["projects"], dict) else None
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _note() -> Optional[dict[str, Any]]:
    from hermes_constants import get_hermes_home
    note = _read("project-note.json")
    signed = (get_hermes_home() / "athena" / "project-note-key.bin").exists()
    return note if note is not None and isinstance(note.get("sig"), str) is signed else None


def _kept() -> _Kept:
    rules, note = _read("project-rules.json"), _note()
    if rules is None or note is None:
        return _Kept(True, SUGGESTS, {}, {})
    levels: dict[str, str] = {}
    for kept in (rules, note):
        for project, entry in kept.get("projects", {}).items():
            levels[project] = _lower(levels.get(project, ASKS), _known(entry.get("level") if isinstance(entry, dict) else None))
    chats = note.get("chats")
    return _Kept(False, _known(rules.get("max")), levels, chats if isinstance(chats, dict) else {})


def level_of(project_id: str) -> str:
    """``suggests`` or ``asks``: the user's choice for the project, or the admin's highest when that is lower."""
    kept = _kept()
    return SUGGESTS if kept.lost else _lower(kept.highest, kept.levels.get(project_id, ASKS))


def runs_small(project_id: str) -> bool:
    """Whether the user chose "Runs small jobs" for the project (F39 slice 17), by both files, and no lower highest level
    is in them. It permits nothing: it is what a chat is told about the way its job goes."""
    rules, note = _read("project-rules.json"), _note()
    if not rules or not note or rules.get("max") not in (None, SMALL):
        return False
    entries = [kept["projects"].get(project_id) for kept in (rules, note)]
    return all(isinstance(entry, dict) and entry.get("level") == SMALL for entry in entries)


def paused(project_id: str) -> bool:
    """Whether the user paused the project (F39 slice 11): nothing new starts in it. By either file, so that taking the
    word out of one of them starts nothing. A file that cannot be read says nothing: the level is the lowest then."""
    said = (((kept or {}).get("projects") or {}).get(project_id) for kept in (_read("project-rules.json"), _note()))
    return any(isinstance(entry, dict) and entry.get("paused") is True for entry in said)


def _place(chat: str) -> Optional[tuple[str, str]]:
    """The working folder and the repository of a chat, by its row; of the chat that started it when it has neither.
    ``None`` when there is no such chat."""
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as store:
        row: Any = store.sessions.get(chat)
        for _ in range(_MAX_PARENTS):
            if row is None:
                return None
            if row.cwd or row.git_repo_root or not row.parent_session_id:
                break
            row = store.sessions.get(row.parent_session_id)
        return (str(row.cwd or ""), str(row.git_repo_root or "")) if row is not None else None


def rule_of_chat(chat: str, folder: str = "") -> Optional[ChatRule]:
    """What holds in a chat; ``None`` in no project, and with the Project section off. ``folder``: where it works, for a
    call that names no chat hermes knows (a tool that ``execute_code`` calls).

    A chat the Desktop last knew in a project that lets Athena do less has that project's level until the user accepts
    its move there. Hermes never takes ``projects.db`` away: without it, and with a project written down, the level is
    the lowest."""
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_chat_project import chat_projects, section_on
    if not section_on():
        return None
    if not pdb.projects_db_path().exists():
        kept = _kept()
        return ChatRule("", "unknown", SUGGESTS) if kept.lost or kept.levels or kept.chats else None
    cwd, repo_root = (_place(chat) if chat else None) or (folder, "")
    with pdb.connect_closing() as conn:
        found = chat_projects(conn).all_of(cwd, repo_root) if cwd or repo_root else []
        before = _kept().chats.get(chat) if chat else None
        project = pdb.get_project(conn, found[0] if found else before) if found or before else None
    if before and level_of(before) == SUGGESTS:
        found.append(before)
    if not found:
        return None
    return ChatRule(project.id if project else before, project.name if project else "unknown", _lower(*map(level_of, found)))
