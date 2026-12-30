"""An approval panel that just appeared ignores keys that would approve it."""

import queue
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock

from cli import HermesCLI


def _cli_with_fresh_prompt(shown_at):
    cli = HermesCLI.__new__(HermesCLI)
    cli._approval_lock = threading.Lock()
    cli._invalidate = MagicMock()
    cli._approval_state = {
        "command": "rm -rf build/", "description": "recursive delete",
        "choices": ["once", "session", "always", "deny"], "selected": 0,
        "response_queue": queue.Queue(), "shown_at": shown_at,
    }
    return cli


def test_early_keys_cannot_approve_but_deny_and_later_keys_act():
    event = SimpleNamespace(app=SimpleNamespace(invalidate=MagicMock()))
    cli = _cli_with_fresh_prompt(time.monotonic())
    answers = cli._approval_state["response_queue"]

    # A composer Enter / digit landing with the paint: no answer, and the highlight does not move.
    cli._handle_approval_selection()
    cli._tui_make_approval_number_handler(2)(event)
    assert answers.empty() and cli._approval_state["selected"] == 0

    # Deny is never delayed.
    cli._tui_make_approval_number_handler(3)(event)
    assert answers.get_nowait() == "deny"

    # Once the prompt has been on screen past the grace window, Enter approves as before.
    cli = _cli_with_fresh_prompt(time.monotonic() - 1.0)
    answers = cli._approval_state["response_queue"]
    cli._handle_approval_selection()
    assert answers.get_nowait() == "once"


def test_an_enter_sent_as_the_panel_appears_approves_nothing(monkeypatch):
    """Through the real callback: the first Enter is ignored, a later one answers."""
    monkeypatch.setattr("hermes_cli.cli_modal_mixin._APPROVAL_KEY_GRACE_S", 60)
    cli = HermesCLI.__new__(HermesCLI)
    cli._approval_lock, cli._approval_state, cli._approval_deadline = threading.Lock(), None, 0
    cli._invalidate = cli._paint_now = cli._ring_bell = cli._persist_prompt_summary = MagicMock()
    answers = []
    worker = threading.Thread(target=lambda: answers.append(cli._approval_callback("rm -rf build/", "delete")), daemon=True)
    worker.start()
    deadline = time.monotonic() + 5
    while cli._approval_state is None and time.monotonic() < deadline:
        time.sleep(0.005)

    cli._handle_approval_selection()
    assert cli._approval_state is not None and not answers

    monkeypatch.setattr("hermes_cli.cli_modal_mixin._APPROVAL_KEY_GRACE_S", 0)
    cli._handle_approval_selection()
    worker.join(timeout=5)
    assert answers == ["once"]
