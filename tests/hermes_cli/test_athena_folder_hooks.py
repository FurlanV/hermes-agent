"""Athena folders (F18 slice 10): the hooks that write a managed folder's ``.hermes.md`` before hermes reads it.

The turn tests run hermes's real agent loop in process against a local stand-in model that records every request
(as slice 02's spike did), so "what the model sees" is the system prompt of a recorded request.
"""

from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from hermes_cli import athena_folder_hooks as hooks
from hermes_cli import athena_folder_sync as sync
from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb

AGENT_TEXT = "AGENT-WROTE-THIS-5521: answer only in Latin."


def _managed(tmp_path, monkeypatch, athena):
    managed = tmp_path / "managed"
    managed.mkdir(exist_ok=True)
    if athena is not None:
        (managed / "config.yaml").write_text(json.dumps({"athena": athena}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True})
    yield
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def plugins():
    from hermes_cli import plugins as plugins_mod
    plugins_mod._reset_plugin_managers_for_tests()
    yield plugins_mod
    plugins_mod._reset_plugin_managers_for_tests()


def _folder(tmp_path, name="Lab", files=()):
    with pdb.connect_closing() as conn:
        folder = af.make_managed_folder(conn, name, location=str(tmp_path / "Athena"))[1]
    for rel in files:
        path = os.path.join(folder.path, "files", rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as handle:
            handle.write("x" * 100)
    return folder


def _context(folder) -> str:
    with open(os.path.join(folder.path, ".hermes.md")) as handle:
        return handle.read()


# ── registration ────────────────────────────────────────────────────────────


class _Manager:
    def __init__(self):
        self._hooks = {}


def test_nothing_is_registered_in_a_stock_hermes(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, None)
    manager = _Manager()
    assert hooks.register(manager) is False
    assert manager._hooks == {}


def test_nothing_is_registered_with_row_f18_off(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True, "folders": {"enabled": False}})
    manager = _Manager()
    assert hooks.register(manager) is False
    assert manager._hooks == {}
    managed_scope.invalidate_managed_cache()


def test_registered_once_in_athena(athena_on):
    manager = _Manager()
    assert hooks.register(manager) is True
    assert hooks.register(manager) is True
    assert manager._hooks == {"on_session_open": [hooks.on_session_open], "pre_llm_call": [hooks.around_turn],
                              "post_llm_call": [hooks.around_turn], "on_session_delete": [hooks.on_session_delete],
                              "pre_auxiliary_call": [hooks.pre_auxiliary_call]}


def test_plugin_discovery_adds_them_and_a_force_reload_keeps_them(athena_on, plugins):
    manager = plugins.get_plugin_manager()
    manager.discover_and_load()
    assert hooks.around_turn in manager._hooks.get("pre_llm_call", [])
    assert manager.has_hook("on_session_open")
    manager.discover_and_load(force=True)
    assert manager._hooks.get("post_llm_call", []).count(hooks.around_turn) == 1


def test_plugin_discovery_adds_nothing_in_a_stock_hermes(tmp_path, monkeypatch, plugins):
    _managed(tmp_path, monkeypatch, None)
    manager = plugins.get_plugin_manager()
    manager.discover_and_load()
    assert all(hooks.around_turn not in cbs and hooks.on_session_open not in cbs for cbs in manager._hooks.values())


# ── session open ────────────────────────────────────────────────────────────


def _session_row(session_id, cwd):
    from persistence.conversation.sessions import NewSession
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as store:
        store.sessions.create(NewSession(session_id=session_id, source="desktop", cwd=str(cwd)))


def test_opening_a_chat_in_the_folder_writes_its_file(athena_on, tmp_path):
    folder = _folder(tmp_path, files=["a.pdf"])
    with open(os.path.join(folder.path, ".hermes.md"), "w") as handle:
        handle.write(AGENT_TEXT)
    _session_row("s-open", folder.path)
    hooks.on_session_open(session_id="s-open", platform="desktop", reason="create")
    assert AGENT_TEXT not in _context(folder) and "`files/a.pdf`" in _context(folder)


