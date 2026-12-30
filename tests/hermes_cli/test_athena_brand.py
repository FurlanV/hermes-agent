"""Athena (F14): the engine's brand pass (hermes_cli/athena_brand.py).

Off in a stock run: every hook returns upstream's text. On when the managed config says
``athena: {brand: true}``: text a user or the model reads names Athena, and what they type
(commands, paths, code, URLs, tool names) is left alone.
"""
import textwrap
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from hermes_cli import athena_brand

REPO = Path(__file__).resolve().parents[2]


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


def _seed_managed(tmp_path, monkeypatch, managed_yaml, user_yaml=""):
    home = tmp_path / "home"
    managed = tmp_path / "managed"
    home.mkdir()
    managed.mkdir()
    (home / "config.yaml").write_text(textwrap.dedent(user_yaml), encoding="utf-8")
    (managed / "config.yaml").write_text(textwrap.dedent(managed_yaml), encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    from hermes_cli import managed_scope

    managed_scope.invalidate_managed_cache()
    athena_brand.set_enabled_for_tests(None)
    return home, managed


# ── the rules ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("example", athena_brand.rules().examples, ids=lambda e: e["in"][:60])
def test_the_shared_examples(example):
    """Every "must change" and "must not change" example of the shared table."""
    assert athena_brand.rename(example["in"], locale=example.get("locale", "en")) == example["out"]


@pytest.mark.parametrize("text", [
    "Run `hermes gateway setup`",
    "~/.hermes/config.yaml",
    "HERMES_HOME",
    "pip install hermes-agent",
    "Hermes Agent v0.23.4",
    "https://hermes-agent.nousresearch.com/docs/Hermes",
    "```\nHermes\n```",
    "hermes://settings",
    "X-Hermes-Session-Token",
    "'Hey Hermes'",
    "Hermes-4-405B",
    "/Applications/Hermes.app/Contents",
    "C:\\Users\\me\\AppData\\Local\\Hermes\\logs",
    "window.hermesDesktop",
])
def test_what_is_typed_or_names_the_engine_is_never_rewritten(text):
    assert athena_brand.rename(text) == text
    assert athena_brand.residue(text) == []


def test_a_callers_own_value_is_protected():
    assert athena_brand.rename("Hermes can use Hermes Mail", protect=["Hermes Mail"]) == "Athena can use Hermes Mail"


def test_residue_lists_what_no_rule_keeps():
    assert athena_brand.residue("Athena is working") == []
    assert athena_brand.residue("Hermes Agent v1.0 runs `Hermes`") == []
    assert len(athena_brand.residue("Hermes is working. Hermes Agent v1.0")) == 1


def test_the_rename_is_deterministic():
    from agent.prompt_builder import HERMES_AGENT_HELP_GUIDANCE

    assert athena_brand.rename(HERMES_AGENT_HELP_GUIDANCE) == athena_brand.rename(HERMES_AGENT_HELP_GUIDANCE)
    once = athena_brand.rename(HERMES_AGENT_HELP_GUIDANCE)
    assert athena_brand.rename(once) == once


# ── the switch ───────────────────────────────────────────────────────────────


def test_off_in_a_stock_run(monkeypatch):
    monkeypatch.delenv("HERMES_MANAGED_DIR", raising=False)
    assert athena_brand.enabled() is False
    text = "Hermes is working"
    assert athena_brand.brand(text) is text


def test_on_when_the_managed_config_says_so(tmp_path, monkeypatch):
    _seed_managed(tmp_path, monkeypatch, "athena:\n  brand: true\n")
    assert athena_brand.enabled() is True
    assert athena_brand.brand("Hermes is working") == "Athena is working"


def test_a_managed_scope_without_the_key_stays_off(tmp_path, monkeypatch):
    _seed_managed(tmp_path, monkeypatch, "approvals:\n  mode: manual\n")
    assert athena_brand.enabled() is False


def test_the_users_own_config_cannot_turn_it_on_or_off(tmp_path, monkeypatch):
    # On in the user's config only: still off (the key is read from the managed scope alone).
    _seed_managed(tmp_path, monkeypatch, "approvals:\n  mode: manual\n", "athena:\n  brand: true\n")
    assert athena_brand.enabled() is False
    # Off in the user's config, on in the managed scope: on.
    (tmp_path / "second").mkdir()
    _seed_managed(tmp_path / "second", monkeypatch, "athena:\n  brand: true\n", "athena:\n  brand: false\n")
    assert athena_brand.enabled() is True


def test_the_answer_is_read_once_per_process(tmp_path, monkeypatch):
    _home, managed = _seed_managed(tmp_path, monkeypatch, "athena:\n  brand: true\n")
    assert athena_brand.enabled() is True
    (managed / "config.yaml").write_text("athena:\n  brand: false\n", encoding="utf-8")
    from hermes_cli import managed_scope

    managed_scope.invalidate_managed_cache()
    assert athena_brand.enabled() is True  # a session's prompt never changes under it


def test_hermes_accepts_the_key_in_a_config(tmp_path, monkeypatch):
    """An unknown root key is carried, not rejected, and is pinned by the managed scope."""
    _seed_managed(tmp_path, monkeypatch, "athena:\n  brand: true\n")
    import hermes_cli.config as cfg
    from hermes_cli import managed_scope

    cfg._LOAD_CONFIG_CACHE.clear()
    cfg._RAW_CONFIG_CACHE.clear()
    assert cfg.load_config()["athena"] == {"brand": True}
    assert managed_scope.is_key_managed("athena.brand")


def test_the_quick_check_agrees_with_the_managed_scope(tmp_path, monkeypatch):
    from hermes_cli import managed_scope

    monkeypatch.delenv("HERMES_MANAGED_DIR", raising=False)
    assert managed_scope.get_managed_dir() is None
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(tmp_path))
    assert managed_scope.get_managed_dir() == tmp_path
    assert athena_brand._no_managed_scope() is False


