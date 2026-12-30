"""Athena (F14): the brand pass at the places engine text leaves for the model or a user.

Tool descriptions, slash-command descriptions, catalog messages, skill bodies, the TUI gateway's
error and status events, argparse output; the agent's status and failure text, tool results, error
text and the files beside a SKILL.md. Each is renamed in an Athena install and is upstream's text in
a stock run; data (a file read from disk, a command's output, keys, code) never changes. The rules, the switch and the identity are in test_athena_brand.py.
"""
import argparse
import json
from types import SimpleNamespace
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
    from tools import schemas

    with patch("hermes_cli.plugins.discover_plugins", lambda: None):
        return schemas.get_tool_definitions(quiet_mode=True)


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


#: What ``_pinned_tool_defs`` does with a pin: its own build's bytes, a pin from another build, a name list.
_PINS = {"same build": lambda version, tools: {"version": version, "tools": tools},
         "another build": lambda version, tools: {"version": "an older build", "tools": tools},
         "names only": lambda version, tools: [t["function"]["name"] for t in tools]}


@pytest.mark.parametrize("pin", _PINS.values(), ids=_PINS)
def test_the_tools_of_a_restored_chat_name_athena(on, pin):
    """A restored chat takes a tool this process did not build from the registry, not from
    ``get_tool_definitions``; one whose text names the other tools is written again."""
    from agent import tool_snapshot
    from tools.schemas import get_tool_definitions

    def agent(*toolsets):
        out = SimpleNamespace(enabled_toolsets=list(toolsets), disabled_toolsets=None, session_id=None,
                              tools=get_tool_definitions(enabled_toolsets=list(toolsets), quiet_mode=True))
        out.valid_tool_names = {t["function"]["name"] for t in out.tools}
        return out

    with patch("hermes_cli.plugins.discover_plugins", lambda: None):
        saved = pin(tool_snapshot.tool_pin_version(), agent("terminal", "file", "code_execution").tools)
        restored = agent("terminal", "code_execution")  # the file tools are gone: the pinned prefix moves
        # execute_code's check fails in this process, so the restore carries it from the pin.
        restored.tools = [t for t in restored.tools if t["function"]["name"] != "execute_code"]
        assert tool_snapshot.restore_agent_tool_prefix(restored, saved)
    texts = {t["function"]["name"]: t["function"]["description"] for t in restored.tools}
    assert "calls Athena tools" in texts["execute_code"]
    assert [r for text in texts.values() for r in athena_brand.residue(text)] == []


def test_a_tool_definition_from_the_registry_names_athena(on):
    import tools.schemas  # loads the tools
    from tools.registry import registry

    branded = registry.definition_for("execute_code")
    athena_brand.set_enabled_for_tests(False)
    stock = registry.definition_for("execute_code")
    assert "Hermes" in stock["function"]["description"], "the fixture no longer exercises the pass"
    assert athena_brand.residue(branded["function"]["description"]) == []
    assert registry.definition_for("no_such_tool") is None


def test_a_vault_prompt_no_window_answered(on):
    from tools.browser_vault_tool import _prompt_unavailable

    out = json.loads(_prompt_unavailable("unlock", "unlock Bitwarden from an interactive Hermes session"))
    assert out["error"].endswith("Tell the user to unlock Bitwarden from an interactive Athena session.")


def test_the_tools_are_upstreams_in_a_stock_run(off):
    from tools import schemas

    with patch("hermes_cli.plugins.discover_plugins", lambda: None):
        raw = schemas._compute_tool_definitions(None, None, True)
        assert schemas.get_tool_definitions(quiet_mode=True) == raw


# ── slash commands, catalog messages, skills ─────────────────────────────────


def test_slash_command_descriptions(on):
    from hermes_cli.commands import resolve_command

    assert resolve_command("goal").describe() == "Set a standing goal Athena works on across turns until achieved"
    assert resolve_command("busy").describe() == "Control how messages behave while Athena is working"
    assert "'Hey Hermes'" in resolve_command("wake").describe()  # the phrase a user says aloud
    assert resolve_command("goal").description.count("Hermes") == 1  # the registry itself is upstream's


def test_no_slash_command_description_says_hermes(on):
    from hermes_cli.commands import COMMAND_REGISTRY

    left = {cmd.name: athena_brand.residue(cmd.describe()) for cmd in COMMAND_REGISTRY}
    assert {name: r for name, r in left.items() if r} == {}


