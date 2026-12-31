"""Athena projects (F39 slice 05): how far Athena may go in the project of a chat, for what runs inside hermes.

The Desktop's main process decides and enforces: it asks before each job and each write to Expedition, and refuses them
where the project says so. It writes what the user chose to ``$HERMES_HOME/athena/project-rules.json`` (its
``project-rules.ts`` says how). Two plugins read it here, and nothing in hermes writes it:

- ``athena_guard`` refuses ``ssh`` to the cluster and Slurm commands in a chat of a project, and asks before a job script
  is written where the project only suggests;
- ``athena_projects`` asks before it moves a ticket there.

A file that is missing or broken, a project it does not name and a level nobody knows count as ``asks``.
"""

from __future__ import annotations

import json
from typing import Any, NamedTuple, Optional

ASKS = "asks"
SUGGESTS = "suggests"
_LEVELS = (SUGGESTS, ASKS)
"""From the least to the most. ``small`` is not in this version and counts as ``asks``."""
_MAX_PARENTS = 16


class ChatRule(NamedTuple):
    project_id: str
    name: str
    level: str


def _known(value: object) -> str:
    return SUGGESTS if value == SUGGESTS else ASKS


def level_of(project_id: str) -> str:
    """``suggests`` or ``asks``: the user's choice for the project, or the admin's highest when that is lower."""
    from hermes_constants import get_hermes_home
    try:
        rules = json.loads((get_hermes_home() / "athena" / "project-rules.json").read_text(encoding="utf-8"))
        if rules["v"] != 1:
            return ASKS
        chosen = rules["projects"].get(project_id, {}).get("level")
        return min(_known(rules.get("max")), _known(chosen), key=_LEVELS.index)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return ASKS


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
    call that names no chat hermes knows (a tool that ``execute_code`` calls)."""
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_chat_project import chat_projects, section_on
    if not section_on() or not pdb.projects_db_path().exists():
        return None
    cwd, repo_root = (_place(chat) if chat else None) or (folder, "")
    with pdb.connect_closing() as conn:
        project_id = chat_projects(conn).of(cwd, repo_root) if cwd or repo_root else None
        project = pdb.get_project(conn, project_id) if project_id else None
    return ChatRule(project.id, project.name, level_of(project.id)) if project else None
