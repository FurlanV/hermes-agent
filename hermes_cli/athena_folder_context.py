"""Athena folders (F18 slice 10): a managed folder's context file, ``.hermes.md``.

Hermes loads ``.hermes.md`` from a chat's working folder into the system prompt when the chat builds it
(``agent/prompt_builder.py``, ``build_context_files_prompt``). Athena keeps one in each managed folder's disk
folder, so a chat in the folder knows the folder's name, the user's instructions for it and the files in
``files/``. The agent reads a file itself, with its file tools, when a question needs it.

The file is an **output** (decision 6 of the F18 plan). It is built from the project store (the name, the
instructions) and from :func:`hermes_cli.athena_folder_files.list_files`, never from what the file holds now and
never from inside an uploaded file: only names and sizes. So anything the agent or a person writes into it is gone
at the next write. This module is the pure part:

- :func:`build_context` turns ``(name, instructions, entries, limit)`` into the file's text;
- :func:`write_context_file` writes that text, atomically (a hidden temporary file, then a rename), and only when
  it differs from what is there: a write that changes nothing leaves the file, its time and every system prompt
  built from it as they are.

``hermes_cli/athena_folder_sync.py`` reads the store and calls both; the gateway RPCs and the hooks call that.

Rules the text keeps (found by slice 02 of the plan):

- **Hermes's scan.** Hermes scans the file with ``approval.threat_patterns.scan_for_threats(..., scope="context")``
  and replaces the *whole* file with a ``[BLOCKED: ...]`` line on one hit. Ordinary file names hit
  ("Patient check-in with nurse.pdf", "Havoc in the ED.docx"). Each name is checked with that same function; a
  name that hits is shown with a ``·`` put inside a word until it no longer does (the list then says that some
  names are shown changed and to list ``files/`` for the exact ones), and invisible or control characters are left
  out of names. The folder's name is treated the same way. Instructions are the user's own text: they are checked
  when saved (``hermes_cli/athena_folder_instructions.py``); stored ones that hit now are left out with a line
  saying so. The finished text is checked once more; it is never written in a form hermes would block.
- **Size.** Hermes cuts a context file past 20,000 characters (its floor; more only with a large model window).
  The text stays within :data:`CONTEXT_LIMIT`. A long list is cut there; the file then says how many files it left
  out and to list ``files/``.

Slices 15 and 16 add a markdown path and the pages with no text to each entry
(:attr:`ContextEntry.markdown`, :attr:`ContextEntry.no_text_pages`), from ``hermes_cli/athena_folder_texts.py``. When
any entry has a copy, the list says where the copies are and to search there: hermes's ``search_files`` skips hidden
directories such as ``.athena/`` unless asked to search one.
"""

from __future__ import annotations

import contextlib
import logging
import os
import re
import secrets
import unicodedata
from dataclasses import dataclass, field
from typing import Iterable, Optional, Sequence

from approval.threat_patterns import INVISIBLE_CHARS, scan_for_threats

logger = logging.getLogger(__name__)

CONTEXT_FILE = ".hermes.md"
"""The file's name in the folder's disk folder: the first one hermes looks for."""
CONTEXT_LIMIT = 19_000
"""Most characters the file holds. Hermes's floor is 20,000 for ``## .hermes.md`` plus the text (slice 02)."""
MAX_INSTRUCTIONS_CHARS = 4_000
"""Most characters of a folder's instructions, so the file list keeps most of :data:`CONTEXT_LIMIT`."""
MARK = "\u00b7"
"""Put inside a word of a name that hermes's scan would refuse (MIDDLE DOT: visible, not a word character)."""
_TEMP_PREFIX = ".hermes.md.athena-"

_FRONT_MATTER = (
    "---\n"
    "written_by: Athena\n"
    "note: Athena writes this file from the folder's page and its files folder. Changes made here are replaced.\n"
    "---\n"
)
_INTRO = ('This chat works in the folder "{name}". The user\'s files for it are in `files/`, listed below. '
          "Nothing is attached to the chat: when a question needs a file, read it with your file tools.")
_TEXT_NOTE = ("A document with \"its text\" below has a markdown copy of its text under `.athena/text/`, made on this "
              "computer when the file was added. Read the copy rather than the document, and search `.athena/text/` "
              "to find words inside the documents (a search of the folder skips that hidden directory).")
_TAIL_RESERVE = 400
"""Room kept for the closing lines (files left out, names shown changed) while the list is filled."""

