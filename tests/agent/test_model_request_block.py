"""A model request an ``llm_request`` middleware refuses ends the turn with the middleware's message.

Nothing is sent to the provider, and the refusal is not retried or sent to a fallback provider: a fallback re-uses the
request (and its id), and would be refused too. The turn's exit reason names the plugin block.
"""

from agent.conversation_loop import MODEL_REQUEST_BLOCK_EXIT_REASON
from hermes_cli.middleware import ModelRequestBlocked
from tests.agent.test_run_agent_codex_responses import _build_relay_agent


def test_a_blocked_request_is_not_sent_and_ends_the_turn_with_its_message(monkeypatch):
    agent = _build_relay_agent(monkeypatch)
    agent._disable_streaming = True
    sent = []

    def refuse(request, **context):
        raise ModelRequestBlocked("This chat may only use allowed models.", "policy")

    monkeypatch.setattr("hermes_cli.middleware.apply_llm_request_middleware", refuse)
    monkeypatch.setattr(agent, "_interruptible_api_call", lambda api_kwargs: sent.append(api_kwargs))
    activated = []
    monkeypatch.setattr(agent, "_try_activate_fallback", lambda *a, **k: activated.append(1) or False, raising=False)

    result = agent.run_conversation("Summarise the job output.")

    assert sent == []
    assert activated == []
    assert result["final_response"] == "This chat may only use allowed models."
    assert result.get("turn_exit_reason", MODEL_REQUEST_BLOCK_EXIT_REASON) == MODEL_REQUEST_BLOCK_EXIT_REASON
