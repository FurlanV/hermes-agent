"""Athena folders (F18 slice 10): keep each managed folder's ``.hermes.md`` in step with the store.

:mod:`hermes_cli.athena_folder_context` builds the file's text and writes it when it changed. This module reads
what the text is built from (the project's name in ``projects.db``, the folder's instructions, the files under
``files/``) and decides whether Athena writes context files at all.

**The switch.** Context files are Athena's, and only for row ``F18``. The backend reads that from managed scope
(``$HERMES_MANAGED_DIR/config.yaml``, written by ``athena config apply``), never from the Profile's own config:

- ``athena.brand: true`` marks an Athena install (the brand pass's own switch, set in athena's managed base);
- ``athena.folders.enabled: false`` is written by athena's applier when row ``F18`` (or ``F18p``, Projects) is off
  for the role (athena ``client/athena_shipper/src/athena_shipper/folder_pins.py``). Row ``F18`` is on by default,
  so the key is absent then.

So :func:`context_files_on` is true only in an Athena install with row ``F18`` on. A stock hermes has no managed
``athena`` section: nothing here writes a file, and no hook is registered (``hermes_cli/athena_folder_hooks.py``).

**When the file is written.** Each one calls :func:`rewrite_folder` or :func:`rewrite_for_path`:

- the ``folders.*`` RPCs, after a folder is made, a file added or removed, the folder renamed, its instructions
  changed (``tui_gateway/methods_folders.py``);
- the hooks, before a new chat's first turn and around each turn of a chat in a managed folder
  (``hermes_cli/athena_folder_hooks.py``);
- the background conversion, once the folder's documents queued by :func:`queue_texts` have their markdown
  (``hermes_cli/athena_folder_text_jobs.py``, slice 15). The file then lists each copy's path beside its file.

**Files arranged by hand (slice 31).** :func:`scan` looks at ``files/`` when the folder page lists the files and
before a new chat starts in the folder (:func:`scan_and_rewrite_for_path`, from the ``on_session_open`` hook); the
directory is not watched.

Only managed folders (``hermes_cli/athena_folders.py``): a folder that had files before the project is never written
into. A disk folder that is gone gets nothing (it is never made again).

**A folder that had files (F37 slice 32)** gets no context file, because one that is there is the user's and one that
Athena would add is a file the user did not. Its chats get the project's name and instructions in the system prompt
itself: :func:`project_prompt`, which ``agent/system_prompt.py`` puts after the context files hermes found in the
folder. So both reach the agent, a rebuilt prompt reads the store again, and nothing is on disk.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Iterable, Optional

logger = logging.getLogger(__name__)


def _managed_athena() -> dict[str, Any]:
    from hermes_cli import managed_scope
    try:
        section = managed_scope.load_managed_config().get("athena")
    except Exception:  # health: allow BLE001 -- fail-closed: an unreadable managed scope turns nothing on
        logger.debug("managed scope unreadable for Athena folders", exc_info=True)
        return {}
    return section if isinstance(section, dict) else {}


def context_files_on() -> bool:
    """Whether this install writes folders' context files: Athena (managed ``athena.brand: true``) with row
    ``F18`` on (managed ``athena.folders.enabled`` is not ``false``)."""
    athena = _managed_athena()
    if athena.get("brand") is not True:
        return False
    folders = athena.get("folders")
    return not (isinstance(folders, dict) and folders.get("enabled") is False)


def project_prompt(cwd: Any) -> str:
    """What a chat in a project whose folder had files is told of the project: the name and the user's instructions
    from the store (:func:`hermes_cli.athena_folder_context.build_own_context`). With the Project section on also its
    folders, and a chat that works in one of the project's other folders is told the same. ``""`` for a project with
    nothing to say, for any other working folder, unless :func:`context_files_on`, and where hermes loads no context
    files (a hosted or a safe worker). Never raises."""
    try:
        if not cwd or not context_files_on():
            return ""
        from agent.safe_worker_policy import safe_worker_enabled
        from hermes_cli import projects_db as pdb
        from tools.context import host_feature_enabled
        if safe_worker_enabled() or not host_feature_enabled("context_files") or not pdb.projects_db_path().exists():
            return ""
        with pdb.connect_closing() as conn:
            folder = folder_at(conn, str(cwd))
            built = _prompt_context(conn, folder, str(cwd)) if folder is not None else None
        return built.text if built is not None else ""
    except Exception:  # health: allow BLE001 -- fail-open: a chat never fails on its project's instructions
        logger.warning("Athena project instructions not added to the prompt for %s", cwd, exc_info=True)
        return ""


def _instructions(conn, project_id: str) -> str:
    """The folder's stored instructions (slice 11, ``hermes_cli/athena_folder_instructions.py``)."""
    from hermes_cli.athena_folder_instructions import get_instructions
    return get_instructions(conn, project_id)


def _prompt_context(conn, folder, cwd: str):
    """What the prompt of a chat in ``cwd`` gets beside the context files hermes finds from there."""
    if not folder.had_files:
        if same_folder(cwd, folder.path):
            return None
        from agent.prompt_builder import _find_hermes_md
        from hermes_cli.athena_folder_context import context_path
        found = _find_hermes_md(Path(cwd))
        if found is not None and same_folder(str(found), context_path(folder.path)):
            return None
    return context_for(conn, folder, cwd)


def context_for(conn, folder, cwd: str):
    """What a chat in ``cwd`` is told of the project of ``folder``: :func:`folder_context` in the project's main folder,
    else the project's name, instructions and folders. ``None`` when there is nothing to say."""
    if same_folder(cwd, folder.path):
        return folder_context(conn, folder)
    from hermes_cli import athena_folder_context as afc
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_places import context_lines
    project = pdb.get_project(conn, folder.project_id)
    if project is None:
        return None
    return afc.build_own_context(project.name, _instructions(conn, folder.project_id),
                                 context_lines(conn, folder.project_id), main=folder.path)


