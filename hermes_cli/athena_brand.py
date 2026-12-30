"""Athena (F14): the engine's brand pass.

Athena is a fork of Hermes Agent. In an Athena install, text a user or the model reads names
Athena, not Hermes. Upstream's strings are not edited: the pass runs where engine text leaves
for a reader (the hooks listed in ``HOOKS``), so an upstream merge conflicts on one line per
hook, never on the text itself.

Off unless Athena turns it on. The switch is the config key ``athena.brand: true`` in the
*managed scope* (``$HERMES_MANAGED_DIR/config.yaml``, written by ``athena config apply``).
A stock run has no such key: every function here returns its input and nothing is hooked into
behaviour. The key rides the managed scope, so it reaches every process that scope reaches
(the Desktop's backend, the gateway daemon and its cron jobs, kanban workers) and a user
cannot turn it off from the Profile's own ``config.yaml`` or ``.env``. It is read once per
process: the answer never changes mid-run, so a system prompt built with it stays the same
bytes for the whole session (prompt caching).

The rules are data: ``hermes_cli/data/athena_brand_rules.json``. The Desktop holds the same
lists (``apps/desktop/electron/athena/hermes-names.ts``); a test on each side compares them and
runs the file's examples. In short:

- "Hermes", "Hermes Agent" and "Hermes Desktop" become the product's name;
- kept as written: the engine's version label ("Hermes Agent v1.2"), the credit to the
  upstream project, a Nous model name, the wake phrase, headers and identifiers;
- never rewritten: fenced and inline code, URLs, file paths. Lower-case ``hermes`` (the
  command, ``~/.hermes``, ``hermes-agent``) and ``HERMES_HOME`` are not the name at all.

Text a user wrote (a SOUL.md they edited, project files, memory, messages) and text the model
wrote are never passed through here.

Maintenance: ``apps/desktop/src/athena/UPSTREAM-MERGE-BRANDING.md``.
"""
from __future__ import annotations

import dataclasses
import functools
import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Callable, Iterable, Optional, TypeVar

logger = logging.getLogger(__name__)

RULES_PATH = Path(__file__).resolve().parent / "data" / "athena_brand_rules.json"

#: Where the switch lives in the managed config: ``athena: {brand: true}``.
CONFIG_SECTION = "athena"
CONFIG_KEY = "brand"

