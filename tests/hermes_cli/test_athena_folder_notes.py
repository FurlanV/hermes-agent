"""Athena folders (F18 slice 12): an open chat is told about files uploaded to its folder, on its next message.

Runs hermes's real agent loop against the recording stand-in model of ``test_athena_folder_hooks`` (``_Model``), so
"what the model sees" is a recorded request. Uploads go through the real ``folders.files.add`` RPC. A fresh agent per
turn is the Desktop's path (the gateway daemon builds the turn's agent and replays the stored history); one agent kept
across turns is the TUI gateway's and the CLI's.
"""

from __future__ import annotations

import json
import os
import threading
from http.server import HTTPServer

import pytest

from hermes_cli import athena_folder_notes as notes
from hermes_cli import athena_folder_sync as sync
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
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
def in_folder():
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


def _new_folder(tmp_path, name, files=()):
    folder = _rpc("folders.create", {"name": name, "location": str(tmp_path / "Athena")})["folder"]
    if files:
        _upload(tmp_path, folder, *files)
    return folder


def _upload(tmp_path, folder, *names):
    src = tmp_path / "src"
    src.mkdir(exist_ok=True)
    for name in names:
        (src / name).write_text(f"contents of {name}")
    return _rpc("folders.files.add", {"id": folder["project_id"], "paths": [str(src / n) for n in names]})


def _turn(model_url, store, sid, text, agent=None):
    """One turn; a fresh agent (the Desktop's path) unless ``agent`` is given. Returns the turn's first request."""
    start = len(_Model.requests)
    runner = agent or _agent(model_url, store, sid)
    runner.run_conversation(text, conversation_history=_history(store, sid) or [])
    return _Model.requests[start]


def _user_text(request) -> str:
    content = [m for m in request["messages"] if m["role"] == "user"][-1]["content"]
    return content if isinstance(content, str) else json.dumps(content)


def _prefix(request):
    """What a request sends ahead of its new user message: tools, then every message before that last one."""
    return json.dumps(request.get("tools")), request["messages"][:-1]


def _sent(request):
    """The whole request as the model provider reads it for its prompt cache: tools then messages."""
    return json.dumps(request.get("tools")), request["messages"]


NOTE = "[System note: File"


@pytest.mark.parametrize("warm", [False, True], ids=["desktop-path", "kept-agent"])
def test_files_uploaded_during_a_chat_reach_its_next_message_once_and_the_prompt_stays(
        athena_on, tmp_path, model_url, store, in_folder, warm):
    folder = _new_folder(tmp_path, "Spring survey", files=["protocol.docx"])
    in_folder(folder["path"])
    agent = _agent(model_url, store, "s-up") if warm else None
    first = _turn(model_url, store, "s-up", "hello", agent)
    assert NOTE not in _user_text(first)
    assert "`files/protocol.docx`" in _system(first)

    _upload(tmp_path, folder, "answers.csv")
    _upload(tmp_path, folder, "codebook.txt", "notes.md")  # several uploads between two messages
    second = _turn(model_url, store, "s-up", "what changed?", agent)
    user = _user_text(second)
    assert user.startswith("what changed?\n\n[System note: Files added to this folder:")
    assert user.count("[System note:") == 1
    for name in ("answers.csv", "codebook.txt", "notes.md"):
        assert f"`files/{name}`" in user
    assert "protocol.docx" not in user
    assert _system(second) == _system(first)  # the open chat's system prompt is not rebuilt
    # Everything the second turn sends before its new message is what the first turn sent, byte for byte.
    tools, before = _prefix(second)
    assert tools == json.dumps(first.get("tools"))
    assert before[:len(first["messages"])] == first["messages"]

    third = _turn(model_url, store, "s-up", "and now?", agent)
    assert "[System note:" not in _user_text(third)  # each file is announced once
    tools, before = _prefix(third)
    sent_tools, sent = _sent(second)
    assert tools == sent_tools and before[:len(sent)] == sent  # the noted message is replayed as it was sent


def test_one_file_reads_as_one_line_and_names_where_it_is(athena_on, tmp_path, model_url, store, in_folder):
    folder = _new_folder(tmp_path, "Lab")
    in_folder(folder["path"])
    _turn(model_url, store, "s-one", "hello")
    _upload(tmp_path, folder, "data.csv")
    user = _user_text(_turn(model_url, store, "s-one", "look"))
    assert "[System note: File added to this folder: `files/data.csv` (" in user
    assert "Read it with your file tools" in user


