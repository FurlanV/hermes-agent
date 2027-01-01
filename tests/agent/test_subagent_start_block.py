"""A ``subagent_start`` hook may refuse a child: ``{"action": "block", "message": ...}``.

It is asked once the child is built, so that it can see the model and the address the child would use, and before
anything is sent. ``side_task_of`` names the chat of an auxiliary call made outside a turn, for the hook that may
refuse that one (tests/agent/test_auxiliary_call_block.py).
"""

import json
from contextlib import nullcontext

import pytest

from agent.auxiliary_client import call_llm
from agent.auxiliary_hooks import side_task_of
from agent.subagents.spawn import delegate_task
from hermes_cli.plugins import PluginContext, PluginManifest
from tests.agent.test_auxiliary_hooks import aux_client, manager
from tests.fixtures.storage_seed import seed_session
from tests.hermes_cli.test_athena_folder_hooks import _agent, _Model, model_url, plugins, store


@pytest.fixture
def parent(plugins, store, model_url):
    seed_session(store, "chat-1", "local")
    agent = _agent(model_url, store, "chat-1")
    _Model.requests.clear()
    return agent


def _on_start(plugins, answer):
    asked = []
    context = PluginContext(PluginManifest(name="rule", source="user"), plugins.get_plugin_manager())
    context.register_hook("subagent_start", lambda **kw: asked.append(kw) or answer)
    return asked


def test_a_block_refuses_the_child_and_nothing_is_sent(plugins, parent, model_url):
    asked = _on_start(plugins, {"action": "block", "message": "Not for this chat."})
    assert "Not for this chat." in delegate_task(goal="say hello", parent_agent=parent)
    assert _Model.requests == []
    assert parent._active_children == []
    [start] = asked
    assert (start["parent_session_id"], start["child_model"], start["child_base_url"].rstrip("/")) == (
        "chat-1", parent.model, model_url.rstrip("/"))
    assert start["child_profile_home"] == ""


@pytest.mark.parametrize("answer", [None, {"action": "block"}, {"action": "allow", "message": "ok"}, "no"])
def test_a_hook_that_does_not_block_leaves_the_child_alone(plugins, parent, answer):
    _on_start(plugins, answer)
    [entry] = json.loads(delegate_task(goal="say hello", parent_agent=parent))["results"]
    assert entry["status"] == "completed" and _Model.requests


@pytest.mark.parametrize(("named", "seen"), [(side_task_of("chat-1"), "chat-1"), (nullcontext(), "")])
def test_an_auxiliary_call_outside_a_turn_names_its_chat(manager, aux_client, named, seen):
    fired = []
    manager.register_hook("pre_auxiliary_call", lambda **kw: fired.append(kw))
    with named:
        call_llm(task="compression", messages=[{"role": "user", "content": "summarize"}])
    assert [(kw["session_id"], kw["turn_id"]) for kw in fired] == [(seen, "")]
