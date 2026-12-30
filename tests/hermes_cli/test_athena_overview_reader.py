"""Athena projects (F37 slice 28): which chats are read for a project's overview, when, and by which model.

Turns run in hermes's real agent loop against a stand-in model, and the overview's requests go over hermes's real
auxiliary client to a second stand-in, the model an administrator chose. What reached it is what is checked.
"""

from __future__ import annotations

import hashlib
import json
import threading
from http.server import HTTPServer

import pytest

from hermes_cli import athena_overview as overview
from hermes_cli import athena_overview_reader as reader
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_constants import get_hermes_home
from tests.hermes_cli.test_athena_folder_hooks import _agent, _Model
from tests.hermes_cli.test_athena_folder_notes import (
    _conversions_done,
    _new_folder,
    _rpc,
    _turn,
    athena_on,
    in_folder,
    model_url,
    store,
)


class _Chosen(_Model):
    """The model an administrator chose. ``answer(request)`` gives the changes; ``fails`` a status to answer with."""

    requests: list = []
    answer = staticmethod(lambda _request: [])
    fails = 0

    def do_POST(self):
        if type(self).fails:
            self.rfile.read(int(self.headers.get("Content-Length", 0)))
            type(self).requests.append({"failed": True})
            body = json.dumps({"error": {"message": "down", "code": "down"}}).encode()
            self.send_response(type(self).fails)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_POST()

    @classmethod
    def _reply(cls, messages):
        given = json.loads(messages[-1]["content"])
        return {"role": "assistant", "content": json.dumps({"changes": cls.answer(given)})}


@pytest.fixture
def chosen():
    """The chosen model's server; nothing is waited for between a turn and the reading unless a test says so."""
    _Chosen.requests, _Chosen.answer, _Chosen.fails = [], staticmethod(lambda _request: []), 0
    server = HTTPServer(("127.0.0.1", 0), _Chosen)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/v1"
    server.shutdown()


@pytest.fixture
def athena(athena_on, tmp_path, monkeypatch, model_url, chosen, store, in_folder):
    monkeypatch.setattr(reader, "QUIET_SECONDS", 0.05)
    monkeypatch.setattr(reader, "RETRY_SECONDS", 0.05)
    queue = reader._Queue()
    monkeypatch.setattr(reader, "_queue", queue)
    (get_hermes_home() / "config.yaml").write_text(json.dumps({
        "model": {"provider": "custom:main", "default": "main-model"},
        "providers": {"main": {"base_url": model_url, "api_key": "k", "models": {"main-model": {}}},
                      "gateway": {"base_url": chosen, "api_key": "k", "models": {"small": {}, "local": {}}}}}))
    made = _Athena(tmp_path, model_url, store, in_folder)
    made.choose({"id": "small", "reads": []})
    yield made
    for one in {queue, reader._queue}:
        with one._cond:
            one._due.clear()
            one._cond.notify_all()
        assert one.wait_idle(20)


class _Athena:
    def __init__(self, tmp_path, model_url, store, in_folder):
        self.tmp_path, self.model_url, self.store, self.in_folder = tmp_path, model_url, store, in_folder

    def choose(self, *models, **athena):
        """The administrator's list: each on the gateway of the stand-in unless ``provider`` says otherwise."""
        listed = [{"provider": "custom:gateway", "model": model["id"], **model} for model in models]
        listed = [{key: value for key, value in model.items() if value is not None} for model in listed]
        (self.tmp_path / "managed" / "config.yaml").write_text(json.dumps(
            {"athena": {"brand": True, "overview": {"models": listed} if listed else {}, **athena}}))
        managed_scope.invalidate_managed_cache()

    def project(self, name="Lab"):
        folder = _new_folder(self.tmp_path, name)
        self.in_folder(folder["path"])
        return folder

    def say(self, text, chat="s-1", *, folder=None, read=True, agent=None, source="local"):
        """One turn of ``chat``, as the Desktop runs it; then wait for what it plans."""
        from persistence.conversation.sessions import NewSession
        if folder is not None and self.store.sessions.get(chat) is None:
            self.store.sessions.create(NewSession(session_id=chat, source=source, cwd=folder["path"]))
        elif folder is not None:
            self.store.sessions.update_cwd(chat, folder["path"])
        _turn(self.model_url, self.store, chat, text, agent)
        assert not read or reader.wait_idle(20)


def _asked():
    """What the chosen model was given, one entry a request."""
    return [json.loads(request["messages"][-1]["content"]) for request in _Chosen.requests if "messages" in request]


def _words(given, part="new_messages"):
    return [(message["from"], message["text"]) for message in given[part]]