# ── identity ─────────────────────────────────────────────────────────────────

IDENTITY = "You are Athena, an AI assistant for researchers at SickKids."


def test_the_default_soul_changes_only_its_identity_sentence():
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    stock_lead = "You are Hermes Agent, built by Nous Research."
    assert DEFAULT_SOUL_MD.startswith(stock_lead)
    assert athena_brand.default_soul() == IDENTITY + DEFAULT_SOUL_MD[len(stock_lead):]


def test_the_default_identity_and_the_default_soul_stay_one_text():
    from agent.prompt_builder import DEFAULT_AGENT_IDENTITY

    assert athena_brand.rename(DEFAULT_AGENT_IDENTITY) == athena_brand.default_soul()
    assert "Hermes" not in athena_brand.default_soul() and "Nous" not in athena_brand.default_soul()


def _agent(**overrides):
    base = dict(
        load_soul_identity=False, skip_context_files=True, valid_tool_names=[], _task_completion_guidance=False,
        _tool_use_enforcement=False, _environment_probe=False, _kanban_worker_guidance="", _memory_store=None,
        _memory_manager=None, model="", provider="", platform="desktop", pass_session_id=False, session_id="",
        _emit_status=lambda *_a, **_k: None, _emit_diagnostic_status=lambda *_a, **_k: None)
    base.update(overrides)
    return SimpleNamespace(**base)


def _prompt(agent):
    from agent.system_prompt import build_system_prompt

    with patch("agent.prompt_builder.build_environment_hints", return_value=""):
        return build_system_prompt(agent)


def test_the_system_prompt_names_athena(on):
    prompt = _prompt(_agent())
    assert prompt.startswith(IDENTITY)
    assert "For help with Athena itself" in prompt
    assert "inside the Athena desktop app" in prompt
    assert "Active Athena profile" in prompt
    assert "https://hermes-agent.nousresearch.com/docs" in prompt  # a URL is never rewritten
    assert athena_brand.residue(prompt) == []


