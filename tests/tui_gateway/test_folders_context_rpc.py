"""Athena folders (F18 slice 10): the ``folders.*`` RPCs write the folder's ``.hermes.md`` again when it changes."""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import managed_scope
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
    managed_scope.invalidate_managed_cache()


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _context(folder) -> str:
    with open(os.path.join(folder["path"], ".hermes.md")) as handle:
        return handle.read()


def test_create_add_and_remove_write_the_file(athena_on, tmp_path):
    folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]
    assert "# Folder: Lab" in _context(folder) and "No files yet." in _context(folder)
    src = tmp_path / "src"
    src.mkdir()
    (src / "notes.docx").write_text("word")
    _call("folders.files.add", {"id": folder["project_id"], "paths": [str(src / "notes.docx")]})
    assert "`files/notes.docx` (4 B, Word document)" in _context(folder)
    _call("folders.files.remove", {"id": folder["project_id"], "path": "notes.docx"})
    assert "notes.docx" not in _context(folder)


def test_the_context_file_is_not_listed_as_a_folder_file(athena_on, tmp_path):
    folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]
    assert _call("folders.files.list", {"id": folder["project_id"]})["files"] == []


def test_nothing_is_written_in_a_stock_hermes(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, None)
    folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]
    assert sorted(os.listdir(folder["path"])) == ["files"]


def test_nothing_is_written_with_row_f18_off(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True, "folders": {"enabled": False}})
    try:
        folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]
        assert sorted(os.listdir(folder["path"])) == ["files"]
    finally:
        managed_scope.invalidate_managed_cache()
