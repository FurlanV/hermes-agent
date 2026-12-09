"""Athena folders (F18 slice 13): ``folders.delete``, with or without the folder's files and chats."""

from __future__ import annotations

import os
import sys

import pytest

from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_seed import seed_messages, seed_session
from tui_gateway import server


def _call(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _error(method, params):
    resp = server._methods[method](1, params)
    assert "error" in resp, resp
    return resp["error"]


@pytest.fixture
def store(tmp_path, monkeypatch):
    """The launch profile's chat store, as ``session.delete`` and the folder delete reach it."""
    with open_persistence(profile_scope(home=tmp_path / "state")) as db:
        monkeypatch.setattr(server, "_get_db", lambda: db)
        yield db


def _chat(store, sid, cwd):
    seed_session(store, sid, "desktop", cwd=str(cwd))
    seed_messages(store, sid, {"role": "user", "content": f"hello from {sid}"})


def _ids(store) -> set[str]:
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    rows = store.sessions.list_sessions(SessionQuery(include_archived=True), SessionWindow(limit=None, offset=0))
    return {r.session.session_id for r in rows}


def _folder(tmp_path, name="Lab"):
    return _call("folders.create", {"name": name, "location": str(tmp_path / "Athena")})["folder"]


def test_delete_with_files_and_chats_removes_both(tmp_path, store):
    folder, other = _folder(tmp_path), _folder(tmp_path, "Other")
    os.makedirs(os.path.join(folder["path"], "files", "sub"))
    _chat(store, "in-folder", folder["path"])
    _chat(store, "in-sub", os.path.join(folder["path"], "files", "sub"))
    _chat(store, "in-other", other["path"])
    _chat(store, "sibling-prefix", folder["path"] + " 2")  # "Lab 2" is not under "Lab"
    _chat(store, "home", tmp_path)

    done = _call("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert sorted(done["deleted_sessions"]) == ["in-folder", "in-sub"]
    assert done["removed_path"] == folder["path"] and done["deleted"] == folder["project_id"]
    assert [p["id"] for p in done["projects"]] == [other["project_id"]]
    assert not os.path.exists(folder["path"])
    assert os.path.isdir(other["path"])
    assert _ids(store) == {"in-other", "sibling-prefix", "home"}
    assert [f["project_id"] for f in _call("folders.list")["folders"]] == [other["project_id"]]


def test_delete_without_files_keeps_the_disk_folder_and_the_chats(tmp_path, store):
    folder = _folder(tmp_path)
    _chat(store, "in-folder", folder["path"])

    done = _call("folders.delete", {"id": folder["project_id"]})

    assert done["deleted_sessions"] == [] and done["removed_path"] is None
    assert done["projects"] == []
    assert os.path.isdir(os.path.join(folder["path"], "files"))
    assert _ids(store) == {"in-folder"}
    # With the project gone the chat's working folder belongs to no project: it is listed under Home.
    assert _call("projects.for_cwd", {"cwd": folder["path"]})["project"] is None


def test_a_project_from_an_existing_disk_folder_is_not_deleted_here(tmp_path, store):
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "thesis.docx").write_text("mine")
    project = _call("projects.create", {"name": "Mine", "folders": [str(mine)]})["project"]
    _chat(store, "mine-chat", mine)

    assert _error("folders.delete", {"id": project["id"], "delete_files": True})["code"] == 5063
    assert (mine / "thesis.docx").read_text() == "mine"
    assert _ids(store) == {"mine-chat"}
    assert [p["id"] for p in _call("projects.list")["projects"]] == [project["id"]]


def test_an_open_chat_is_closed_then_deleted(tmp_path, store, monkeypatch):
    folder = _folder(tmp_path)
    _chat(store, "live-chat", folder["path"])
    monkeypatch.setitem(server._sessions, "rt-1", {"session_key": "live-chat"})
    closed: list[str] = []

    def close(sid, **_kwargs):
        closed.append(sid)
        server._sessions.pop(sid, None)
        return True

    monkeypatch.setattr(server, "_close_session_by_id", close)

    done = _call("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert closed == ["rt-1"] and done["deleted_sessions"] == ["live-chat"]
    assert _ids(store) == set() and not os.path.exists(folder["path"])


def test_a_chat_the_store_refuses_stops_the_delete_before_any_file_goes(tmp_path, store, monkeypatch):
    folder = _folder(tmp_path)
    _chat(store, "guarded", folder["path"])
    monkeypatch.setitem(server._methods, "session.delete",
                        lambda rid, params: {"error": {"code": 4023, "message": "cannot delete an active session"}})

    err = _error("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert err["code"] == 5061
    assert os.path.isdir(folder["path"])
    assert _ids(store) == {"guarded"}
    assert [f["project_id"] for f in _call("folders.list")["folders"]] == [folder["project_id"]]


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_a_link_in_place_of_the_folder_closes_and_deletes_nothing(tmp_path, store, monkeypatch):
    folder = _folder(tmp_path)
    precious = tmp_path / "precious"
    precious.mkdir()
    (precious / "thesis.docx").write_text("years of work")
    _chat(store, "in-folder", folder["path"])
    os.rename(folder["path"], tmp_path / "moved")
    os.symlink(precious, folder["path"])
    monkeypatch.setitem(server._sessions, "rt-1", {"session_key": "in-folder"})
    closed: list[str] = []
    monkeypatch.setattr(server, "_close_session_by_id", lambda sid, **_kw: closed.append(sid) or True)

    err = _error("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert err["code"] == 5063 and err["data"]["reason"] == "delete_refused"
    assert closed == []
    assert _ids(store) == {"in-folder"}
    assert (precious / "thesis.docx").read_text() == "years of work"
    assert [f["project_id"] for f in _call("folders.list")["folders"]] == [folder["project_id"]]


def test_a_tampered_path_deletes_nothing(tmp_path, store):
    folder = _folder(tmp_path)
    precious = tmp_path / "precious"
    precious.mkdir()
    (precious / "keep.txt").write_text("keep")
    _chat(store, "in-folder", folder["path"])
    from hermes_cli import projects_db as pdb
    with pdb.connect_closing() as conn:
        conn.execute("UPDATE athena_managed_folders SET path = ? WHERE project_id = ?",
                     (str(precious), folder["project_id"]))
        conn.commit()

    err = _error("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert err["code"] == 5063 and err["data"]["reason"] == "delete_refused"
    assert (precious / "keep.txt").read_text() == "keep"
    assert _ids(store) == {"in-folder"}


def test_a_gone_disk_folder_can_be_deleted_with_its_chats(tmp_path, store):
    folder = _folder(tmp_path)
    _chat(store, "in-folder", folder["path"])
    os.rename(folder["path"], tmp_path / "away")

    done = _call("folders.delete", {"id": folder["project_id"], "delete_files": True})

    assert done["deleted_sessions"] == ["in-folder"] and done["removed_path"] is None
    assert os.path.isdir(tmp_path / "away")
    assert not os.path.exists(folder["path"])