#: Every place upstream code calls this module: ``(file, the call it makes, what it covers)``.
#: ``scripts/athena_brand_inventory.py`` fails when a file no longer makes its call (a hook lost
#: in a merge) and when a file not listed here calls the module.
HOOKS: tuple[tuple[str, str, str], ...] = (
    ("agent/system_prompt.py", "athena_brand.brand(DEFAULT_AGENT_IDENTITY)", "the default identity"),
    ("agent/system_prompt.py", "athena_brand.brand(HERMES_AGENT_HELP_GUIDANCE_NO_SKILLS)", "the help pointer"),
    ("agent/system_prompt.py", "athena_brand.brand(HERMES_AGENT_HELP_GUIDANCE)", "the help pointer"),
    ("agent/system_prompt.py", "@athena_brand.branded", "guidance, platform hint, profile line, pinned skills"),
    ("agent/prompt_builder.py", "@athena_brand.branded", "skills index, environment hints, HUD note"),
    ("agent/prompt_builder.py", "athena_brand.soul_for_prompt(", "an unedited default SOUL.md"),
    ("tools/schemas.py", "@athena_brand.branded_tools", "tool descriptions and schemas"),
    ("tools/registry.py", "athena_brand.brand_descriptions(self._definition(entry))",
     "a restored chat's tool that this process did not build"),
    ("agent/tool_snapshot.py", "athena_brand.brand_descriptions(definition)",
     "a restored chat's tool taken from the registry (a pin from another build)"),
    ("agent/tool_snapshot.py", "athena_brand.brand_descriptions(sanitize_tool_schemas(",
     "a restored chat's tool whose text is written again for the tools it has"),
    ("tools/registry.py", "athena_brand.brand_tool_result(", "the prose fields of a built-in tool's result, and a tool's exception"),
    ("tools/skills_tool.py", "athena_brand.brand_skill_view(", "a skill's body as the model loads it"),
    ("tools/skills_tool.py", "athena_brand.brand_descriptions(", "the skills list the model asks for"),
    ("tools/skills_tool_plugin.py", "athena_brand.brand_skill_file(", "a prose file beside SKILL.md (skill_view file_path)"),
    ("speech/voice/live.py", "athena_brand.brand(LIVE_PERSONA)", "the voice prompt"),
    ("tools/browser_vault_tool.py", "@athena_brand.branded", "a vault prompt that no window answered"),
    ("agent/i18n.py", "athena_brand.brand(", "every catalog message (gateway, commands, status)"),
    ("hermes_cli/commands.py", "athena_brand.brand(", "slash-command descriptions"),
    ("hermes_cli/config_home.py", "athena_brand.upgrade_default_soul(", "the SOUL.md seeded into a home"),
    ("hermes_cli/profiles_initialization.py", "athena_brand.upgrade_default_soul(", "the SOUL.md of a new Profile"),
    ("hermes_cli/doctor_state.py", "athena_brand.brand(", "the SOUL.md that doctor --fix writes"),
    ("hermes_cli/main.py", "athena_brand.install_cli()", "argparse help, usage and errors"),
    ("tui_gateway/server.py", "athena_brand.brand_event(", "error, status and notice events; a failed turn's error"),
    ("tui_gateway/server.py", "athena_brand.brand(msg)", "JSON-RPC error messages"),
    ("tui_gateway/server.py", "athena_brand.brand_rpc_result(", "the error text of a failed JSON-RPC result"),
    ("agent/status_output.py", "athena_brand.brand_status_args(", "the agent's status, wait and notice lines, to every driver"),
    ("agent/turn_failure_copy.py", "@athena_brand.branded", "failed-turn copy (site_copy, nonretryable_copy)"),
    ("tui_gateway/user_messages.py", "@athena_brand.branded", "failed-turn text, busy refusal, agent start failure"),
    ("storage_user_copy.py", "athena_brand.brand_all(", "session-storage failure copy"),
    ("storage_user_copy.py", "athena_brand.brand(prefix)", "the session-history-unavailable notice"),
    ("agent/onboarding_text.py", "athena_brand.brand(", "the onboarding greeting"),
    ("agent/onboarding_text.py", "@athena_brand.branded", "the onboarding opening prompt and reminders"),
    ("agent/turn_facade_lease.py", "athena_brand.brand(", "the turn result when another process holds the session"),
    ("agent/primary_auth_fallback.py", "@athena_brand.branded", "the failed turn's sign-in-again lead"),
)

F = TypeVar("F", bound=Callable[..., Any])

# ── the rules ────────────────────────────────────────────────────────────────


class _Rules:
    def __init__(self, data: dict[str, Any]) -> None:
        self.name: str = data["name"]
        self.product: str = data["product"]
        self.replacements: list[tuple[str, str]] = [(r["from"], r["to"]) for r in data["replacements"]]
        self.keep_sources: list[str] = [k["pattern"] for k in data["keep"]]
        self.protect_sources: list[str] = [p["pattern"] for p in data["protect"]]
        # ASCII word boundaries and classes, as JavaScript reads the same sources.
        self.keep = re.compile("|".join(f"(?:{s})" for s in self.keep_sources), re.ASCII)
        self.protect = re.compile("|".join(f"(?:{s})" for s in self.protect_sources), re.ASCII)
        self.examples: list[dict[str, str]] = list(data.get("examples", []))