def test_slash_command_descriptions_in_a_stock_run(off):
    from hermes_cli.commands import resolve_command

    assert resolve_command("goal").describe() == resolve_command("goal").description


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


# ── agent status and failure text ────────────────────────────────────────────


class _Agent:
    """The agent's status rail (agent/status_output.py) with recording callbacks."""

    def __init__(self):
        from agent.status_output import StatusOutputMixin

        self.calls = []
        self.status_callback = lambda kind, text: self.calls.append(("status", kind, text))
        self.thinking_callback = lambda text: self.calls.append(("thinking", text))
        self.notice_callback = lambda notice: self.calls.append(("notice", notice))
        self.notice_clear_callback = lambda key: self.calls.append(("clear", key))
        self._call = StatusOutputMixin._call_callback.__get__(self)

    def say(self, name, *args):
        self._call(name, *args, origin="test")
        return self.calls[-1][1:]


def test_the_status_rail_renames_status_wait_and_notice_lines(on):
    from agent.credits_tracker import AgentNotice
    from gateway.warning_notifications import DiagnosticText, TerminalFailureText

    agent = _Agent()
    line = DiagnosticText("⏳ Another Hermes process is using this session; waiting for it to finish")
    kind, text = agent.say("status_callback", "lifecycle", line)
    assert kind == "lifecycle" and text == "⏳ Another Athena process is using this session; waiting for it to finish"
    assert type(text) is DiagnosticText  # drivers classify the line by its type
    failure = TerminalFailureText("Hermes couldn't verify the certificate (run `hermes doctor`)")
    (_kind, text) = agent.say("status_callback", "warn", failure)
    assert text == "Athena couldn't verify the certificate (run `hermes doctor`)" and type(text) is TerminalFailureText
    assert agent.say("thinking_callback", "Still waiting for the other Hermes process (30s)...") == (
        "Still waiting for the other Athena process (30s)...",)
    notice = AgentNotice(text="Until then, Hermes uses your credits.", level="warn", key="credits.paused")
    (out,) = agent.say("notice_callback", notice)
    assert out == AgentNotice(text="Until then, Athena uses your credits.", level="warn", key="credits.paused")
    assert notice.text == "Until then, Hermes uses your credits."  # the producer's object is not mutated
    assert agent.say("notice_clear_callback", "Hermes.key") == ("Hermes.key",)  # a key, not prose


def test_the_status_rail_in_a_stock_run(off):
    from agent.credits_tracker import AgentNotice
    from gateway.warning_notifications import DiagnosticText

    agent = _Agent()
    line = DiagnosticText("Hermes is restarting")
    assert agent.say("status_callback", "lifecycle", line)[1] is line
    notice = AgentNotice(text="Hermes uses your credits.")
    assert agent.say("notice_callback", notice)[0] is notice


def test_failed_turn_copy(on):
    from types import SimpleNamespace

    from agent.error_classifier import FailoverReason
    from agent.turn_failure_copy import _SITE_COPY, nonretryable_copy, site_copy

    codes = [code for code, value in _SITE_COPY.items() if "Hermes" in value]
    assert codes, "the fixture no longer exercises the pass"
    for code in codes:
        out = site_copy(code, model="Hermes 4 70B", label="Nous Portal", tokens=1000, window=2000)
        assert athena_brand.residue(out) == [], (code, out)
    classified = SimpleNamespace(reason=FailoverReason.ssl_cert_verification, is_auth=False)
    out = nonretryable_copy(classified, provider="openrouter", model="m", summary="certificate verify failed")
    assert out.startswith("Athena couldn't verify")
    assert "/logs/agent.log`" in out and out.endswith("Provider said: certificate verify failed")


def test_failed_turn_copy_in_a_stock_run(off):
    from agent.turn_failure_copy import _SITE_COPY, site_copy

    code = next(code for code, value in _SITE_COPY.items() if "Hermes" in value)
    assert "Hermes" in site_copy(code, model="m", label="l")