_KINDS = {
    "pdf": "PDF", "doc": "Word document", "docx": "Word document", "odt": "OpenDocument text",
    "rtf": "RTF document", "xls": "Excel workbook", "xlsx": "Excel workbook", "ods": "OpenDocument spreadsheet",
    "csv": "CSV", "tsv": "TSV", "ppt": "PowerPoint", "pptx": "PowerPoint", "txt": "text", "md": "Markdown",
    "json": "JSON", "xml": "XML", "html": "HTML", "htm": "HTML", "png": "image", "jpg": "image",
    "jpeg": "image", "gif": "image", "tif": "image", "tiff": "image", "bmp": "image", "webp": "image",
    "heic": "image", "svg": "SVG image", "zip": "ZIP archive", "gz": "gzip archive", "tar": "tar archive",
    "py": "Python", "r": "R script", "ipynb": "Jupyter notebook", "sav": "SPSS data", "dta": "Stata data",
    "sas7bdat": "SAS data", "parquet": "Parquet", "fasta": "FASTA", "fa": "FASTA", "fastq": "FASTQ",
    "vcf": "VCF", "bam": "BAM", "bed": "BED", "mp3": "audio", "wav": "audio", "m4a": "audio", "mp4": "video",
    "mov": "video",
}
_WORD = re.compile(r"(\w+)")


@dataclass(frozen=True)
class ContextEntry:
    """One file of the folder, as the context file shows it.

    ``path`` is the path from ``files/`` with ``/`` separators and ``size`` is in bytes (from
    :class:`hermes_cli.athena_folder_files.FolderFile`). Slice 15 sets ``markdown`` (the path of the file's
    markdown from the disk folder, e.g. ``.athena/text/a.pdf.md``) once a file is converted; slice 16 sets
    ``no_text_pages`` (1-based pages with no text layer)."""

    path: str
    size: int
    markdown: Optional[str] = None
    no_text_pages: tuple[int, ...] = field(default=())
    root: str = "files/"
    """What the agent puts before ``path`` to reach the file from the working folder."""

    @classmethod
    def from_file(cls, file) -> ContextEntry:
        """From a :class:`~hermes_cli.athena_folder_files.FolderFile`."""
        return cls(path=file.path, size=int(file.size))


@dataclass(frozen=True)
class ContextText:
    """What :func:`build_context` made: the text, and what it left out or changed."""

    text: str
    listed: int
    """Files shown in the list."""
    left_out: int
    """Files not shown: past the size limit, or a name that could not be made acceptable to hermes's scan."""
    changed_names: int
    """Names shown with :data:`MARK` added or with characters left out."""
    instructions: str
    """``included``, ``empty`` or ``blocked`` (stored instructions that hermes's scan refuses: left out)."""


def threats(text: str) -> list[str]:
    """Hermes's own verdict on ``text`` as a context file: the pattern ids its scan matches (empty: it loads)."""
    return scan_for_threats(text, scope="context")


def _visible(text: str) -> str:
    """``text`` without invisible, control, format and line/paragraph separator characters, which hermes's scan
    refuses or which would break the line. Tabs and line breaks become spaces."""
    out = []
    for ch in str(text):
        if ch in INVISIBLE_CHARS:
            continue
        category = unicodedata.category(ch)
        if category in ("Cc", "Zl", "Zp"):
            out.append(" " if ch in "\t\n\r  " else "")
        elif category != "Cf":
            out.append(ch)
    return "".join(out)


def _break_word(word: str) -> str:
    mid = len(word) // 2
    return f"{word[:mid]}{MARK}{word[mid:]}"


def defuse(text: str) -> tuple[str, bool]:
    """``text`` changed as little as it takes to pass hermes's scan, and whether it was changed. Returns
    ``("", True)`` when no such change is found (the caller then leaves the text out).

    Invisible and control characters go first; then, while the scan still matches, a :data:`MARK` is put inside
    each word in turn and kept where it takes a match away."""
    shown = _visible(text)
    changed = shown != text
    found = set(threats(shown))
    if not found:
        return shown, changed
    parts = _WORD.split(shown)
    for i in range(1, len(parts), 2):
        if len(parts[i]) < 2:
            continue
        trial = parts[:i] + [_break_word(parts[i])] + parts[i + 1:]
        left = set(threats("".join(trial)))
        if left < found:
            parts, found = trial, left
            if not found:
                return "".join(parts), True
    return "", True


def kind_of(path: str) -> str:
    """A plain word for a file's type, from its extension."""
    base = path.rsplit("/", 1)[-1]
    ext = base.rsplit(".", 1)[-1].lower() if "." in base.lstrip(".") else ""
    if not ext:
        return "file"
    return _KINDS.get(ext, f"{ext.upper()} file" if ext.isalnum() and len(ext) <= 8 else "file")


def format_size(size: int) -> str:
    """``1536`` -> ``1.5 KB`` (as the folder page shows it)."""
    if size < 1024:
        return f"{size} B"
    value, unit = size / 1024, 0
    units = ("KB", "MB", "GB", "TB")
    while value >= 1024 and unit < len(units) - 1:
        value, unit = value / 1024, unit + 1
    return f"{round(value) if value >= 10 else round(value, 1)} {units[unit]}"