def _decides(text, op="add", section="decided", line=None):
    """The answer that writes ``text``, resting on the user's newest message."""
    def answer(given):
        said = [message for message in given["new_messages"] if message["from"] == "user"][-1]
        return [{"op": op, "line": line, "section": section, "text": text,
                 "sources": [{"id": said["id"], "quote": said["text"][:40]}]}]
    return staticmethod(answer)


def _view(folder):
    return _rpc("overview.get", {"id": folder["project_id"]})


def _lines(folder):
    view = _view(folder)
    return [line["text"] for section in overview.SECTIONS for line in view[section]]


def _mark(place, *chats):
    """The Desktop's mark of a chat that used the HPC or Expedition."""
    name, prefix = {"hpc": ("hpc-cluster-chats.json", "athena-hpc-cluster-chat:"),
                    "expedition": ("expedition-chats.json", "athena-expedition-chat:")}[place]
    path = get_hermes_home() / "athena" / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps({"chats": [hashlib.sha256(f"{prefix}{chat}".encode()).hexdigest()[:32] for chat in chats]}))


def test_a_quiet_chat_is_read_and_the_next_chat_is_told(athena):
    folder = athena.project()
    _Chosen.answer = _decides("Leave out sample S05")
    athena.say("Leave out sample S05 from now on", folder=folder)
    [given] = _asked()
    assert given["project"] == "Lab" and given["overview"] == []
    assert _words(given) == [("user", "Leave out sample S05 from now on"), ("assistant", "MODEL-ANSWER")]
    assert _Chosen.requests[0]["model"] == "small"
    [line] = _view(folder)["decided"]
    assert (line["text"], line["owner"], line["changed"]) == ("Leave out sample S05", "athena", True)
    assert line["sources"][0]["quote"] == "Leave out sample S05 from now on"
    assert line["sources"][0]["title"] == "Leave out sample S05 from now on"  # no title yet: how the chat starts

    _Chosen.answer = staticmethod(lambda _given: [])
    athena.say("and now?", folder=folder)  # the chat that said it is not told
    athena.say("hello", "s-2", folder=folder)
    told = [request["messages"][-1]["content"] for request in _Model.requests if "messages" in request]
    assert "System note" not in told[-2] and \
        '- Leave out sample S05 (from the chat "Leave out sample S05 from now on")' in told[-1]
    # Each message is read once, the ones before are there to understand them, and Athena's own note is not a message.
    assert [_words(given) for given in _asked()[1:]] == [
        [("user", "and now?"), ("assistant", "MODEL-ANSWER")], [("user", "hello"), ("assistant", "MODEL-ANSWER")]]
    assert _words(_asked()[1], "earlier_messages")[-1] == ("assistant", "MODEL-ANSWER")
    assert _asked()[2]["earlier_messages"] == []


def test_nothing_is_read_before_an_administrator_chooses_a_model_or_with_the_row_off(athena):
    folder = athena.project()
    athena.choose()
    athena.say("Leave out sample S05", folder=folder)
    assert _view(folder)["writer"] == {"state": "off", "working": False, "earlier_chats": 0, "left_out": 0}
    athena.choose({"id": "small"}, overview={"enabled": False})
    athena.say("and S06", folder=folder)
    assert _Chosen.requests == [] and _view(folder)["writer"]["state"] == "off"
    # What was said then is not read by itself later, only when the user asks.
    athena.choose({"id": "small"})
    athena.say("and S07", folder=folder)
    assert [_words(given)[0][1] for given in _asked()] == ["and S07"]
    assert _view(folder)["writer"] == {"state": "on", "working": False, "earlier_chats": 1, "left_out": 0}
    _rpc("overview.read_earlier", {"id": folder["project_id"]})
    assert reader.wait_idle(20)
    assert [text for role, text in _words(_asked()[-1]) if role == "user"] == ["Leave out sample S05", "and S06", "and S07"]
    assert _view(folder)["writer"]["earlier_chats"] == 0


def test_a_chat_is_read_after_the_pause_and_not_while_it_answers(athena, monkeypatch):
    folder = athena.project()
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    for text in ("one", "two"):
        athena.say(text, folder=folder, read=False)
    assert _Chosen.requests == [] and _view(folder)["writer"]["working"] is False
    monkeypatch.setattr(reader, "MAX_TURNS", 3)  # a chat that never pauses
    athena.say("three", folder=folder)
    [given] = _asked()
    assert [text for role, text in _words(given) if role == "user"] == ["one", "two", "three"]


def test_what_was_left_when_athena_closed_is_read_when_the_project_is_opened(athena, monkeypatch):
    folder = athena.project()
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    athena.say("left behind", folder=folder, read=False)
    monkeypatch.setattr(reader, "_queue", reader._Queue())  # another process
    monkeypatch.setattr(reader, "QUIET_SECONDS", 0.05)
    _view(folder)
    assert reader.wait_idle(20) and _words(_asked()[0])[0] == ("user", "left behind")


