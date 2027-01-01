"""Athena projects (F39 slice 04): the one rule for which project a chat is in.

The left panel has had it (``tui_gateway/project_tree.py``): the longest project folder that holds the chat's working
folder, or that holds the repository the working folder is a worktree of. Athena's own parts matched the project's main
folder alone. While the Project section is on (:func:`section_on`) all of them ask here:

- the context file, the notes and what a project's overview is told (:func:`hermes_cli.athena_folder_sync.folder_at`);
- which chats are read for a project's overview (``hermes_cli/athena_overview_reader.py``);
- the plugin ``athena_projects``, for the project of a chat's job.

**The rule.** The panel's own functions, on the active projects. Where they find nothing, the same with links resolved
(a folder added through a link is the folder it leads to), then the same for archived projects, which the panel does
not show and whose chats keep what they were told. So a chat the panel lists in a project is in that project here.

**The switch.** Managed scope, ``athena.projects.enabled: true``, written by athena's applier while row ``F39`` is on
for the role. Without it each caller does what it did before this module.
"""

from __future__ import annotations

import os
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import replace
from typing import Any, Optional


def section_on() -> bool:
    """Whether this install has the Project section: Athena with rows ``F18`` and ``F39`` on."""
    from hermes_cli.athena_folder_sync import _managed_athena, context_files_on
    projects = _managed_athena().get("projects")
    return isinstance(projects, dict) and projects.get("enabled") is True and context_files_on()


def _real(path: str) -> str:
    return os.path.realpath(path) if path else ""


class ChatProjects:
    """Every project's folders at one moment, to ask for many chats."""

    def __init__(self, projects: Iterable[Any]):
        from tui_gateway.project_tree import _FolderIndex
        projects = list(projects)
        self._steps = [
            (_FolderIndex([{"id": p.id, "folders": [{"path": read(f.path)} for f in p.folders]} for p in some]), read)
            for archived in (False, True) if (some := [p for p in projects if bool(p.archived) is archived])
            for read in (str, _real)]

    def of(self, cwd: str, repo_root: str = "") -> Optional[str]:
        """The project of a chat that works in ``cwd``. ``repo_root``: the repository the chat's row names, for a
        working folder that is gone."""
        from tui_gateway import git_probe
        from tui_gateway.project_tree import _project_for_session
        for index, read in self._steps:
            chat = {"cwd": read(cwd or ""), "git_repo_root": read(repo_root or "")}
            if (found := _project_for_session(chat, index, git_probe.resolve)) is not None:
                return str(found["id"])
        return None

    def all_of(self, cwd: str, repo_root: str = "") -> list[str]:
        """The project of a chat, then the other one when its folder and its repository are in two. A text file named
        ``.git`` is enough to say which repository a folder is in, so a limit is taken from both."""
        from tui_gateway import git_probe
        from tui_gateway.project_tree import _session_repo_root
        root = _session_repo_root({"cwd": cwd, "git_repo_root": repo_root}, git_probe.resolve)
        places = [next((str(found["id"]) for index, read in self._steps if (found := index.match(read(place))[0])), None)
                  for place in (cwd, root) if place]
        return [project for project in dict.fromkeys([self.of(cwd, repo_root), *places]) if project]


def chat_projects(conn) -> ChatProjects:
    from hermes_cli import projects_db as pdb
    return ChatProjects(pdb.list_projects(conn, include_archived=True))


def project_of(conn, cwd: str) -> Optional[str]:
    """The id of the project a chat that works in ``cwd`` is in, ``None`` for a chat of no project."""
    return chat_projects(conn).of(cwd)


# ── what adding or removing a folder changes ──────────────────────────────────


def panel_chats() -> Iterator[Any]:
    """The rows of the chats the left panel lists, all of them."""
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    from persistence_assembly import open_persistence, profile_scope
    from tui_gateway.methods_projects import _PROJECT_TREE_EXCLUDED_SOURCES
    with open_persistence(profile_scope()) as store:
        rows = store.sessions.list_sessions(
            SessionQuery(min_message_count=1, exclude_sources=tuple(_PROJECT_TREE_EXCLUDED_SOURCES)),
            SessionWindow(limit=None, offset=0), compact_rows=True)
    for row in rows:
        yield row.session


def _with(projects: list[Any], project_id: str, folders) -> ChatProjects:
    """The projects as they would be with ``folders(the project's folders)`` as the folders of ``project_id``."""
    return ChatProjects([replace(p, folders=folders(p.folders)) if p.id == project_id else p for p in projects])


def chats_that_change(conn, project_id: str, *, add: str = "", remove: str = "") -> int:
    """How many of the panel's chats come to ``project_id`` when the folder ``add`` is added to it, or leave it when the
    folder ``remove`` is taken off it. No ``project_id``: a project that is being made."""
    from hermes_cli import projects_db as pdb
    from tui_gateway import git_probe
    projects = pdb.list_projects(conn, include_archived=True)
    if not project_id:
        projects.append(pdb.Project(project_id, "", "", 0))
    if remove:
        after = _with(projects, project_id, lambda folders: [f for f in folders if f.path != remove])
    else:
        after = _with(projects, project_id, lambda folders: [*folders, pdb.ProjectFolder(path=add)])
    before = ChatProjects(projects)
    places = Counter((str(chat.cwd or ""), str(chat.git_repo_root or "")) for chat in panel_chats())
    git_probe.warm_roots(cwd for cwd, _root in places)
    without, having = (after, before) if remove else (before, after)
    return sum(chats for place, chats in places.items()
               if having.of(*place) == project_id and without.of(*place) != project_id)
