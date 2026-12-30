"""Output printed before a command is yielded to the background is masked like a finished command's.

Kept apart from test_terminal_yield_to_background.py, which runs on Linux only.
"""
import json
import threading
import time

import pytest

from terminal_backends.process_registry import process_registry
from tools import context as interrupt_mod
from tools.terminal_tool import terminal_tool


@pytest.mark.platforms("posix")
@pytest.mark.live_system_guard_bypass
def test_yielded_output_gets_the_completed_result_processing(tmp_path, monkeypatch):
    """The early return used to hand back the raw capture (#160036). The tool result is also what the
    saved chat holds and what ``post_tool_call`` hooks receive, so nothing else needs masking."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr("agent.redact._REDACT_ENABLED", True)
    secret = "sk-proj-" + "Zq8xR2vT9mW4nB7kL1pS6dF3hJ0cY5gA"
    res = {}

    def worker():
        res["result"] = json.loads(terminal_tool(
            f"printf '\\033[31mkey {secret}\\033[0m\\n'; sleep 60", task_id="yield-redact", timeout=90))

    t = threading.Thread(target=worker, daemon=True)
    t.start()
    time.sleep(1.5)
    interrupt_mod.request_yield(t.ident)
    t.join(timeout=15)
    assert not t.is_alive(), "terminal tool still blocked on the command after the yield request"
    r = res["result"]
    try:
        assert r["status"] == "yielded_to_background"
        assert r["output"].startswith("key ") and secret not in r["output"], r["output"]
        assert "\x1b" not in r["output"], r["output"]
    finally:
        assert process_registry.kill_process(r["session_id"])["status"] == "killed"
    process_registry.completion_queue.get(timeout=5)
