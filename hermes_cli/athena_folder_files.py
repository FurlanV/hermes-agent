"""Athena folders (F18): the files of a managed folder, under its ``files/`` directory.

A managed folder (``hermes_cli/athena_folders.py``) keeps its files in ``<disk folder>/files/``. This module
lists them, copies files and directories in, and removes one. The gateway's ``folders.files.*`` RPCs
(``tui_gateway/methods_folders.py``) call it, and so do later F18 slices: the folder's context file is built
from :func:`list_files`, and files the user arranged by hand are found by it.

Rules, for every caller:

- **The disk folder is never made again here.** When it is gone (moved or deleted outside Athena),
  :func:`files_root` raises :class:`FolderMissing` and nothing is created at the old path. When only
  ``files/`` is gone, it is made again: it is Athena's.
- **Listing** (:func:`list_files`) walks ``files/`` with its sub-folders. Each file has its path from
  ``files/`` with ``/`` separators. Hidden entries (a name starting with ``.``, or the Windows hidden
  attribute) are skipped, a link to a directory is not descended into, and a link to a file is listed
  only when its target is inside ``files/``.
- **Adding** (:func:`add_files`) copies each source (an absolute path on this machine) into ``files/``.
  The copy goes to a hidden temporary name in ``files/`` first and is then given its final name, so a
  copy that fails (missing source, full disk) leaves nothing behind and is reported by its name. The
  final name is the source's own name; when that is taken, "name 2.ext", "name 3.ext"... A name is never
  reused, so nothing is replaced or merged silently. A directory is copied with its sub-folders; hidden
  entries and links inside it are not copied. The destination is always a direct child of ``files/``,
  whatever the source is called.
- **Removing** (:func:`remove_file`) deletes one listed file. A path that leaves ``files/``, a hidden
  path, a directory, or a link that leads outside is refused.
- **A folder that had files before the project** (``had_files``, F37 slice 32) has no ``files/`` and gets none: its
  root is the folder itself. It may be large, so :func:`list_own_files` lists the first :data:`MAX_LISTED` files, those
  nearest the top first. Adding copies into it by the same rules, never onto a file that is there. Nothing is removed
  from it: :func:`remove_file` has no such mode.
"""

from __future__ import annotations

import contextlib
import errno
import os
import secrets
import shutil
import stat
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Iterable

from hermes_cli.athena_folders import FILES_DIR

MAX_NAME_TRIES = 1000
"""How many numbered names an added file or directory tries before it fails."""
MAX_LISTED = 1000
"""How many files of a folder that had files before the project are listed."""
MAX_SCANNED_DIRS = 5000
"""How many of its directories are looked into, at most."""
_TEMP_PREFIX = ".athena-upload-"


class FolderMissing(ValueError):
    """The managed folder's disk folder is gone. Nothing is created in its place."""

    reason = "folder_missing"

    def __init__(self, path: str):
        super().__init__(f"The project's folder is missing: {path}")
        self.path = path

    def data(self) -> dict[str, Any]:
        return {"reason": self.reason, "path": self.path}


class FolderFileError(ValueError):
    """A file request that is refused: a path outside ``files/``, a hidden or unknown file, an unusable
    ``files/``."""

    def __init__(self, message: str, *, reason: str, path: str = ""):
        super().__init__(message)
        self.reason = reason
        self.path = path

    def data(self) -> dict[str, Any]:
        return {"reason": self.reason, "path": self.path}


@dataclass(frozen=True)
class FolderFile:
    """One file under ``files/``: its path from there (``/`` separators), size in bytes, modified time."""

    path: str
    size: int
    modified: float

    @property
    def name(self) -> str:
        return self.path.rsplit("/", 1)[-1]

    def to_dict(self) -> dict[str, Any]:
        return {"path": self.path, "name": self.name, "size": self.size, "modified": self.modified}


@dataclass(frozen=True)
class FailedCopy:
    """A source that was not added, by its name, and why."""

    name: str
    source: str
    reason: str

    def to_dict(self) -> dict[str, Any]:
        return {"name": self.name, "source": self.source, "reason": self.reason}


