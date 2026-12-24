"""Athena folders (F18 slice 15): a folder's document as markdown, made on this machine.

A file added to a managed folder is converted once, and its markdown is kept beside the folder's files
(``hermes_cli/athena_folder_texts.py``), so a chat reads the markdown and ``search_files`` finds words inside a PDF.
This module is the conversion only: bytes in, markdown out. It reads nothing from disk and writes nothing.

- **Which files.** The formats hermes's ``read_file`` converts (``tools/read_extract.py``): PDF, Word, Excel,
  PowerPoint, OpenDocument, RTF and EPUB (:data:`CONVERTED_EXTENSIONS`). Text formats (``.csv``, ``.txt``, ``.md``,
  ``.json``...) are already text and get no copy; nor do notebooks and databases, which ``read_file`` reads itself.
- **How.** A PDF goes to ``firecrawl-anydoc`` (``to_markdown_bytes``, which reads it on this machine). anydoc
  refuses a *whole* PDF when it takes any page for a scan (``NeedsOcrError``), and it takes some real text pages for
  scans (slice 03 of the plan: 2 of 19 papers). It also refuses a PDF with little text as "no extractable text". Then
  each page's text is taken with ``pypdf`` (decision 12), so the text pages are kept. Other formats go through
  hermes's own ``extract_document_bytes``, as ``read_file`` converts them.
- **No network.** anydoc reaches a server only with ``ocr="hosted"``, which is never passed here; pypdf and hermes's
  stdlib extractors make no request. A converter that is not installed is not installed here either: the file then
  has no text copy (hermes's own loader would try to install it).
- **Pages with no text (slice 16).** Every PDF is also read page by page with pypdf; the pages where it finds no
  text (scanned pages, pictures) are listed at the top of the markdown (:func:`pages_header`) and returned in
  :attr:`Converted.no_text_pages`. Reading them is left out of this version (decision 8).
"""

from __future__ import annotations

import importlib
import importlib.util
import io
import logging
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any, Optional

from tools import read_extract

logger = logging.getLogger(__name__)

CONVERTED_EXTENSIONS = frozenset(read_extract.ANYDOC_EXTENSIONS | {".docx", ".xlsx"})
"""Extensions (lower case, with the dot) whose files get a markdown copy."""
MAX_BYTES = read_extract.MAX_DOCUMENT_BYTES
"""Largest file converted: hermes's own limit for ``read_file``."""
NO_TEXT_PAGE = "(No text on this page: it is a scanned image or a picture, and its content is not in this file.)"
"""What a page with no text says in the markdown built from each page."""


@dataclass(frozen=True)
class Converted:
    """What :func:`convert` made: the markdown, or ``None`` with the reason there is none."""

    text: Optional[str]
    reason: str = ""
    route: str = ""
    """``anydoc``, ``pypdf`` (page by page) or ``hermes`` (``extract_document_bytes``)."""
    no_text_pages: tuple[int, ...] = ()
    """A PDF's pages (1-based) where pypdf finds no text (slice 16)."""


def extension(path: str) -> str:
    return PurePosixPath(str(path).replace("\\", "/")).suffix.lower()


def needs_text(path: str) -> bool:
    """Whether the file at ``path`` (any separators) is in a format that gets a markdown copy."""
    return extension(path) in CONVERTED_EXTENSIONS


def _anydoc() -> Optional[Any]:
    """The ``anydoc`` module when it is installed, else ``None``; never installs it."""
    try:
        if importlib.util.find_spec("anydoc") is None:
            return None
        return importlib.import_module("anydoc")
    except Exception:  # health: allow BLE001 -- a broken native binding is "not installed" here
        logger.debug("anydoc not importable", exc_info=True)
        return None


def _short(exc: BaseException) -> str:
    text = str(exc).strip() or type(exc).__name__
    return text if len(text) <= 300 else text[:297] + "..."


