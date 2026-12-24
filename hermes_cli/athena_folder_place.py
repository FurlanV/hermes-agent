"""Athena projects: where a project's folder may be (F37 slice 32).

The new-project dialog has a field for the project's folder. :func:`check_path` says what making the project there
would do, or why it cannot be there; the dialog shows its line and :func:`hermes_cli.athena_folders.make_managed_folder`
runs it again and refuses the same paths, so a direct call gets no further than the dialog. Nothing here writes.

The states, each with its line:

- :data:`NEW`: nothing is there; Athena makes the folder. :data:`EMPTY`: an empty folder, which it uses.
- :data:`FILES`: a folder with files. It is used where it is and never written into, but for files the user adds.
- :data:`PROJECT`: it is a project's folder, is inside one, or has one inside it. A chat belongs to a project by its
  path, so two projects cannot overlap. A project on the home folder or on a whole disk does not count (one can be
  made with "Open folder as project"): with it, no other project could be made at all.
- :data:`TOO_HIGH`: the home folder, a disk's top folder, "Where project folders are kept", or a folder that holds one
  of these or Athena's own files. :data:`ATHENA`: inside Athena's own files.
- :data:`NOT_FULL`, :data:`NOT_A_FOLDER`, :data:`BAD_NAME`, :data:`UNWRITABLE`.

**Comparing paths.** Two paths are compared after ``~``, ``.``, ``..``, trailing separators and links are resolved, in
two ways: by the identity of the directories that exist (device and inode, so another spelling of the same directory is
the same one: letter case, a Windows short name, a mount), and by their text, for directories that are gone. The text is
compared without letter case on macOS and Windows and in one Unicode form.
"""

from __future__ import annotations

import ntpath
import os
import re
import sys
import unicodedata
from dataclasses import dataclass
from typing import Any, Iterator, Optional

NEW, EMPTY, FILES = "new", "empty", "files"
PROJECT, TOO_HIGH, ATHENA = "project", "too_high", "athena"
NOT_FULL, NOT_A_FOLDER, BAD_NAME, UNWRITABLE = "not_full", "not_a_folder", "bad_name", "unwritable"
USABLE = frozenset({NEW, EMPTY, FILES})

SYSTEM_LITTER = frozenset({".DS_Store", "Thumbs.db"})
"""What Finder and Explorer leave in a folder the user sees as empty. Not ``.localized`` or ``desktop.ini``: those mark
the system's own folders (Desktop, Downloads), which are never taken for an empty one."""

_WINDOWS_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_MAX_NAME_BYTES = 255


@dataclass(frozen=True)
class FolderCheck:
    """What a path is as a project's folder: :data:`NEW`, ... and the line that says so."""

    state: str
    path: str
    """Absolute, as the project would record it (a link to a folder is that folder)."""
    line: str
    project: str = ""
    """The project it belongs to (:data:`PROJECT`)."""

    @property
    def ok(self) -> bool:
        return self.state in USABLE


class FolderPathRefused(ValueError):
    """The project's folder cannot be there. The message is the line the dialog shows."""

    def __init__(self, check: FolderCheck):
        super().__init__(check.line)
        self.check = check

    def data(self) -> dict[str, Any]:
        return {"reason": f"path_{self.check.state}", "path": self.check.path, "project": self.check.project}


# ── reading a path ────────────────────────────────────────────────────────────


def full_path(typed: str) -> Optional[str]:
    """``typed`` as an absolute, normalized path; ``None`` when it is not a full path. A picked folder whose name ends
    in a space is kept as it is while it exists."""
    text = str(typed or "")
    if not os.path.lexists(text):
        text = text.strip()
    text = os.path.expanduser(text)
    return os.path.normpath(text) if is_full(text) else None