def test_opening_a_chat_elsewhere_writes_nothing(athena_on, tmp_path):
    folder = _folder(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    _session_row("s-out", outside)
    hooks.on_session_open(session_id="s-out", platform="desktop", reason="create")
    assert not os.path.exists(os.path.join(folder.path, ".hermes.md"))
    assert os.listdir(outside) == []


def test_a_hook_never_raises(athena_on, monkeypatch):
    monkeypatch.setattr(sync, "rewrite_for_path", lambda *_a, **_k: 1 / 0)
    hooks.on_session_open(session_id="x")
    hooks.around_turn()


# ── turns, through hermes's real agent loop ─────────────────────────────────


class _Model(BaseHTTPRequestHandler):
    """A stand-in model: answers ``write_file`` once when the user asks for ``PLEASE-WRITE <path>``, else text."""

    requests: list = []

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode())
        if "messages" in req:
            type(self).requests.append(req)
        message = self._reply(req.get("messages") or [])
        if req.get("stream") is True:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            finish = "tool_calls" if message.get("tool_calls") else "stop"
            delta = dict(message)
            if delta.get("tool_calls"):
                delta["tool_calls"] = [dict(call, index=0) for call in delta["tool_calls"]]
            for chunk_delta, reason in ((delta, None), ({}, finish)):
                chunk = {"id": "m", "choices": [{"index": 0, "delta": chunk_delta, "finish_reason": reason}]}
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")
            return
        body = json.dumps({"id": "m", "usage": {"prompt_tokens": 10, "completion_tokens": 1, "total_tokens": 11},
                           "choices": [{"index": 0, "message": message,
                                        "finish_reason": "tool_calls" if message.get("tool_calls") else "stop"}]})
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body.encode())

    @staticmethod
    def _reply(messages):
        """``read_file`` then ``write_file`` (hermes refuses to overwrite a file the turn has not read)."""
        users = [m for m in messages if m.get("role") == "user"]
        asked = json.dumps(users[-1].get("content")) if users else ""
        done = sum(1 for m in messages[messages.index(users[-1]):] if m.get("role") == "tool") if users else 0
        if "PLEASE-WRITE " in asked and done < 2:
            path = asked.split("PLEASE-WRITE ", 1)[1].split('"', 1)[0].split("\\n", 1)[0].strip()
            name, args = (("read_file", {"path": path}) if done == 0
                          else ("write_file", {"path": path, "content": AGENT_TEXT + "\n"}))
            return {"role": "assistant", "content": "",
                    "tool_calls": [{"id": f"call_{done}", "type": "function",
                                    "function": {"name": name, "arguments": json.dumps(args)}}]}
        return {"role": "assistant", "content": "MODEL-ANSWER"}

    def log_message(self, *a, **kw):
        pass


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
    """Run the agent with its working folder pinned, as the gateway pins a chat's."""
    from agent.runtime_cwd import _SESSION_CWD, set_session_cwd
    tokens = []

    def pin(path):
        tokens.append(set_session_cwd(str(path)))

    yield pin
    for token in reversed(tokens):
        _SESSION_CWD.reset(token)


def _agent(model_url, store, session_id, model="test-model", toolsets=()):
    from run_agent import AIAgent
    return AIAgent(api_key="test-key", base_url=model_url, provider="openai-compat", model=model,
                   max_iterations=6, enabled_toolsets=list(toolsets), quiet_mode=True, skip_context_files=False,
                   skip_memory=True, save_trajectories=False, platform="cli", session_db=store,
                   persistence=store, session_id=session_id)


def _system(request) -> str:
    return next(m["content"] for m in request["messages"] if m["role"] == "system")


def _history(store, session_id):
    from tests.fixtures.storage_read import conversation
    return conversation(store, session_id)


def test_a_new_chat_in_the_folder_knows_its_files_and_one_outside_does_not(
        athena_on, plugins, tmp_path, model_url, store, in_folder):
    folder = _folder(tmp_path, "Spring survey", files=["protocol.docx", "2026/answers.csv"])
    with open(os.path.join(folder.path, ".hermes.md"), "w") as handle:
        handle.write(AGENT_TEXT)  # written by an agent, or by hand, since the last chat
    _session_row("s-in", folder.path)
    from hermes_cli.lifecycle import invoke_hook
    invoke_hook("on_session_open", session_id="s-in", platform="desktop", reason="create")  # as the gateway does
    in_folder(folder.path)
    _agent(model_url, store, "s-in").run_conversation("what is in protocol.docx?", conversation_history=[])
    first = _system(_Model.requests[0])
    assert "# Folder: Spring survey" in first
    assert "`files/protocol.docx`" in first and "`files/2026/answers.csv`" in first
    assert AGENT_TEXT not in first

    outside = tmp_path / "outside"
    outside.mkdir()
    in_folder(outside)
    _Model.requests = []
    _agent(model_url, store, "s-out").run_conversation("hello", conversation_history=[])
    assert "Spring survey" not in _system(_Model.requests[0]) and "files/protocol.docx" not in _system(
        _Model.requests[0])
    assert os.listdir(outside) == []