def test_only_chats_of_a_person_in_this_project_are_read(athena, monkeypatch):
    folder = athena.project()
    child = _agent(athena.model_url, athena.store, "s-child")
    child.platform = "subagent"
    athena.say("do this part", "s-child", agent=child)
    athena.say("scheduled", "s-cron", folder=folder, source="cron")
    athena.in_folder(athena.tmp_path)
    athena.say("elsewhere", "s-out")
    athena.in_folder(folder["path"])
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    athena.say("hidden", "s-hidden", folder=folder, read=False)
    athena.store.sessions.set_hidden("s-hidden", True)  # after it was planned
    key = reader._Key(pdb.projects_db_path(), folder["project_id"], "s-hidden")
    assert reader.read_chat(key) is False and _Chosen.requests == []
    assert _view(folder)["writer"] == {"state": "on", "working": False, "earlier_chats": 0, "left_out": 0}


@pytest.mark.parametrize("fails", [500, 404, 401, 429])
def test_a_failing_model_is_never_replaced_by_another(athena, fails):
    folder = athena.project()
    _Chosen.fails = fails
    athena.say("Leave out sample S05", folder=folder)
    mains = [request for request in _Model.requests if "You keep a short overview" in json.dumps(request)]
    assert _Chosen.requests and mains == [] and _lines(folder) == []
    _Chosen.fails, _Chosen.answer = 0, _decides("Leave out sample S05")
    athena.say("that is decided", folder=folder)  # nothing was lost
    assert [text for role, text in _words(_asked()[0]) if role == "user"] == ["Leave out sample S05", "that is decided"]
    assert _lines(folder) == ["Leave out sample S05"]


def test_without_the_check_of_the_model_nothing_is_sent(athena):
    from hermes_cli.plugins import get_plugin_manager
    folder = athena.project()
    athena.say("one", folder=folder)
    get_plugin_manager()._hooks["pre_auxiliary_call"].clear()
    athena.say("two", folder=folder)
    assert len(_Chosen.requests) == 1


def test_a_chat_that_used_the_hpc_is_read_only_by_a_model_allowed_there(athena):
    folder = athena.project()
    _mark("hpc", "s-hpc")
    _Chosen.answer = _decides("The filter gave 4411 variants", section="now")
    athena.say("The filter gave 4411 variants", "s-hpc", folder=folder)
    assert _Chosen.requests == []
    assert _view(folder)["writer"] == {"state": "on", "working": False, "earlier_chats": 0, "left_out": 1}

    athena.choose({"id": "small", "reads": []}, {"id": "local", "reads": ["hpc"], "provider": None})
    athena.say("again", "s-hpc", folder=folder)  # allowed, but it cannot be reached now
    assert _Chosen.requests == [] and _view(folder)["writer"]["left_out"] == 0
    athena.choose({"id": "local", "reads": ["hpc"], "provider": None})
    assert _view(folder)["writer"]["state"] == "waiting"

    athena.choose({"id": "small", "reads": []}, {"id": "local", "reads": ["hpc"]})
    _view(folder)
    assert reader.wait_idle(20)
    assert [request["model"] for request in _Chosen.requests] == ["local"]
    [line] = _view(folder)["now"]
    assert line["places"] == ["hpc"]

    # Neither another chat nor its update gets to see the line.
    _Chosen.answer = staticmethod(lambda _given: [])
    athena.say("hello", "s-2", folder=folder)
    assert "4411" not in json.dumps(_Model.requests[-1])
    assert _Chosen.requests[-1]["model"] == "small" and _asked()[-1]["overview"] == []
    _mark("hpc", "s-hpc", "s-3")
    athena.say("hello", "s-3", folder=folder)
    assert "4411" in json.dumps(_Model.requests[-1])


def test_marks_that_cannot_be_read_stop_the_reading(athena):
    folder = athena.project()
    _mark("expedition", "s-9")
    (get_hermes_home() / "athena" / "expedition-chats.json").write_text("{")
    athena.say("hello", folder=folder)
    assert _Chosen.requests == []


def test_pausing_stops_reading_and_what_was_said_meanwhile_waits_for_the_user(athena, monkeypatch):
    folder = athena.project()
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    athena.say("before the pause", folder=folder, read=False)
    paused = _rpc("overview.pause", {"id": folder["project_id"], "paused": True})
    assert paused["writer"]["state"] == "paused"
    monkeypatch.setattr(reader, "QUIET_SECONDS", 0.05)
    athena.say("while paused", folder=folder)
    assert _Chosen.requests == []
    assert _rpc("overview.pause", {"id": folder["project_id"], "paused": False})["writer"] == {
        "state": "on", "working": False, "earlier_chats": 1, "left_out": 0}
    athena.say("after it", folder=folder)
    assert [_words(given)[0][1] for given in _asked()] == ["after it"]