def test_the_tui_gateways_failure_text(on):
    from tui_gateway import user_messages as m

    text = m.turn_error_text("Hermes-Agent/1.0 got a 500", {"layer": "gateway"})
    assert text == ("Athena hit an internal error while running this turn. Your message was not answered.\n"
                    "Details: Hermes-Agent/1.0 got a 500\nSend /retry; type /logs for the trace.")
    assert m.busy_message("undo").startswith("session busy — Athena is still replying.")
    out = m.agent_init_failed_message(RuntimeError("No Hermes provider is configured."))
    assert out.startswith("Athena could not start the assistant for this session. Details: No Athena provider")
    assert "`hermes setup`" in out
    athena_brand.set_enabled_for_tests(False)
    assert m.turn_error_text("x", {"layer": "disk"}).startswith("The disk is full, so Hermes could not save")


def test_storage_failure_copy(on, monkeypatch):
    import storage_user_copy as copy

    failure = copy.describe_storage_failure("database is locked")
    assert failure.code == "storage_locked"
    assert failure.gloss == "the session database is locked by another Athena process"
    assert "stop the other Athena process (`hermes " in failure.action
    monkeypatch.setattr(copy, "_last_init_error", None)
    assert copy.format_session_db_unavailable().startswith("Athena can't open its session history right now.")
    athena_brand.set_enabled_for_tests(False)
    assert copy.describe_storage_failure("database is locked").gloss.endswith("another Hermes process")
    assert copy.format_session_db_unavailable().startswith("Hermes can't open")


def test_the_onboarding_greeting_and_prompt(on):
    from agent import onboarding_text

    assert onboarding_text.greeting("en") == "Hi, I'm Athena. Let's set things up for you. Then we'll get something cool done."
    assert onboarding_text.greeting("fr").startswith("Bonjour, je suis Athena.")
    assert onboarding_text.greeting("ja").startswith("こんにちは、Athena です。")
    athena_brand.set_enabled_for_tests(False)
    assert onboarding_text.greeting("en") == onboarding_text.GREETING


def test_the_sign_in_again_lead(on):
    from agent.primary_auth_fallback import PrimaryAuthFailure, primary_auth_lead

    failure = PrimaryAuthFailure(provider="anthropic", error="401", relogin="hermes auth add anthropic")
    out = primary_auth_lead(failure, backup="openrouter", failure_reason="billing", error="402")
    assert "run `hermes auth add anthropic`" in out and "so Athena switched to the backup provider" in out


def test_a_failed_rpc_result_is_renamed_and_a_successful_one_is_data(on):
    from tui_gateway import server

    failed = server._ok(1, {"ok": False, "provider": "bedrock", "error": "No Hermes provider is configured."})
    assert failed["result"] == {"ok": False, "provider": "bedrock", "error": "No Athena provider is configured."}
    data = {"ok": True, "title": "Notes on Hermes", "message": "Hermes"}
    assert server._ok(2, data)["result"] is data
    athena_brand.set_enabled_for_tests(False)
    raw = {"ok": False, "error": "No Hermes provider is configured."}
    assert server._ok(3, raw)["result"] is raw


# ── tool result text ─────────────────────────────────────────────────────────


class _Registry:
    """Stands in for tools.registry: says whether a tool ships with the engine."""

    def __init__(self, builtin=True):
        self.builtin = builtin

    def is_builtin(self, entry):
        return self.builtin


def _entry(name):
    from types import SimpleNamespace

    return SimpleNamespace(name=name)


def _result(name, payload, args=None, builtin=True):
    raw = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    return athena_brand.brand_tool_result(_Registry(builtin), _entry(name), args or {}, raw)


@pytest.mark.parametrize("name, payload, out", [
    # The tool's own words: renamed.
    ("gui_tour", {"error": "tour is only available in the Hermes desktop app."},
     {"error": "tour is only available in the Athena desktop app."}),
    ("process_manage", {"status": "running", "note": "The process is still running. Hermes has turned on "
                                                      "notify_on_complete for it."},
     {"status": "running", "note": "The process is still running. Athena has turned on notify_on_complete for it."}),
    ("terminal", {"output": "", "exit_code": 1, "error": None,
                  "hint": "The command never ran: Hermes could not enter its working directory /srv/x (denied)"},
     {"output": "", "exit_code": 1, "error": None,
      "hint": "The command never ran: Athena could not enter its working directory /srv/x (denied)"}),
    ("skill_manage", {"success": True, "lint_hint": "fix them to match Hermes skill standards."},
     {"success": True, "lint_hint": "fix them to match Athena skill standards."}),
    ("write_file", {"error": "Refusing to write to Hermes config file: /h/.hermes/config.yaml\nEdit "
                             "~/.hermes/config.yaml directly or use 'hermes config' instead."},
     {"error": "Refusing to write to Athena config file: /h/.hermes/config.yaml\nEdit "
               "~/.hermes/config.yaml directly or use 'hermes config' instead."}),
])
def test_a_tools_own_words_are_renamed(on, name, payload, out):
    assert json.loads(_result(name, payload)) == out


