"""Athena projects (F39 slice 05): what ``ssh`` makes of a name, for the check of a command in a chat of a project.

A user can call the HPC cluster anything in ``~/.ssh/config``, and the text of ``ssh hpf`` then says nothing of its
host. Athena's plugin ``athena_guard`` reads the names out of a command (its ``ssh_names.py``), asks :func:`settings_of`
about them, and compares the answer with the cluster's hosts. The plugin itself starts no program.

``ssh -G <name>`` prints the settings that ``ssh`` would use. It opens no connection, and the look-up of names that
``CanonicalizeHostname`` can ask for is turned off. The user's own settings are read as every ``ssh`` reads them, a
command of theirs under ``Match exec`` included; no other file of settings is ever given to it.

An answer is kept for :data:`KEPT` seconds, and so is that there was none. Nothing is logged: a name can be a person's.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import threading
import time

KEPT = 300.0
TIMEOUT = 1.5
_MOST_KEPT = 256
_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.\-]{0,252}")
"""Never one that ``ssh`` could take for an option."""

_known: dict[str, tuple[float, str]] = {}
_lock = threading.Lock()


def settings_of(name: str) -> str:
    """The lines ``ssh`` prints of ``name`` (``hostname …``, ``proxyjump …``); ``""`` when it does not say in time."""
    now = time.monotonic()
    with _lock:
        until, said = _known.get(name, (0.0, ""))
    if until > now:
        return said
    said = _asked(name)
    with _lock:
        if len(_known) >= _MOST_KEPT:
            _known.clear()
        _known[name] = (now + KEPT, said)
    return said


def _asked(name: str) -> str:
    program = shutil.which("ssh")
    if program is None or not _NAME.fullmatch(name):
        return ""
    try:
        return subprocess.run(
            [program, "-G", "-o", "CanonicalizeHostname=no", name], stdin=subprocess.DEVNULL, capture_output=True,
            text=True, encoding="utf-8", errors="replace", timeout=TIMEOUT, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
