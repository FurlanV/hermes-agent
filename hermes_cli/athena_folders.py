"""Athena folders (F18): a project whose disk folder Athena makes and owns, or uses where it is.

In the Athena Desktop a user makes a project by typing a name. The backend makes a directory for it under the folders
location, or at the path the user chose (F37 slice 32), and registers a project (``hermes_cli/projects_db.py``) with
that directory as its one, primary folder. The project is recorded as *managed* in its own table, :data:`TABLE`.

Layout of a managed folder::

    <location>/<safe name>/          the project's primary path; a chat in the project starts here
    <location>/<safe name>/files/    the project's files

**A folder that had files** is a project's folder too, and is not managed: it has no row in :data:`TABLE`, exactly as a
project made with upstream's ``projects.create``, so :func:`project_folder` answers it with ``had_files``. Athena lists
its files where they are and copies in what the user adds; it writes nothing else there, removes no file from it, and
deleting the project never deletes it.

**The disk rules of a create** (:func:`make_managed_folder`):

- the directory name comes from :mod:`hermes_cli.athena_folder_names`, or the user gives the whole path, which
  :mod:`hermes_cli.athena_folder_place` checks here, whatever the dialog checked before;
- a directory is made with an exclusive ``mkdir``. One that appears between the check and the ``mkdir`` is looked at
  again, never taken for the one Athena made. An empty folder is looked at again once ``files/`` is in it: when
  anything else is there by then, ``files/`` goes and the folder counts as one that had files;
- whatever fails, what was made goes again, the missing parents too, with ``rmdir``: it cannot remove anything but an
  empty directory. No project row stays either;
- once the project is recorded, its folder is compared with the other projects' again, so of two projects made at the
  same moment on overlapping folders at most one stays.

Two callers: the gateway's ``folders.create`` (``tui_gateway/methods_folders.py``) and the agent's ``desktop_project``
tool. Both go through :func:`make_managed_folder`.

The table is additive: it is made on first use (``CREATE TABLE IF NOT EXISTS``), so an older ``projects.db`` opens
unchanged, and a project's row goes with the project (``ON DELETE CASCADE``). Upstream's tables and RPCs are not
changed.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import sqlite3
import time
from dataclasses import dataclass
from typing import Any, Optional

from hermes_cli import athena_folder_place as place
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_names import numbered, safe_dir_name
from hermes_cli.athena_folder_place import FolderCheck, FolderPathRefused
from hermes_cli.athena_folders_location import (
    SETTING_NAME,
    FolderLocationError,
    FoldersLocation,
    expand_location,
    location_for_new_folder,
    refuse_other_path,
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
    """One project's folder: its project and its directory."""

    project_id: str
    path: str
    location: str
    created_at: int
    had_files: bool = False
    """The folder had files before the project (or was not made here): Athena does not own it."""

    def to_dict(self) -> dict[str, Any]:
        return {"project_id": self.project_id, "path": self.path, "location": self.location,
                "created_at": self.created_at, "had_files": self.had_files}


def ensure_schema(conn: sqlite3.Connection) -> None:
    """Make the managed-folders table when it is missing (an older ``projects.db``)."""
    conn.execute(_SCHEMA)


def _unwritable(location: str, path: str, source: str, why: str) -> FolderLocationError:
    by_admin = source == "admin"
    where = "It is set by your administrator" if by_admin else "Change it in Settings › Sessions"
    return FolderLocationError(
        f'The project could not be made: "{SETTING_NAME}" ({path}) cannot be written ({why}). {where}.',
        location=location, source=source)


def _make_dirs(path: str) -> list[str]:
    """Make ``path`` and the missing directories above it; returns what was made, outermost first. ``path`` itself is
    made exclusively: ``FileExistsError`` when something is there. Leaves nothing when it fails."""
    missing = [path]
    while not os.path.isdir(above := os.path.dirname(missing[-1])) and above != missing[-1]:
        missing.append(above)
    made: list[str] = []
    try:
        for directory in reversed(missing):
            try:
                os.mkdir(directory)
            except FileExistsError:
                if directory == path or not os.path.isdir(directory):
                    raise
            else:
                made.append(directory)
    except BaseException:
        _remove_made(made)
        raise
    return made


def _remove_made(made: list[str]) -> None:
    """Undo :func:`_make_dirs`, innermost first. Each is empty, so ``rmdir`` is enough and never removes anything
    a user put there."""
    for leftover in reversed(made):
        with contextlib.suppress(OSError):
            os.rmdir(leftover)


def _next_free(conn: sqlite3.Connection, root: str, base: str) -> Optional[str]:
    """The first of ``base``, ``base 2``, ... under ``root`` with nothing there and no project recorded there."""
    recorded = {os.path.normcase(f.path) for p in pdb.list_projects(conn, include_archived=True) for f in p.folders}
    for n in range(1, MAX_CANDIDATES + 1):
        path = os.path.join(root, numbered(base, n))
        if not os.path.lexists(path) and os.path.normcase(path) not in recorded:
            return path
    return None


def check_new(conn: sqlite3.Connection, name: str, path: Optional[str] = None,
              location: Optional[str] = None) -> tuple[FoldersLocation, FolderCheck]:
    """Where a project called ``name`` would be, and what :func:`make_managed_folder` would do there: the new-project
    dialog's field and its line. Without ``path``: the first free name under the location in force. Writes nothing.
    Raises :class:`FolderLocationError` for a location that is not a full path, or a locked one asked to change."""
    chosen = location_for_new_folder(location)
    root = expand_location(chosen.location)
    free = _next_free(conn, root, safe_dir_name(name))
    if path is not None and str(path).strip():
        if not chosen.locked:
            return chosen, place.check_path(conn, path, root)
        refuse_other_path(chosen, place.full_path(path), free)
    if free is None:
        raise _unwritable(chosen.location, root, chosen.source, f"no free name for {safe_dir_name(name)!r}")
    found = place.check_path(conn, free, root)
    if found.state in (place.UNWRITABLE, place.NOT_A_FOLDER):  # the setting is what the user can change
        why = "Permission denied" if found.state == place.UNWRITABLE else "it is not a folder"
        raise _unwritable(chosen.location, root, chosen.source, why)
    return chosen, found


