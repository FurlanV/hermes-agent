"""Athena folders (F18 slice 33): a folder the agent makes with its ``desktop_project`` tool is a managed one.

Upstream's ``desktop_project`` (``tools/project_tools.py``) ``create`` with no ``path`` registers a project with no
disk folder. In an Athena install with row ``F18`` on
(:func:`hermes_cli.athena_folder_sync.context_files_on`) it makes a managed folder instead, through the same backend
code as the create dialog's ``folders.create``: :func:`hermes_cli.athena_folders.make_managed_folder` with no
``location``, so the folders location (the user's setting, an administrator's location and lock), the rules for names
and the managed record are the same. The folder's context file is written, and the tool then moves the chat into it
as ``switch`` does (owner decision 11: the chat that asked for a folder is listed in it): in a chat the gateway daemon
serves, when the turn ends. Upstream's own ``create`` never moves the chat, and neither does ``create`` with a path
here. The profile's active project is never touched by ``create``. ``create`` with a path, ``switch`` and ``list`` are
upstream's, and so is everything with row ``F18`` off or in a stock hermes.

The tool's description is part of every request, so it must not change during a chat (hermes's prompt-caching rule).
:func:`tool_schema_overrides` gives Athena's description (leave ``path`` out to make a folder) only while
:func:`~hermes_cli.athena_folder_sync.context_files_on`; hermes pins each chat's tool definitions as first sent
(``tools/mcp_tool_agent.py``, ``restore_agent_tool_prefix``), so a chat keeps the bytes it started with.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

logger = logging.getLogger(__name__)

TOOL_DESCRIPTION = (
    "List, create or switch folders (this app's project folders, named workspaces in the left panel). create: make "
    "one. Leave path out to make a new folder in the user's folders location: it gets a page, takes files, is listed "
    "in the left panel, and this chat moves into it. Pass path only when the user names an existing directory to use "
    "as a folder; this chat then stays where it is. switch: move this chat into an existing folder by name/slug/id, the intentional way to move "
    "the session, not `cd`. list: all folders + which one this chat is in."
)
PATH_DESCRIPTION = "create: an existing directory the user named, to use as the folder. Leave out to make a new folder."


def make_agent_folder(conn, name: str):
    """``desktop_project`` ``create`` with no path: the new managed folder's :class:`hermes_cli.projects_db.Project`,
    its context file written; ``None`` when Athena's folders are off (the tool then makes upstream's project). Raises
    as :func:`~hermes_cli.athena_folders.make_managed_folder` does (``FolderLocationError``, a ``ValueError``, when the
    folders location cannot be used), having left nothing behind."""
    from hermes_cli import athena_folder_sync as sync
    if not sync.context_files_on():
        return None
    from hermes_cli.athena_folders import make_managed_folder
    project, folder = make_managed_folder(conn, name)
    try:
        sync.rewrite_folder(conn, folder.project_id)
    except Exception:  # health: allow BLE001 -- the folder is made; the hooks write its context file before a turn
        logger.warning("context file not written for the folder the agent made (%s)", folder.path, exc_info=True)
    return project


def tool_schema_overrides(schema: dict[str, Any]) -> Optional[dict[str, Any]]:
    """Athena's description of ``desktop_project`` (``schema`` is the tool's own), or ``None`` when its folders are
    off. Only the wording changes: the same actions and parameters."""
    from hermes_cli import athena_folder_sync as sync
    if not sync.context_files_on():
        return None
    parameters = {**schema["parameters"]}
    properties = {key: dict(value) for key, value in parameters["properties"].items()}
    properties["path"]["description"] = PATH_DESCRIPTION
    parameters["properties"] = properties
    return {"description": TOOL_DESCRIPTION, "parameters": parameters}
