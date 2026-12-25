"""Athena folders (F18 slice 33): the agent's ``desktop_project`` tool makes a managed folder when given no path.

The tool is called as the model calls it (``registry.dispatch``). A live chat is a TUI-gateway session wired through the
gateway's real workspace callback (as ``tests/tools/test_project_tools.py`` does); with no callback (the CLI) nothing
moves.
"""

from __future__ import annotations

import json
import os
import threading
from http.server import HTTPServer

import pytest

from hermes_cli import athena_folder_agent as agent_folder
from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from tools import project_tools, terminal_tool
from tools.registry import registry


def _managed(tmp_path, monkeypatch, athena):
    managed = tmp_path / "managed"
    managed.mkdir(exist_ok=True)
    (managed / "config.yaml").write_text(json.dumps({"athena": athena}) if athena is not None else "{}")
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def home(tmp_path, monkeypatch):
    """``~`` is a throwaway directory, so the default folders location is ``<it>/Documents/Athena``."""
    path = tmp_path / "home"
    path.mkdir()
    monkeypatch.setenv("HOME", str(path))
    monkeypatch.setenv("USERPROFILE", str(path))
    return path


@pytest.fixture
def athena_on(tmp_path, monkeypatch, home):
    _managed(tmp_path, monkeypatch, {"brand": True})
    yield
    managed_scope.invalidate_managed_cache()


@pytest.fixture(autouse=True)
def _reset_managed_cache():
    yield
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def gui_sessions(monkeypatch):
    """Live chats wired through the TUI gateway's real workspace callback."""
    monkeypatch.setattr("hermes_cli.banner.prefetch_update_check", lambda: None)
    from tui_gateway import server

    monkeypatch.setattr(server, "_sessions", {})
    monkeypatch.setattr(terminal_tool, "_task_env_overrides", {})
    monkeypatch.setattr(server, "_emit", lambda *a, **k: None)
    monkeypatch.setattr(server, "_persist_session_cwd_and_schedule_git_meta", lambda *a, **k: None)
    project_tools.set_project_workspace_callback(server._apply_project_workspace)

    def open_session(key, cwd=""):
        session = {"session_key": key, "cwd": cwd, "source": "desktop"}
        server._sessions[f"sid-{key}"] = session
        server._register_session_cwd(session)
        return session

    try:
        yield open_session
    finally:
        project_tools.set_project_workspace_callback(None)


def _tool(action, task_id=None, **args):
    return json.loads(registry.dispatch("desktop_project", {"action": action, **args}, task_id=task_id))


