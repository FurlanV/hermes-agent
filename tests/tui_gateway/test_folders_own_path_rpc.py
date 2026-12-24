"""Athena projects (F37 slice 32): ``folders.check``, ``folders.create`` with ``path``, and a project whose folder had
files, over JSON-RPC. The gateway refuses what the dialog refuses."""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import managed_scope
from tests.tui_gateway.test_folders_delete_rpc import _chat, _ids, store
from tui_gateway import server


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    user_home = tmp_path / "home"
    user_home.mkdir()
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


@pytest.fixture
def athena(tmp_path, monkeypatch):
    """An Athena install; call it with the managed ``athena.folders``."""
    managed = tmp_path / "managed"
    managed.mkdir()
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))

    def write(folders=None):
        doc = {"athena": {"brand": True, **({"folders": folders} if folders else {})}}
        (managed / "config.yaml").write_text(json.dumps(doc), encoding="utf-8")
        managed_scope.invalidate_managed_cache()
    write()
    yield write
    managed_scope.invalidate_managed_cache()


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _error(method, params):
    resp = server._methods[method](1, params)
    assert "error" in resp, resp
    return resp["error"]


def _files(root):
    return {os.path.relpath(os.path.join(d, f), root): open(os.path.join(d, f)).read()
            for d, _dirs, names in os.walk(root) for f in names}


@pytest.fixture
def mine(home):
    folder = home / "Mine"
    (folder / "sub").mkdir(parents=True)
    (folder / "a.csv").write_text("1")
    (folder / "sub" / "b.csv").write_text("2")
    (folder / ".hermes.md").write_text("my own")
    return folder


def test_the_check_follows_the_name(home):
    empty = _call("folders.check", {"name": " "})
    assert (empty["state"], empty["ok"], empty["path"], empty["line"]) == ("no_name", False, "", "")
    assert empty["location"] == "~/Documents/Athena" and not empty["locked"]
    named = _call("folders.check", {"name": "Grant: 2027"})
    assert (named["state"], named["ok"]) == ("new", True)
    assert os.path.expanduser(named["path"]) == str(home / "Documents" / "Athena" / "Grant- 2027")
    assert os.listdir(home) == []


def test_the_path_the_check_shows_can_be_sent_back(home):
    shown = _call("folders.check", {"name": "Lab"})["path"]
    made = _call("folders.create", {"name": "Lab", "path": shown})
    assert made["folder"]["path"] == made["project"]["primary_path"] == str(home / "Documents" / "Athena" / "Lab")
    assert made["folder"]["had_files"] is False


def test_what_the_check_refuses_a_direct_create_refuses(home, mine):
    (home / "note.txt").write_text("x")
    _call("folders.create", {"name": "SHANK3 cohorts", "path": str(home / "Work" / "Lab")})
    before = _files(home)
    for path, line in ((str(home / "Work" / "Lab"), "This folder belongs to SHANK3 cohorts."),
                       (str(home / "Work" / "Lab" / "in"), "This folder belongs to SHANK3 cohorts."),
                       (str(home / "Work"), "This folder belongs to SHANK3 cohorts."),
                       ("~", "Choose a folder inside this one."), ("Lab", None),
                       (str(home / "note.txt"), "This is a file, not a folder.")):
        found = _call("folders.check", {"name": "New", "path": path})
        assert not found["ok"] and (line is None or found["line"] == line)
        err = _error("folders.create", {"name": "New", "path": path})
        assert err["code"] == 5063
        assert (err["message"], err["data"]["reason"]) == (found["line"], f"path_{found['state']}")
    assert _files(home) == before and len(_call("projects.list")["projects"]) == 1


def test_a_folder_with_files_through_every_call(athena, mine, home, store):
    before = _files(mine)
    assert _call("folders.check", {"name": "Mine", "path": str(mine)})["state"] == "files"
    made = _call("folders.create", {"name": "Mine", "path": str(mine), "use": True})
    pid = made["project"]["id"]
    assert made["folder"]["had_files"] is True
    listed = _call("folders.files.list", {"id": pid})
    assert [f["path"] for f in listed["files"]] == ["a.csv", "sub/b.csv"] and listed["more"] is False
    assert not any("text" in f for f in listed["files"])
    _call("folders.instructions.set", {"id": pid, "instructions": "Answer in French."})
    _call("folders.prepare", {"id": pid})
    _call("folders.update", {"id": pid, "name": "Renamed"})
    assert _files(mine) == before and sorted(os.listdir(mine)) == [".hermes.md", "a.csv", "sub"]

    (home / "a.csv").write_text("new")
    added = _call("folders.files.add", {"id": pid, "paths": [str(home / "a.csv")]})
    assert [f["path"] for f in added["added"]] == ["a 2.csv"]
    assert _files(mine) == {**before, "a 2.csv": "new"}

    err = _error("folders.files.remove", {"id": pid, "path": "a.csv"})
    assert (err["code"], err["data"]["reason"]) == (5063, "own_folder")
    _chat(store, "in-mine", mine)
    err = _error("folders.delete", {"id": pid, "delete_files": True})
    assert (err["code"], err["data"]["reason"]) == (5063, "delete_refused")
    assert "in-mine" in _ids(store) and [p["id"] for p in _call("projects.list")["projects"]] == [pid]

    done = _call("folders.delete", {"id": pid})
    assert done["removed_path"] is None and done["deleted_sessions"] == []
    assert _files(mine) == {**before, "a 2.csv": "new"} and "in-mine" in _ids(store)


def test_a_locked_location_refuses_another_path(athena, home, mine):
    athena({"location": str(home / "Shared")})
    shown = _call("folders.check", {"name": "Lab"})
    assert shown["locked"] and os.path.expanduser(shown["path"]) == str(home / "Shared" / "Lab")
    for path in (str(home / "Elsewhere"), str(mine), str(home / "Shared" / "Other name"), "~"):
        found = _call("folders.check", {"name": "Lab", "path": path})
        assert (found["state"], found["ok"]) == ("location_locked", False)
        err = _error("folders.create", {"name": "Lab", "path": path})
        assert (err["code"], err["data"]["reason"]) == (5063, "location_locked")
    assert sorted(os.listdir(home)) == ["Mine"]
    assert _call("folders.create", {"name": "Lab", "path": shown["path"]})["folder"]["path"] == str(
        home / "Shared" / "Lab")


def test_a_location_that_cannot_be_used_is_an_answer(athena, home):
    (home / "file").write_text("x")
    athena({"location": str(home / "file")})
    found = _call("folders.check", {"name": "Lab"})
    assert (found["state"], found["ok"]) == ("location_unwritable", False)
    assert "Where project folders are kept" in found["line"]
