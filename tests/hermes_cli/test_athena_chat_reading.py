"""Athena (F39 slice 08): a chat as the Project section's plugin may read it, under the rules of a project's overview.

Turns run in hermes's real agent loop; a request goes over hermes's real auxiliary client to a stand-in for the model an
administrator chose. What reached it is what is checked.
"""

from __future__ import annotations

import pytest

from hermes_cli import athena_chat_reading as reading
from hermes_cli import athena_overview_reader as reader
from hermes_cli.athena_overview_writer import only_chosen_model, turnless
from persistence.conversation.sessions import NewSession
from tests.hermes_cli.test_athena_overview_reader import (
    _agent,
    _Chosen,
    _mark,
    athena,
    athena_on,
    chosen,
    in_folder,
    model_url,
    store,
)

TASK = "athena_projects_suggest"
FORMAT = {"type": "json_schema", "json_schema": {"name": "tasks", "schema": {"type": "object"}}}


@pytest.fixture
def quiet(athena, monkeypatch):
    """The overview of the project is paused, so that only what a test asks reaches the chosen model."""
    from hermes_cli import projects_db as pdb
    folder = athena.project()
    with pdb.connect_closing() as conn:
        reader.pause(conn, folder["project_id"], True)
    monkeypatch.setattr(_Chosen, "_reply", classmethod(
        lambda _cls, _messages: {"role": "assistant", "content": '{"tasks": [{"title": "T"}]}'}))
    return lambda text, chat="s-1", **more: athena.say(text, chat, folder=folder, **more)


def _ask(session_id="s-1"):
    chat = reading.chat_of(session_id)
    route = reading.route_for(chat, TASK)
    with turnless(session_id):
        return reading.ask(route, "Find the tasks.", FORMAT, "[]", "tasks")


def test_the_chosen_model_is_asked_and_no_other(quiet):
    quiet("Check the empty departments")
    chat = reading.chat_of("s-1")
    assert [(message.role, message.text) for message in chat.messages] == [
        ("user", "Check the empty departments"), ("assistant", "MODEL-ANSWER")]
    assert (chat.places, chat.called, chat.parts) == (frozenset(), frozenset(), {"s-1"})
    assert 0 < reading.answered_until("s-1") <= chat.messages[-1].at + 1 and reading.answered_until("s-none") == 0
    assert _ask() == [{"title": "T"}]
    [sent] = _Chosen.requests
    assert sent["model"] == "small" and [one["content"] for one in sent["messages"]] == ["Find the tasks.", "[]"]


def test_with_no_model_chosen_there_is_no_route(quiet, athena):
    quiet("Check the empty departments")
    athena.choose()
    assert not reading.model_chosen() and reading.route_for(reading.chat_of("s-1"), TASK) is None
    athena.choose({"id": "local", "provider": None})  # chosen, and it cannot be reached now
    assert reading.model_chosen() and reading.route_for(reading.chat_of("s-1"), TASK) is None


def test_a_chat_with_data_of_a_place_needs_a_model_allowed_for_each_place(quiet, athena, store):
    from persistence.conversation.sessions import NewSession
    quiet("The run on the cluster failed", "s-hpc")
    store.sessions.create(NewSession(session_id="s-branch", source="local", parent_session_id="s-hpc"))
    _mark("hpc", "s-hpc")
    for chat in ("s-hpc", "s-branch"):  # what was made from it holds its text
        assert reading.chat_of(chat).places == {"hpc"} and reading.route_for(reading.chat_of(chat), TASK) is None
    athena.choose({"id": "small", "reads": []}, {"id": "local", "reads": ["hpc"]})
    assert reading.route_for(reading.chat_of("s-hpc"), TASK).model == "local"
    _mark("expedition", "s-hpc")
    assert reading.route_for(reading.chat_of("s-hpc"), TASK) is None
    assert _Chosen.requests == []


