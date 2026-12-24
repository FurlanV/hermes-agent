"""Athena folders (F18 slice 08): ``folders.files.*``, a managed folder's files over JSON-RPC."""

from __future__ import annotations

import os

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


def test_add_list_and_remove(tmp_path):
    folder = _folder(tmp_path)
    src = tmp_path / "src"
    src.mkdir()
    (src / "notes.docx").write_text("word")
    (src / "table.csv").write_text("a,b\n")

    added = _call("folders.files.add", {"id": folder["project_id"], "paths": [str(src / "notes.docx"),
                                                                             str(src / "table.csv")]})
    assert added["failed"] == []
    assert [f["path"] for f in added["files"]] == ["notes.docx", "table.csv"]
    assert {f["name"]: f["size"] for f in added["files"]} == {"notes.docx": 4, "table.csv": 4}
    assert os.path.isfile(os.path.join(folder["path"], "files", "table.csv"))

    listed = _call("folders.files.list", {"id": folder["project_id"]})
    assert listed["folder"]["project_id"] == folder["project_id"]
    assert [f["path"] for f in listed["files"]] == ["notes.docx", "table.csv"]

    left = _call("folders.files.remove", {"id": folder["project_id"], "path": "notes.docx"})
    assert [f["path"] for f in left["files"]] == ["table.csv"]
    assert (src / "notes.docx").read_text() == "word"


def test_a_failed_copy_is_named_in_the_answer(tmp_path):
    folder = _folder(tmp_path)
    added = _call("folders.files.add", {"id": folder["project_id"], "paths": [str(tmp_path / "gone.pdf")]})
    assert added["failed"] == [{"name": "gone.pdf", "source": str(tmp_path / "gone.pdf"), "reason": "not found"}]
    assert added["files"] == []


def test_a_project_from_an_existing_disk_folder_gets_no_files(tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    project = _call("projects.create", {"name": "Mine", "folders": [str(mine)]})["project"]
    (tmp_path / "a.txt").write_text("x")

    for method, extra in (("folders.files.list", {}), ("folders.files.add", {"paths": [str(tmp_path / "a.txt")]}),
                          ("folders.files.remove", {"path": "a.txt"})):
        assert _error(method, {"id": project["id"], **extra})["code"] == 5063
    assert os.listdir(mine) == []


def test_a_bad_path_list_is_refused(tmp_path):
    folder = _folder(tmp_path)
    assert _error("folders.files.add", {"id": folder["project_id"], "paths": []})["code"] == 5063
    assert _error("folders.files.add", {"id": folder["project_id"], "paths": "x"})["code"] == 5063


def test_remove_outside_files_is_refused(tmp_path):
    folder = _folder(tmp_path)
    (tmp_path / "Athena" / "keep.txt").write_text("keep")
    err = _error("folders.files.remove", {"id": folder["project_id"], "path": "../../keep.txt"})
    assert err["code"] == 5063 and err["data"]["reason"] == "bad_path"
    assert (tmp_path / "Athena" / "keep.txt").exists()