@pytest.mark.parametrize("name, payload, builtin", [
    # A file read from the user's disk: its content is data.
    ("read_file", {"content": "1|Hermes was the messenger of the gods.", "total_lines": 1}, True),
    # A command's output, upper or lower case: data.
    ("terminal", {"output": "Hermes 4 loaded\nhermes: command not found", "exit_code": 127, "error": None}, True),
    # A key that says Hermes is a key; a nested record is data.
    ("skills_list", {"Hermes": "a key", "skills": [{"name": "x", "message": "Hermes"}]}, True),
    # Search results, a page, a script's traceback: outside words, whatever the field.
    ("web_search", {"error": "Hermes Search API: quota exceeded"}, True),
    ("execute_code", {"status": "error", "error": "NameError: name 'Hermes' is not defined"}, True),
    ("browser_exec", {"error": "Page says: Hermes is down"}, True),
    # An MCP server's or a plugin's tool: not the engine's words.
    ("mcp_github_search", {"error": "Hermes repository not found"}, False),
])
def test_data_and_outside_words_are_never_renamed(on, name, payload, builtin):
    raw = json.dumps(payload, ensure_ascii=False)
    assert athena_brand.brand_tool_result(_Registry(builtin), _entry(name), {}, raw) is raw


def test_plain_text_results_and_what_the_call_sent_are_kept(on):
    text = "Hermes was here"  # a result that is not a JSON object may be a command's output
    assert _result("terminal", text) is text
    out = _result("skill_manage", {"success": True, "message": "Skill 'Hermes Notes' created. Hermes indexed it."},
                  args={"name": "Hermes Notes"})
    assert json.loads(out)["message"] == "Skill 'Hermes Notes' created. Athena indexed it."


def test_tool_results_in_a_stock_run(off):
    raw = json.dumps({"error": "tour is only available in the Hermes desktop app."})
    assert athena_brand.brand_tool_result(_Registry(), _entry("gui_tour"), {}, raw) is raw


def test_the_registry_renames_a_real_tools_refusal_and_not_a_real_file(on, tmp_path):
    import tools.file_tools  # registers read_file
    import tools.tour_tool  # registers gui_tour
    from tools.registry import registry

    assert json.loads(registry.dispatch("gui_tour", {"action": "start"})) == {
        "error": "tour is only available in the Athena desktop app."}
    notes = tmp_path / "notes.txt"
    notes.write_text("Hermes was the messenger of the gods.\nRun hermes setup.\n", encoding="utf-8")
    read = json.loads(registry.dispatch("read_file", {"path": str(notes)}, task_id="athena-brand-test"))
    assert read["content"] == "1|Hermes was the messenger of the gods.\n2|Run hermes setup."
    athena_brand.set_enabled_for_tests(False)
    assert json.loads(registry.dispatch("gui_tour", {"action": "start"})) == {
        "error": "tour is only available in the Hermes desktop app."}


def test_a_tools_exception_is_renamed_on_its_way_to_the_model(on):
    from tools.registry import ToolRegistry

    reg = ToolRegistry()

    def handler(args, **kwargs):
        raise RuntimeError("Hermes could not reach the vault")

    reg.register(name="athena_brand_probe", toolset="athena-test", schema={
        "name": "athena_brand_probe", "description": "probe", "parameters": {"type": "object", "properties": {}}},
        handler=handler)
    reg.is_builtin = lambda entry: True  # registered from a test module, not the tools package
    out = json.loads(reg.dispatch("athena_brand_probe", {}))
    assert out["error"].endswith("Tool execution failed: RuntimeError: Athena could not reach the vault")


# ── error messages ───────────────────────────────────────────────────────────

