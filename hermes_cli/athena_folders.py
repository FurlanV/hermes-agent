"""Athena folders (F18): a project whose disk folder Athena makes and owns.

In the Athena Desktop a user creates a folder by typing a name. The backend makes a directory
for it under the folders location and registers a project (``hermes_cli/projects_db.py``)
with that directory as its one, primary folder. The project is recorded as *managed* in its
own table, :data:`TABLE`, so later code can tell it from a project made on a directory the
user picked ("Use an existing folder"), which Athena never writes into.

Layout of a managed folder::

    <location>/<safe name>/          the project's primary path; a chat in the folder starts here
    <location>/<safe name>/files/    the folder's files

The directory name comes from :mod:`hermes_cli.athena_folder_names`. An existing directory
is never reused or written over: each candidate is made with an exclusive ``mkdir``, and the
next number is tried when one exists. When the location cannot be written nothing is left
behind: no directory of ours and no project row.

Two callers: the gateway's ``folders.create`` (``tui_gateway/methods_folders.py``) and the
agent's ``desktop_project`` tool. Both go through :func:`make_managed_folder`.

The table is additive: it is made on first use (``CREATE TABLE IF NOT EXISTS``), so an older
``projects.db`` opens unchanged, and a project's row goes with the project (``ON DELETE
CASCADE``). Upstream's tables and RPCs are not changed.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import sqlite3
import time
from dataclasses import dataclass
from typing import Any, Optional

from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_names import numbered, safe_dir_name
from hermes_cli.athena_folders_location import (
    SETTING_NAME,
    FolderLocationError,
    expand_location,
    location_for_new_folder,
)
from hermes_cli.sqlite_util import write_txn

TABLE = "athena_managed_folders"
FILES_DIR = "files"
"""The sub-directory a managed folder keeps its files in."""
MAX_CANDIDATES = 1000
"""How many numbered directory names are tried before giving up."""

_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    path        TEXT NOT NULL,
    location    TEXT NOT NULL,
    created_at  INTEGER NOT NULL
)
"""


@dataclass(frozen=True)
class ManagedFolder:
    """One managed folder: its project and its directory."""

    project_id: str
    path: str
    location: str
    created_at: int

    def to_dict(self) -> dict[str, Any]:
        return {"project_id": self.project_id, "path": self.path, "location": self.location,
                "created_at": self.created_at}


def ensure_schema(conn: sqlite3.Connection) -> None:
    """Make the managed-folders table when it is missing (an older ``projects.db``)."""
    conn.execute(_SCHEMA)


def _unwritable(location: str, path: str, source: str, why: str) -> FolderLocationError:
    by_admin = source == "admin"
    where = "It is set by your administrator" if by_admin else "Change it in Settings › Sessions"
    return FolderLocationError(
        f'The project could not be made: "{SETTING_NAME}" ({path}) cannot be written ({why}). {where}.',
        location=location, source=source)


def _make_directory(location: str, base: str, source: str) -> str:
    """Make ``<location>/<base>`` (or the first free ``base N``) and return it. Never reuses one."""
    root = expand_location(location)
    try:
        os.makedirs(root, exist_ok=True)
    except OSError as exc:
        raise _unwritable(location, root, source, exc.strerror or type(exc).__name__) from exc
    for n in range(1, MAX_CANDIDATES + 1):
        path = os.path.join(root, numbered(base, n))
        try:
            os.mkdir(path)
        except FileExistsError:
            continue
        except OSError as exc:
            raise _unwritable(location, root, source, exc.strerror or type(exc).__name__) from exc
        return path
    raise _unwritable(location, root, source, f"no free name for {base!r}")


def _remove_made(path: str) -> None:
    """Undo :func:`_make_directory` and ``files/``: both are empty, so ``rmdir`` is enough and never
    removes anything a user put there."""
    for leftover in (os.path.join(path, FILES_DIR), path):
        with contextlib.suppress(OSError):
            os.rmdir(leftover)


