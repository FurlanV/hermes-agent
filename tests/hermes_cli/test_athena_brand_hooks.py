"""Athena (F14): the brand pass at the places engine text leaves for the model or a user.

Tool descriptions, slash-command descriptions, catalog messages, skill bodies, the TUI gateway's
error and status events, argparse output. Each is renamed in an Athena install and is upstream's
text in a stock run. The rules, the switch and the identity are in test_athena_brand.py.
"""
import argparse
import json
from unittest.mock import patch

import pytest

from hermes_cli import athena_brand


@pytest.fixture(autouse=True)
def _reset_switch():
    athena_brand.set_enabled_for_tests(None)
    yield
    athena_brand.set_enabled_for_tests(None)


@pytest.fixture
def on():
    athena_brand.set_enabled_for_tests(True)


@pytest.fixture
def off():
    athena_brand.set_enabled_for_tests(False)


# ── tools ────────────────────────────────────────────────────────────────────


def test_a_tool_schema_keeps_everything_the_model_types():
    tool = {"type": "function", "function": {
        "name": "Hermes_tool", "description": "Ask Hermes to run `hermes cron list` in ~/.hermes.",
        "parameters": {"type": "object", "properties": {
            "Hermes": {"type": "string", "description": "What Hermes should do", "enum": ["Hermes", "other"],
                       "default": "Hermes", "examples": ["Hermes"]},
            "description": {"type": "string", "title": "A Hermes title"}}, "required": ["Hermes"]}}}
    before = json.dumps(tool, sort_keys=True)
    out = athena_brand.brand_schema(tool)
    assert json.dumps(tool, sort_keys=True) == before  # the registry's own schema is not mutated
    fn = out["function"]
    assert fn["name"] == "Hermes_tool"
    assert fn["description"] == "Ask Athena to run `hermes cron list` in ~/.hermes."
    props = fn["parameters"]["properties"]
    assert set(props) == {"Hermes", "description"}
    assert props["Hermes"]["description"] == "What Athena should do"
    assert props["Hermes"]["enum"] == ["Hermes", "other"]
    assert props["Hermes"]["default"] == "Hermes" and props["Hermes"]["examples"] == ["Hermes"]
    assert props["description"]["title"] == "An Athena title"
    assert fn["parameters"]["required"] == ["Hermes"]


def test_an_unchanged_schema_is_returned_as_is():
    tool = {"type": "function", "function": {"name": "x", "description": "Read a file.", "parameters": {}}}
    assert athena_brand.brand_schema([tool])[0] is tool


def _tool_definitions():
    import model_tools

    with patch("hermes_cli.plugins.discover_plugins", lambda: None):
        return model_tools.get_tool_definitions(quiet_mode=True)


def _texts(node, key=""):
    if isinstance(node, str):
        yield key, node
    elif isinstance(node, dict):
        for k, v in node.items():
            yield from _texts(v, k)
    elif isinstance(node, list):
        for item in node:
            yield from _texts(item, key)


def test_the_tools_the_model_receives_name_athena(on):
    branded = _tool_definitions()
    athena_brand.set_enabled_for_tests(False)
    stock = _tool_definitions()
    assert [t["function"]["name"] for t in branded] == [t["function"]["name"] for t in stock]
    assert any("Hermes" in text for _key, text in _texts(stock)), "the fixture no longer exercises the pass"
    left = [(key, r) for key, text in _texts(branded) if key in ("description", "title")
            for r in athena_brand.residue(text)]
    assert left == []
    # Nothing but descriptions changed: structure, names, enums and defaults are identical.
    strip = lambda node: (
        {k: strip(v) for k, v in node.items() if not (k in ("description", "title") and isinstance(v, str))}
        if isinstance(node, dict) else [strip(i) for i in node] if isinstance(node, list) else node)
    assert strip(branded) == strip(stock)


def test_the_tools_are_upstreams_in_a_stock_run(off):
    import model_tools

    with patch("hermes_cli.plugins.discover_plugins", lambda: None):
        raw = model_tools._compute_tool_definitions(None, None, True)
        assert model_tools.get_tool_definitions(quiet_mode=True) == raw


# ── slash commands, catalog messages, skills ─────────────────────────────────


def test_slash_command_descriptions(on):
    from hermes_cli.commands import resolve_command

    assert resolve_command("snapshot").describe() == "Create or restore state snapshots of Athena config/state"
    assert resolve_command("busy").describe() == "Control how messages behave while Athena is working"
    assert "'Hey Hermes'" in resolve_command("wake").describe()  # the phrase a user says aloud
    assert resolve_command("snapshot").description.count("Hermes") == 1  # the registry itself is upstream's


def test_no_slash_command_description_says_hermes(on):
    from hermes_cli.commands import COMMAND_REGISTRY

    left = {cmd.name: athena_brand.residue(cmd.describe()) for cmd in COMMAND_REGISTRY}
    assert {name: r for name, r in left.items() if r} == {}


def test_slash_command_descriptions_in_a_stock_run(off):
    from hermes_cli.commands import resolve_command

    assert resolve_command("snapshot").describe() == resolve_command("snapshot").description


def test_catalog_messages(on):
    from agent.i18n import t

    key = next(key for key, value in __import__("agent.i18n", fromlist=["x"])._load_catalog("en").items()
               if "`hermes update`" in value and "Hermes is running" in value)
    text = t(key, lang="en")
    assert "`hermes update`" in text and "Athena is running" in text
    assert athena_brand.residue(text) == []