@functools.lru_cache(maxsize=1)
def rules() -> _Rules:
    """The naming rules (``hermes_cli/data/athena_brand_rules.json``)."""
    return _Rules(json.loads(RULES_PATH.read_text(encoding="utf-8")))


# JavaScript's ``\b`` is ASCII even in a Unicode pattern ("使用Hermes" has a boundary before the
# H), so the boundaries here are ASCII; the short word in front may be any letters ("für").
_B = r"(?a:\b)"
_LETTER = r"[^\W\d_]"
_RENAME = re.compile(
    rf"({_B}{_LETTER}{{1,3}} )?{_B}Hermes{_B}( Desktop{_B}| Agent{_B})?(['’]s?(?=\s{_LETTER}))?")
_MENTION = re.compile(rf"{_B}Hermes{_B}")

_FRENCH_ELISION = {
    "de": "d’", "De": "D’", "la": "l’", "La": "L’", "le": "l’", "Le": "L’", "que": "qu’", "Que": "Qu’"}


def _spans(text: str, pattern: re.Pattern[str]) -> list[tuple[int, int]]:
    return [m.span() for m in pattern.finditer(text) if m.end() > m.start()]


def _inside(index: int, spans: Iterable[tuple[int, int]]) -> bool:
    return any(start <= index < end for start, end in spans)


def rename(text: str, product: Optional[str] = None, locale: str = "en", protect: Iterable[str] = ()) -> str:
    """``text`` with every "Hermes" that names the product or the agent renamed. Pure: the switch
    is not read. ``protect`` strings (a caller's own values inside the text) are left as written.

    The same function as the Desktop's ``renameHermes``: English fixes the article ("a Hermes" →
    "an Athena") and the possessive, German writes "Athenas", French elides ("de" → "d’"); other
    languages get the name swap only.
    """
    if not isinstance(text, str) or "Hermes" not in text:
        return text
    r = rules()
    name = product or r.product
    for old, new in r.replacements:
        if old in text:
            text = text.replace(old, new)
    kept = _spans(text, r.keep) + _spans(text, r.protect)
    for value in protect:
        if isinstance(value, str) and "Hermes" in value:
            kept += _spans(text, re.compile(re.escape(value)))
    language = (locale or "en").split("-")[0].split("_")[0].lower()
    vowel = name[:1].lower() in "aeiou"

    def swap(match: re.Match[str]) -> str:
        before, possessive = match.group(1), match.group(3)
        if _inside(match.start() + len(before or ""), kept):
            return match.group(0)
        lead = before or ""
        out = name
        if language == "en" and lead in ("a ", "A ") and vowel:
            lead = f"{lead[0]}n "
        elif language == "fr" and before and before.strip() in _FRENCH_ELISION and vowel:
            lead = _FRENCH_ELISION[before.strip()]
        if possessive:
            if language == "en":
                out = f"{name}{possessive[0]}s"
            elif language == "de":
                out = f"{name}s"
            else:
                out = f"{name}{possessive}"
        return f"{lead}{out}"

    return _RENAME.sub(swap, text)


def residue(text: str) -> list[str]:
    """The mentions of "Hermes" in ``text`` that no rule keeps: what a branded text must not
    contain. Each is returned with a little of the text around it."""
    if not isinstance(text, str) or "Hermes" not in text:
        return []
    r = rules()
    kept = _spans(text, r.keep) + _spans(text, r.protect)
    return [text[max(0, m.start() - 30):m.end() + 30] for m in _MENTION.finditer(text)
            if not _inside(m.start(), kept)]


# ── the switch ───────────────────────────────────────────────────────────────

_forced: Optional[bool] = None
_cached: Optional[bool] = None


def _no_managed_scope() -> bool:
    """True when no managed scope can exist: no ``HERMES_MANAGED_DIR`` and no ``/etc/hermes``. The
    same two places ``hermes_cli.managed_scope.get_managed_dir`` looks, asked without importing
    it, so a stock run decides in one ``stat`` and loads nothing more (``hermes --version``)."""
    return not os.environ.get("HERMES_MANAGED_DIR", "").strip() and not os.path.isdir("/etc/hermes")


