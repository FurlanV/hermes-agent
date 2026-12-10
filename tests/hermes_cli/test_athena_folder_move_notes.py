"""Athena folders (F18 slice 32): what a chat moved into, out of or between managed folders knows at its next turn.

Runs hermes's real agent loop against the recording stand-in model of ``test_athena_folder_hooks`` (``_Model``). A move
is the chat's working folder changing between two turns (``set_session_cwd``, as the gateways pin a chat's). With a
fresh agent per turn (the Desktop's path: a move drops the cached agent) hermes rebuilds the system prompt from the new
working folder; with one agent kept across turns (the TUI gateway's ``session.workspace.move``, ``session.cwd.set`` and
the agent's ``desktop_project`` tool there) the prompt is kept and the chat gets one note instead.
"""

from __future__ import annotations

import json
import threading
from http.server import HTTPServer

import pytest

from hermes_cli import managed_scope
from tests.hermes_cli.test_athena_folder_hooks import _agent, _history, _Model, _system


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text(json.dumps({"athena": {"brand": True}}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    from hermes_cli import plugins as plugins_mod
    plugins_mod._reset_plugin_managers_for_tests()
    yield
    plugins_mod._reset_plugin_managers_for_tests()
    managed_scope.invalidate_managed_cache()


@pytest.fixture(autouse=True)
def _conversions_done():
    yield
    from hermes_cli import athena_folder_text_jobs as jobs
    jobs.wait_idle(30)


@pytest.fixture
def model_url():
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


@pytest.fixture
def move():
    """Change the chat's working folder, as a move does."""
    from agent.runtime_cwd import _SESSION_CWD, set_session_cwd
    tokens = []
    yield lambda path: tokens.append(set_session_cwd(str(path)))
    for token in reversed(tokens):
        _SESSION_CWD.reset(token)


def _rpc(method, params):
    from tui_gateway import server
    resp = server._methods[method](1, params)
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def _folder(tmp_path, name, instructions="", files=()):
    folder = _rpc("folders.create", {"name": name, "location": str(tmp_path / "Athena")})["folder"]
    if instructions:
        _rpc("folders.instructions.set", {"id": folder["project_id"], "instructions": instructions})
    if files:
        _upload(tmp_path, folder, *files)
    return folder


def _upload(tmp_path, folder, *names):
    src = tmp_path / "src"
    src.mkdir(exist_ok=True)
    for name in names:
        (src / name).write_text(name)
    _rpc("folders.files.add", {"id": folder["project_id"], "paths": [str(src / n) for n in names]})


def _outside(tmp_path, name="outside"):
    path = tmp_path / name
    path.mkdir(exist_ok=True)
    return path


class _Chat:
    """One chat: ``kept`` keeps one agent across turns (the prompt is kept), else a fresh agent per turn."""

    def __init__(self, model_url, store, sid, kept):
        self.model_url, self.store, self.sid = model_url, store, sid
        self.agent = _agent(model_url, store, sid) if kept else None

    def turn(self, text):
        start = len(_Model.requests)
        runner = self.agent or _agent(self.model_url, self.store, self.sid)
        runner.run_conversation(text, conversation_history=_history(self.store, self.sid) or [])
        return _Model.requests[start]


def _user(request) -> str:
    content = [m for m in request["messages"] if m["role"] == "user"][-1]["content"]
    return content if isinstance(content, str) else json.dumps(content)


def test_a_kept_prompt_gets_one_note_with_the_folders_name_instructions_and_files(
        athena_on, tmp_path, model_url, store, move):
    lab = _folder(tmp_path, "Spring survey", "Cite the protocol version.", files=["protocol.docx", "answers.csv"])
    move(_outside(tmp_path))
    chat = _Chat(model_url, store, "s-kept", kept=True)
    first = chat.turn("hello")
    move(lab["path"])
    second = chat.turn("what is in this folder?")
    assert _system(second) == _system(first)  # the prompt (and the cached prefix) is the same byte for byte
    assert second["messages"][:len(first["messages"])] == first["messages"]
    user = _user(second)
    assert user.count("[System note:") == 1
    assert f"its working folder is now {lab['path']}" in user
    assert "# Folder: Spring survey" in user and "Cite the protocol version." in user
    assert "`files/protocol.docx`" in user and "`files/answers.csv`" in user
    assert "left the folder" not in user
    third = chat.turn("thanks")
    assert "[System note:" not in _user(third)
    assert third["messages"][:len(second["messages"])] == second["messages"]  # the note is replayed as sent


def test_a_rebuilt_prompt_carries_the_folder_and_no_note_is_added(athena_on, tmp_path, model_url, store, move):
    lab = _folder(tmp_path, "Spring survey", "Cite the protocol version.", files=["answers.csv"])
    move(_outside(tmp_path))
    chat = _Chat(model_url, store, "s-fresh", kept=False)
    first = chat.turn("hello")
    assert "Spring survey" not in _system(first)
    move(lab["path"])
    second = chat.turn("what is in this folder?")
    system = _system(second)
    assert "# Folder: Spring survey" in system and "Cite the protocol version." in system
    assert "`files/answers.csv`" in system
    assert "[System note:" not in _user(second)


@pytest.mark.parametrize("kept", [True, False], ids=["kept-prompt", "desktop-path"])
def test_a_chat_moved_between_folders_leaves_the_first_one(athena_on, tmp_path, model_url, store, move, kept):
    lab = _folder(tmp_path, "Lab", "Answer in tables.", files=["lab.csv"])
    clinic = _folder(tmp_path, "Clinic", "Use plain words.", files=["clinic.csv"])
    move(lab["path"])
    chat = _Chat(model_url, store, f"s-between-{kept}", kept=kept)
    chat.turn("hello")
    move(clinic["path"])
    second = chat.turn("where am I?")
    if kept:
        user = _user(second)
        assert 'This chat left the folder "Lab"' in user
        assert "# Folder: Clinic" in user and "Use plain words." in user
    else:
        system = _system(second)
        assert "# Folder: Clinic" in system and "Answer in tables." not in system and "Lab" not in system
        assert "[System note:" not in _user(second)
    _upload(tmp_path, lab, "late-lab.csv")
    _upload(tmp_path, clinic, "late-clinic.csv")
    third = _user(chat.turn("anything new?"))
    assert "late-lab.csv" not in third  # the folder it left is no longer announced
    assert "`files/late-clinic.csv`" in third


@pytest.mark.parametrize("kept", [True, False], ids=["kept-prompt", "desktop-path"])
def test_a_chat_moved_twice_before_its_next_message_knows_only_where_it_is(
        athena_on, tmp_path, model_url, store, move, kept):
    lab = _folder(tmp_path, "Lab", "Answer in tables.")
    clinic = _folder(tmp_path, "Clinic", "Count beds.")
    ward = _folder(tmp_path, "Ward", "Use plain words.")
    move(lab["path"])
    chat = _Chat(model_url, store, f"s-twice-{kept}", kept=kept)
    chat.turn("hello")
    move(clinic["path"])
    move(ward["path"])
    second = chat.turn("where am I?")
    told = _user(second) if kept else _system(second)
    assert "# Folder: Ward" in told and "Use plain words." in told
    assert "Clinic" not in told and "Count beds." not in told
    if kept:
        assert 'This chat left the folder "Lab"' in told
    else:
        assert "[System note:" not in _user(second) and "Answer in tables." not in told


def test_a_kept_prompt_moved_out_of_a_folder_is_told_it_left(athena_on, tmp_path, model_url, store, move):
    lab = _folder(tmp_path, "Lab", "Answer in tables.")
    move(lab["path"])
    chat = _Chat(model_url, store, "s-out", kept=True)
    chat.turn("hello")
    move(_outside(tmp_path))
    user = _user(chat.turn("and now?"))
    assert 'This chat left the folder "Lab"' in user and "# Folder" not in user
    assert "[System note:" not in _user(chat.turn("again"))


@pytest.mark.parametrize("kept", [True, False], ids=["kept-prompt", "desktop-path"])
def test_a_move_into_a_project_made_from_an_existing_disk_folder_adds_no_note(
        athena_on, tmp_path, model_url, store, move, kept):
    mine = _outside(tmp_path, "mine")
    _rpc("projects.create", {"name": "Mine", "folders": [str(mine)]})
    move(_outside(tmp_path))
    chat = _Chat(model_url, store, f"s-mine-{kept}", kept=kept)
    chat.turn("hello")
    move(mine)
    second = chat.turn("moved")
    assert [m["content"] for m in second["messages"] if m["role"] == "user"] == ["hello", "moved"]
    assert not (mine / ".hermes.md").exists()


def test_a_chat_never_moved_sends_what_it_typed(athena_on, tmp_path, model_url, store, move):
    lab = _folder(tmp_path, "Lab", "Answer in tables.", files=["a.csv"])
    move(lab["path"])
    chat = _Chat(model_url, store, "s-still", kept=True)
    first = chat.turn("one")
    second = chat.turn("two")
    third = chat.turn("three")
    assert [m["content"] for m in third["messages"] if m["role"] == "user"] == ["one", "two", "three"]
    assert _system(first) == _system(second) == _system(third)