def _prepare(check: FolderCheck) -> tuple[list[str], bool]:
    """Get the checked folder ready: ``(what was made, whether it is a folder with files)``. Raises
    ``FileExistsError`` when a new folder's place was taken since the check."""
    if check.state == place.FILES:
        return [], True
    made = _make_dirs(check.path) if check.state == place.NEW else []
    files = os.path.join(check.path, FILES_DIR)
    try:
        os.mkdir(files)
        made.append(files)
        if check.state == place.NEW or place.contents(check.path) == [FILES_DIR]:
            return made, False
    except FileExistsError:
        if check.state == place.NEW:  # someone wrote into the folder just made: it stays theirs
            _remove_made(made)
            raise
    except BaseException:
        _remove_made(made)
        raise
    _remove_made(made)  # files came into the empty folder since the check
    return [], True


def _register(conn: sqlite3.Connection, check: FolderCheck, had_files: bool, location: str, *, use: bool,
              **fields: Any) -> str:
    """Record the project (and, unless its folder had files, that Athena manages it); returns its id. Leaves no row
    when it fails."""
    pid = pdb.create_project(conn, primary_path=check.path, **fields)
    try:
        if not had_files:
            with write_txn(conn):
                conn.execute(f"INSERT INTO {TABLE} (project_id, path, location, created_at) VALUES (?, ?, ?, ?)",
                             (pid, check.path, location, int(time.time())))
        if taken := place.owner(conn, check.path, exclude=pid):
            raise FolderPathRefused(FolderCheck(place.PROJECT, check.path, f"This folder belongs to {taken[0]}.",
                                                taken[0]))
        if use:
            pdb.set_active(conn, pid)
    except BaseException:
        pdb.delete_project(conn, pid)
        raise
    return pid


def make_managed_folder(
    conn: sqlite3.Connection, name: str, *, location: Optional[str] = None, path: Optional[str] = None,
    description: Optional[str] = None, icon: Optional[str] = None, color: Optional[str] = None,
    use: bool = False,
) -> tuple[pdb.Project, ManagedFolder]:
    """Make a project named ``name`` with its folder. The folder is at ``path`` when the user chose one, else a new
    one under ``location`` or, without that, under the setting "Where project folders are kept"
    (:func:`hermes_cli.athena_folders_location.location_for_new_folder`). ``use`` also makes it the active project.

    Raises :class:`~hermes_cli.athena_folder_place.FolderPathRefused` when the folder cannot be there,
    :class:`FolderLocationError` when the location cannot be used or written, and ``ValueError`` for an empty name;
    nothing is left behind then. See the module's text for the disk rules."""
    name = str(name or "").strip()
    if not name:
        raise ValueError("project name must not be empty")
    ensure_schema(conn)
    for _ in range(MAX_CANDIDATES):
        chosen, check = check_new(conn, name, path, location)
        if not check.ok:
            raise FolderPathRefused(check)
        in_location = place.same_place(os.path.dirname(check.path), expand_location(chosen.location))
        kept_in = chosen.location if in_location else os.path.dirname(check.path)
        try:
            made, had_files = _prepare(check)
        except FileExistsError:
            continue  # taken since the check: look again
        except OSError as exc:
            why = exc.strerror or type(exc).__name__
            if path is None:
                raise _unwritable(chosen.location, expand_location(chosen.location), chosen.source, why) from exc
            raise FolderPathRefused(place.unwritable(check.path, why)) from exc
        try:
            pid = _register(conn, check, had_files, str(kept_in), use=use, name=name, description=description,
                            icon=icon, color=color)
        except BaseException:
            _remove_made(made)
            raise
        project, folder = pdb.get_project(conn, pid), project_folder(conn, pid)
        if project is None or folder is None:  # deleted by another writer in the moment since
            raise ValueError(f"The project {name!r} was removed while it was being made")
        return project, folder
    raise ValueError("The project's folder could not be made: its place is taken again and again.")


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


def _own_folder(project: pdb.Project) -> Optional[ManagedFolder]:
    """The folder of a project Athena did not make a folder for, ``None`` when it has none."""
    path = project.primary_path or next((f.path for f in project.folders), None)
    return ManagedFolder(project.id, path, os.path.dirname(path), project.created_at, had_files=True) if path else None


def project_folder(conn: sqlite3.Connection, project_id: str) -> Optional[ManagedFolder]:
    """The folder of any project: the managed one, else the user's own (``had_files``). ``None`` without a folder."""
    if (managed := managed_folder(conn, project_id)) is not None:
        return managed
    row = conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    project = pdb.get_project(conn, project_id) if row is not None else None
    return None if project is None else _own_folder(project)


def project_folders(conn: sqlite3.Connection) -> list[ManagedFolder]:
    """The folder of every project that has one, oldest project first."""
    managed = {f.project_id: f for f in managed_folders(conn)}
    found = (managed.get(p.id) or _own_folder(p) for p in pdb.list_projects(conn, include_archived=True))
    return [f for f in found if f is not None]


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
    if folder.had_files:
        raise FolderDeleteRefused(path, "it had files before the project")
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