def folder_context(conn, folder):
    """The :class:`~hermes_cli.athena_folder_context.ContextText` for a
    :class:`~hermes_cli.athena_folders.ManagedFolder`; ``None`` when its project or its disk folder is gone, or
    when its folder had files and there is nothing to say."""
    from hermes_cli import athena_folder_context as afc
    from hermes_cli import athena_folder_files as aff
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_places import context_lines
    project = pdb.get_project(conn, folder.project_id)
    if project is None or not aff.disk_folder_present(folder.path):
        return None
    places = context_lines(conn, folder.project_id)
    if folder.had_files:
        return afc.build_own_context(project.name, _instructions(conn, folder.project_id), places)
    try:
        files = aff.list_files(folder.path)
    except ValueError as exc:  # FolderMissing / FolderFileError: gone or unusable between the checks
        logger.info("Athena folder context skipped for %s: %s", folder.path, exc)
        return None
    from hermes_cli.athena_folder_texts import context_entries
    return afc.build_context(project.name, _instructions(conn, folder.project_id),
                             context_entries(conn, folder, files), places=places)


def _db_path(conn) -> Path:
    """The file ``conn`` is open on (the profile's ``projects.db``)."""
    for row in conn.execute("PRAGMA database_list").fetchall():
        if row[1] == "main" and row[2]:
            return Path(row[2])
    from hermes_cli import projects_db as pdb
    return pdb.projects_db_path()


def queue_texts(conn, folder, paths: Iterable[str]) -> list[str]:
    """Convert the folder's files at ``paths`` (from ``files/``) to markdown in the background (F18 slice 15); only
    when :func:`context_files_on`. Returns the paths newly queued; never waits for a conversion."""
    if folder.had_files or not context_files_on():
        return []
    from hermes_cli import athena_folder_text_jobs as jobs
    from hermes_cli.athena_folder_convert import needs_text
    wanted = [p for p in paths if needs_text(p)]
    return jobs.queue(_db_path(conn), folder.project_id, folder.path, wanted) if wanted else []


def scan(conn, folder) -> bool:
    """Look at the folder's ``files/`` (F18 slice 31): a file put there, moved, changed or deleted by hand gets its
    markdown copy made, moved or removed (``athena_folder_texts.reconcile``); conversions are queued, never waited
    for. Only when :func:`context_files_on`. ``True`` when the context file needs writing again."""
    if folder.had_files or not context_files_on():
        return False
    from hermes_cli import athena_folder_files as aff
    from hermes_cli.athena_folder_texts import reconcile
    try:
        files = aff.list_files(folder.path)
    except ValueError:  # FolderMissing / FolderFileError: gone or unusable; nothing is read or deleted
        return False
    paths, changed = reconcile(conn, folder, files)
    return bool(queue_texts(conn, folder, paths)) or changed


def rewrite(conn, folder) -> bool:
    """Write ``folder``'s context file from the store; ``True`` when the file changed. Never into a folder that had
    files before the project."""
    if folder.had_files:
        return False
    from hermes_cli.athena_folder_context import write_context_file
    built = folder_context(conn, folder)
    return False if built is None else write_context_file(folder.path, built.text)


def rewrite_folder(conn, project_id: str, *, force: bool = False) -> bool:
    """Write the context file of the managed folder of ``project_id``. Does nothing for any other project, and
    unless :func:`context_files_on` (or ``force``, for tests); ``True`` when the file changed."""
    if not (force or context_files_on()):
        return False
    from hermes_cli import athena_folders as af
    folder = af.managed_folder(conn, project_id)
    return False if folder is None else rewrite(conn, folder)


def _key(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def same_folder(a: str, b: str) -> bool:
    return _key(a) == _key(b)


def main_folder_at(conn, path: str):
    """The project's main folder that is ``path`` itself (the same directory, links resolved), or ``None``."""
    from hermes_cli import athena_folders as af
    key = _key(path)
    return next((f for f in af.project_folders(conn) if _key(f.path) == key), None)


def folder_at(conn, path: str):
    """The main folder of the project a chat that works in ``path`` is in, or ``None``. With the Project section off,
    only :func:`main_folder_at`."""
    from hermes_cli import athena_folders as af
    from hermes_cli.athena_chat_project import project_of, section_on
    if section_on():
        project_id = project_of(conn, path)
        return af.project_folder(conn, project_id) if project_id is not None else None
    return main_folder_at(conn, path)


def scan_and_rewrite_for_path(path: Optional[str]) -> bool:
    """Before a new chat in ``path``, for the managed folder it belongs to: :func:`scan` its ``files/``, then write
    its context file. Files still converting are listed without a markdown path; ``True`` when the file changed."""
    if not path or not context_files_on() or not os.path.isdir(path):
        return False
    from hermes_cli import projects_db as pdb
    if not pdb.projects_db_path().exists():
        return False
    with pdb.connect_closing() as conn:
        folder = folder_at(conn, path)
        if folder is None:
            return False
        scan(conn, folder)
        return rewrite(conn, folder)


def rewrite_for_path(path: Optional[str], *, force: bool = False) -> bool:
    """Write the context file of the managed folder a chat in ``path`` belongs to (:func:`folder_at`).
    Never makes ``projects.db``; ``True`` when the file changed."""
    if not path or not (force or context_files_on()) or not os.path.isdir(path):
        return False
    from hermes_cli import projects_db as pdb
    if not pdb.projects_db_path().exists():
        return False
    with pdb.connect_closing() as conn:
        folder = folder_at(conn, path)
        return False if folder is None else rewrite(conn, folder)
