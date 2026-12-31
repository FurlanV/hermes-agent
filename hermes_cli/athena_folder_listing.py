"""Athena projects (F39 slice 12): what is in a folder of a project on this computer, for the project's list of files.

:func:`list_place` reads names, sizes and dates, never what is in a file, so a file that OneDrive keeps online stays
there. It has the limits a listing on the HPC has (``apps/desktop/electron/athena/project-files.ts``), so a folder looks
the same wherever it is: four levels, 5,000 names, and those nearest the top first. A link is named and not followed.
Hidden entries and what a tool makes again by itself (:data:`REMADE`) are left out, but a file that looks like it holds
a secret is named, so the user sees that it is there.

:func:`looks_secret` is the rule for such a file, on every computer: it is named, and has no size and no **Open**. It
adds the names of keys to the env files :mod:`agent.file_safety` keeps from chats, as ``sensitiveFileBlockReason`` of
the Desktop does (``apps/desktop/electron/hardening.ts``).
"""

from __future__ import annotations

import os
import re
import stat
import time
from collections import deque
from dataclasses import dataclass
from itertools import islice
from typing import Any

MAX_NAMES = 5000
MAX_DEPTH = 4
MAX_SECONDS = 10.0
FILE, FOLDER, LINK, REPOSITORY = "file", "folder", "link", "repository"
REMADE = frozenset({"node_modules", "__pycache__", "venv"})
"""Folders that are left out: packages and compiled code, thousands of files no one put there."""

_SHOWN_ENV = frozenset({"dist", "example", "sample", "template"})
_SECRET_NAME = re.compile(r"\.envrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..+)?|\.(?:npmrc|netrc|pypirc|pgpass)|_netrc|"
                          r".+\.(?:env|pem|pfx|p12|kdbx|ppk)")
_SECRET_FOLDER = re.compile(r"(?:^|/)(?:\.ssh|\.gnupg)/|(?:^|/)\.aws/credentials$")


@dataclass
class Entry:
    """One name in a folder: its path from there with ``/``. ``more`` is of a folder that was not read whole."""

    path: str
    kind: str
    size: int | None = None
    modified: int | None = None
    more: bool = False
    exact: bool = True
    """Whether ``path`` is the name on the disk: one that is no text is written with its odd bytes spelled out."""

    def to_dict(self) -> dict[str, Any]:
        return {"path": self.path, "kind": self.kind, "size": self.size, "modified": self.modified, "more": self.more,
                "exact": self.exact}


def looks_secret(path: str) -> bool:
    """Whether a file with this path or name likely holds a password or a key."""
    from agent.file_safety import is_project_env_basename
    path = path.replace("\\", "/").casefold()
    name = path.rpartition("/")[2]
    if is_project_env_basename(name) or _SECRET_FOLDER.search(path):
        return True
    if name.startswith(".env."):
        return name.removeprefix(".env.") not in _SHOWN_ENV
    return bool(_SECRET_NAME.fullmatch(name)) and not name.endswith(".pub")


def _shown(name: str) -> tuple[str, bool]:
    try:
        name.encode()
    except UnicodeEncodeError:
        return name.encode("utf-8", "backslashreplace").decode(), False
    return name, True


def _left_out(entry: os.DirEntry[str], st: os.stat_result, folder: bool) -> bool:
    from hermes_cli.athena_folder_files import _hidden_stat
    from hermes_cli.athena_folder_place import SYSTEM_LITTER
    if folder:
        return entry.name.startswith(".") or entry.name in REMADE or _hidden_stat(st)
    hidden = entry.name.startswith(".") or entry.name in SYSTEM_LITTER or _hidden_stat(st)
    return hidden and not looks_secret(entry.name)


def _entry(entry: os.DirEntry[str], above: str, exact_above: bool) -> tuple[Entry | None, bool]:
    """The entry as listed, ``None`` for one that is left out, and whether it is ``.git``."""
    try:
        st = entry.stat(follow_symlinks=False)
    except OSError:
        return None, False
    link = entry.is_symlink() or entry.is_junction()
    folder = stat.S_ISDIR(st.st_mode) and not link
    if entry.name == ".git" or _left_out(entry, st, folder) or not (link or folder or stat.S_ISREG(st.st_mode)):
        return None, entry.name == ".git"
    name, exact = _shown(entry.name)
    kind = LINK if link else FOLDER if folder else FILE
    return Entry(f"{above}{name}", kind, st.st_size if kind == FILE else None, int(st.st_mtime), folder,
                 exact and exact_above), False


def list_place(path: str, *, names: int = MAX_NAMES, seconds: float = MAX_SECONDS) -> tuple[list[Entry], str]:
    """What is in the folder ``path``, nearest the top first, and why it is not all: ``names``, ``time`` or ``""``. A
    folder below the fourth level, or that may not be opened, is listed with ``more``. Raises ``OSError`` when ``path``
    itself cannot be read."""
    end = time.monotonic() + seconds
    found: list[Entry] = []
    waiting: deque[tuple[str, Entry | None, int]] = deque([(path, None, 1)])
    while waiting:
        directory, folder, depth = waiting.popleft()
        try:
            with os.scandir(directory) as entries:
                here = sorted(islice(entries, names + 1), key=lambda entry: entry.name)
        except OSError:
            if folder is None:
                raise
            continue
        for entry in here:
            if len(found) >= names or time.monotonic() > end:
                return found, "names" if len(found) >= names else "time"
            one, is_git = _entry(entry, f"{folder.path}/" if folder else "", folder.exact if folder else True)
            if is_git and folder is not None:
                folder.kind = REPOSITORY
            if one is None:
                continue
            found.append(one)
            if one.kind == FOLDER and depth < MAX_DEPTH:
                waiting.append((entry.path, one, depth + 1))
        if folder is not None:
            folder.more = len(here) > names
        if len(here) > names:
            return found, "names"
    return found, ""