def _rpc(method, params):
    from tui_gateway import server
    resp = server._methods[method](1, params)
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def test_create_with_no_path_makes_a_managed_folder_and_moves_the_chat(athena_on, home, gui_sessions, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    chat = gui_sessions("chat-a", str(outside))
    made = _tool("create", "chat-a", name="Spring survey")
    assert made["success"] is True and made["name"] == "Spring survey"
    path = made["primary_path"]
    assert path == str(home / "Documents" / "Athena" / "Spring survey")
    with pdb.connect_closing() as conn:
        folder = af.managed_folder(conn, made["id"])
    assert folder is not None and folder.path == path
    assert os.path.isdir(os.path.join(path, "files"))
    with open(os.path.join(path, ".hermes.md")) as handle:
        assert "# Folder: Spring survey" in handle.read()
    assert chat["cwd"] == path  # the chat that asked works in the folder now
    # Like a folder made from the dialog: it takes files, and its page lists them.
    src = tmp_path / "data.csv"
    src.write_text("a,b\n")
    _rpc("folders.files.add", {"id": made["id"], "paths": [str(src)]})
    assert [f["path"] for f in _rpc("folders.files.list", {"id": made["id"]})["files"]] == ["data.csv"]
    assert made["id"] in {f["project_id"] for f in _rpc("folders.list", {})["folders"]}


@pytest.mark.asyncio
async def test_a_chat_the_gateway_daemon_serves_moves_into_its_new_folder_when_the_turn_ends(
        athena_on, home, tmp_path, monkeypatch):
    """The Desktop's local backend: upstream's ``create`` moves nothing, Athena's moves the chat as ``switch`` does."""
    from tests.gateway import test_desktop_project_move_edges as daemon
    from tests.gateway.test_session_resume_config_refresh import _policy
    chat = await daemon._chat(tmp_path, monkeypatch)
    try:
        made = daemon._in_turn(chat, lambda: _tool("create", chat.sid, name="Spring survey"))
        path = made["primary_path"]
        assert made["moved"] == "pending" and path in made["note"]
        assert _policy(chat.authority, chat.sid).cwd == str(chat.start)  # the turn that asked keeps its folder
        await daemon._boundary(chat)
        assert _policy(chat.authority, chat.sid).cwd == path == str(home / "Documents" / "Athena" / "Spring survey")
        with pdb.connect_closing() as conn:
            assert pdb.get_active_id(conn) is None
    finally:
        await daemon._closed(chat)


def test_a_name_in_use_or_not_a_directory_name_is_handled_as_the_dialog_does(athena_on, home):
    first = _tool("create", name="Lab")
    second = _tool("create", name="Lab")
    odd = _tool("create", name="a/b: c")
    assert first["primary_path"].endswith(os.sep + "Lab")
    assert second["primary_path"].endswith(os.sep + "Lab 2")
    with pdb.connect_closing() as conn:
        dialog = af.make_managed_folder(conn, "a/b: c")[1]
    assert os.path.basename(odd["primary_path"]) == os.path.basename(dialog.path).replace(" 2", "")
    assert os.path.dirname(odd["primary_path"]) == str(home / "Documents" / "Athena")


def test_a_location_that_cannot_be_written_is_an_error_and_leaves_nothing(athena_on, home, tmp_path):
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("x")
    from hermes_cli.athena_folders_location import set_user_location
    set_user_location(str(blocker))
    with pdb.connect_closing() as conn:
        before = [p.id for p in pdb.list_projects(conn, include_archived=True)]
    result = _tool("create", name="Lab")
    assert result["success"] is False
    assert "could not be made" in result["error"] and "Where project folders are kept" in result["error"]
    with pdb.connect_closing() as conn:
        assert [p.id for p in pdb.list_projects(conn, include_archived=True)] == before
    assert blocker.read_text() == "x"


def test_create_with_a_path_registers_that_directory_and_is_not_managed(athena_on, gui_sessions, tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    chat = gui_sessions("chat-b", str(tmp_path))
    made = _tool("create", "chat-b", name="Repo", path=str(repo))
    assert made["success"] is True and made["primary_path"] == str(repo)
    with pdb.connect_closing() as conn:
        assert af.managed_folder(conn, made["id"]) is None
    assert chat["cwd"] == str(tmp_path) and os.listdir(repo) == []  # upstream: create with a path moves nothing
    assert _tool("switch", "chat-b", name="Repo")["moved"] is True and chat["cwd"] == str(repo)


def test_switch_and_list_are_upstreams(athena_on, gui_sessions, tmp_path):
    chat = gui_sessions("chat-c", str(tmp_path))
    made = _tool("create", name="Clinic")
    assert _tool("switch", "chat-c", name="Clinic")["primary_path"] == made["primary_path"]
    assert chat["cwd"] == made["primary_path"]
    listed = _tool("list", "chat-c")
    assert listed["active_id"] == made["id"]
    assert [p["name"] for p in listed["projects"]] == ["Clinic"]


def test_with_no_live_chat_a_managed_folder_is_made_and_nothing_moves(athena_on):
    made = _tool("create", name="From the command line")
    with pdb.connect_closing() as conn:
        assert af.managed_folder(conn, made["id"]) is not None
        assert pdb.get_active_id(conn) is None  # upstream's rule: create leaves the active project alone
    assert made["moved"] is False and made["not_moved_reason"]


@pytest.mark.parametrize("athena", [None, {"brand": True, "folders": {"enabled": False}}], ids=["stock", "f18-off"])
def test_off_the_tool_is_upstreams(tmp_path, monkeypatch, home, athena):
    _managed(tmp_path, monkeypatch, athena)
    made = _tool("create", name="Pathless")
    assert made["success"] is True and made["primary_path"] is None
    with pdb.connect_closing() as conn:
        assert af.managed_folders(conn) == []
    assert not (home / "Documents" / "Athena").exists()
    definition = registry.definition_for("desktop_project")["function"]
    assert definition == {**registry.get_entry("desktop_project").schema, "name": "desktop_project"}


def test_athenas_description_says_to_leave_the_path_out(athena_on):
    definition = registry.definition_for("desktop_project")["function"]
    static = registry.get_entry("desktop_project").schema
    assert definition["description"] == agent_folder.TOOL_DESCRIPTION
    assert definition["parameters"]["properties"]["path"]["description"] == agent_folder.PATH_DESCRIPTION
    assert set(definition["parameters"]["properties"]) == set(static["parameters"]["properties"])
    assert definition["parameters"]["required"] == static["parameters"]["required"]
    assert "Hermes" not in json.dumps(definition)
    assert static["description"] != agent_folder.TOOL_DESCRIPTION  # the registered schema is left as it was


# ── the schema a chat sends ─────────────────────────────────────────────────


@pytest.fixture
def model_url():
    from tests.hermes_cli.test_athena_folder_hooks import _Model
    _Model.requests = []
    srv = HTTPServer(("127.0.0.1", 0), _Model)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/v1"
    srv.shutdown()


@pytest.fixture
def store():
    from persistence_assembly import open_persistence, profile_scope
    handle = open_persistence(profile_scope())
    yield handle
    handle.close()


def _tools(request) -> str:
    """The request's tool definitions as sent (``desktop_project`` itself sits behind tool search here)."""
    return json.dumps(request.get("tools"))


def test_the_tools_schema_is_the_same_on_every_request_of_one_chat(tmp_path, monkeypatch, home, model_url, store):
    from tests.hermes_cli.test_athena_folder_hooks import _agent, _history, _Model
    _managed(tmp_path, monkeypatch, {"brand": True})
    _agent(model_url, store, "s-schema", toolsets=["project"]).run_conversation("one", conversation_history=[])
    sent = _tools(_Model.requests[-1])
    for text in ("two", "three"):  # a fresh agent each turn, as the Desktop's gateway builds one
        _agent(model_url, store, "s-schema", toolsets=["project"]).run_conversation(
            text, conversation_history=_history(store, "s-schema"))
        assert _tools(_Model.requests[-1]) == sent
    # Row F18 switched off while the chat is open: the chat still sends what it started with.
    _managed(tmp_path, monkeypatch, {"brand": True, "folders": {"enabled": False}})
    _agent(model_url, store, "s-schema", toolsets=["project"]).run_conversation(
        "four", conversation_history=_history(store, "s-schema"))
    assert _tools(_Model.requests[-1]) == sent