def _read_switch() -> Optional[bool]:
    """``athena.brand`` in the managed config; ``None`` when it cannot be read yet."""
    if _no_managed_scope():
        return False
    try:
        from hermes_cli.managed_scope import load_managed_config
        section = load_managed_config().get(CONFIG_SECTION)
    except Exception:  # an import cycle at startup, or a config backend not ready: ask again later
        logger.debug("athena brand: managed config not readable yet", exc_info=True)
        return None
    return bool(isinstance(section, dict) and section.get(CONFIG_KEY) is True)


def enabled() -> bool:
    """True in an Athena install: the managed config says ``athena: {brand: true}``. Read once per
    process (a change needs a restart), so prompts stay the same bytes for a whole session."""
    global _cached
    if _forced is not None:
        return _forced
    if _cached is None:
        answer = _read_switch()
        if answer is None:
            return False
        _cached = answer
    return _cached


def set_enabled_for_tests(value: Optional[bool]) -> None:
    """Force the pass on or off; ``None`` reads the managed config again."""
    global _forced, _cached
    _forced = value
    _cached = None


# ── the pass ─────────────────────────────────────────────────────────────────


def brand(text: Any, locale: str = "en", protect: Iterable[str] = ()) -> Any:
    """``text`` as this install names the product. The input itself when the pass is off, when it
    is not text, or when it does not say "Hermes"."""
    if not isinstance(text, str) or "Hermes" not in text or not enabled():
        return text
    return rename(text, locale=locale, protect=protect)


def _brand_value(value: Any) -> Any:
    if isinstance(value, str):
        return rename(value)
    if isinstance(value, list):
        return [_brand_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_brand_value(item) for item in value)
    return value


def branded(fn: F) -> F:
    """Decorator for a function that returns engine-written text (a string, or lists and tuples
    of strings): the result is renamed in an Athena install. Dicts and other values pass."""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        out = fn(*args, **kwargs)
        return _brand_value(out) if enabled() else out

    return wrapper  # type: ignore[return-value]


#: Keys of a tool definition whose text the model reads as prose.
_SCHEMA_TEXT_KEYS = frozenset({"description", "title"})


def brand_schema(node: Any) -> Any:
    """A tool definition (or a list of them) with its descriptions renamed. Names, property
    names, enums, defaults and examples are what the model types back: they are never touched.
    Returns the input object itself where nothing changed, and never mutates it."""
    if isinstance(node, list):
        out = [brand_schema(item) for item in node]
        return out if any(a is not b for a, b in zip(out, node)) else node
    if isinstance(node, dict):
        changed: dict[str, Any] = {}
        for key, value in node.items():
            new = rename(value) if key in _SCHEMA_TEXT_KEYS and isinstance(value, str) else (
                brand_schema(value) if isinstance(value, (dict, list)) else value)
            if new is not value and new != value:
                changed[key] = new
        return {**node, **changed} if changed else node
    return node


def brand_descriptions(node: Any) -> Any:
    """``node`` with every ``description`` in it renamed, in an Athena install (the skills list the
    model asks for). Names and every other value stay; the input is not mutated."""
    return brand_schema(node) if enabled() else node


def branded_tools(fn: F) -> F:
    """Decorator for the tool-definition export: the list the model receives is renamed in an
    Athena install. Always a new list, as the export promises its callers."""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        out = fn(*args, **kwargs)
        return list(brand_schema(out)) if enabled() and isinstance(out, list) else out

    return wrapper  # type: ignore[return-value]


#: Why a renamed skill carries a note: the model patches a skill with text copied from what it read.
SKILL_NOTE = ("Shown with the product's name; the file on disk may say Hermes where this says Athena. "
              "Before editing this skill, read the file itself.")


