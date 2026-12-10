"""Athena folders (F18 slice 16): a PDF's pages with no text are listed at the top of its markdown copy.

The pages with no text are the pages where pypdf finds none (decision 12 of the plan), not the pages anydoc flags:
anydoc flags some real text pages.
"""

from __future__ import annotations

import anydoc
import pytest

from hermes_cli import athena_folder_convert as conv
from tests.hermes_cli.athena_folder_pdfs import PARAGRAPH, build_pdf, text_pdf


def test_a_scanned_pdfs_markdown_starts_with_its_pages_that_have_no_text():
    result = conv.convert(build_pdf([("image", None), ("image", None)]), "scan.pdf")
    assert result.no_text_pages == (1, 2)
    assert result.text.startswith(conv.pages_header((1, 2), 2))
    assert "Pages with no text: 1-2 of 2" in result.text.splitlines()[0]


def test_a_pdf_with_some_scanned_pages_keeps_the_text_of_the_others():
    pdf = build_pdf([("text", "FIRST-PHRASE " + PARAGRAPH), ("image", None), ("text", "THIRD-PHRASE " + PARAGRAPH)])
    result = conv.convert(pdf, "mixed.pdf")
    assert result.no_text_pages == (2,)
    assert result.text.startswith(conv.pages_header((2,), 3))
    assert "FIRST-PHRASE" in result.text and "THIRD-PHRASE" in result.text


def test_a_pdf_with_text_on_every_page_gets_no_such_list():
    result = conv.convert(text_pdf("A", "B", "C"), "paper.pdf")
    assert result.route == "anydoc"
    assert result.no_text_pages == ()
    assert "Pages with no text" not in result.text


def test_pages_anydoc_flags_wrongly_are_not_listed(monkeypatch):
    def refuse(data, *args, **kwargs):
        error = anydoc.NeedsOcrError("page 2 of 3 needs OCR")
        error.pages, error.page_count = [2], 3
        raise error

    monkeypatch.setattr(anydoc, "to_markdown_bytes", refuse)
    result = conv.convert(text_pdf("ONE", "CONTENTS", "THREE"), "llama.pdf")
    assert result.route == "pypdf"
    assert result.no_text_pages == ()
    assert "Pages with no text" not in result.text and "CONTENTS" in result.text


def test_a_pdf_pypdf_cannot_read_lists_no_pages(monkeypatch):
    monkeypatch.setattr(conv, "pdf_page_texts", lambda data: None)
    result = conv.convert(text_pdf("A"), "paper.pdf")
    assert result.route == "anydoc" and result.no_text_pages == ()


@pytest.mark.parametrize("pages, shown", [((3, 7), "3, 7"), ((1, 2, 3), "1-3"), ((1, 2, 3, 5, 9, 10), "1-3, 5, 9-10"),
                                          ((4,), "4")])
def test_page_lists_are_short(pages, shown):
    assert conv.page_list(pages) == shown


def test_other_formats_list_no_pages():
    assert conv.convert(b"word", "notes.docx").no_text_pages == ()
