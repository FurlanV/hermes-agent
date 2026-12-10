"""Athena folders (F18 slice 16): a scanned PDF added to a folder is reported as scanned, with its pages that have no
text, in its markdown, in the folder's context file and in the folder page's file list."""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import athena_folder_text_jobs as jobs
from hermes_cli import managed_scope
from tests.hermes_cli.athena_folder_pdfs import PARAGRAPH, build_pdf, text_pdf
from tui_gateway import server


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text(json.dumps({"athena": {"brand": True}}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    yield
    assert jobs.wait_idle(timeout=60)
    managed_scope.invalidate_managed_cache()


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _read(*parts) -> str:
    with open(os.path.join(*parts), encoding="utf-8") as handle:
        return handle.read()


def _add(tmp_path, name, data):
    folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]
    src = tmp_path / "src" / name
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_bytes(data)
    _call("folders.files.add", {"id": folder["project_id"], "paths": [str(src)]})
    assert jobs.wait_idle(timeout=60)
    return folder, _call("folders.files.list", {"id": folder["project_id"]})["files"][0]


def test_a_pdf_with_scanned_pages_is_reported_everywhere_and_answered_from_its_other_pages(athena_on, tmp_path):
    pdf = build_pdf([("text", "INTRO-PHRASE " + PARAGRAPH), ("image", None), ("image", None),
                     ("text", "RESULTS-PHRASE " + PARAGRAPH)])
    folder, info = _add(tmp_path, "trial.pdf", pdf)
    markdown = _read(folder["path"], ".athena", "text", "trial.pdf.md")
    assert markdown.startswith("> **Pages with no text: 2-3 of 4.**")
    assert "INTRO-PHRASE" in markdown and "RESULTS-PHRASE" in markdown
    context = _read(folder["path"], ".hermes.md")
    assert ("`files/trial.pdf` (" in context
            and "its text: `.athena/text/trial.pdf.md`; pages with no text (scanned, not readable): 2-3" in context)
    assert info["text"] == {"status": "ready", "markdown": ".athena/text/trial.pdf.md", "no_text_pages": [2, 3]}


def test_a_wholly_scanned_pdf_lists_every_page(athena_on, tmp_path):
    folder, info = _add(tmp_path, "scan.pdf", build_pdf([("image", None), ("image", None)]))
    assert _read(folder["path"], ".athena", "text", "scan.pdf.md").startswith("> **Pages with no text: 1-2 of 2.**")
    assert info["text"]["no_text_pages"] == [1, 2]
    assert "pages with no text (scanned, not readable): 1-2" in _read(folder["path"], ".hermes.md")


def test_a_pdf_with_text_on_every_page_gets_no_mark(athena_on, tmp_path):
    folder, info = _add(tmp_path, "paper.pdf", text_pdf("A", "B"))
    assert info["text"]["no_text_pages"] == []
    assert "Pages with no text" not in _read(folder["path"], ".athena", "text", "paper.pdf.md")
    assert "pages with no text" not in _read(folder["path"], ".hermes.md")
