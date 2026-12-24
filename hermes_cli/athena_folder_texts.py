"""Athena folders (F18 slice 15): the markdown copy of each document in a managed folder.

A document under ``files/`` gets its markdown at ``.athena/text/<its path from files/>.md`` in the folder's disk
folder (decision 10 of the plan), so two files with one name in different sub-folders each have their own copy. The
conversion is :mod:`hermes_cli.athena_folder_convert`; it runs in the background
(:mod:`hermes_cli.athena_folder_text_jobs`), never on a request.

What is known about each copy is kept in ``projects.db`` (table :data:`TABLE`, removed with the project): the file's
size and time when it was converted, and whether a copy was made (``ready``) or not (``failed``, with the reason the
folder page shows). The folder's context file lists a copy only while the file still has that size and time and the
copy is on disk, so a stale copy is never offered as the file's text.

Disk rules, for every write and delete here:

- only inside the folder's own disk folder: ``.athena``, ``.athena/text`` and each sub-folder under it must be real
  directories (a link anywhere on the way means nothing is written or deleted), and nothing is made when the disk
  folder itself is gone or is a link;
- a copy is written to a hidden temporary file in its directory and then renamed over the old one, so a chat reads
  the old copy or the new one, never half of one; a link at the copy's name is replaced, never followed;
- a source file is read only when :func:`hermes_cli.athena_folder_files.find_file` lists it (not hidden, a regular
  file, any link leading to a file inside ``files/``).
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import secrets
import time
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from hermes_cli import athena_folder_files as aff
from hermes_cli.athena_folder_convert import convert, needs_text
from hermes_cli.sqlite_util import write_txn

logger = logging.getLogger(__name__)

TABLE = "athena_folder_texts"
TEXT_DIR = (".athena", "text")
"""Where the copies live, from the folder's disk folder."""
_TEMP_PREFIX = ".athena-text-"

_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path           TEXT NOT NULL,
    status         TEXT NOT NULL,
    reason         TEXT NOT NULL DEFAULT '',
    size           INTEGER NOT NULL,
    modified       REAL NOT NULL,
    no_text_pages  TEXT NOT NULL DEFAULT '[]',
    converted_at   INTEGER NOT NULL,
    PRIMARY KEY (project_id, path)
)
"""

READY, FAILED = "ready", "failed"


@dataclass(frozen=True)
class TextRecord:
    """What is known about one file's copy: ``path`` from ``files/``, the file's ``size`` and ``modified`` time
    when it was converted, ``status`` (:data:`READY` or :data:`FAILED`) and why it failed."""

    path: str
    status: str
    size: int
    modified: float
    reason: str = ""
    no_text_pages: tuple[int, ...] = field(default=())

    def matches(self, file) -> bool:
        """Whether this record is about ``file`` (a :class:`~hermes_cli.athena_folder_files.FolderFile`) as it is."""
        return self.size == int(file.size) and self.modified == float(file.modified)


def ensure_schema(conn) -> None:
    conn.execute(_SCHEMA)


def _pages(raw: Any) -> tuple[int, ...]:
    try:
        values = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return ()
    if not isinstance(values, list):
        return ()
    return tuple(v for v in values if isinstance(v, int) and not isinstance(v, bool) and v > 0)


def records(conn, project_id: str) -> dict[str, TextRecord]:
    """Every record of the folder, by path."""
    ensure_schema(conn)
    rows = conn.execute(f"SELECT path, status, size, modified, reason, no_text_pages FROM {TABLE} "
                        "WHERE project_id = ?", (project_id,)).fetchall()
    return {str(r[0]): TextRecord(str(r[0]), str(r[1]), int(r[2]), float(r[3]), str(r[4] or ""), _pages(r[5]))
            for r in rows}


def save(conn, project_id: str, record: TextRecord) -> None:
    ensure_schema(conn)
    with write_txn(conn):
        conn.execute(
            f"INSERT INTO {TABLE} (project_id, path, status, reason, size, modified, no_text_pages, converted_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, path) DO UPDATE SET status = excluded.status, "
            "reason = excluded.reason, size = excluded.size, modified = excluded.modified, "
            "no_text_pages = excluded.no_text_pages, converted_at = excluded.converted_at",
            (project_id, record.path, record.status, record.reason, int(record.size), float(record.modified),
             json.dumps(list(record.no_text_pages)), int(time.time())))


def forget(conn, project_id: str, path: str) -> None:
    ensure_schema(conn)
    with write_txn(conn):
        conn.execute(f"DELETE FROM {TABLE} WHERE project_id = ? AND path = ?", (project_id, path))


# ── where a copy is ─────────────────────────────────────────────────────────────


def markdown_path(path: str) -> str:
    """The copy's path from the disk folder, ``/``-separated: ``.athena/text/2026/a.pdf.md`` for ``2026/a.pdf``."""
    return "/".join((*TEXT_DIR, *str(path).split("/"))) + ".md"


def _real_dir(path: str) -> bool:
    return os.path.isdir(path) and not os.path.islink(path)


