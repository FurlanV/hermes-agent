"""Athena folders (F18 slice 11): a new chat in the folder gets the instructions; an open chat keeps its prompt.

Runs hermes's real agent loop against the recording stand-in model of ``test_athena_folder_hooks`` (``_Model``).
"""

from __future__ import annotations

import json
import threading
from http.server import HTTPServer

import pytest

from hermes_cli import athena_folder_sync as sync
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_instructions import get_instructions, set_instructions
from tests.hermes_cli.test_athena_folder_hooks import _agent, _folder, _history, _Model, _system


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


def _instruct(folder, text):
    with pdb.connect_closing() as conn:
        set_instructions(conn, folder.project_id, text)
        sync.rewrite_folder(conn, folder.project_id)


def test_a_new_chat_follows_the_instructions_and_an_open_chat_keeps_its_prompt(
        athena_on, tmp_path, model_url, store, in_folder):
    folder = _folder(tmp_path, files=["a.pdf"])
    _instruct(folder, "Answer in French. Cite page numbers.")
    in_folder(folder.path)
    open_chat = _agent(model_url, store, "s-open")
    open_chat.run_conversation("one", conversation_history=[])
    started = _system(_Model.requests[0])
    assert "Answer in French. Cite page numbers." in started and "`files/a.pdf`" in started

    _instruct(folder, "Answer in Spanish.")
    _Model.requests = []
    open_chat.run_conversation("two", conversation_history=_history(store, "s-open"))
    assert _system(_Model.requests[0]) == started  # the open chat's prompt is not rebuilt

    _Model.requests = []
    _agent(model_url, store, "s-new").run_conversation("hello", conversation_history=[])
    fresh = _system(_Model.requests[0])
    assert "Answer in Spanish." in fresh and "French" not in fresh


def test_the_store_is_the_only_source(athena_on, tmp_path):
    folder = _folder(tmp_path)
    _instruct(folder, "Answer in French.")
    with open(f"{folder.path}/.hermes.md", "a") as handle:
        handle.write("\n## Instructions for this folder\n\nAnswer in Latin.\n")
    with pdb.connect_closing() as conn:
        assert get_instructions(conn, folder.project_id) == "Answer in French."
    assert sync.rewrite_for_path(folder.path) is True
    with open(f"{folder.path}/.hermes.md") as handle:
        assert "Latin" not in handle.read()