def pdf_page_texts(data: bytes) -> Optional[list[str]]:
    """Each page's text, as ``pypdf`` finds it (``""`` for a page with none); ``None`` when pypdf is missing or
    cannot read the PDF."""
    try:
        import pypdf
    except ImportError:
        return None
    try:
        reader = pypdf.PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            return None
        pages = list(reader.pages)
    except Exception:  # health: allow BLE001 -- any pypdf failure means "no page text"
        logger.debug("pypdf could not read a PDF", exc_info=True)
        return None
    return [_page_text(page) for page in pages]


def _page_text(page) -> str:
    try:
        return page.extract_text() or ""
    except Exception:  # health: allow BLE001 -- one unreadable page has no text; the others are kept
        logger.debug("pypdf could not read a page", exc_info=True)
        return ""


def pages_markdown(pages: list[str]) -> str:
    """The markdown of a PDF built from each page's text: ``## Page N`` and its text, or :data:`NO_TEXT_PAGE`."""
    parts = [f"## Page {n}\n\n{text.strip() or NO_TEXT_PAGE}\n" for n, text in enumerate(pages, 1)]
    return "\n".join(parts)


def page_list(pages) -> str:
    """``(1, 2, 3, 5)`` -> ``1-3, 5``."""
    runs: list[list[int]] = []
    for page in sorted(set(pages)):
        if runs and page == runs[-1][1] + 1:
            runs[-1][1] = page
        else:
            runs.append([page, page])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in runs)


def pages_header(no_text: tuple[int, ...], total: int) -> str:
    """The lines that open the markdown of a PDF with pages that have no text (slice 16)."""
    return (f"> **Pages with no text: {page_list(no_text)} of {total}.** They are scanned images or pictures with no "
            "text layer, so what they show is not in this file and cannot be read here. When a question needs them, "
            "tell the user which pages these are; do not guess what they say.\n\n")


def _empty_pages(pages: Optional[list[str]]) -> tuple[int, ...]:
    return tuple(n for n, text in enumerate(pages or (), 1) if not text.strip())


def convert_pdf(data: bytes) -> Converted:
    """A PDF's markdown: anydoc's, or, when anydoc refuses it, one built from each page's text with pypdf. Either
    way it starts with the pages where pypdf finds no text, when there are any (slice 16): anydoc's own list of
    pages "needing OCR" is not used, because it names some pages that have text."""
    mod = _anydoc()
    refused, text = "the PDF converter is not installed", None
    if mod is not None:
        try:
            text = mod.to_markdown_bytes(data)  # ocr="reject" (the default): nothing leaves this machine
        except Exception as exc:  # health: allow BLE001 -- NeedsOcrError, "no extractable text", a damaged file...
            refused = _short(exc)
        else:
            if not (isinstance(text, str) and text.strip()):
                text, refused = None, "the PDF has no text"
    pages = pdf_page_texts(data)
    no_text = _empty_pages(pages)
    header = pages_header(no_text, len(pages)) if no_text else ""
    if text is not None:
        return Converted(header + text.rstrip("\n") + "\n", route="anydoc", no_text_pages=no_text)
    if not pages:
        return Converted(None, reason=refused)
    return Converted(header + pages_markdown(pages), route="pypdf", no_text_pages=no_text)


def _convert_other(data: bytes, name: str) -> Converted:
    ext = extension(name)
    if ext in read_extract.ANYDOC_EXTENSIONS and _anydoc() is None:
        return Converted(None, reason="the converter for this format is not installed")
    try:
        text = read_extract.extract_document_bytes(data, name)
    except Exception as exc:  # health: allow BLE001 -- ExtractionError or a converter's own error
        return Converted(None, reason=_short(exc))
    if not isinstance(text, str) or not text.strip():
        return Converted(None, reason="the file has no text")
    return Converted(text.rstrip("\n") + "\n", route="hermes")


def convert(data: bytes, name: str) -> Converted:
    """The markdown of the file named ``name`` (its extension picks the converter) holding ``data``."""
    if len(data) > MAX_BYTES:
        return Converted(None, reason=f"too large to convert ({len(data):,} bytes; the limit is {MAX_BYTES:,})")
    if extension(name) == ".pdf":
        return convert_pdf(data)
    return _convert_other(data, name)
