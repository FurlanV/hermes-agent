"""Athena folders (F18 slice 15): a document added to a folder gets its markdown copy in the background, and the
folder's context file lists the copy beside the file."""

from __future__ import annotations

import json
import os
import socket
import threading

import pytest

from hermes_cli import athena_folder_text_jobs as jobs
from hermes_cli import athena_folder_texts as texts
from hermes_cli import managed_scope
from tests.hermes_cli.athena_folder_pdfs import text_pdf
from tools.file_tools import search_tool
from tui_gateway import server


def _managed(tmp_path, monkeypatch, athena):
    managed = tmp_path / "managed"
    managed.mkdir(exist_ok=True)
    if athena is not None:
        (managed / "config.yaml").write_text(json.dumps({"athena": athena}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True})
    yield
    assert jobs.wait_idle(timeout=60)
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def held(monkeypatch):
    """Conversions wait for ``release.set()``: shows what is answered while they run."""
    release = threading.Event()
    real = texts.convert

    def slow(data, name):
        assert release.wait(timeout=60)
        return real(data, name)

    monkeypatch.setattr(texts, "convert", slow)
    yield release
    release.set()


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _folder(tmp_path):
    return _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]


def _source(tmp_path, name, data: bytes):
    src = tmp_path / "src" / name
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_bytes(data)
    return str(src)


def _context(folder) -> str:
    with open(os.path.join(folder["path"], ".hermes.md"), encoding="utf-8") as handle:
        return handle.read()


def _texts(answer) -> dict:
    return {f["path"]: f.get("text") for f in answer["files"]}


def test_an_uploaded_pdf_gets_its_markdown_and_the_context_file_lists_it(athena_on, tmp_path, held):
    folder = _folder(tmp_path)
    answer = _call("folders.files.add", {"id": folder["project_id"],
                                         "paths": [_source(tmp_path, "paper.pdf", text_pdf("ZEBRA-PHRASE-41"))]})
    assert _texts(answer) == {"paper.pdf": {"status": "converting"}}  # answered before the conversion ran
    assert "`files/paper.pdf` (" in _context(folder) and ".athena/text" not in _context(folder)
    held.set()
    assert jobs.wait_idle(timeout=60)
    assert "`files/paper.pdf` (" in _context(folder)
    assert "its text: `.athena/text/paper.pdf.md`" in _context(folder)
    assert "search `.athena/text/`" in _context(folder)
    listed = _call("folders.files.list", {"id": folder["project_id"]})
    assert _texts(listed)["paper.pdf"] == {"status": "ready", "markdown": ".athena/text/paper.pdf.md",
                                           "no_text_pages": []}


def test_search_files_finds_a_phrase_from_inside_the_pdf(athena_on, tmp_path):
    folder = _folder(tmp_path)
    _call("folders.files.add", {"id": folder["project_id"],
                                "paths": [_source(tmp_path, "paper.pdf", text_pdf("ZEBRA-PHRASE-41"))]})
    assert jobs.wait_idle(timeout=60)
    found = json.loads(search_tool("ZEBRA-PHRASE-41", path=os.path.join(folder["path"], ".athena", "text"),
                                   task_id="f18-s15"))
    assert found["total_count"] >= 1
    assert "paper.pdf.md" in json.dumps(found)
    assert "search `.athena/text/`" in _context(folder)  # a search of the whole folder skips the hidden directory


def test_a_file_that_cannot_be_converted_is_listed_and_says_it_has_no_text_copy(athena_on, tmp_path):
    folder = _folder(tmp_path)
    _call("folders.files.add", {"id": folder["project_id"],
                                "paths": [_source(tmp_path, "broken.pdf", b"%PDF-1.4 broken")]})
    assert jobs.wait_idle(timeout=60)
    [info] = _call("folders.files.list", {"id": folder["project_id"]})["files"]
    assert info["path"] == "broken.pdf"
    assert info["text"]["status"] == "failed" and info["text"]["reason"]
    assert "`files/broken.pdf` (" in _context(folder) and "its text" not in _context(folder)


