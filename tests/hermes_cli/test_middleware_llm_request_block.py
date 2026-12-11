"""An ``llm_request`` middleware may refuse a model request: ``{"action": "block", "message": ...}``.

The request is not sent: ``apply_llm_request_middleware`` raises ``ModelRequestBlocked``, which the turn loop turns into
the turn's reply with no retry and no fallback (tests/agent/test_model_request_block.py). Other request middleware
kinds do not block.
"""

import pytest

from hermes_cli import plugins
from hermes_cli.middleware import ModelRequestBlocked, apply_llm_request_middleware, apply_tool_request_middleware
from hermes_cli.plugins import PluginManager

_PLUGIN = """
def register(ctx):
    def llm(**kw):
        if kw['request'].get('refuse'):
            return {'action': 'block', 'message': 'Not this model.', 'source': 'policy'}
        if kw['request'].get('no_message'):
            return {'action': 'block'}
        return None
    def tool(**kw):
        return {'action': 'block', 'message': 'ignored for tools'}
    ctx.register_middleware('llm_request', llm)
    ctx.register_middleware('tool_request', tool)
"""


@pytest.fixture
def manager(tmp_path, monkeypatch):
    home = tmp_path / "home"
    plugin = home / "plugins" / "request_block"
    plugin.mkdir(parents=True)
    (plugin / "plugin.yaml").write_text("name: request_block\nversion: 0.1.0\n")
    (plugin / "__init__.py").write_text(_PLUGIN)
    (home / "config.yaml").write_text("plugins:\n  enabled: [request_block]\n")
    monkeypatch.setenv("HERMES_HOME", str(home))
    loaded = PluginManager()
    loaded.discover_and_load()
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: loaded)
    return loaded


def test_a_block_with_a_message_refuses_the_request(manager):
    with pytest.raises(ModelRequestBlocked) as raised:
        apply_llm_request_middleware({"refuse": True, "messages": []})
    assert raised.value.message == "Not this model." and raised.value.source == "policy"


def test_a_block_without_a_message_is_ignored(manager):
    result = apply_llm_request_middleware({"no_message": True})
    assert result.payload == {"no_message": True}


def test_a_request_the_middleware_does_not_refuse_goes_on(manager):
    assert apply_llm_request_middleware({"messages": []}).payload == {"messages": []}


def test_tool_request_middleware_cannot_block_this_way(manager):
    result = apply_tool_request_middleware("fixture", {"input": 1})
    assert result.payload == {"input": 1}