@dataclass
class AddResult:
    """What :func:`add_files` did: the files now in ``files/`` because of it, and the sources it did not add."""

    added: list[FolderFile] = field(default_factory=list)
    failed: list[FailedCopy] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {"added": [f.to_dict() for f in self.added], "failed": [f.to_dict() for f in self.failed]}


class _CopyFailed(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


# ── where files live ──────────────────────────────────────────────────────────


def disk_folder_present(folder_path: str) -> bool:
    """Whether the managed folder's disk folder is there (a directory at its recorded path)."""
    return os.path.isdir(folder_path)


def files_root(folder_path: str, had_files: bool = False) -> str:
    """``<disk folder>/files``, made again when only it is missing; with ``had_files`` the disk folder itself, and
    nothing is made. Raises :class:`FolderMissing` when the disk folder itself is gone (it is never made again here)
    and :class:`FolderFileError` when the disk folder or ``files/`` is a link or ``files/`` is not a directory, so
    nothing is written somewhere else."""
    if not disk_folder_present(folder_path):
        raise FolderMissing(folder_path)
    if had_files:
        return folder_path
    if os.path.islink(folder_path):
        raise FolderFileError(f"The project's folder is a link: {folder_path}", reason="folder_unusable",
                              path=folder_path)
    root = os.path.join(folder_path, FILES_DIR)
    if os.path.islink(root) or (os.path.lexists(root) and not os.path.isdir(root)):
        raise FolderFileError(f"{root} is not a directory", reason="files_unusable", path=root)
    with contextlib.suppress(FileExistsError):
        os.mkdir(root)
    return root


def _key(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def _inside(path: str, root_key: str) -> bool:
    key = _key(path)
    return key == root_key or key.startswith(root_key.rstrip(os.sep) + os.sep)


def _hidden_name(name: str) -> bool:
    return name.startswith(".")


def _hidden_stat(st: os.stat_result) -> bool:
    attrs = getattr(st, "st_file_attributes", 0)
    return bool(attrs & getattr(stat, "FILE_ATTRIBUTE_HIDDEN", 0))


# ── listing ───────────────────────────────────────────────────────────────────


def _listed(full: str, root: str, root_key: str) -> FolderFile | None:
    """``full`` as a listed file, or ``None``: hidden, not a regular file, or a link leading outside."""
    if os.path.islink(full) and not _inside(full, root_key):
        return None
    try:
        st = os.stat(full)
    except OSError:
        return None
    if not stat.S_ISREG(st.st_mode) or _hidden_stat(st):
        return None
    rel = os.path.relpath(full, root).replace(os.sep, "/")
    return FolderFile(rel, st.st_size, st.st_mtime)


def _walk(root: str) -> Iterable[FolderFile]:
    root_key = _key(root)
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            d for d in dirnames if not _hidden_name(d) and not os.path.islink(os.path.join(dirpath, d)))
        for name in filenames:
            if not _hidden_name(name) and (entry := _listed(os.path.join(dirpath, name), root, root_key)):
                yield entry


def list_files(folder_path: str) -> list[FolderFile]:
    """Every file under the folder's ``files/``, sub-folders included, sorted by path. Raises
    :class:`FolderMissing` when the disk folder is gone."""
    return _by_path(_walk(files_root(folder_path)))


def list_own_files(folder_path: str) -> tuple[list[FolderFile], bool]:
    """The files of a folder that had files before the project, sorted by path as :func:`list_files`, and whether there
    are more than the ones listed. Directories are read level by level, so the files nearest the top come first; hidden
    entries and links are treated as there, and a directory that cannot be read is left out."""
    root = files_root(folder_path, had_files=True)
    root_key = _key(root)
    found: list[FolderFile] = []
    waiting, scanned = deque([root]), 0
    while waiting:
        if scanned == MAX_SCANNED_DIRS:
            return _by_path(found), True
        directory, scanned = waiting.popleft(), scanned + 1
        try:
            names = sorted(n for n in os.listdir(directory) if not _hidden_name(n))
        except OSError:
            continue
        for full in (os.path.join(directory, name) for name in names):
            if os.path.isdir(full):
                if not os.path.islink(full) and not os.path.isjunction(full):
                    waiting.append(full)
            elif entry := _listed(full, root, root_key):
                if len(found) == MAX_LISTED:
                    return _by_path(found), True
                found.append(entry)
    return _by_path(found), False


def _by_path(files: Iterable[FolderFile]) -> list[FolderFile]:
    return sorted(files, key=lambda f: (f.path.casefold(), f.path))


# ── adding ────────────────────────────────────────────────────────────────────


def _numbered_file(name: str, n: int) -> str:
    if n == 1:
        return name
    stem, ext = os.path.splitext(name)
    return f"{stem} {n}{ext}" if stem else f"{name} {n}"


def _temp_path(root: str) -> str:
    return os.path.join(root, f"{_TEMP_PREFIX}{secrets.token_hex(8)}")


def _discard(path: str) -> None:
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path, ignore_errors=True)
    else:
        with contextlib.suppress(OSError):
            os.unlink(path)