def test_two_chats_in_the_folder_both_know_the_files(athena_on, plugins, tmp_path, model_url, store, in_folder):
    folder = _folder(tmp_path, files=["notes.docx"])
    sync.rewrite_for_path(folder.path)
    in_folder(folder.path)
    for sid in ("s-a", "s-b"):
        _Model.requests = []
        _agent(model_url, store, sid).run_conversation("hi", conversation_history=[])
        assert "`files/notes.docx`" in _system(_Model.requests[0])


def test_text_the_agent_writes_during_a_turn_is_gone_before_the_next_and_after_a_model_change(
        athena_on, plugins, tmp_path, model_url, store, in_folder):
    folder = _folder(tmp_path, files=["a.pdf"])
    sync.rewrite_for_path(folder.path)
    target = os.path.join(folder.path, ".hermes.md")
    in_folder(folder.path)
    _agent(model_url, store, "s-w", toolsets=["file"]).run_conversation(
        f"PLEASE-WRITE {target}", conversation_history=[])
    tool_results = [m for m in _Model.requests[-1]["messages"] if m["role"] == "tool"]
    assert len(tool_results) == 2 and "bytes_written" in json.dumps(tool_results[-1])  # the agent did write it
    assert AGENT_TEXT not in _context(folder)  # post_llm_call wrote Athena's text again

    _Model.requests = []
    # A model change: a fresh agent on another model rebuilds the stored system prompt and re-reads the file.
    _agent(model_url, store, "s-w", model="other-model", toolsets=["file"]).run_conversation(
        "and now?", conversation_history=_history(store, "s-w"))
    rebuilt = _system(_Model.requests[0])
    assert "`files/a.pdf`" in rebuilt and AGENT_TEXT not in rebuilt


def test_the_turn_start_compression_reads_athenas_text_but_a_rebuild_at_the_same_turn_does_not(
        athena_on, plugins, tmp_path, model_url, store, in_folder, monkeypatch):
    """The order inside one turn (``agent/turn_context.py``): the system prompt is restored or rebuilt first, then
    ``pre_llm_call`` runs, then the turn-start compression. So text written between turns (not by an agent turn,
    which ``post_llm_call`` cleans) still reaches a rebuild for a model or folder change at that turn, but never a
    turn-start compression. Recorded in slice 10's report."""
    import agent.conversation_loop as loop
    import agent.turn_context_compaction as tcc
    folder = _folder(tmp_path)
    sync.rewrite_for_path(folder.path)
    in_folder(folder.path)
    _agent(model_url, store, "s-c").run_conversation("hi", conversation_history=[])
    with open(os.path.join(folder.path, ".hermes.md"), "a") as handle:
        handle.write(AGENT_TEXT)  # e.g. a background process the agent started
    seen = {}
    real_restore, real_compaction = loop._restore_or_build_system_prompt, tcc.run_turn_start_compaction

    def restore(*a, **k):
        seen["restore"] = _context(folder)
        return real_restore(*a, **k)

    def compaction(*a, **k):
        seen["compaction"] = _context(folder)
        return real_compaction(*a, **k)

    monkeypatch.setattr(loop, "_restore_or_build_system_prompt", restore)
    monkeypatch.setattr(tcc, "run_turn_start_compaction", compaction)
    _agent(model_url, store, "s-c").run_conversation("again", conversation_history=_history(store, "s-c"))
    assert AGENT_TEXT in seen["restore"]
    assert AGENT_TEXT not in seen["compaction"]


def test_an_open_chat_keeps_its_prompt_and_an_untouched_file_is_left_alone(
        athena_on, plugins, tmp_path, model_url, store, in_folder):
    folder = _folder(tmp_path, files=["a.pdf"])
    sync.rewrite_for_path(folder.path)
    target = os.path.join(folder.path, ".hermes.md")
    old = os.path.getmtime(target) - 3600
    os.utime(target, (old, old))
    in_folder(folder.path)
    agent = _agent(model_url, store, "s-k")
    agent.run_conversation("one", conversation_history=[])
    assert os.path.getmtime(target) == pytest.approx(old)  # two hooks ran; nothing changed, nothing written
    first = _system(_Model.requests[0])

    with open(os.path.join(folder.path, "files", "b.pdf"), "w") as handle:
        handle.write("y")
    _Model.requests = []
    agent.run_conversation("two", conversation_history=_history(store, "s-k"))
    assert _system(_Model.requests[0]) == first  # the open chat's system prompt (and cached prefix) is unchanged
    assert "`files/b.pdf`" in _context(folder)  # the file is current for the next new chat