def brand_skill_view(result: dict[str, Any]) -> dict[str, Any]:
    """A ``skill_view`` result with the skill's description and body renamed (code blocks, inline
    code, URLs and paths stay). When the body changed, ``brand_note`` says so."""
    if not enabled() or not isinstance(result, dict):
        return result
    body = result.get("content")
    new_body = rename(body) if isinstance(body, str) else body
    description = result.get("description")
    new_description = rename(description) if isinstance(description, str) else description
    if new_body == body and new_description == description:
        return result
    out = {**result, "content": new_body, "description": new_description}
    if new_body != body:
        out["brand_note"] = SKILL_NOTE
    return out


#: Files beside a SKILL.md that are prose the model reads (references, templates, notes). Code,
#: data and config files (``.py``, ``.sh``, ``.json``, ``.yaml``, ``.tex``...) are never renamed.
_SKILL_PROSE_SUFFIXES = frozenset({".md", ".markdown", ".txt", ".rst"})
#: A credit to the upstream project or a licence: says who made what, so it stays as written.
_SKILL_CREDIT_FILE = re.compile(r"(^|/)(ATTRIBUTION|AUTHORS|CREDITS|LICEN[CS]E|NOTICE|COPYING)[^/]*$", re.IGNORECASE)


def brand_skill_file(result: dict[str, Any]) -> dict[str, Any]:
    """A ``skill_view(name, file_path)`` result with a prose file's text renamed, as SKILL.md is
    (code blocks, inline code, URLs and paths stay; ``brand_note`` says so). Code, data, binary and
    credit files are returned as is, and so is everything in a stock run."""
    if not enabled() or not isinstance(result, dict):
        return result
    content, file_path = result.get("content"), str(result.get("file") or "")
    if (not isinstance(content, str) or "Hermes" not in content or result.get("is_binary")
            or str(result.get("file_type") or "").lower() not in _SKILL_PROSE_SUFFIXES
            or _SKILL_CREDIT_FILE.search(file_path)):
        return result
    new = rename(content)
    return result if new == content else {**result, "content": new, "brand_note": SKILL_NOTE}


#: Gateway events whose text the engine wrote for the user, and the payload keys that hold it.
_EVENT_TEXT_KEYS = {
    "error": ("message",),
    "notice": ("message",),
    "status.update": ("text",),
    "notification.show": ("title", "message", "body", "detail", "text"),
}


def brand_event(event: str, payload: Any) -> Any:
    """An outgoing gateway event's payload with its message renamed. Only events that carry
    engine-written status or error text; model output, tool output and user text never. A failed
    turn's ``message.complete`` gets its ``error`` renamed; its ``text`` was made by the failed-turn
    copy (already renamed) and is what the persisted-turn receipt was computed over, so it stays."""
    if event == "message.complete" and isinstance(payload, dict) and payload.get("status") == "error":
        keys = ("error",)
    else:
        keys = _EVENT_TEXT_KEYS.get(event)
    if not keys or not isinstance(payload, dict) or not enabled():
        return payload
    changed = {key: rename(payload[key]) for key in keys if isinstance(payload.get(key), str) and "Hermes" in payload[key]}
    return {**payload, **changed} if changed else payload


#: Keys of a failed JSON-RPC result (``ok`` or ``success`` false) that hold the error text.
_RPC_FAILURE_KEYS = ("error", "message", "detail", "reason", "hint")


def brand_rpc_result(result: Any) -> Any:
    """A JSON-RPC result with its error text renamed when it reports a failure (``ok: false`` or
    ``success: false``), in an Athena install. A successful result is data and passes as is."""
    if not isinstance(result, dict) or not enabled() or (
            result.get("ok") is not False and result.get("success") is not False):
        return result
    changed = {key: rename(result[key]) for key in _RPC_FAILURE_KEYS
               if isinstance(result.get(key), str) and "Hermes" in result[key]}
    return {**result, **changed} if changed else result