def _copy_new(src: str, dest: str) -> None:
    """Copy ``src`` to ``dest``, which must not exist: ``FileExistsError`` when it does, whenever it appeared."""
    with open(src, "rb") as data, open(dest, "xb") as out:
        try:
            shutil.copyfileobj(data, out)
        except BaseException:
            out.close()
            _discard(dest)
            raise


def _give_name(temp: str, root: str, name: str, *, directory: bool) -> str:
    """Move the finished copy at ``temp`` to the first free name in ``root``; never onto an existing entry."""
    for n in range(1, MAX_NAME_TRIES + 1):
        dest = os.path.join(root, _numbered_file(name, n))
        if os.path.dirname(dest) != root:  # a name can only ever be a direct child of files/
            raise _CopyFailed("the name is not a plain file name")
        if os.path.lexists(dest):
            continue
        if not directory:
            try:
                os.link(temp, dest)  # fails, rather than replaces, when dest appeared meanwhile
            except FileExistsError:
                continue
            except OSError:  # no hard links on this volume
                if os.name != "nt":  # a rename here replaces a file that appeared since the check
                    try:
                        _copy_new(temp, dest)
                    except FileExistsError:
                        continue
                    os.unlink(temp)
                    return dest
            else:
                os.unlink(temp)
                return dest
        try:
            os.rename(temp, dest)
        except FileExistsError:
            continue
        except OSError as exc:
            if exc.errno in (errno.EEXIST, errno.ENOTEMPTY):
                continue
            raise
        return dest
    raise _CopyFailed(f"no free name for {name!r}")


def _copy_tree(src: str, dest: str) -> None:
    """Copy directory ``src`` to the new directory ``dest``: sub-folders and files, no hidden entries and no
    links (a link in a dropped directory could lead anywhere)."""
    os.mkdir(dest)
    for dirpath, dirnames, filenames in os.walk(src, followlinks=False):
        target = os.path.join(dest, os.path.relpath(dirpath, src))
        keep = []
        for d in sorted(dirnames):
            if not _hidden_name(d) and not os.path.islink(os.path.join(dirpath, d)):
                os.mkdir(os.path.join(target, d))
                keep.append(d)
        dirnames[:] = keep
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            if _hidden_name(name) or os.path.islink(full) or not os.path.isfile(full):
                continue
            shutil.copyfile(full, os.path.join(target, name))


def _check_source(src: str, name: str, root: str) -> bool:
    """Whether ``src`` is a directory; raises :class:`_CopyFailed` when it cannot be added."""
    if not os.path.isabs(src):
        raise _CopyFailed("not a full path")
    if name in ("", ".", "..") or os.sep in name or (os.altsep and os.altsep in name):
        raise _CopyFailed("not a file name")
    if _hidden_name(name):
        raise _CopyFailed("hidden files are not added")
    if not os.path.exists(src):
        raise _CopyFailed("not found")
    if os.path.isdir(src):
        if _inside(root, _key(src)):
            raise _CopyFailed("a folder cannot be added into itself")
        return True
    if not os.path.isfile(src):
        raise _CopyFailed("not a file")
    return False