def is_full(path: str, windows: Optional[bool] = None) -> bool:
    """Whether ``path`` names one place. On Windows it needs a drive or a server share: ``\\x`` and ``C:x`` depend on
    the current drive, and a device path (``\\\\?\\``, ``\\\\.\\``) skips the system's own rules for names."""
    if not (sys.platform == "win32" if windows is None else windows):
        return os.path.isabs(path)
    path = path.replace("/", "\\")
    drive, rest = ntpath.splitdrive(path)
    return bool(drive) and rest.startswith("\\") and not path.startswith(("\\\\?\\", "\\\\.\\"))


def shown(path: str) -> str:
    """``path`` for the user: with ``~`` for the home folder, and as Windows writes it there."""
    home = os.path.normpath(os.path.expanduser("~"))
    if sys.platform == "win32" or not path.startswith(home.rstrip(os.sep) + os.sep):
        return path
    return "~" + path[len(home.rstrip(os.sep)):]


def name_problem(name: str, windows: Optional[bool] = None) -> str:
    """Why a directory cannot be called ``name`` on this system, ``""`` when it can."""
    from hermes_cli.athena_folder_names import is_reserved
    if sys.platform == "win32" if windows is None else windows:
        if _WINDOWS_CHARS.search(name) or name.endswith((" ", ".")) or is_reserved(name):
            return "Windows does not allow it"
    elif _CONTROL.search(name):
        return "it has a character that cannot be seen"
    if len(name.encode("utf-8", "surrogatepass")) > _MAX_NAME_BYTES:
        return "it is too long"
    return ""


# ── comparing two paths ───────────────────────────────────────────────────────


def _text_key(path: str) -> str:
    key = os.path.normcase(unicodedata.normalize("NFC", os.path.realpath(path)))
    return key.casefold() if sys.platform in ("darwin", "win32") else key


def _upwards(path: str) -> Iterator[str]:
    """``path`` and every directory above it."""
    while True:
        yield path
        above = os.path.dirname(path)
        if above == path:
            return
        path = above


def _identity(path: str) -> Optional[tuple[int, int]]:
    try:
        st = os.stat(path)
    except (OSError, ValueError):
        return None
    return (st.st_dev, st.st_ino) if st.st_ino else None


class _Place:
    """One path, resolved once, to compare with many."""

    def __init__(self, path: str):
        self.key = _text_key(path)
        above = [_identity(p) for p in _upwards(os.path.realpath(path))]
        self.identity = above[0]
        self.above = {i for i in above if i is not None}

    def within(self, other: _Place) -> bool:
        """Whether this path is ``other`` or inside it."""
        return (self.key == other.key or self.key.startswith(other.key.rstrip(os.sep) + os.sep)
                or (other.identity is not None and other.identity in self.above))


def same_or_inside(path: str, root: str) -> bool:
    return _Place(path).within(_Place(root))


def same_place(a: str, b: str) -> bool:
    one, two = _Place(a), _Place(b)
    return one.within(two) and two.within(one)


# ── what may not be a project's folder ────────────────────────────────────────


def _whole_disk_or_home(path: str, place: _Place) -> bool:
    """A disk's top folder, the home folder, or a folder the home is in."""
    return (os.path.dirname(path) == path or os.path.ismount(os.path.realpath(path))
            or _Place(os.path.expanduser("~")).within(place))


