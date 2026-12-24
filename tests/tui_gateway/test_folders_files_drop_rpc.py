"""Athena folders (F18 slice 09): a dropped directory over ``folders.files.add``."""

from __future__ import annotations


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


def test_a_dropped_directory_arrives_with_its_sub_folders(tmp_path):
    folder = _folder(tmp_path)
    tree = tmp_path / "Survey" / "raw"
    tree.mkdir(parents=True)
    (tree / "w1.csv").write_text("1")
    added = _call("folders.files.add", {"id": folder["project_id"], "paths": [str(tmp_path / "Survey")]})
    assert [f["path"] for f in added["added"]] == ["Survey/raw/w1.csv"]
