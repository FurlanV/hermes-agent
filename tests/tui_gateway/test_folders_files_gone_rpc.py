"""Athena folders (F18 slice 30): ``folders.files.*`` for a managed folder whose disk folder is gone."""

from __future__ import annotations

import os
import shutil

from tui_gateway import server


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _error(method, params):
    resp = server._methods[method](1, params)
    assert "error" in resp, resp
    return resp["error"]


def _folder(tmp_path, name="Lab"):
    return _call("folders.create", {"name": name, "location": str(tmp_path / "Athena")})["folder"]


def test_a_gone_disk_folder_says_so_and_refuses_files(tmp_path):
    folder = _folder(tmp_path)
    (tmp_path / "a.txt").write_text("x")
    shutil.rmtree(folder["path"])

    listed = _call("folders.files.list", {"id": folder["project_id"]})
    assert listed["status"] == "missing" and listed["files"] == []
    assert listed["folder"]["path"] == folder["path"]

    err = _error("folders.files.add", {"id": folder["project_id"], "paths": [str(tmp_path / "a.txt")]})
    assert err["code"] == 5063
    assert err["data"] == {"reason": "folder_missing", "path": folder["path"]}
    assert not os.path.exists(folder["path"])  # opening it or adding made nothing at the old path

    # The project and its listing stay: the user can still remove it, which deletes nothing on disk.
    assert [p["id"] for p in _call("projects.list")["projects"]] == [folder["project_id"]]
    _call("projects.delete", {"id": folder["project_id"]})
    assert os.listdir(tmp_path / "Athena") == []


def test_the_folder_works_again_when_its_disk_folder_is_back(tmp_path):
    folder = _folder(tmp_path)
    os.rename(folder["path"], tmp_path / "away")
    assert _call("folders.files.list", {"id": folder["project_id"]})["status"] == "missing"
    os.rename(tmp_path / "away", folder["path"])
    assert _call("folders.files.list", {"id": folder["project_id"]})["status"] == "ok"


def test_a_lost_files_directory_is_made_again(tmp_path):
    folder = _folder(tmp_path)
    os.rmdir(os.path.join(folder["path"], "files"))
    assert _call("folders.files.list", {"id": folder["project_id"]})["status"] == "ok"
    assert os.path.isdir(os.path.join(folder["path"], "files"))
