"""Athena (F39 slice 09): the model that turns a ticket into a plan, and what decides that it is asked.

A request goes over hermes's real auxiliary client to a stand-in for the model an administrator chose. What reached it
is what is checked.
"""

from __future__ import annotations

import json
import logging
import os

import pytest

from hermes_constants import get_hermes_home
from hermes_cli import athena_planning as planning
from hermes_cli.athena_overview_writer import only_chosen_model
from hermes_cli.athena_private_errors import private_errors
from tests.hermes_cli.test_athena_overview_reader import (
    _Chosen,
    _mark,
    athena,
    athena_on,
    chosen,
    in_folder,
    model_url,
    store,
)
from tests.hermes_cli.test_athena_overview_start import _called

FORMAT = {"type": "json_schema", "json_schema": {"name": "plan_step", "schema": {"type": "object"}}}
MESSAGES = [{"role": "system", "content": "Plan it."}, {"role": "user", "content": "{}"},
            {"role": "assistant", "content": "not a plan"}, {"role": "user", "content": "Again."}]


@pytest.fixture
def scope(athena, monkeypatch):
    """Writes ``athena.projects`` of the managed scope, with these models or this section."""
    from hermes_cli.plugins import get_plugin_manager
    monkeypatch.setattr(_Chosen, "_reply", classmethod(
        lambda _cls, _messages: {"role": "assistant", "content": "ANSWER"}))

    def choose(*ids, **section):
        models = [{"id": one, "provider": "custom:gateway", "model": one} for one in ids]
        athena.choose(projects={"enabled": True, "planning": {"models": models}, **section})
    choose("small")
    get_plugin_manager().discover_and_load()
    return choose


def test_the_chosen_model_gets_the_messages_as_they_are(scope):
    assert planning.planning_on() and [model.id for model in planning.models()] == ["small"]
    assert planning.ask(planning.route(), MESSAGES, FORMAT, 20.0) == "ANSWER"
    [sent] = _Chosen.requests
    assert sent["model"] == "small" and sent["messages"] == MESSAGES
    assert not sent.get("tools") and sent["response_format"] == FORMAT


def test_with_no_model_or_the_row_off_there_is_no_route(scope):
    scope()
    assert planning.planning_on() and planning.models() == () and planning.route() is None
    scope("small", planning=None)
    assert not planning.planning_on() and planning.route() is None
    scope("small", enabled=False)
    assert not planning.planning_on() and planning.route() is None
    reached = {"id": "small", "provider": "custom:gateway", "model": "small"}
    scope(planning={"models": [{"id": "local"}, reached]})  # the first is chosen, and it cannot be reached now
    assert planning.route().model == "small"
    scope(planning={"models": ["odd", {"provider": "p"}, {"id": "local", "provider": 5, "model": "m"}]})
    assert planning.route() is None and _Chosen.requests == []


def test_a_model_that_is_taken_away_meanwhile_gets_nothing(scope):
    route = planning.route()
    scope("other")
    with pytest.raises(planning.NotRead):
        planning.ask(route, MESSAGES, FORMAT, 20.0)
    assert _Chosen.requests == []


def test_a_request_without_the_route_or_without_the_check_is_not_sent(scope):
    asked = {"aux_task": planning.TASK, "model": "small", "base_url": planning.route().base_url}
    refused = only_chosen_model(**asked)
    assert refused == {"action": "block", "message": "Athena plans a ticket only with the model chosen for it."}
    assert only_chosen_model(aux_task="athena_projects_start")["message"] == (
        "Athena drafts a project's first overview only with the model chosen for it.")
    from hermes_cli.plugins import get_plugin_manager
    get_plugin_manager()._hooks["pre_auxiliary_call"].clear()
    with pytest.raises(planning.NotRead):
        planning.ask(planning.route(), MESSAGES, FORMAT, 20.0)
    assert _Chosen.requests == []


@pytest.mark.parametrize("status", [400, 401, 402, 404, 429, 500, 503])
def test_an_error_that_repeats_the_request_is_logged_by_its_kind_only(scope, monkeypatch, caplog, status):
    said = "JANE-DOE-7654321"

    def repeat(self):
        length = int(self.headers.get("Content-Length", 0))
        body = json.dumps({"error": {"message": self.rfile.read(length).decode(), "code": "x"}}).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        type(self).requests.append({"failed": True})
    monkeypatch.setattr(_Chosen, "do_POST", repeat)
    for name in ("agent", "hermes_cli"):
        caplog.set_level(logging.DEBUG, logger=name)
    with pytest.raises(planning.NotRead) as caught:
        planning.ask(planning.route(), [{"role": "user", "content": said}], FORMAT, 20.0)
    assert _Chosen.requests and said not in str(caught.value) and said not in caplog.text


def test_the_errors_of_every_other_request_are_logged_as_before():
    def line():
        record = logging.LogRecord("x", logging.INFO, "x", 1, "%s", (ValueError("why"),), None)
        assert logging.getLogger("agent.auxiliary_client").filter(record)
        return record.getMessage()
    with private_errors():
        assert line() == "ValueError"
    assert line() == "why"


def test_the_route_is_known_by_the_administrators_name(scope):
    scope(planning={"models": [{"id": "vendor/small", "provider": "custom:gateway", "model": "small"}]})
    route = planning.route()
    assert (route.model, planning.id_of(route)) == ("small", "vendor/small")
    scope("other")
    assert planning.id_of(route) == "small"


def test_a_file_of_a_chat_with_marks_is_from_elsewhere(scope, athena, tmp_path):
    folder = athena.project()
    file = os.path.join(folder["path"], "from_there.md")
    with open(file, "w") as out:
        out.write("x")
    assert not planning.elsewhere(folder["path"])("from_there.md")
    _mark("hpc", "s-hpc")
    athena.say("get it", "s-hpc", folder=folder, read=False)
    _called(athena, "s-hpc", folder,
            ("hpc_transfer", {"direction": "download", "local_path": "from_there.md", "cluster_path": "/hpf/x/a.md"}))
    known = planning.elsewhere(folder["path"])
    assert known("from_there.md") and known.places("from_there.md") == {"hpc"} and not known("other.md")
    (get_hermes_home() / "athena" / "hpc-cluster-chats.json").write_text("{")
    assert planning.elsewhere(folder["path"]) is None


def test_an_empty_answer_is_no_answer(scope, monkeypatch):
    monkeypatch.setattr(_Chosen, "_reply", classmethod(lambda _cls, _messages: {"role": "assistant", "content": " "}))
    with pytest.raises(planning.NotRead):
        planning.ask(planning.route(), MESSAGES, FORMAT, 20.0)