def test_every_english_catalog_message_names_athena(on):
    from agent import i18n

    catalog = i18n._load_catalog("en")
    assert sum("Hermes" in value for value in catalog.values()) > 50
    left = {key: athena_brand.residue(i18n.t(key, lang="en")) for key, value in catalog.items() if "Hermes" in value}
    assert {key: r for key, r in left.items() if r} == {}


def test_a_message_is_renamed_but_its_arguments_are_not(on, monkeypatch):
    from agent import i18n

    monkeypatch.setattr(i18n, "_load_catalog", lambda lang, home=None: {"x.y": "Hermes greets {name}"})
    assert i18n.t("x.y", lang="en", name="Hermes Fan") == "Athena greets Hermes Fan"


def test_catalog_messages_in_a_stock_run(off):
    from agent import i18n

    catalog = i18n._load_catalog("en")
    key = next(key for key, value in catalog.items() if "Hermes" in value and "{" not in value)
    assert i18n.t(key, lang="en") == catalog[key]


def test_a_skill_body_is_renamed_outside_its_code(on):
    body = "# Using Hermes\n\nHermes reads `~/.hermes/config.yaml`.\n\n```bash\nhermes gateway setup  # Hermes\n```\n"
    out = athena_brand.brand_skill_view({"success": True, "name": "hermes-agent", "description": "Help with Hermes.",
                                         "content": body, "path": "hermes-agent/SKILL.md"})
    assert out["name"] == "hermes-agent" and out["path"] == "hermes-agent/SKILL.md"
    assert out["description"] == "Help with Athena."
    assert out["content"] == ("# Using Athena\n\nAthena reads `~/.hermes/config.yaml`.\n\n"
                              "```bash\nhermes gateway setup  # Hermes\n```\n")
    assert out["brand_note"] == athena_brand.SKILL_NOTE


def test_a_skill_that_does_not_say_hermes_is_returned_as_is(on):
    result = {"success": True, "content": "Plot with matplotlib.", "description": "Plots."}
    assert athena_brand.brand_skill_view(result) is result


def test_the_skills_list_renames_descriptions_only(on):
    listing = {"success": True, "skills": [{"name": "hermes-agent", "description": "Configure Hermes.",
                                            "category": "Hermes"}], "categories": ["Hermes"], "count": 1}
    out = athena_brand.brand_descriptions(listing)
    assert out["skills"] == [{"name": "hermes-agent", "description": "Configure Athena.", "category": "Hermes"}]
    assert out["categories"] == ["Hermes"] and listing["skills"][0]["description"] == "Configure Hermes."
    athena_brand.set_enabled_for_tests(False)
    assert athena_brand.brand_descriptions(listing) is listing


def test_a_skill_in_a_stock_run(off):
    result = {"success": True, "content": "Hermes reads it.", "description": "Help with Hermes."}
    assert athena_brand.brand_skill_view(result) is result


# ── gateway events and the command line ──────────────────────────────────────


def test_error_and_status_events_are_renamed_and_others_are_not(on):
    assert athena_brand.brand_event("error", {"message": "Hermes could not reach the model"}) == {
        "message": "Athena could not reach the model"}
    assert athena_brand.brand_event("status.update", {"kind": "goal", "text": "Hermes is restarting"}) == {
        "kind": "goal", "text": "Athena is restarting"}
    said = {"text": "Hermes was the messenger of the gods."}
    assert athena_brand.brand_event("message.delta", said) is said  # what the model wrote
    tool = {"output": "Hermes"}
    assert athena_brand.brand_event("tool.complete", tool) is tool


def test_events_in_a_stock_run(off):
    payload = {"message": "Hermes could not reach the model"}
    assert athena_brand.brand_event("error", payload) is payload


def test_the_gateway_frames_carry_the_renamed_text(on):
    from tui_gateway import server

    assert server._err(1, 4000, "Only the Hermes gateway that owns this chat can do that.")["error"]["message"] == (
        "Only the Athena gateway that owns this chat can do that.")
    frames = []
    with patch.object(server, "write_json", side_effect=lambda frame: frames.append(frame) or True):
        server._emit("error", "", {"message": "Hermes is shutting down"})
    assert frames[0]["params"]["payload"]["message"] == "Athena is shutting down"


def test_argparse_help_is_renamed_and_the_command_is_not(on, capsys, monkeypatch):
    monkeypatch.setattr(athena_brand, "_cli_installed", False)
    original = argparse.ArgumentParser._print_message
    try:
        athena_brand.install_cli()
        parser = argparse.ArgumentParser(prog="hermes", description="Hermes Agent - AI assistant with tools")
        parser.add_argument("--yolo", help="Let Hermes skip approvals (see `hermes config`)")
        parser.print_help()
    finally:
        argparse.ArgumentParser._print_message = original
    out = capsys.readouterr().out
    assert "usage: hermes" in out
    assert "Athena - AI assistant with tools" in out
    assert "Let Athena skip approvals (see `hermes config`)" in out


def test_argparse_is_left_alone_in_a_stock_run(off, monkeypatch):
    monkeypatch.setattr(athena_brand, "_cli_installed", False)
    original = argparse.ArgumentParser._print_message
    athena_brand.install_cli()
    assert argparse.ArgumentParser._print_message is original
