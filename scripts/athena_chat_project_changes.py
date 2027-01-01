#!/usr/bin/env python3
"""Athena projects (F39 slice 04): which chats change project with the Project section.

Without it, a chat has what Athena keeps for a project (its instructions, its overview) only when it works in the
project's main folder itself. With it, every chat the left panel lists in the project does
(``hermes_cli/athena_chat_project.py``). This lists the chats for which the two differ. Run it on a copy of the
Profile's two databases, never on the Profile itself: opening a store may bring it up to date.

    mkdir /tmp/profile-copy
    sqlite3 ~/.hermes/projects.db ".backup /tmp/profile-copy/projects.db"
    sqlite3 ~/.hermes/state.db ".backup /tmp/profile-copy/state.db"
    python scripts/athena_chat_project_changes.py /tmp/profile-copy
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))


def changes() -> list[tuple[str, str, str, str]]:
    """``(title, working folder, project now, project with the section)`` of each chat for which they differ."""
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_chat_project import chat_projects, panel_chats
    from hermes_cli.athena_folder_sync import main_folder_at
    found = []
    with pdb.connect_closing() as conn:
        names = {p.id: p.name for p in pdb.list_projects(conn, include_archived=True)}
        rule = chat_projects(conn)
        for chat in panel_chats():
            cwd = str(chat.cwd or "")
            folder = main_folder_at(conn, cwd) if cwd else None
            before, after = folder.project_id if folder else None, rule.of(cwd, str(chat.git_repo_root or ""))
            if before != after:
                found.append((str(chat.title or chat.session_id), cwd, names.get(before, "none"), names.get(after, "none")))
    return found


def main(argv: list[str]) -> int:
    from hermes_constants import get_default_hermes_root, get_hermes_home
    if len(argv) != 1 or not (Path(argv[0]) / "projects.db").is_file():
        print(__doc__)
        return 2
    home = Path(argv[0]).resolve()
    own = {Path(get_hermes_home()).resolve(), Path(get_default_hermes_root()).resolve()}
    if home in own or own & set(home.parents):
        print("This is the Profile itself. Make a copy first.")
        return 2
    os.environ["HERMES_HOME"] = str(home)
    found = changes()
    for title, cwd, before, after in found:
        print(f"{before} -> {after}\t{title}\t{cwd}")
    print(f"{len(found)} chats change project.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