def _add_one(root: str, src: str, name: str, had_files: bool = False) -> list[FolderFile]:
    directory = _check_source(src, name, root)
    if had_files and _inside(src, _key(root)):
        raise _CopyFailed("it is already in the project's folder")
    temp = _temp_path(root)
    try:
        if directory:
            _copy_tree(src, temp)
        else:
            shutil.copyfile(src, temp)
        dest = _give_name(temp, root, name, directory=directory)
    except OSError as exc:
        _discard(temp)
        raise _CopyFailed(exc.strerror or type(exc).__name__) from exc
    except BaseException:
        _discard(temp)
        raise
    root_key = _key(root)
    if not directory:
        entry = _listed(dest, root, root_key)
        return [entry] if entry else []
    return sorted(_walk_under(dest, root, root_key), key=lambda f: f.path)


def _walk_under(top: str, root: str, root_key: str) -> Iterable[FolderFile]:
    for dirpath, dirnames, filenames in os.walk(top, followlinks=False):
        dirnames[:] = [d for d in dirnames if not _hidden_name(d)]
        for name in filenames:
            if entry := _listed(os.path.join(dirpath, name), root, root_key):
                yield entry


def add_files(folder_path: str, sources: Iterable[str], had_files: bool = False) -> AddResult:
    """Copy each source (an absolute path on this machine: a file, or a directory with its sub-folders)
    into the folder's ``files/`` (with ``had_files``, into the folder itself). A source that cannot be copied is
    reported in ``failed`` by its name and leaves nothing behind; the others are still added. Raises
    :class:`FolderMissing` when the disk folder is gone."""
    root = files_root(folder_path, had_files)
    result = AddResult()
    for raw in sources:
        src = str(raw or "")
        name = os.path.basename(os.path.normpath(src)) if src else ""
        try:
            result.added.extend(_add_one(root, src, name, had_files))
        except _CopyFailed as exc:
            result.failed.append(FailedCopy(name or src, src, exc.reason))
    return result


# ── removing ──────────────────────────────────────────────────────────────────


def _relative_parts(path: str) -> list[str]:
    text = str(path or "").replace("\\", "/")
    parts = text.split("/")
    if (not text or text.startswith("/") or os.path.splitdrive(text)[0]
            or any(p in ("", ".", "..") or _hidden_name(p) for p in parts)):
        raise FolderFileError(f"Not a file of this project: {path}", reason="bad_path", path=str(path))
    return parts


def find_file(folder_path: str, path: str, had_files: bool = False) -> FolderFile | None:
    """The listed file at ``path`` (its path from :func:`files_root`), or ``None``: a path that leaves it, a hidden
    one, a directory, a link leading outside, or nothing there. Raises :class:`FolderMissing` when the disk folder is
    gone. The same check :func:`remove_file` makes, for code that reads a file (F18 slice 15)."""
    root = files_root(folder_path, had_files)
    try:
        full = os.path.join(root, *_relative_parts(path))
    except FolderFileError:
        return None
    root_key = _key(root)
    if not _inside(os.path.dirname(full), root_key):
        return None
    return _listed(full, root, root_key)


def file_location(folder_path: str, path: str) -> str:
    """The full path on disk of the listed file at ``path``; call :func:`find_file` first."""
    return os.path.join(files_root(folder_path), *_relative_parts(path))


def remove_file(folder_path: str, path: str) -> None:
    """Delete the listed file at ``path`` (its path from ``files/``). Only that file: its sub-folder stays.
    Raises :class:`FolderFileError` for a path that leaves ``files/``, is hidden, is not a file, or is a
    link leading outside, and :class:`FolderMissing` when the disk folder is gone."""
    root = files_root(folder_path)
    full = os.path.join(root, *_relative_parts(path))
    root_key = _key(root)
    if not _inside(os.path.dirname(full), root_key) or _listed(full, root, root_key) is None:
        raise FolderFileError(f"No such file in this project: {path}", reason="not_found", path=str(path))
    os.unlink(full)
