"""Athena folders (F18 slice 15): convert a folder's documents in the background.

Converting a long PDF takes seconds (pypdf reads a 77-page paper in about 2.5 s), so it never runs on a gateway
request: :func:`queue` puts the files on a list and returns at once, and one background thread of the gateway
process converts them in turn (``hermes_cli/athena_folder_texts.py``). A request that adds a hundred files answers
as fast as one that adds one; the Desktop, a separate process, is never held. When the last file of a folder on the
list is done, the folder's context file is written again, so new chats get the copies' paths.

- One thread at most, made when there is work and gone when the list is empty: nothing runs in a stock hermes or
  while no folder is converting.
- A file already on the list is not put on it twice.
- Each job runs in the profile it was queued from (its ``contextvars`` and its ``projects.db``), so a gateway that
  hosts several profiles converts each one's files into that profile's store.
- A job checks again, when it runs, that Athena's folders are on, that the folder is still managed at the same disk
  folder, and that the file is still listed; otherwise it does nothing.
"""

from __future__ import annotations

import contextvars
import logging
import os
import threading
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional

logger = logging.getLogger(__name__)

_THREAD_NAME = "athena-folder-text"


@dataclass(frozen=True)
class _Job:
    db_path: Path
    project_id: str
    folder_path: str
    path: str
    context: contextvars.Context


_cond = threading.Condition()
_jobs: deque[_Job] = deque()
_waiting: set[tuple[str, str]] = set()
"""``(folder key, path)`` of every file queued or being converted."""
_thread: Optional[threading.Thread] = None


def _folder_key(folder_path: str) -> str:
    return os.path.normcase(os.path.abspath(folder_path))


def queue(db_path: Path, project_id: str, folder_path: str, paths: Iterable[str]) -> list[str]:
    """Put the folder's files at ``paths`` (from ``files/``) on the list; returns the ones newly queued."""
    global _thread
    key = _folder_key(folder_path)
    context = contextvars.copy_context()
    added = []
    with _cond:
        for path in paths:
            if (key, path) in _waiting:
                continue
            _waiting.add((key, path))
            _jobs.append(_Job(Path(db_path), project_id, folder_path, path, context))
            added.append(path)
        if added and _thread is None:
            _thread = threading.Thread(target=_work, name=_THREAD_NAME, daemon=True)
            _thread.start()
    return added


def converting(folder_path: str) -> set[str]:
    """The paths of the folder's files that are queued or being converted."""
    key = _folder_key(folder_path)
    with _cond:
        return {path for folder, path in _waiting if folder == key}


def wait_idle(timeout: Optional[float] = None) -> bool:
    """Wait until nothing is queued or running (tests and shutdown); ``True`` when idle."""
    with _cond:
        return _cond.wait_for(lambda: _thread is None and not _jobs, timeout=timeout)


def _next() -> Optional[_Job]:
    global _thread
    with _cond:
        if not _jobs:
            _thread = None
            _cond.notify_all()
            return None
        return _jobs.popleft()


def _done(job: _Job) -> bool:
    """Take ``job`` off the list; ``True`` when no other file of its folder is waiting."""
    key = _folder_key(job.folder_path)
    with _cond:
        _waiting.discard((key, job.path))
        last = not any(folder == key for folder, _path in _waiting)
        _cond.notify_all()
        return last


def _work() -> None:
    while (job := _next()) is not None:
        try:
            job.context.run(_convert, job)
        except Exception:  # health: allow BLE001 -- one file's failure never stops the others
            logger.warning("Athena folder text not made for %s", job.path, exc_info=True)
        last = _done(job)
        if last:
            try:
                job.context.run(_rewrite, job)
            except Exception:  # health: allow BLE001 -- the hooks write the context file again before a chat
                logger.warning("Athena folder context not written after conversion", exc_info=True)


def _managed_at(conn, job: _Job):
    from hermes_cli import athena_folders as af
    folder = af.managed_folder(conn, job.project_id)
    if folder is None or _folder_key(folder.path) != _folder_key(job.folder_path):
        return None
    return folder


def _convert(job: _Job) -> None:
    from hermes_cli import athena_folder_texts as texts
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_sync import context_files_on
    if not context_files_on():
        return
    with pdb.connect_closing(job.db_path) as conn:
        folder = _managed_at(conn, job)
        if folder is not None:
            texts.convert_file(conn, folder.project_id, folder.path, job.path)


def _rewrite(job: _Job) -> None:
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folder_sync import rewrite_folder
    with pdb.connect_closing(job.db_path) as conn:
        if _managed_at(conn, job) is not None:
            rewrite_folder(conn, job.project_id)
