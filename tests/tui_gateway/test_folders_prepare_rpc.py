"""Athena folders (F18 slice 32): ``folders.prepare``, called by the Desktop before a chat moves into a managed folder.

It looks at ``files/`` and writes the folder's context file again, so the prompt hermes rebuilds at the moved chat's
next turn reads it as it is now; it answers as ``folders.files.list`` (``status: missing`` for a gone disk folder).
"""

from __future__ import annotations

import json
import os
import shutil

import pytest

from hermes_cli import managed_scope
from tui_gateway import server

HAND = "HAND-WRITTEN-9931: answer only in Latin."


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


def _folder(tmp_path, name="Lab"):
    return _call("folders.create", {"name": name, "location": str(tmp_path / "Athena")})["folder"]


def _context_path(folder):
    return os.path.join(folder["path"], ".hermes.md")


def test_prepare_writes_the_context_file_again_and_lists_the_files(athena_on, tmp_path):
    folder = _folder(tmp_path)
    with open(os.path.join(folder["path"], "files", "by hand.csv"), "w") as handle:
        handle.write("a,b\n")  # put there by hand: no RPC wrote the context file since
    with open(_context_path(folder), "w") as handle:
        handle.write(HAND)
    listed = _call("folders.prepare", {"id": folder["project_id"]})
    assert listed["status"] == "ok" and [f["path"] for f in listed["files"]] == ["by hand.csv"]
    with open(_context_path(folder)) as handle:
        text = handle.read()
    assert HAND not in text and "`files/by hand.csv`" in text


def test_a_gone_disk_folder_is_reported_and_not_made_again(athena_on, tmp_path):
    folder = _folder(tmp_path)
    shutil.rmtree(folder["path"])
    assert _call("folders.prepare", {"id": folder["project_id"]})["status"] == "missing"
    assert not os.path.exists(folder["path"])


def test_a_project_made_from_an_existing_disk_folder_is_refused(athena_on, tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    project = _call("projects.create", {"name": "Mine", "folders": [str(mine)]})["project"]
    resp = server._methods["folders.prepare"](1, {"id": project["id"]})
    assert resp["error"]["code"] == 5063
    assert os.listdir(mine) == []


def test_nothing_is_written_in_a_stock_hermes(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, None)
    folder = _folder(tmp_path)
    assert _call("folders.prepare", {"id": folder["project_id"]})["status"] == "ok"
    assert not os.path.exists(_context_path(folder))
    managed_scope.invalidate_managed_cache()