def make_managed_folder(
    conn: sqlite3.Connection, name: str, *, location: Optional[str] = None,
    description: Optional[str] = None, icon: Optional[str] = None, color: Optional[str] = None,
    use: bool = False,
) -> tuple[pdb.Project, ManagedFolder]:
    """Make a managed folder named ``name`` and register its project. It is made under ``location``
    when a caller names one, else under the setting "Where project folders are kept"
    (:func:`hermes_cli.athena_folders_location.location_for_new_folder`). ``use`` also makes it the
    active project.

    Raises :class:`FolderLocationError` when the location cannot be used or written and ``ValueError``
    for an empty name; either way nothing is left behind."""
    name = str(name or "").strip()
    if not name:
        raise ValueError("project name must not be empty")
    chosen = location_for_new_folder(location)
    location, source = chosen.location, chosen.source
    ensure_schema(conn)
    path = _make_directory(location, safe_dir_name(name), source)
    try:
        os.mkdir(os.path.join(path, FILES_DIR))
        pid = pdb.create_project(conn, name=name, primary_path=path, description=description, icon=icon,
                                 color=color)
    except OSError as exc:
        _remove_made(path)
        raise _unwritable(location, os.path.dirname(path), source,
                          exc.strerror or type(exc).__name__) from exc
    except BaseException:
        _remove_made(path)
        raise
    try:
        created = int(time.time())
        with write_txn(conn):
            conn.execute(f"INSERT INTO {TABLE} (project_id, path, location, created_at) VALUES (?, ?, ?, ?)",
                         (pid, path, str(location), created))
        if use:
            pdb.set_active(conn, pid)
    except BaseException:
        pdb.delete_project(conn, pid)
        _remove_made(path)
        raise
    project = pdb.get_project(conn, pid)
    if project is None:  # deleted by another writer in the moment since
        raise ValueError(f"The project {name!r} was removed while it was being made")
    return project, ManagedFolder(pid, path, str(location), created)


def _row(row: sqlite3.Row) -> ManagedFolder:
    return ManagedFolder(row["project_id"], row["path"], row["location"], row["created_at"])


def managed_folders(conn: sqlite3.Connection) -> list[ManagedFolder]:
    """Every managed folder of the Profile, oldest first."""
    ensure_schema(conn)
    return [_row(r) for r in conn.execute(f"SELECT * FROM {TABLE} ORDER BY created_at ASC, rowid ASC")]


def managed_folder(conn: sqlite3.Connection, project_id: str) -> Optional[ManagedFolder]:
    """The managed folder of one project, or ``None``: the project is not managed (or does not exist)."""
    ensure_schema(conn)
    row = conn.execute(f"SELECT * FROM {TABLE} WHERE project_id = ?", (project_id,)).fetchone()
    return None if row is None else _row(row)


def is_managed(conn: sqlite3.Connection, project_id: str) -> bool:
    """Whether Athena made this project's disk folder."""
    return managed_folder(conn, project_id) is not None


class FolderDeleteRefused(ValueError):
    """The recorded path is not a directory Athena made under the folder's location, so it is not removed."""

    reason = "delete_refused"

    def __init__(self, path: str, why: str):
        super().__init__(f"The project's folder was not deleted ({why}): {path}")
        self.path = path

    def data(self) -> dict[str, Any]:
        return {"reason": self.reason, "path": self.path}


def disk_folder_to_remove(folder: ManagedFolder) -> Optional[str]:
    """The real path :func:`remove_disk_folder` would delete, ``None`` when it is already gone. Raises
    :class:`FolderDeleteRefused` when the recorded path is not a directory Athena made: it must be a real
    directory (not a link) whose parent is the folder's *recorded* location (the one it was made in,
    whatever the setting says now), so a changed setting, an edited row or a link can never point the
    delete somewhere else."""
    path = folder.path
    if not os.path.isabs(path):
        raise FolderDeleteRefused(path, "not a full path")
    if os.path.islink(path):
        raise FolderDeleteRefused(path, "it is a link")
    if not os.path.lexists(path):
        return None
    if not os.path.isdir(path):
        raise FolderDeleteRefused(path, "not a directory")
    try:
        location = os.path.normcase(os.path.realpath(expand_location(folder.location)))
    except ValueError as exc:
        raise FolderDeleteRefused(path, "its location is not a full path") from exc
    real = os.path.realpath(path)
    if os.path.normcase(os.path.dirname(real)) != location or os.path.basename(real) in ("", ".", ".."):
        raise FolderDeleteRefused(path, "it is not in the location it was made in")
    return real


def remove_disk_folder(folder: ManagedFolder) -> bool:
    """Delete the directory Athena made for ``folder``, with everything in it; ``False`` when it is already
    gone. Only that directory (:func:`disk_folder_to_remove`); links inside are removed, never followed
    (``shutil.rmtree``). Raises :class:`FolderDeleteRefused` having removed nothing."""
    real = disk_folder_to_remove(folder)
    if real is None:
        return False
    shutil.rmtree(real)
    return True