def test_the_system_prompt_is_upstreams_in_a_stock_run(off):
    prompt = _prompt(_agent())
    assert prompt.startswith("You are Hermes Agent, built by Nous Research.")
    assert "Athena" not in prompt


def test_the_system_prompt_is_the_same_bytes_on_every_build(on):
    """Prompt caching: the pass is deterministic and applied where the prompt is built."""
    agent = _agent()
    with patch("agent.system_prompt._timestamp_line", return_value="Conversation started: fixed"):
        first, second = _prompt(agent), _prompt(agent)
    assert first == second


def test_an_unedited_default_soul_is_served_as_the_athena_default(on, tmp_path):
    from agent.prompt_builder import load_soul_md
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    (tmp_path / "SOUL.md").write_text(DEFAULT_SOUL_MD, encoding="utf-8")
    assert load_soul_md(home_override=tmp_path) == athena_brand.default_soul()
    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8") == DEFAULT_SOUL_MD  # reading never writes


def test_a_soul_the_user_wrote_is_never_touched(on, tmp_path):
    from agent.prompt_builder import load_soul_md

    mine = "You are Hermes, my lab's patient helper. Hermes answers in French."
    (tmp_path / "SOUL.md").write_text(mine, encoding="utf-8")
    assert load_soul_md(home_override=tmp_path) == mine
    assert athena_brand.upgrade_default_soul(tmp_path) is False
    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8") == mine


def test_a_stock_run_serves_the_soul_as_written(off, tmp_path):
    from agent.prompt_builder import load_soul_md
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    (tmp_path / "SOUL.md").write_text(DEFAULT_SOUL_MD, encoding="utf-8")
    assert load_soul_md(home_override=tmp_path) == DEFAULT_SOUL_MD
    assert athena_brand.upgrade_default_soul(tmp_path) is False


def test_a_new_home_gets_the_athena_default_soul(on, tmp_path):
    from hermes_cli.config_home import initialize_home

    home = tmp_path / "fresh"
    initialize_home(home, ("cron", "sessions", "logs", "memories"), set())
    assert (home / "SOUL.md").read_text(encoding="utf-8") == athena_brand.default_soul()


def test_a_new_home_gets_upstreams_default_soul_in_a_stock_run(off, tmp_path):
    from hermes_cli.config_home import initialize_home
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    home = tmp_path / "fresh"
    initialize_home(home, ("cron", "sessions", "logs", "memories"), set())
    assert (home / "SOUL.md").read_text(encoding="utf-8") == DEFAULT_SOUL_MD


def test_an_unedited_older_default_is_upgraded_in_place(on, tmp_path):
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    (tmp_path / "SOUL.md").write_text(DEFAULT_SOUL_MD + "\r\n", encoding="utf-8")
    assert athena_brand.upgrade_default_soul(tmp_path) is True
    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8") == athena_brand.default_soul()
    assert athena_brand.upgrade_default_soul(tmp_path) is False  # already Athena's: nothing to do


def test_the_voice_prompt(on):
    from speech.voice.live import LIVE_PERSONA, live_instructions

    text = live_instructions({"instructions": "Keep it short."})
    assert text.startswith("You are Athena, a calm and friendly voice assistant.")
    assert "- Athena agent: a full AI agent with tools" in text
    assert text.endswith("Keep it short.")
    assert athena_brand.residue(text) == []
    assert len(text) - len("Keep it short.") - 2 == len(LIVE_PERSONA)  # only the name changed


def test_the_voice_prompt_in_a_stock_run(off):
    from speech.voice.live import LIVE_PERSONA, live_instructions

    assert live_instructions({}) == LIVE_PERSONA


# ── the hooks ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("file, call, _what", athena_brand.HOOKS)
def test_every_hook_is_still_in_its_upstream_file(file, call, _what):
    """A merge that takes upstream's side of a hooked line drops the hook: this names it."""
    assert call in (REPO / file).read_text(encoding="utf-8"), f"{file} no longer calls {call}"