def _copy_dir(folder_path: str, path: str, *, create: bool) -> Optional[str]:
    """The directory that holds ``path``'s copy, checked (and made, with ``create``) one part at a time: ``None``
    when the disk folder is gone or a link, or any part on the way is a link or not a directory."""
    if not _real_dir(folder_path):
        return None
    current = folder_path
    for part in (*TEXT_DIR, *str(path).split("/")[:-1]):
        if part in ("", ".", "..") or (part.startswith(".") and part != TEXT_DIR[0]):
            return None
        current = os.path.join(current, part)
        if os.path.islink(current):
            return None
        if not os.path.lexists(current):
            if not create:
                return None
            try:
                os.mkdir(current)
            except FileExistsError:
                pass
            except OSError as exc:
                logger.warning("Athena folder text directory not made at %s: %s", current, exc)
                return None
        if not _real_dir(current):
            return None
    return current


def copy_file(folder_path: str, path: str) -> Optional[str]:
    """The full path of ``path``'s copy when it is there (a regular file, not a link, in checked directories)."""
    directory = _copy_dir(folder_path, path, create=False)
    if directory is None:
        return None
    target = os.path.join(directory, str(path).split("/")[-1] + ".md")
    return target if os.path.isfile(target) and not os.path.islink(target) else None


def write_copy(folder_path: str, path: str, text: str) -> bool:
    """Put ``text`` at ``path``'s copy; ``True`` when written."""
    directory = _copy_dir(folder_path, path, create=True)
    if directory is None:
        return False
    target = os.path.join(directory, str(path).split("/")[-1] + ".md")
    if os.path.isdir(target) and not os.path.islink(target):
        return False
    temp = os.path.join(directory, f"{_TEMP_PREFIX}{secrets.token_hex(6)}")
    try:
        with open(temp, "xb") as handle:
            handle.write(text.encode("utf-8"))
        os.replace(temp, target)
    except OSError as exc:
        logger.warning("Athena folder text not written to %s: %s", target, exc)
        with contextlib.suppress(OSError):
            os.unlink(temp)
        return False
    return True


def _prune(folder_path: str, directory: str) -> None:
    """Remove the copy's directory and its parents up to ``.athena/text`` while they are empty."""
    top = os.path.join(folder_path, *TEXT_DIR)
    while os.path.normcase(directory) != os.path.normcase(top) and directory.startswith(top):
        try:
            os.rmdir(directory)
        except OSError:
            return
        directory = os.path.dirname(directory)


def delete_copy(folder_path: str, path: str) -> bool:
    """Delete ``path``'s copy (a link at its name is removed, never followed); ``True`` when one was there."""
    directory = _copy_dir(folder_path, path, create=False)
    if directory is None:
        return False
    target = os.path.join(directory, str(path).split("/")[-1] + ".md")
    if not os.path.lexists(target) or (os.path.isdir(target) and not os.path.islink(target)):
        return False
    try:
        os.unlink(target)
    except OSError as exc:
        logger.warning("Athena folder text not removed at %s: %s", target, exc)
        return False
    _prune(folder_path, directory)
    return True


def move_copy(folder_path: str, old: str, new: str) -> bool:
    """Move the copy of the file that was at ``old`` to the place of ``new`` (the file was moved or renamed by hand,
    slice 31); ``True`` when moved. Both places are checked as for a write: nothing moves through a link."""
    source = copy_file(folder_path, old)
    directory = _copy_dir(folder_path, new, create=True) if source else None
    if source is None or directory is None:
        return False
    target = os.path.join(directory, str(new).split("/")[-1] + ".md")
    if os.path.lexists(target) and not (os.path.isfile(target) or os.path.islink(target)):
        return False
    try:
        os.replace(source, target)
    except OSError as exc:
        logger.warning("Athena folder text not moved to %s: %s", target, exc)
        return False
    _prune(folder_path, os.path.dirname(source))
    return True


# ── converting one file ─────────────────────────────────────────────────────────


def _read(folder_path: str, file) -> Optional[bytes]:
    try:
        with open(aff.file_location(folder_path, file.path), "rb") as handle:
            return handle.read()
    except (OSError, ValueError) as exc:
        logger.info("Athena folder file not read for its text: %s (%s)", file.path, exc)
        return None


def convert_file(conn, project_id: str, folder_path: str, path: str) -> Optional[TextRecord]:
    """Convert the folder's file at ``path`` (from ``files/``) and record it; ``None`` when there is nothing to do
    (the file is gone, not listed, or not a document)."""
    try:
        file = aff.find_file(folder_path, path)
    except ValueError:  # FolderMissing / FolderFileError: the disk folder is gone or unusable
        return None
    if file is None or not needs_text(file.path):
        return None
    data = _read(folder_path, file)
    if data is None:
        return None
    result = convert(data, file.name)
    record = TextRecord(file.path, FAILED, int(file.size), float(file.modified), reason=result.reason)
    if result.text is not None:
        if write_copy(folder_path, file.path, result.text):
            record = TextRecord(file.path, READY, int(file.size), float(file.modified),
                                no_text_pages=result.no_text_pages)
        else:
            record = TextRecord(file.path, FAILED, int(file.size), float(file.modified),
                                reason="the text copy could not be written")
    if record.status == FAILED:
        delete_copy(folder_path, file.path)
    save(conn, project_id, record)
    return record