_ERRORS = [
    # (an exception's text, as the engine raises it; what the Desktop or the model reads)
    ("Hermes is not logged into Nous Portal.", "Athena is not logged into Nous Portal."),
    ("Cannot initialize Hermes home /Users/r/.hermes: [Errno 13] Permission denied. Check storage availability.",
     "Cannot initialize Athena home /Users/r/.hermes: [Errno 13] Permission denied. Check storage availability."),
    ("Hermes is not installed on the remote host (no `hermes` executable found).",
     "Athena is not installed on the remote host (no `hermes` executable found)."),
    ("archive format version 3 is newer than this Hermes understands (max 2) — update Hermes and retry",
     "archive format version 3 is newer than this Athena understands (max 2) — update Athena and retry"),
    ("Model x has a context window of 4096 tokens, which is below the minimum 16000 required by Hermes Agent.",
     "Model x has a context window of 4096 tokens, which is below the minimum 16000 required by Athena."),
]


@pytest.mark.parametrize("raised, shown", _ERRORS)
def test_an_exception_is_renamed_where_the_desktop_shows_it(on, raised, shown):
    from tui_gateway import server

    exc = RuntimeError(raised)
    assert server._err(1, 5000, str(exc))["error"]["message"] == shown
    assert server._ok(1, {"ok": False, "error": "error", "message": str(exc)})["result"]["message"] == shown
    assert athena_brand.brand_event("error", {"message": str(exc)})["message"] == shown


def test_a_failed_turns_error_is_renamed_and_its_text_is_not_touched(on):
    text = "The request failed. Your message was not answered.\nDetails: Hermes vault locked"
    payload = {"text": text, "status": "error", "error": "Hermes vault locked", "recoverable": True}
    out = athena_brand.brand_event("message.complete", payload)
    assert out["error"] == "Athena vault locked"
    assert out["text"] is text  # made by the failed-turn copy; the persisted-turn receipt covers it
    reply = {"text": "Hermes was the messenger of the gods.", "status": "complete"}
    assert athena_brand.brand_event("message.complete", reply) is reply  # the model's answer


def test_errors_in_a_stock_run(off):
    from tui_gateway import server

    assert server._err(1, 5000, _ERRORS[0][0])["error"]["message"] == _ERRORS[0][0]
    payload = {"text": "x", "status": "error", "error": "Hermes vault locked"}
    assert athena_brand.brand_event("message.complete", payload) is payload


# ── skill supporting files ───────────────────────────────────────────────────


def _skill_dir(tmp_path):
    root = tmp_path / "pentest"
    (root / "templates").mkdir(parents=True)
    (root / "scripts").mkdir()
    (root / "SKILL.md").write_text("---\nname: pentest\n---\nUse the report template.\n", encoding="utf-8")
    (root / "templates" / "report.md").write_text(
        "**Tester:** Hermes Agent + operator\n\nApproach based on the Hermes `web-pentest` skill.\n\n"
        "```bash\nhermes skills install web-pentest  # Hermes\n```\nSee ~/.hermes/skills and "
        "https://hermes-agent.nousresearch.com/docs/Hermes.\n", encoding="utf-8")
    (root / "scripts" / "scan.py").write_text('print("Hermes scan")\n', encoding="utf-8")
    (root / "ATTRIBUTION.md").write_text("Expansion with palettes: Hermes Agent contributors\n", encoding="utf-8")
    return root


def _serve(root, path):
    from tools.skills_tool_plugin import _serve_skill_file

    return json.loads(_serve_skill_file(root, path, "pentest"))


def test_a_skill_template_is_renamed_outside_its_code(on, tmp_path):
    out = _serve(_skill_dir(tmp_path), "templates/report.md")
    assert out["content"] == (
        "**Tester:** Athena + operator\n\nApproach based on the Athena `web-pentest` skill.\n\n"
        "```bash\nhermes skills install web-pentest  # Hermes\n```\nSee ~/.hermes/skills and "
        "https://hermes-agent.nousresearch.com/docs/Hermes.\n")
    assert out["brand_note"] == athena_brand.SKILL_NOTE
    assert out["file"] == "templates/report.md" and out["name"] == "pentest"


def test_skill_code_and_credits_are_never_renamed(on, tmp_path):
    root = _skill_dir(tmp_path)
    assert _serve(root, "scripts/scan.py")["content"] == 'print("Hermes scan")\n'
    credit = _serve(root, "ATTRIBUTION.md")
    assert credit["content"] == "Expansion with palettes: Hermes Agent contributors\n" and "brand_note" not in credit


def test_skill_files_in_a_stock_run(off, tmp_path):
    root = _skill_dir(tmp_path)
    out = _serve(root, "templates/report.md")
    assert out["content"] == (root / "templates" / "report.md").read_text(encoding="utf-8")
    assert "brand_note" not in out
