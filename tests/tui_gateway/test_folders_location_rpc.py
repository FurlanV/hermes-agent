"""Athena folders (F18 slice 07): ``folders.location`` and ``folders.set_location``."""

from __future__ import annotations

import os

import pytest

from tui_gateway import server


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


@pytest.fixture(autouse=True)
def _home(tmp_path, monkeypatch):
    user_home = tmp_path / "home"
    user_home.mkdir()
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


def test_location_answers_the_default(_home):
    loc = _call("folders.location")
    assert loc == {"location": "~/Documents/Athena", "path": str(_home / "Documents" / "Athena"),
                   "source": "default", "locked": False, "default": "~/Documents/Athena",
                   "setting": "Where project folders are kept"}


def test_set_location_moves_where_the_next_folder_is_made(tmp_path):
    first = _call("folders.create", {"name": "First"})["folder"]
    loc = _call("folders.set_location", {"location": str(tmp_path / "New place")})
    assert (loc["source"], loc["path"]) == ("user", str(tmp_path / "New place"))
    second = _call("folders.create", {"name": "Second"})["folder"]
    assert os.path.dirname(second["path"]) == str(tmp_path / "New place")
    assert os.path.isdir(first["path"])
    assert _call("projects.for_cwd", {"cwd": first["path"]})["project"]["id"] == first["project_id"]
    assert _call("folders.set_location", {"location": None})["source"] == "default"


def test_a_relative_location_is_refused():
    resp = server._methods["folders.set_location"](1, {"location": "relative"})
    assert resp["error"]["code"] == 5063
    assert "Where project folders are kept" in resp["error"]["message"]
    assert _call("folders.location")["source"] == "default"


def test_an_unwritable_location_names_the_setting(tmp_path):
    blocker = tmp_path / "a-file"
    blocker.write_text("x")
    _call("folders.set_location", {"location": str(blocker)})
    resp = server._methods["folders.create"](1, {"name": "A"})
    assert resp["error"]["code"] == 5063
    assert "Where project folders are kept" in resp["error"]["message"]
    assert resp["error"]["data"]["source"] == "user"
    assert _call("projects.list")["projects"] == []
