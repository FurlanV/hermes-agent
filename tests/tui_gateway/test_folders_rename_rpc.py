"""Athena folders (F18 slice 28): rename a folder without moving it (``folders.update``).

A chat belongs to a folder because its working folder is under the folder's disk folder, so a rename changes the name
in the store only. Upstream's ``projects.update`` already leaves the disk alone (checked here too); ``folders.update``
does the same and then writes the folder's context file with the new name.
"""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import managed_scope
from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_seed import seed_messages, seed_session
from tui_gateway import server


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text(json.dumps({"athena": {"brand": True}}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    yield
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def store(tmp_path, monkeypatch):
    with open_persistence(profile_scope(home=tmp_path / "state")) as db:
        monkeypatch.setattr(server, "_get_db", lambda: db)
        yield db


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


def _chat(store, sid, cwd):
    seed_session(store, sid, "desktop", cwd=str(cwd))
    seed_messages(store, sid, {"role": "user", "content": f"hello from {sid}"})


def _tree_node(project_id):
    return next(p for p in _call("projects.tree")["projects"] if p["id"] == project_id)


def test_upstream_rename_leaves_the_disk_folder_alone(tmp_path):
    folder = _folder(tmp_path)
    before = sorted(os.listdir(tmp_path / "Athena"))
    project = _call("projects.update", {"id": folder["project_id"], "name": "Renamed"})["project"]
    assert project["name"] == "Renamed" and project["primary_path"] == folder["path"]
    assert sorted(os.listdir(tmp_path / "Athena")) == before == ["Lab"]


def test_rename_keeps_the_disk_folder_files_and_chats(athena_on, tmp_path, store):
    folder = _folder(tmp_path)
    os.makedirs(os.path.join(folder["path"], "files", "2026"))
    with open(os.path.join(folder["path"], "files", "2026", "a.docx"), "w") as handle:
        handle.write("x")
    _chat(store, "chat-1", folder["path"])
    _chat(store, "chat-2", folder["path"])
    before = _tree_node(folder["project_id"])

    project = _call("folders.update", {"id": folder["project_id"], "name": "Spring survey"})["project"]

    assert project["name"] == "Spring survey"
    assert project["primary_path"] == folder["path"]  # a new chat in the folder starts here, as before
    assert os.path.basename(folder["path"]) == "Lab" and os.path.isdir(folder["path"])
    assert sorted(os.listdir(tmp_path / "Athena")) == ["Lab"]
    listed = _call("folders.files.list", {"id": folder["project_id"]})
    assert [f["path"] for f in listed["files"]] == ["2026/a.docx"]
    after = _tree_node(folder["project_id"])
    assert after["label"] == "Spring survey"
    assert after["sessionCount"] == before["sessionCount"] == 2
    assert set(_call("projects.tree")["scoped_session_ids"]) == {"chat-1", "chat-2"}
    with open(os.path.join(folder["path"], ".hermes.md")) as handle:
        text = handle.read()
    assert "# Folder: Spring survey" in text and "Lab" not in text


def test_rename_to_another_folders_name_shares_nothing(athena_on, tmp_path):
    lab, other = _folder(tmp_path, "Lab"), _folder(tmp_path, "Other")
    with open(os.path.join(other["path"], "files", "only-other.pdf"), "w") as handle:
        handle.write("x")
    _call("folders.update", {"id": lab["project_id"], "name": "Other"})

    names = {p["id"]: p["name"] for p in _call("projects.list")["projects"]}
    assert names[lab["project_id"]] == names[other["project_id"]] == "Other"
    assert lab["path"] != other["path"]
    assert _call("folders.files.list", {"id": lab["project_id"]})["files"] == []
    assert [f["path"] for f in _call("folders.files.list", {"id": other["project_id"]})["files"]] == ["only-other.pdf"]
    with open(os.path.join(lab["path"], ".hermes.md")) as handle:
        assert "only-other.pdf" not in handle.read()


def test_a_project_from_an_existing_disk_folder_renames_as_upstream(athena_on, tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    project = _call("projects.create", {"name": "Mine", "folders": [str(mine)], "primary_path": str(mine)})["project"]
    renamed = _call("folders.update", {"id": project["id"], "name": "Mine renamed", "color": "#ff0000"})["project"]
    assert renamed["name"] == "Mine renamed" and renamed["color"] == "#ff0000"
    assert renamed["primary_path"] == str(mine)
    assert os.listdir(mine) == []  # nothing written into a directory Athena does not own


def test_an_empty_name_or_an_unknown_project_is_refused(athena_on, tmp_path):
    folder = _folder(tmp_path)
    assert _error("folders.update", {"id": folder["project_id"], "name": "  "})["code"] == 5063
    assert _error("folders.update", {"id": "p_nope", "name": "X"})["code"] == 5063
    assert _call("projects.get", {"id": folder["project_id"]})["project"]["name"] == "Lab"