def test_a_call_that_was_refused_leaves_a_place_and_no_mark(quiet, store):
    """What the plugin gives a chat goes by the marks alone, or a chat could open the HPC's tickets by a refused call."""
    from hermes_cli.athena_chat_access import chat_places, sources_of
    from persistence.conversation.messages import NewMessage
    quiet("Look at the queue")
    store.messages.append("s-1", NewMessage(role="tool", content="Refused", tool_name="hpc_run", tool_call_id="c-1"))
    chat = reading.chat_of("s-1")
    assert chat.places == chat.called == {"hpc"} and reading.route_for(chat, TASK) is None
    assert [chat_places(source) for source in sources_of("s-1")] == [frozenset()]
    _mark("hpc", "s-1")
    assert [chat_places(source) for source in sources_of("s-1")] == [{"hpc"}]


def test_marks_that_cannot_be_read_and_a_mark_made_meanwhile_stop_the_request(quiet):
    from hermes_constants import get_hermes_home
    quiet("Check the empty departments")
    route = reading.route_for(reading.chat_of("s-1"), TASK)
    _mark("hpc", "s-1")
    with turnless("s-1"), pytest.raises(reading.NotRead):
        reading.ask(route, "Find the tasks.", FORMAT, "[]", "tasks")
    (get_hermes_home() / "athena" / "hpc-cluster-chats.json").write_text("{")
    chat = reading.chat_of("s-1")
    assert chat.places is None and reading.route_for(chat, TASK) is None and _Chosen.requests == []


def test_a_request_of_the_section_without_its_route_is_refused(quiet):
    quiet("Check the empty departments")
    asked = {"model": "small", "base_url": reading.route_for(reading.chat_of("s-1"), TASK).base_url}
    assert only_chosen_model(aux_task=TASK, **asked)["action"] == "block"
    assert only_chosen_model(aux_task="title_generation", **asked) is None
    with pytest.raises(ValueError):
        reading.route_for(reading.chat_of("s-1"), "title_generation")
    from hermes_cli.plugins import get_plugin_manager
    get_plugin_manager()._hooks["pre_auxiliary_call"].clear()
    with pytest.raises(reading.NotRead):
        _ask()
    assert _Chosen.requests == []


def test_only_a_chat_a_person_has_is_read(quiet, athena, store):
    quiet("hidden", "s-hidden")
    store.sessions.set_hidden("s-hidden", True)
    quiet("scheduled", "s-cron", source="cron")
    child = _agent(athena.model_url, store, "s-child")
    child.platform = "subagent"
    quiet("do this part", "s-child", agent=child, source="subagent")
    assert [reading.chat_of(chat) for chat in ("s-hidden", "s-cron", "s-child", "s-none")] == [None] * 4


def test_a_chat_is_read_once_quiet_and_tried_three_times(quiet, monkeypatch):
    tried = []

    def read(project_id, session_id):
        tried.append((project_id, session_id))
        raise reading.NotRead("no model answered")

    queue = reading.Queue("athena-projects", read)
    queue.plan("p1", "s-1")
    assert queue.wait_idle(20) and tried == [("p1", "s-1")] * 3
    monkeypatch.setattr(reader, "QUIET_SECONDS", 60.0)
    queue.plan("p1", "s-1")
    queue.hold("s-1")  # it answers again
    assert queue.wait_idle(5) and len(tried) == 3


def test_a_link_finds_the_chat_and_the_message_as_they_are_now(quiet, store):
    quiet("The poster still has the old colours.")
    [said] = [one for one in reading.chat_of("s-1").messages if one.role == "user"]
    row = reading.row_of("s-1", said.key)
    assert isinstance(row, int) and reading.row_of("s-1", str(row)) == row
    assert reading.row_of("s-1", "no-such-message") is None

    store.sessions.end("s-1", "compression")
    store.sessions.create(NewSession("s-2", source="desktop", parent_session_id="s-1"))
    store.sessions.set_title("s-2", "Posters")
    with reading.chats_now() as now:
        assert now("s-1") == now("s-2") == ("s-2", "Posters") and now("no-such-chat") is None
