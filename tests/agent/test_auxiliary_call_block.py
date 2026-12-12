"""A ``pre_auxiliary_call`` hook may refuse an auxiliary call: ``{"action": "block", "message": ...}``.

The provider is not called; the auxiliary task gets ``AuxiliaryCallBlocked``, as it would a provider's error. A hook
that answers anything else, or raises, leaves the call alone (tests/agent/test_auxiliary_hooks.py).
"""

import pytest

from agent.auxiliary_client import call_llm
from agent.auxiliary_hooks import AuxiliaryCallBlocked
from tests.agent.test_auxiliary_hooks import aux_client, manager


def test_a_block_refuses_the_call_and_nothing_is_sent(manager, aux_client):
    manager.register_hook("pre_auxiliary_call", lambda **kw: {"action": "block", "message": "Not for this chat."})
    with pytest.raises(AuxiliaryCallBlocked) as raised:
        call_llm(task="title_generation", messages=[{"role": "user", "content": "hi"}])
    assert raised.value.message == "Not for this chat."
    aux_client.chat.completions.create.assert_not_called()


def test_a_hook_that_does_not_block_leaves_the_call_alone(manager, aux_client):
    manager.register_hook("pre_auxiliary_call", lambda **kw: {"action": "block"})  # no message: not a block
    manager.register_hook("pre_auxiliary_call", lambda **kw: None)
    call_llm(task="title_generation", messages=[{"role": "user", "content": "hi"}])
    aux_client.chat.completions.create.assert_called_once()
