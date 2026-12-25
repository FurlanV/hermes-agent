"""Athena folders (F18 slice 31): files the user arranged under a folder's ``files/`` by hand (Finder, Explorer) are
listed, converted and known to new chats; a file moved by hand keeps its text copy; nothing outside the folder's own
disk folder is read, converted or deleted, including through a link."""

from __future__ import annotations

import json
import os
import shutil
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


def _by_hand(folder, path, data: bytes) -> str:
    full = os.path.join(folder["path"], "files", *path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as handle:
        handle.write(data)
    return full


def _list(folder) -> dict:
    return {f["path"]: f.get("text") for f in _call("folders.files.list", {"id": folder["project_id"]})["files"]}


def _context(folder) -> str:
    with open(os.path.join(folder["path"], ".hermes.md"), encoding="utf-8") as handle:
        return handle.read()


def _copy(folder, path) -> str:
    return os.path.join(folder["path"], *texts.markdown_path(path).split("/"))


def test_a_pdf_copied_by_hand_into_a_new_sub_folder_is_listed_and_converted(athena_on, tmp_path):
    folder = _folder(tmp_path)
    _by_hand(folder, "2026/spring/survey.pdf", text_pdf("HAND-PHRASE-63"))
    assert _list(folder)["2026/spring/survey.pdf"]["status"] in ("converting", "ready")  # the page opened
    assert jobs.wait_idle(timeout=60)
    assert _list(folder)["2026/spring/survey.pdf"]["status"] == "ready"
    assert os.path.isfile(_copy(folder, "2026/spring/survey.pdf"))
    assert "its text: `.athena/text/2026/spring/survey.pdf.md`" in _context(folder)
    found = json.loads(search_tool("HAND-PHRASE-63", path=os.path.join(folder["path"], ".athena", "text"),
                                   task_id="f18-s31"))
    assert found["total_count"] >= 1


def test_a_file_moved_by_hand_keeps_its_copy_at_the_matching_path_and_none_is_left(athena_on, tmp_path):
    folder = _folder(tmp_path)
    old = _by_hand(folder, "drafts/report.pdf", text_pdf("MOVED-PHRASE"))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    new = os.path.join(folder["path"], "files", "final", "report.pdf")
    os.makedirs(os.path.dirname(new))
    shutil.move(old, new)  # keeps the file's time, as Finder and Explorer do
    listed = _list(folder)
    assert listed == {"final/report.pdf": {"status": "ready", "markdown": ".athena/text/final/report.pdf.md",
                                           "no_text_pages": []}}  # moved, not converted again
    assert os.path.isfile(_copy(folder, "final/report.pdf"))
    assert not os.path.exists(_copy(folder, "drafts/report.pdf"))
    assert not os.path.exists(os.path.join(folder["path"], ".athena", "text", "drafts"))
    assert jobs.wait_idle(timeout=60)
    assert "drafts" not in _context(folder) and "`.athena/text/final/report.pdf.md`" in _context(folder)


def test_a_file_renamed_by_hand_gets_its_copy_under_the_new_name(athena_on, tmp_path):
    folder = _folder(tmp_path)
    old = _by_hand(folder, "a.pdf", text_pdf("RENAMED"))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    os.rename(old, os.path.join(folder["path"], "files", "b.pdf"))
    assert _list(folder)["b.pdf"]["status"] == "ready"
    assert not os.path.exists(_copy(folder, "a.pdf"))


def test_a_file_deleted_by_hand_loses_its_copy_and_leaves_the_context_file(athena_on, tmp_path):
    folder = _folder(tmp_path)
    full = _by_hand(folder, "gone.pdf", text_pdf("GONE"))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    os.unlink(full)
    assert _list(folder) == {}
    assert not os.path.exists(_copy(folder, "gone.pdf"))
    assert "gone.pdf" not in _context(folder)


def test_a_file_replaced_by_hand_with_a_newer_one_is_converted_again(athena_on, tmp_path):
    folder = _folder(tmp_path)
    full = _by_hand(folder, "paper.pdf", text_pdf("FIRST-VERSION"))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    _by_hand(folder, "paper.pdf", text_pdf("SECOND-VERSION", "WITH-A-PAGE-MORE"))
    stat = os.stat(full)
    os.utime(full, (stat.st_atime, stat.st_mtime + 10))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    with open(_copy(folder, "paper.pdf"), encoding="utf-8") as handle:
        copy = handle.read()
    assert "SECOND-VERSION" in copy and "FIRST-VERSION" not in copy


def test_a_hundred_files_copied_in_at_once_are_listed_at_once(athena_on, tmp_path, held):
    folder = _folder(tmp_path)
    pdf = text_pdf("MANY")
    for n in range(100):
        _by_hand(folder, f"batch/paper {n:03}.pdf", pdf)
    listed = _list(folder)
    assert len(listed) == 100 and {t["status"] for t in listed.values()} == {"converting"}
    held.set()
    assert jobs.wait_idle(timeout=120)
    assert {t["status"] for t in _list(folder).values()} == {"ready"}


def test_nothing_outside_the_disk_folder_is_read_converted_or_deleted(athena_on, tmp_path):
    folder = _folder(tmp_path)
    outside = tmp_path / "outside"
    (outside / "papers").mkdir(parents=True)
    (outside / "papers" / "secret.pdf").write_bytes(text_pdf("SECRET"))
    (outside / "lone.pdf").write_bytes(text_pdf("LONE"))
    os.symlink(outside / "papers", os.path.join(folder["path"], "files", "linked-dir"))
    os.symlink(outside / "lone.pdf", os.path.join(folder["path"], "files", "linked.pdf"))
    assert _list(folder) == {}
    assert jobs.wait_idle(timeout=60)
    assert not os.path.exists(os.path.join(folder["path"], ".athena"))
    # A copy directory that leads outside: a deleted file's copy there is not deleted.
    full = _by_hand(folder, "kept.pdf", text_pdf("KEPT"))
    _list(folder)
    assert jobs.wait_idle(timeout=60)
    text_dir = os.path.join(folder["path"], ".athena", "text")
    shutil.rmtree(text_dir)
    (outside / "fake-text").mkdir()
    (outside / "fake-text" / "kept.pdf.md").write_text("not Athena's")
    os.symlink(outside / "fake-text", text_dir)
    os.unlink(full)
    assert _list(folder) == {}
    assert (outside / "fake-text" / "kept.pdf.md").read_text() == "not Athena's"
    assert sorted(os.listdir(outside)) == ["fake-text", "lone.pdf", "papers"]


@pytest.mark.parametrize("athena", [None, {"brand": True, "folders": {"enabled": False}}],
                         ids=["stock hermes", "row F18 off"])
def test_nothing_is_converted_when_off(tmp_path, monkeypatch, athena):
    _managed(tmp_path, monkeypatch, athena)
    try:
        folder = _folder(tmp_path)
        _by_hand(folder, "paper.pdf", text_pdf("A"))
        assert _list(folder) == {"paper.pdf": None}
        assert jobs.wait_idle(timeout=60)
        assert sorted(os.listdir(folder["path"])) == ["files"]
    finally:
        managed_scope.invalidate_managed_cache()
