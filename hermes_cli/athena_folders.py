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
import sqlite3
import time
from dataclasses import dataclass
from typing import Any, Optional

from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_names import numbered, safe_dir_name
from hermes_cli.sqlite_util import write_txn

TABLE = "athena_managed_folders"
FILES_DIR = "files"
"""The sub-directory a managed folder keeps its files in."""
DEFAULT_LOCATION = "~/Documents/Athena"
"""Where folders are kept when nothing else says (owner decision 2 of F18)."""
SETTING_NAME = "Where folders are kept"
"""The setting's name as the Desktop shows it; error messages name it."""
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


class FolderLocationError(ValueError):
    """The folders location cannot be used: the message names the setting and the path."""

    reason = "location_unwritable"

    def __init__(self, message: str, *, location: str, source: str = "default") -> None:
        super().__init__(message)
        self.location = location
        self.source = source

    def data(self) -> dict[str, Any]:
        """What the gateway sends beside the message (``error.data``)."""
        return {"reason": self.reason, "setting": SETTING_NAME, "location": self.location, "source": self.source}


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


def expand_location(location: str) -> str:
    """An absolute directory from a location as written: ``~`` is the user's home on each system."""
    path = os.path.expanduser(str(location or "").strip())
    if not os.path.isabs(path):
        raise FolderLocationError(
            f'"{SETTING_NAME}" must be a full path, not {location!r}.', location=str(location or ""))
    return os.path.normpath(path)


def _unwritable(location: str, path: str, source: str, why: str) -> FolderLocationError:
    by_admin = source == "admin"
    where = "It is set by your administrator" if by_admin else "Change it in Settings"
    return FolderLocationError(
        f'The folder could not be made: "{SETTING_NAME}" ({path}) cannot be written ({why}). {where}.',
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
    conn: sqlite3.Connection, name: str, *, location: Optional[str] = None, source: str = "default",
    description: Optional[str] = None, icon: Optional[str] = None, color: Optional[str] = None,
    use: bool = False,
) -> tuple[pdb.Project, ManagedFolder]:
    """Make a managed folder named ``name`` under ``location`` (default :data:`DEFAULT_LOCATION`) and
    register its project. ``source`` says who chose the location (``default``, ``user``, ``admin``),
    for the error message. ``use`` also makes it the active project.

    Raises :class:`FolderLocationError` when the location cannot be written and ``ValueError`` for an
    empty name; either way nothing is left behind."""
    name = str(name or "").strip()
    if not name:
        raise ValueError("folder name must not be empty")
    location = location or DEFAULT_LOCATION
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
        raise ValueError(f"folder {name!r} was removed while it was being made")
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