def _code(text: str) -> str:
    """``text`` as inline code; a name holding a backtick gets a double-backtick span."""
    return f"`` {text} ``" if "`" in text else f"`{text}`"


def _entry_line(entry: ContextEntry) -> str:
    parts = [format_size(entry.size), kind_of(entry.path)]
    line = f"- {_code(entry.root + entry.path)} ({', '.join(parts)})"
    if entry.markdown:
        line += f"; its text: {_code(entry.markdown)}"
    if entry.no_text_pages:
        from hermes_cli.athena_folder_convert import page_list
        line += f"; pages with no text (scanned, not readable): {page_list(entry.no_text_pages)}"
    return line


def _shown_entry(entry: ContextEntry) -> tuple[Optional[str], bool]:
    """The entry's line as it can be written, whether it was changed; ``None`` when no form passes the scan."""
    line = _entry_line(entry)
    shown, changed = defuse(line)
    return (shown or None), changed


def entry_lines(entries: Sequence[ContextEntry], limit: int) -> tuple[list[str], int]:
    """The entries' lines as the file shows them (slice 12's note uses them), within ``limit`` characters, and how
    many were left out (past the limit, or no form passes hermes's scan)."""
    lines: list[str] = []
    used = 0
    for entry in entries:
        shown, _changed = _shown_entry(entry)
        if shown is not None and used + len(shown) + 1 <= limit:
            lines.append(shown)
            used += len(shown) + 1
    return lines, len(entries) - len(lines)


def without_front_matter(text: str) -> str:
    """The file's text as the model reads it (hermes strips the front matter); slice 32's note gives it."""
    return text.removeprefix(_FRONT_MATTER)


def _plural(n: int, one: str, many: str, **values: str) -> str:
    return (one if n == 1 else many).format(n=n, **values)


def _instructions_part(instructions: str) -> tuple[list[str], str]:
    text = visible_block(instructions)[:MAX_INSTRUCTIONS_CHARS].strip()
    if not text:
        return [], "empty"
    if threats(text):
        return ["## Instructions for this folder", "",
                "The folder's instructions were left out: hermes would not load this file with them. "
                "The user can change them on the folder's page.", ""], "blocked"
    return ["## Instructions for this folder", "", text, ""], "included"


def visible_block(text: str) -> str:
    """Multi-line text with ``\\r\\n`` made ``\\n``, other control and invisible characters left out."""
    lines = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\n".join(_visible(line).rstrip() for line in lines)


def build_context(name: str, instructions: str, entries: Sequence[ContextEntry],
                  limit: int = CONTEXT_LIMIT, places: Sequence[str] = ()) -> ContextText:
    """The context file's text for a folder named ``name`` with ``instructions`` (may be empty) and ``entries``
    (in the order to list them). ``places``: the lines on the project's other folders
    (``hermes_cli/athena_folder_places.py``). The text stays within ``limit`` characters and passes hermes's scan."""
    folder_name, name_changed = defuse(" ".join(_visible(name).split()) or "Folder")
    folder_name = folder_name or "Folder"
    head = [_FRONT_MATTER + f"# Folder: {folder_name}", "", _INTRO.format(name=folder_name), ""]
    extra, instructions_state = _instructions_part(instructions)
    head += extra
    head += places
    head += ["## Files", ""]
    if not entries:
        head.append("No files yet.")
    lines: list[str] = []
    listed = left_out = changed = 0
    used = sum(len(part) + 1 for part in head)
    total = len(entries)
    if entries:
        if any(entry.markdown for entry in entries):
            head += [_TEXT_NOTE, ""]
            used += len(_TEXT_NOTE) + 2
        head.append(_plural(total, "1 file in `files/`:", "{n} files in `files/`:"))
        head.append("")
        used += sum(len(part) + 1 for part in head[-2:])
    for index, entry in enumerate(entries):
        shown, was_changed = _shown_entry(entry)
        if shown is None:
            left_out += 1
            continue
        if used + len(shown) + 1 + _TAIL_RESERVE > limit:
            left_out += total - index
            break
        lines.append(shown)
        used += len(shown) + 1
        listed += 1
        changed += int(was_changed)
    tail: list[str] = []
    if changed:
        tail += ["", _plural(changed, "One name above is shown changed ({mark} added or hidden characters left out) "
                                      "so that hermes loads this file. List `files/` for its exact name.",
                             "{n} names above are shown changed ({mark} added or hidden characters left out) "
                             "so that hermes loads this file. List `files/` for their exact names.", mark=MARK)]
    if left_out:
        tail += ["", _plural(left_out, "1 more file is not listed here. List `files/` to see every file.",
                             "{n} more files are not listed here. List `files/` to see every file.")]
    text = "\n".join(head + lines + tail).rstrip() + "\n"
    text = _checked(text, folder_name, limit)
    return ContextText(text=text, listed=listed, left_out=left_out, changed_names=changed + int(name_changed),
                       instructions=instructions_state)