def remove_text(conn, project_id: str, folder_path: str, path: str) -> None:
    """Delete the copy of the file at ``path`` and its record (the file was removed)."""
    path = str(path).replace("\\", "/")
    delete_copy(folder_path, path)
    forget(conn, project_id, path)


# ── what the context file and the folder page show ──────────────────────────────


def _ready_copy(folder_path: str, record: Optional[TextRecord], file) -> bool:
    return (record is not None and record.status == READY and record.matches(file)
            and copy_file(folder_path, file.path) is not None)


def context_entries(conn, folder, files: Iterable) -> list:
    """:class:`~hermes_cli.athena_folder_context.ContextEntry` for each file, with its copy's path when the copy is
    there and is of the file as it is now."""
    from hermes_cli.athena_folder_context import ContextEntry
    known = records(conn, folder.project_id)
    entries = []
    for file in files:
        record = known.get(file.path)
        if _ready_copy(folder.path, record, file):
            entries.append(ContextEntry(file.path, int(file.size), markdown=markdown_path(file.path),
                                        no_text_pages=record.no_text_pages))
        else:
            entries.append(ContextEntry.from_file(file))
    return entries


def text_info(folder_path: str, record: Optional[TextRecord], file, converting: bool) -> Optional[dict[str, Any]]:
    """The folder page's view of a file's copy: ``None`` for a file that gets none (not a document), else
    ``{status}`` with ``converting``, ``ready`` (+ ``markdown``, ``no_text_pages``), ``failed`` (+ ``reason``) or
    ``waiting`` (not converted yet)."""
    if not needs_text(file.path):
        return None
    if converting:
        return {"status": "converting"}
    if _ready_copy(folder_path, record, file):
        return {"status": READY, "markdown": markdown_path(file.path), "no_text_pages": list(record.no_text_pages)}
    if record is not None and record.status == FAILED and record.matches(file):
        return {"status": FAILED, "reason": record.reason}
    return {"status": "waiting"}


def file_infos(conn, folder, files: Iterable, converting: set[str]) -> dict[str, Optional[dict[str, Any]]]:
    """:func:`text_info` for each file, by path."""
    known = records(conn, folder.project_id)
    return {f.path: text_info(folder.path, known.get(f.path), f, f.path in converting) for f in files}


def to_convert(conn, folder, files: Iterable) -> list[str]:
    """The paths of ``files`` that are documents with no record of the file as it is now, or whose copy is gone."""
    known = records(conn, folder.project_id)
    out = []
    for file in files:
        record = known.get(file.path)
        if not needs_text(file.path):
            continue
        if record is None or not record.matches(file) or (
                record.status == READY and copy_file(folder.path, file.path) is None):
            out.append(file.path)
    return out


# ── files arranged by hand (slice 31) ───────────────────────────────────────────


def _same_file_key(record_or_file) -> tuple[int, float, str]:
    from hermes_cli.athena_folder_convert import extension
    return int(record_or_file.size), float(record_or_file.modified), extension(record_or_file.path)


def _moved(conn, folder, files: list, known: dict[str, TextRecord], gone: dict[str, TextRecord]) -> bool:
    """Give a file that has no record the record (and copy) of a gone file with the same size, time and extension:
    the same file, moved or renamed by hand. Takes the moved records out of ``gone``."""
    by_key: dict[tuple[int, float, str], list[TextRecord]] = {}
    for record in gone.values():
        if record.status == FAILED or copy_file(folder.path, record.path) is not None:
            by_key.setdefault(_same_file_key(record), []).append(record)
    changed = False
    for file in files:
        candidates = by_key.get(_same_file_key(file)) if needs_text(file.path) and file.path not in known else None
        if not candidates:
            continue
        record = candidates.pop(0)
        if record.status == READY and not move_copy(folder.path, record.path, file.path):
            continue
        save(conn, folder.project_id, TextRecord(file.path, record.status, record.size, record.modified,
                                                 record.reason, record.no_text_pages))
        forget(conn, folder.project_id, record.path)
        gone.pop(record.path, None)
        changed = True
    return changed


def reconcile(conn, folder, files: Iterable) -> tuple[list[str], bool]:
    """Bring the folder's copies in line with ``files`` (what is under ``files/`` now, from
    :func:`hermes_cli.athena_folder_files.list_files`): a file moved or renamed by hand keeps its copy at its new path,
    the copy of a file deleted by hand goes. Returns the paths to convert (new, changed by hand, or with no copy) and
    whether a copy was moved or removed. Quick: nothing is converted here."""
    files = list(files)
    known = records(conn, folder.project_id)
    listed = {file.path for file in files}
    gone = {path: record for path, record in known.items() if path not in listed}
    changed = _moved(conn, folder, files, known, gone) if gone else False
    for path in gone:
        remove_text(conn, folder.project_id, folder.path, path)
        changed = True
    return to_convert(conn, folder, files), changed
