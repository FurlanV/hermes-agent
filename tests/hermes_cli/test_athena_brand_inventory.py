"""Athena (F14): the engine's Hermes inventory is current enough, and its guard works.

After an upstream merge this fails on a hook the merge dropped and on new text that says Hermes
where no hook covers it (scripts/athena_brand_inventory.py --check).
"""
import ast
import importlib.util
import shutil
import sys
from pathlib import Path

import pytest

from hermes_cli import athena_brand

REPO = Path(__file__).resolve().parents[2]

pytestmark = pytest.mark.skipif(
    not (REPO / ".git").exists() or shutil.which("git") is None, reason="needs the git checkout")


@pytest.fixture(scope="module")
def inventory():
    spec = importlib.util.spec_from_file_location("athena_brand_inventory", REPO / "scripts/athena_brand_inventory.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def mentions(inventory):
    return inventory.scan()


def _routes(inventory, file, source):
    scan = inventory._Scan(file)
    scan.visit(ast.parse(source))
    return [(text, inventory._route(file, text, stack).name) for text, stack in scan.found]


def test_nothing_is_new_since_the_committed_inventory(inventory, mentions):
    assert inventory.problems(mentions) == []


def test_no_string_is_left_without_a_route(inventory, mentions):
    assert [m for m in mentions if m.route.name == "other text"] == []


def test_a_new_open_mention_fails_the_check(inventory, mentions):
    fresh = inventory.Mention("hermes_cli/brand_new.py", "Hermes has something new to say", inventory.R_CLI)
    assert inventory.problems([*mentions, fresh]) == [
        "new open mention: hermes_cli/brand_new.py: Hermes has something new to say"]


def test_a_new_mention_a_hook_covers_does_not_fail_the_check(inventory, mentions):
    fresh = inventory.Mention("agent/prompt_builder.py", "Hermes has a new guidance line", inventory.R_PROMPT)
    assert inventory.problems([*mentions, fresh]) == []


def test_a_lost_hook_and_an_unlisted_hook_fail_the_check(inventory, monkeypatch):
    kept = athena_brand.HOOKS
    monkeypatch.setattr(athena_brand, "HOOKS", (*kept, ("agent/i18n.py", "athena_brand.gone(", "a hook a merge dropped")))
    assert inventory.hook_problems() == [
        "hook lost: agent/i18n.py no longer has `athena_brand.gone(` (a hook a merge dropped)"]
    monkeypatch.setattr(athena_brand, "HOOKS", tuple(h for h in kept if h[0] != "tools/schemas.py"))
    assert inventory.hook_problems() == [
        "unlisted hook: tools/schemas.py calls athena_brand but is not in athena_brand.HOOKS"]


def test_strings_are_told_apart_by_what_holds_them(inventory):
    source = '''
"""Hermes in a docstring is not listed."""
import logging
logger = logging.getLogger(__name__)
# Hermes in a comment is not listed.

def run(parser):
    """Hermes here neither."""
    logger.info("Hermes started")
    print("Hermes is ready")
    print("Run `hermes setup`, see ~/.hermes and Hermes Agent v1.2")
    parser.add_argument("--fast", help="Make Hermes answer faster")
    raise RuntimeError(f"Hermes could not start {parser}")
'''
    assert _routes(inventory, "hermes_cli/example.py", source) == [
        ("Hermes started", "log"),
        ("Hermes is ready", "command-line output"),
        ("Make Hermes answer faster", "command-line help"),
        ("Hermes could not start {}", "error message"),
    ]


def test_routes_follow_the_file_too(inventory):
    tool = 'SCHEMA = {"name": "x", "description": "Ask Hermes to do it"}\n\ndef run():\n    return "Hermes did it"\n'
    assert _routes(inventory, "tools/example_tool.py", tool) == [
        ("Ask Hermes to do it", "tool description"), ("Hermes did it", "tool result text")]
    assert _routes(inventory, "agent/prompt_builder.py", 'GUIDE = "Hermes delivers their message"\n') == [
        ("Hermes delivers their message", "system prompt")]
    assert _routes(inventory, "gateway/run.py", 'async def f(a):\n    await a.send("Hermes is back")\n') == [
        ("Hermes is back", "messaging gateway text")]
    assert _routes(inventory, "agent/example.py", 'NOTE = "Hermes stopped this turn"\n') == [
        ("Hermes stopped this turn", "agent text on another path")]
    assert _routes(inventory, "agent/turn_failure_copy.py", 'NOTE = "Hermes stopped this turn"\n') == [
        ("Hermes stopped this turn", "agent status and failure text")]
    assert _routes(inventory, "agent/example.py", 'def f(agent):\n    agent._emit_warning("Hermes is waiting")\n') == [
        ("Hermes is waiting", "agent status and failure text")]


def test_the_document_round_trips_its_open_rows(inventory, mentions):
    rows, counts = inventory.recorded(inventory.render(mentions))
    assert rows == inventory.open_rows(mentions)
    assert counts == inventory.open_counts(mentions)