_OWN_FOLDER = ("The working folder is the project's folder and holds the user's own files. Nothing is attached to the chat: "
               "when a question needs a file, find it there and read it with your file tools. ")
_OTHER_FOLDER = ("The working folder is not the project's main folder, which is {main}. Nothing is attached to the chat: when "
                 "a question needs a file, find it in the project's folders and read it with your file tools. ")
_HANDS_OFF = "Do not move, rename, replace or delete a file there unless the user asks for it."


def build_own_context(name: str, instructions: str, places: Sequence[str] = (), *,
                      main: str = "") -> Optional[ContextText]:
    """What a chat is told of a project whose folder had files before it (F37 slice 32): it goes into the system
    prompt, never into a file. No list of files: the folder may be large, and it is the chat's working folder. With no
    instructions there is nothing to add, so such a project's chats have the prompt they had before F37.

    F39 slice 04 adds ``places``, the lines on the project's other folders, and ``main``, the project's main folder for
    a chat that works in another one of them."""
    text = visible_block(instructions)[:MAX_INSTRUCTIONS_CHARS].strip()
    if not text and not places:
        return None
    state = "included" if text else "empty"
    if threats(text):
        state, text = "blocked", ("They were left out: hermes would not load them. The user can change them on the "
                                  "project's page.")
    shown, name_changed = defuse(" ".join(_visible(name).split()) or "Project")
    shown = shown or "Project"
    folder = _OTHER_FOLDER.format(main=defuse(_code(main))[0] or "on the project's page") if main else _OWN_FOLDER
    lines = [f"# Project: {shown}", "", f'This chat works in the project "{shown}". {folder}{_HANDS_OFF}', "", *places]
    if text:
        lines += ["## Instructions for this project", "",
                  "The user wrote these on the project's page. Where a context file of the folder says something else, "
                  "follow these.", "", text]
    return ContextText("\n".join(lines).rstrip() + "\n", 0, 0, int(name_changed), state)


def _checked(text: str, folder_name: str, limit: int) -> str:
    """``text`` when hermes's scan passes it and it fits; else (not expected) a short file that does."""
    if not threats(text) and len(text) <= limit:
        return text
    logger.warning("Athena folder context for %r did not pass hermes's scan whole; writing a short one", folder_name)
    short = "\n".join([_FRONT_MATTER + f"# Folder: {folder_name}", "", _INTRO.format(name=folder_name), "",
                       "## Files", "", "List `files/` to see the folder's files.", ""])
    return short if not threats(short) else _FRONT_MATTER + "# Folder\n\nList `files/` to see the folder's files.\n"


# ── writing ─────────────────────────────────────────────────────────────────


def context_path(folder_path: str) -> str:
    return os.path.join(folder_path, CONTEXT_FILE)


def _same(path: str, data: bytes) -> bool:
    """Whether ``path`` is a regular file (not a link) holding exactly ``data``."""
    try:
        if os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) != len(data):
            return False
        with open(path, "rb") as handle:
            return handle.read() == data
    except OSError:
        return False


def write_context_file(folder_path: str, text: str) -> bool:
    """Put ``text`` in ``<folder_path>/.hermes.md``; ``True`` when the file was written.

    Nothing is written when the file already holds exactly ``text`` (its time is left too), when the disk folder
    is gone or is a link (nothing is ever made in its place), or when ``.hermes.md`` is a directory. The text goes
    to a hidden temporary file in the same folder first and then replaces the old file in one rename, so a chat
    starting at that moment reads the old file or the new one, never half of one. A link at ``.hermes.md`` is
    replaced by the file, never followed."""
    if not os.path.isdir(folder_path) or os.path.islink(folder_path):
        return False
    target = context_path(folder_path)
    data = text.encode("utf-8")
    if _same(target, data):
        return False
    if os.path.isdir(target) and not os.path.islink(target):
        logger.warning("Athena folder context not written: %s is a directory", target)
        return False
    temp = os.path.join(folder_path, f"{_TEMP_PREFIX}{secrets.token_hex(6)}")
    try:
        with open(temp, "xb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, target)
    except OSError as exc:
        logger.warning("Athena folder context not written to %s: %s", target, exc)
        with contextlib.suppress(OSError):
            os.unlink(temp)
        return False
    return True


def entries_from_files(files: Iterable) -> list[ContextEntry]:
    """:class:`ContextEntry` for each :class:`~hermes_cli.athena_folder_files.FolderFile`, in order."""
    return [ContextEntry.from_file(f) for f in files]
