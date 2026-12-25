"""Athena folders (F18 slice 05): the ``folders.*`` JSON-RPC methods beside ``projects.*``."""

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


def test_create_makes_a_managed_folder_that_projects_list_shows(tmp_path):
    created = _call("folders.create", {"name": "Grant: 2027", "location": str(tmp_path), "use": True})

    project, folder = created["project"], created["folder"]
    assert project["name"] == "Grant: 2027"
    assert folder["project_id"] == project["id"]
    assert project["primary_path"] == folder["path"] == str(tmp_path / "Grant- 2027")
    assert os.path.isdir(os.path.join(folder["path"], "files"))

    listed = _call("projects.list")
    assert [p["id"] for p in listed["projects"]] == [project["id"]]
    assert listed["active_id"] == project["id"]
    assert [f["project_id"] for f in _call("folders.list")["folders"]] == [project["id"]]


def test_a_new_chat_in_the_folder_resolves_to_it(tmp_path):
    folder = _call("folders.create", {"name": "Lab", "location": str(tmp_path)})["folder"]
    owner = _call("projects.for_cwd", {"cwd": folder["path"]})
    assert owner["project"]["id"] == folder["project_id"]


def test_the_same_name_twice_gives_two_folders(tmp_path):
    a = _call("folders.create", {"name": "Lab", "location": str(tmp_path)})["folder"]
    b = _call("folders.create", {"name": "Lab", "location": str(tmp_path)})["folder"]
    assert a["path"] != b["path"] and a["project_id"] != b["project_id"]


def test_projects_create_is_unchanged_and_not_managed(tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    made = _call("projects.create", {"name": "Mine", "folders": [str(mine)]})["project"]
    assert made["primary_path"] == str(mine)
    [folder] = _call("folders.list")["folders"]
    assert (folder["project_id"], folder["path"], folder["had_files"]) == (made["id"], str(mine), True)
    assert os.listdir(mine) == []  # nothing written into a folder the user picked


def test_an_unwritable_location_answers_with_the_setting_and_no_project(tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("x")
    err = _error("folders.create", {"name": "A", "location": str(blocker)})
    assert err["code"] == 5063
    assert "Where project folders are kept" in err["message"]
    assert err["data"]["reason"] == "location_unwritable"
    assert err["data"]["setting"] == "Where project folders are kept"
    assert _call("projects.list")["projects"] == []


def test_folders_and_a_primary_path_are_refused(tmp_path):
    err = _error("folders.create", {"name": "A", "location": str(tmp_path), "folders": [str(tmp_path)]})
    assert err["code"] == 5063
    assert _call("projects.list")["projects"] == []


def test_the_desktop_create_shape_is_accepted(tmp_path):
    # createProject sends projects.create's keys, with folders empty.
    created = _call("folders.create", {"name": "B", "location": str(tmp_path), "folders": [], "use": False})
    assert created["project"]["name"] == "B"
