"""Athena folders (F18 slice 15): a folder's document as markdown, made on this machine with no request."""

from __future__ import annotations

import io
import socket
import tracemalloc
import zipfile
import zlib

import anydoc
import pytest

from hermes_cli import athena_folder_convert as conv
from tests.hermes_cli.athena_folder_pdfs import PARAGRAPH, build_pdf, text_pdf


def _docx(text: str) -> bytes:
    body = ('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
            f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types/>')
        zf.writestr("word/document.xml", body)
    return buf.getvalue()


@pytest.fixture
def refuse_page_2(monkeypatch):
    """anydoc refuses every PDF as it does a paper with one wrongly flagged page (slice 03: Llama 2's contents)."""
    def refuse(data, *args, **kwargs):
        error = anydoc.NeedsOcrError("page 2 of 3 needs OCR")
        error.pages, error.page_count = [2], 3
        raise error
    monkeypatch.setattr(anydoc, "to_markdown_bytes", refuse)


def test_a_text_pdf_is_converted_by_anydoc():
    result = conv.convert(text_pdf("ALPHA-PHRASE-1"), "paper.pdf")
    assert result.route == "anydoc"
    assert "ALPHA-PHRASE-1" in result.text


def test_a_pdf_anydoc_refuses_for_one_page_is_read_page_by_page_with_pypdf(refuse_page_2):
    pdf = build_pdf([("text", "FIRST-PAGE-PHRASE " + PARAGRAPH), ("text", "CONTENTS-PAGE-PHRASE " + PARAGRAPH),
                     ("text", "THIRD-PAGE-PHRASE " + PARAGRAPH)])
    result = conv.convert(pdf, "llama.pdf")
    assert result.route == "pypdf"
    for n, phrase in ((1, "FIRST-PAGE-PHRASE"), (2, "CONTENTS-PAGE-PHRASE"), (3, "THIRD-PAGE-PHRASE")):
        assert f"## Page {n}" in result.text
        assert phrase in result.text
    assert conv.NO_TEXT_PAGE not in result.text


def test_a_scanned_pdf_anydoc_refuses_keeps_its_text_pages_and_says_which_have_none():
    pdf = build_pdf([("image", None), ("text", "SECOND-PAGE-PHRASE " + PARAGRAPH), ("image", None)])
    result = conv.convert(pdf, "scan.pdf")
    assert result.text is not None and "SECOND-PAGE-PHRASE" in result.text
    assert result.text.count(conv.NO_TEXT_PAGE) == 2


def test_a_wholly_scanned_pdf_is_refused_by_anydoc_and_has_no_page_text():
    with pytest.raises(anydoc.NeedsOcrError):
        anydoc.to_markdown_bytes(build_pdf([("image", None), ("image", None)]))
    result = conv.convert(build_pdf([("image", None), ("image", None)]), "scan.pdf")
    assert result.route == "pypdf"
    assert result.text.count(conv.NO_TEXT_PAGE) == 2


def test_a_damaged_pdf_has_no_text_and_says_why():
    result = conv.convert(b"%PDF-1.4 not really a pdf", "broken.pdf")
    assert result.text is None
    assert result.reason


def test_word_files_go_through_hermess_own_converter():
    result = conv.convert(_docx("WORD-PHRASE-77"), "notes.docx")
    assert result.route == "hermes"
    assert "WORD-PHRASE-77" in result.text


def test_a_broken_word_file_has_no_text():
    assert conv.convert(b"word", "notes.docx").text is None


@pytest.mark.parametrize("name", ["a.pdf", "B.PDF", "x/y.docx", "t.xlsx", "s.pptx", "o.odt", "r.rtf", "e.epub"])
def test_documents_get_a_markdown_copy(name):
    assert conv.needs_text(name)


@pytest.mark.parametrize("name", ["data.csv", "notes.txt", "README.md", "a.json", "nb.ipynb", "db.sqlite",
                                  "photo.png", "noext"])
def test_text_formats_and_others_get_none(name):
    assert not conv.needs_text(name)


def test_a_crafted_character_map_does_not_use_up_the_memory():
    """GHSA-vxwm-8m4v-3m2w: pypdf before 7.2.0 split every entry of a font's character map before it checked how many
    there are, so a PDF of a few KB took hundreds of MB."""
    cmap = b"begincmap\n1 beginbfchar\n" + b"00 " * 3_000_000 + b"\nendbfchar\nendcmap\n"
    data = zlib.compress(cmap)
    stream = b"<< /Filter /FlateDecode /Length %d >>\nstream\n" % len(data) + data + b"\nendstream"
    font = b"/BaseFont /Helvetica >>"
    pdf = build_pdf([("text", "CRAFTED-PHRASE")])
    assert font in pdf
    # This moves the objects, so the offsets are wrong; pypdf then looks for the objects itself.
    pdf = pdf.replace(font, b"/BaseFont /Helvetica /ToUnicode 99 0 R >>")
    pdf = pdf.replace(b"\nxref\n", b"\n99 0 obj\n" + stream + b"\nendobj\nxref\n")
    tracemalloc.start()
    try:
        pages = conv.pdf_page_texts(pdf)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert pages is not None and len(pages) == 1
    assert peak < 10 * len(cmap)


def test_a_file_over_the_limit_is_not_converted(monkeypatch):
    monkeypatch.setattr(conv, "MAX_BYTES", 10)
    result = conv.convert(text_pdf("A"), "big.pdf")
    assert result.text is None and "too large" in result.reason


def test_a_missing_converter_is_never_installed(monkeypatch):
    monkeypatch.setattr(conv, "_anydoc", lambda: None)
    assert conv.convert(b"{\\rtf1 hello}", "a.rtf").text is None
    result = conv.convert(text_pdf("NO-ANYDOC-PHRASE"), "a.pdf")  # pypdf still reads a PDF
    assert result.route == "pypdf" and "NO-ANYDOC-PHRASE" in result.text


def test_conversion_makes_no_network_request(monkeypatch, refuse_page_2):
    attempts: list[str] = []

    def blocked(name):
        def refuse(*args, **kwargs):
            attempts.append(name)
            raise OSError(f"network blocked in this test ({name})")
        return refuse

    for name in ("connect", "connect_ex", "sendto"):
        monkeypatch.setattr(socket.socket, name, blocked(f"socket.{name}"))
    monkeypatch.setattr(socket, "create_connection", blocked("create_connection"))
    monkeypatch.setattr(socket, "getaddrinfo", blocked("getaddrinfo"))
    refused = conv.convert(text_pdf("BLOCKED-1", "BLOCKED-2", "BLOCKED-3"), "refused.pdf")
    monkeypatch.undo()  # anydoc's own converter again, the network still blocked below
    for name in ("connect", "connect_ex", "sendto"):
        monkeypatch.setattr(socket.socket, name, blocked(f"socket.{name}"))
    monkeypatch.setattr(socket, "create_connection", blocked("create_connection"))
    monkeypatch.setattr(socket, "getaddrinfo", blocked("getaddrinfo"))
    converted = [conv.convert(text_pdf("BLOCKED-PDF"), "a.pdf"),
                 conv.convert(build_pdf([("image", None)]), "scan.pdf"),
                 conv.convert(_docx("BLOCKED-WORD"), "b.docx")]
    assert attempts == []
    assert refused.route == "pypdf" and "BLOCKED-2" in refused.text
    assert [c.route for c in converted] == ["anydoc", "pypdf", "hermes"]