def test_an_answer_that_comes_after_the_pause_is_not_used(athena):
    folder = athena.project()

    def pausing(given):
        _rpc("overview.pause", {"id": folder["project_id"], "paused": True})
        return _decides("Leave out sample S05").__func__(given)
    _Chosen.answer = staticmethod(pausing)
    athena.say("Leave out sample S05", folder=folder)
    assert len(_Chosen.requests) == 1 and _lines(folder) == []


def test_a_chat_that_moves_leaves_what_it_said_to_the_project_it_was_in(athena, monkeypatch):
    one, two = athena.project("One"), athena.project("Two")
    monkeypatch.setattr(reader, "QUIET_SECONDS", 0.6)
    athena.in_folder(one["path"])
    athena.say("said in one", folder=one, read=False)
    athena.in_folder(two["path"])
    athena.say("said in two", folder=two)
    assert sorted((given["project"], _words(given)[0][1], len(given["new_messages"])) for given in _asked()) == [
        ("One", "said in one", 2), ("Two", "said in two", 2)]


def _subagent_notice():
    from agent.completion_notices.rendering import format_process_notification
    return format_process_notification({
        "type": "async_delegation", "delegation_id": "d1", "goal": "read", "status": "completed",
        "summary": "Run it with 64 GB."})


@pytest.mark.parametrize("notice", [
    lambda: "[Athena notice, not from the user] Job 4711 finished. Run it with 64 GB.", _subagent_notice],
    ids=["athena", "subagent"])
def test_what_the_app_says_in_the_users_name_is_not_their_word(athena, notice):
    folder = athena.project()
    _Chosen.answer = _decides("Run it with 64 GB")
    notice = notice()
    athena.say(notice, folder=folder)
    assert _Chosen.requests == []  # nothing the user said
    _Chosen.answer = staticmethod(lambda given: [{
        "op": "add", "line": None, "section": "decided", "text": "Run it with 64 GB",
        "sources": [{"id": given["earlier_messages"][0]["id"], "quote": "Run it with 64 GB"},
                    {"id": given["new_messages"][1]["id"], "quote": "MODEL-ANSWER"}]}])
    athena.say("thanks", folder=folder)
    assert _words(_asked()[0], "earlier_messages")[0] == ("notice", notice)
    assert _lines(folder) == []


def test_a_file_the_chat_read_is_named_as_the_source(athena):
    folder = athena.project()
    path = f"{folder['path']}/files/plan.md"
    with open(path, "w") as handle:
        handle.write("Depth limit: 20x\n")
    agent = _agent(athena.model_url, athena.store, "s-1", toolsets=("file",))
    athena.say(f"PLEASE-WRITE {path}", folder=folder, agent=agent)
    tools = [message for message in _asked()[0]["new_messages"] if message["from"] == "tool"]
    assert tools and {message["source"] for message in tools} == {path} and "Depth limit" in tools[0]["text"]


def test_a_deleted_chat_leaves_its_line_without_its_words(athena):
    from hermes_cli.lifecycle import invoke_hook
    folder = athena.project()
    _Chosen.answer = _decides("Leave out sample S05")
    athena.say("Leave out sample S05, it is my cousin's", folder=folder)
    invoke_hook("on_session_delete", session_id="s-1", deleted_ids=["s-1"], reason="archive")
    assert _view(folder)["decided"][0]["sources"][0]["quote"]
    invoke_hook("on_session_delete", session_id="s-1", deleted_ids=["s-1"], reason="delete")
    [source] = _view(folder)["decided"][0]["sources"]
    assert source["gone"] is True and source["quote"] is None


def test_a_long_chat_is_read_in_parts(athena, monkeypatch):
    folder = athena.project()
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    for n in range(5):
        athena.say(f"message {n}", folder=folder, read=False)
    monkeypatch.setattr(reader, "MAX_TURNS", 2)
    _rpc("overview.read_earlier", {"id": folder["project_id"]})  # nothing earlier: what is planned stays
    athena.say("message 5", folder=folder)
    users = [[text for role, text in _words(given) if role == "user"] for given in _asked()]
    assert users == [["message 0", "message 1"], ["message 2", "message 3"], ["message 4", "message 5"]]
    assert len(_asked()[1]["earlier_messages"]) == reader.CONTEXT_MESSAGES


def test_an_address_is_found_however_the_config_names_it(athena, chosen):
    path = get_hermes_home() / "config.yaml"
    config = json.loads(path.read_text())
    config["providers"]["gateway"]["api"] = config["providers"]["gateway"].pop("base_url")
    path.write_text(json.dumps(config))
    athena.say("hello", folder=athena.project())
    assert len(_asked()) == 1 and reader._base_url("custom:gateway") == chosen
    assert reader._base_url("custom:nobody") == ""