def test_removing_a_file_removes_its_markdown(athena_on, tmp_path):
    folder = _folder(tmp_path)
    _call("folders.files.add", {"id": folder["project_id"],
                                "paths": [_source(tmp_path, "paper.pdf", text_pdf("A"))]})
    assert jobs.wait_idle(timeout=60)
    copy = os.path.join(folder["path"], ".athena", "text", "paper.pdf.md")
    assert os.path.isfile(copy)
    _call("folders.files.remove", {"id": folder["project_id"], "path": "paper.pdf"})
    assert not os.path.exists(copy)
    assert "paper.pdf" not in _context(folder)


def test_two_files_with_one_name_in_different_sub_folders_each_get_their_markdown(athena_on, tmp_path):
    folder = _folder(tmp_path)
    survey = tmp_path / "src" / "Survey"
    for year in ("2025", "2026"):
        (survey / year).mkdir(parents=True)
        (survey / year / "report.pdf").write_bytes(text_pdf(f"REPORT-{year}"))
    _call("folders.files.add", {"id": folder["project_id"], "paths": [str(survey)]})
    assert jobs.wait_idle(timeout=60)
    for year in ("2025", "2026"):
        copy = os.path.join(folder["path"], ".athena", "text", "Survey", year, "report.pdf.md")
        with open(copy, encoding="utf-8") as handle:
            assert f"REPORT-{year}" in handle.read()
        assert f"its text: `.athena/text/Survey/{year}/report.pdf.md`" in _context(folder)


def test_text_formats_get_no_markdown_copy(athena_on, tmp_path):
    folder = _folder(tmp_path)
    answer = _call("folders.files.add", {"id": folder["project_id"], "paths": [
        _source(tmp_path, "data.csv", b"a,b\n1,2\n"), _source(tmp_path, "notes.txt", b"hello")]})
    assert jobs.wait_idle(timeout=60)
    assert _texts(answer) == {"data.csv": None, "notes.txt": None}
    assert not os.path.exists(os.path.join(folder["path"], ".athena"))


def test_a_hundred_files_are_answered_before_any_is_converted(athena_on, tmp_path, held):
    folder = _folder(tmp_path)
    pdf = text_pdf("MANY")
    paths = [_source(tmp_path, f"paper {n:03}.pdf", pdf) for n in range(100)]
    answer = _call("folders.files.add", {"id": folder["project_id"], "paths": paths})
    assert len(answer["added"]) == 100
    assert {t["status"] for t in _texts(answer).values()} == {"converting"}
    held.set()
    assert jobs.wait_idle(timeout=120)
    listed = _call("folders.files.list", {"id": folder["project_id"]})
    assert {t["status"] for t in _texts(listed).values()} == {"ready"}


def test_the_whole_upload_makes_no_network_request(athena_on, tmp_path, monkeypatch):
    attempts: list[str] = []

    def blocked(name):
        def refuse(*args, **kwargs):
            attempts.append(name)
            raise OSError(f"network blocked in this test ({name})")
        return refuse

    folder = _folder(tmp_path)
    for name in ("connect", "connect_ex", "sendto"):
        monkeypatch.setattr(socket.socket, name, blocked(f"socket.{name}"))
    monkeypatch.setattr(socket, "create_connection", blocked("create_connection"))
    monkeypatch.setattr(socket, "getaddrinfo", blocked("getaddrinfo"))
    _call("folders.files.add", {"id": folder["project_id"],
                                "paths": [_source(tmp_path, "paper.pdf", text_pdf("OFFLINE-PHRASE"))]})
    assert jobs.wait_idle(timeout=60)
    monkeypatch.undo()
    assert attempts == []
    assert "its text: `.athena/text/paper.pdf.md`" in _context(folder)


@pytest.mark.parametrize("athena", [None, {"brand": True, "folders": {"enabled": False}}],
                         ids=["stock hermes", "row F18 off"])
def test_nothing_of_this_shows_or_is_written_when_off(tmp_path, monkeypatch, athena):
    _managed(tmp_path, monkeypatch, athena)
    try:
        folder = _folder(tmp_path)
        answer = _call("folders.files.add", {"id": folder["project_id"],
                                             "paths": [_source(tmp_path, "paper.pdf", text_pdf("A"))]})
        assert jobs.wait_idle(timeout=60)
        assert "text" not in answer["files"][0]
        assert "text" not in _call("folders.files.list", {"id": folder["project_id"]})["files"][0]
        assert sorted(os.listdir(folder["path"])) == ["files"]
    finally:
        managed_scope.invalidate_managed_cache()