def brand_all(value: Any) -> Any:
    """``value`` (a text, or a tuple or list of texts) renamed in an Athena install; the input
    itself in a stock run. For a copy table looked up as a tuple."""
    return _brand_value(value) if enabled() else value


# ── agent status and failure text ────────────────────────────────────────────

#: The agent's callbacks that carry its own status words to a driver (Desktop, messaging, ACP):
#: lifecycle and warning lines, the wait line, out-of-band notices. Never the model's text.
_STATUS_CALLBACKS = frozenset({"status_callback", "thinking_callback", "notice_callback"})


def _same_kind(value: str, new: str) -> str:
    """``new`` as the same ``str`` subclass as ``value``: drivers classify status lines by type
    (``DiagnosticText``, ``CompactionProgressText``), so a renamed line keeps its mark."""
    if type(value) is str:
        return new
    out = type(value)(new)
    if getattr(value, "__dict__", None):
        out.__dict__.update(value.__dict__)
    return out


def _brand_status(value: Any) -> Any:
    if isinstance(value, str):
        new = rename(value) if "Hermes" in value else value
        return value if new == value else _same_kind(value, new)
    text = getattr(value, "text", None)
    if dataclasses.is_dataclass(value) and not isinstance(value, type) and isinstance(text, str) and "Hermes" in text:
        new = rename(text)
        return value if new == text else dataclasses.replace(value, text=new)
    return value


def brand_status_args(callback: str, args: tuple[Any, ...]) -> tuple[Any, ...]:
    """The arguments of one of the agent's status callbacks with its words renamed, in an Athena
    install: a status or wait line (its ``str`` subclass kept) or an ``AgentNotice``'s text.
    Other callbacks and a stock run get ``args`` itself."""
    if callback not in _STATUS_CALLBACKS or not enabled():
        return args
    return tuple(_brand_status(arg) for arg in args)


# ── tool results ─────────────────────────────────────────────────────────────

#: Top-level keys of a built-in tool's JSON result that hold the tool's own words to the model: its
#: error and status lines, notes and hints. Every other field (``output``, ``content``, ``results``,
#: names, paths, nested records) is data and is never touched.
_TOOL_PROSE_KEYS = frozenset({
    "error", "message", "note", "hint", "warning", "reason", "guidance", "auto_backgrounded",
    "env_passthrough_refused"})
_TOOL_PROSE_SUFFIXES = ("_note", "_hint", "_warning")

#: Built-in tools whose error or status text can quote words from outside the engine: a script's
#: traceback, a web page or a browser's console, a remote API's error, text on the screen, a file's
#: lines in a patch hint, a person's message, a subagent's or another model's words, a memory, todo
#: or cron job the model wrote. Their results are left exactly as the tool wrote them.
RELAYING_TOOLS = re.compile(
    r"^(execute_code|patch|browser_\w+|web_\w+|x_search|vision_analyze|video_analyze|image_generate|"
    r"video_generate|text_to_speech|computer_use|feishu_\w+|delegate_task|react_to_message|send_message|"
    r"memory|todo_list|cronjob_manage)$")


def _tool_prose_key(key: Any) -> bool:
    return isinstance(key, str) and (key in _TOOL_PROSE_KEYS or key.endswith(_TOOL_PROSE_SUFFIXES))