def _athena_places() -> list[_Place]:
    """Where Athena keeps its own files: every Profile, the managed settings, the install and its code."""
    from hermes_cli.managed_scope import get_managed_dir
    from hermes_constants import get_default_hermes_root, get_hermes_home
    found = [get_hermes_home(), get_default_hermes_root(), get_managed_dir(),
             os.environ.get("ATHENA_INSTALL_ROOT", "").strip(), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
    return [_Place(str(p)) for p in found if p]


def owner(conn, path: str, *, exclude: str = "") -> Optional[tuple[str, str]]:
    """``(name, folder)`` of the project ``path`` overlaps with: its folder, one inside it, or one around it.
    Archived projects count, and so does a folder that is gone: it may come back. ``exclude``: a project's id."""
    from hermes_cli import projects_db as pdb
    here = _Place(path)
    for project in pdb.list_projects(conn, include_archived=True):
        if project.id == exclude:
            continue
        for folder in dict.fromkeys(p for p in (project.primary_path, *(f.path for f in project.folders)) if p):
            there = _Place(folder)
            if (here.within(there) or there.within(here)) and not _whole_disk_or_home(folder, there):
                return project.name, folder
    return None


def contents(path: str) -> list[str]:
    """What is in the directory ``path``, without :data:`SYSTEM_LITTER`. Raises ``OSError``."""
    return [name for name in os.listdir(path) if name not in SYSTEM_LITTER]


def unwritable(path: str, why: str) -> FolderCheck:
    return FolderCheck(UNWRITABLE, path, f"Athena cannot write in this folder ({why}). Choose another one.")


def _on_disk(path: str) -> FolderCheck:
    """The part of the check that looks at what is at ``path`` now."""
    from hermes_cli import projects_db as pdb
    there = next(p for p in _upwards(path) if os.path.lexists(p) or os.path.dirname(p) == p)
    if not os.path.isdir(there):
        line = ("This is a file, not a folder." if there == path else
                f"{os.path.basename(there)} is a file, so no folder can be made in it.")
        if os.path.islink(there) and not os.path.exists(there):
            line = f"{os.path.basename(there)} is a link to something that is gone."
        return FolderCheck(NOT_A_FOLDER, path, line)
    if there == path and (os.path.islink(path) or os.path.isjunction(path)):
        path = there = os.path.realpath(path)
    for name in os.path.relpath(path, there).split(os.sep) if there != path else ():
        if problem := name_problem(name):
            return FolderCheck(BAD_NAME, path, f'A folder cannot be called "{name}": {problem}.')
    if pdb._normalize_path(path) != path:  # the project store would record another path than this one
        return FolderCheck(BAD_NAME, path, "A project's folder cannot have a name that ends in a space or a slash.")
    if not os.access(there, os.W_OK | os.X_OK):
        return unwritable(path, "Permission denied")
    if there != path:
        return FolderCheck(NEW, path, "Athena will make this folder for the project's files.")
    try:
        empty = not contents(path)
    except OSError as exc:
        return unwritable(path, exc.strerror or type(exc).__name__)
    if empty:
        return FolderCheck(EMPTY, path, "Athena will use this empty folder.")
    return FolderCheck(FILES, path, "This folder already has files. Athena will use it where it is, and will not move "
                                    "or delete them.")


def refusal(conn, path: str, location: str, *, exclude: str = "") -> Optional[FolderCheck]:
    """Why no project's folder may be at ``path``, whatever is there: ``None`` when one may. ``location`` is where
    project folders are kept."""
    place = _Place(path)
    athena = _athena_places()
    if any(place.within(own) for own in athena):
        return FolderCheck(ATHENA, path, "Athena keeps its own files here. Choose another folder.")
    if _whole_disk_or_home(path, place) or any(
            below.within(place) for below in (*athena, *([_Place(location)] if location else []))):
        return FolderCheck(TOO_HIGH, path, "Choose a folder inside this one.")
    if found := owner(conn, path, exclude=exclude):
        return FolderCheck(PROJECT, path, f"This folder belongs to {found[0]}.", found[0])
    return None


def check_path(conn, typed: str, location: str) -> FolderCheck:
    """What ``typed`` (typed or picked; ``~`` is the home folder) is as a new project's folder."""
    path = full_path(typed)
    if path is None:
        start = "Start with a drive, such as C:\\." if sys.platform == "win32" else "Start with ~ or /."
        return FolderCheck(NOT_FULL, str(typed), f"This is not a full path. {start}")
    if "\x00" in path:
        return FolderCheck(BAD_NAME, path, "This path has a character that cannot be seen.")
    return refusal(conn, path, location) or _on_disk(path)