def test_chats_in_another_folder_or_in_none_are_told_nothing(athena_on, tmp_path, model_url, store, in_folder):
    lab = _new_folder(tmp_path, "Lab")
    other = _new_folder(tmp_path, "Other")
    outside = tmp_path / "outside"
    outside.mkdir()
    for sid, where in (("s-lab", lab["path"]), ("s-other", other["path"]), ("s-out", outside)):
        in_folder(where)
        _turn(model_url, store, sid, "hello")
    _upload(tmp_path, lab, "a.csv")
    for sid, where in (("s-other", other["path"]), ("s-out", outside)):
        in_folder(where)
        assert "[System note:" not in _user_text(_turn(model_url, store, sid, "again"))
    in_folder(lab["path"])
    assert "`files/a.csv`" in _user_text(_turn(model_url, store, "s-lab", "again"))
    with pdb.connect_closing() as conn:
        assert notes.chat_record(conn, "s-out") is None  # nothing is kept about a chat outside every folder
    assert os.listdir(outside) == []


def test_a_chat_with_no_upload_sends_what_it_typed(athena_on, tmp_path, model_url, store, in_folder):
    folder = _new_folder(tmp_path, "Lab", files=["a.csv"])
    in_folder(folder["path"])
    first = _turn(model_url, store, "s-quiet", "one")
    with open(os.path.join(folder["path"], "files", "by hand.txt"), "w") as handle:
        handle.write("arranged by hand, not uploaded")
    second = _turn(model_url, store, "s-quiet", "two")
    assert [m["content"] for m in second["messages"] if m["role"] == "user"] == ["one", "two"]
    assert _system(second) == _system(first)
    assert second["messages"][:len(first["messages"])] == first["messages"]


def test_a_file_removed_before_the_next_message_is_not_announced(athena_on, tmp_path, model_url, store, in_folder):
    folder = _new_folder(tmp_path, "Lab")
    in_folder(folder["path"])
    _turn(model_url, store, "s-rm", "hello")
    _upload(tmp_path, folder, "gone.csv", "kept.csv")
    _rpc("folders.files.remove", {"id": folder["project_id"], "path": "gone.csv"})
    user = _user_text(_turn(model_url, store, "s-rm", "again"))
    assert "kept.csv" in user and "gone.csv" not in user


def test_a_file_uploaded_before_the_first_message_is_in_the_prompt_not_a_note(
        athena_on, tmp_path, model_url, store, in_folder):
    folder = _new_folder(tmp_path, "Lab")
    _upload(tmp_path, folder, "early.csv")
    in_folder(folder["path"])
    first = _turn(model_url, store, "s-early", "hello")
    assert "`files/early.csv`" in _system(first) and "[System note:" not in _user_text(first)


def test_nothing_is_recorded_or_noted_in_a_stock_hermes(tmp_path, model_url, store, in_folder, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    from hermes_cli import plugins as plugins_mod
    plugins_mod._reset_plugin_managers_for_tests()
    try:
        folder = _new_folder(tmp_path, "Lab")
        in_folder(folder["path"])
        _turn(model_url, store, "s-stock", "hello")
        _upload(tmp_path, folder, "a.csv")
        assert "[System note:" not in _user_text(_turn(model_url, store, "s-stock", "again"))
        with pdb.connect_closing() as conn:
            assert notes.chat_record(conn, "s-stock") is None
            assert conn.execute(f"SELECT COUNT(*) FROM {notes.UPLOADS}").fetchone()[0] == 0
    finally:
        plugins_mod._reset_plugin_managers_for_tests()
        managed_scope.invalidate_managed_cache()


def test_a_long_upload_is_cut_to_the_limit(athena_on, tmp_path):
    with pdb.connect_closing() as conn:
        from hermes_cli import athena_folders as af
        folder = af.make_managed_folder(conn, "Big", location=str(tmp_path / "Athena"))[1]
        names = [f"a-rather-long-file-name-for-the-limit-{i:04d}.csv" for i in range(600)]
        for name in names:
            with open(os.path.join(folder.path, "files", name), "w") as handle:
                handle.write("x")
        assert notes.turn_note(conn, "s-big", folder.path, "prompt") == ""
        notes.record_uploads(conn, folder.project_id, names)
        note = notes.turn_note(conn, "s-big", folder.path, "prompt")
    assert len(note) <= notes.NOTE_LIMIT
    assert "more files were added. List `files/` to see every file." in note
    assert sync.context_files_on()