def _arg_texts(value: Any) -> Iterable[str]:
    """Every string in a tool call's arguments, and each of its lines: values the model sent that a
    result may echo (a name, a command, a line of a file it wrote), which the pass leaves as sent."""
    if isinstance(value, str):
        if "Hermes" in value:
            yield value
            yield from (line.strip() for line in value.splitlines() if len(line.strip()) >= 6)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _arg_texts(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _arg_texts(item)


def brand_tool_result(registry: Any, entry: Any, args: Any, result: Any) -> Any:
    """A built-in tool's result as the model receives it, in an Athena install: the top-level prose
    fields of its JSON object (``error``, ``message``, ``note``, ``hint``, ``warning``, ``reason``,
    ``*_note``, ``*_hint``, ...) renamed, the values the call sent kept as sent. Returned as is:
    a stock run, a result that does not say Hermes, a result that is not a JSON object (plain text
    may be a command's output), an MCP server's or a plugin's tool, and the tools in
    ``RELAYING_TOOLS``. Runs once, where the result is made: what enters the history never changes."""
    if not isinstance(result, str) or "Hermes" not in result or not enabled():
        return result
    name = getattr(entry, "name", "") or ""
    if RELAYING_TOOLS.match(name) or entry is None or not registry.is_builtin(entry):
        return result
    try:
        payload = json.loads(result)
    except ValueError:
        return result
    if not isinstance(payload, dict):
        return result
    protect = tuple(_arg_texts(args))
    changed = {}
    for key, value in payload.items():
        if isinstance(value, str) and "Hermes" in value and _tool_prose_key(key):
            new = rename(value, protect=protect)
            if new != value:
                changed[key] = new
    if not changed:
        return result
    return json.dumps({**payload, **changed}, ensure_ascii=False)


# ── identity ─────────────────────────────────────────────────────────────────


def _normalize(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff").strip()


def _stock_default_souls() -> tuple[str, ...]:
    """Every SOUL.md text upstream seeds by itself: the current default and the older ones."""
    from hermes_cli.default_soul import DEFAULT_SOUL_MD, _LEGACY_TEMPLATE_SOULS
    return tuple(_normalize(text) for text in (DEFAULT_SOUL_MD, *_LEGACY_TEMPLATE_SOULS))


def default_soul() -> str:
    """The default SOUL.md of an Athena install: upstream's default with the identity sentence
    replaced ("You are Athena, an AI assistant for researchers at SickKids."), the rest as is."""
    from hermes_cli.default_soul import DEFAULT_SOUL_MD
    return rename(DEFAULT_SOUL_MD)


def is_stock_default_soul(text: str) -> bool:
    """True when ``text`` is a SOUL.md upstream seeded and nobody edited (compared without
    line-ending and edge-whitespace differences)."""
    return isinstance(text, str) and _normalize(text) in _stock_default_souls()


def soul_for_prompt(content: str) -> str:
    """The SOUL.md text to put in the system prompt. An unedited upstream default is served as the
    Athena default; anything a user wrote is returned untouched."""
    if not enabled() or not is_stock_default_soul(content):
        return content
    return default_soul()


def upgrade_default_soul(home: Any) -> bool:
    """In an Athena install, rewrite ``<home>/SOUL.md`` to the Athena default when it is still an
    unedited upstream default (just seeded, or seeded by an older build). A file a user edited is
    never touched. True when the file was rewritten."""
    if not enabled():
        return False
    path = Path(home) / "SOUL.md"
    try:
        if path.is_symlink() or not path.is_file():
            return False
        if not is_stock_default_soul(path.read_text(encoding="utf-8-sig")):
            return False
        path.write_text(default_soul(), encoding="utf-8")
        return True
    except (OSError, UnicodeDecodeError):
        logger.debug("athena brand: could not upgrade %s", path, exc_info=True)
        return False


# ── the command line ─────────────────────────────────────────────────────────

_cli_installed = False


def install_cli() -> None:
    """Rename what argparse prints (help, usage, errors) in an Athena install. The ``hermes``
    command itself and the version label stay. Does nothing in a stock run."""
    global _cli_installed
    if _cli_installed or not enabled():
        return
    import argparse

    original = argparse.ArgumentParser._print_message

    def _print_message(self: Any, message: Any, file: Any = None) -> None:
        original(self, rename(message) if isinstance(message, str) else message, file)

    argparse.ArgumentParser._print_message = _print_message  # type: ignore[method-assign]
    _cli_installed = True
