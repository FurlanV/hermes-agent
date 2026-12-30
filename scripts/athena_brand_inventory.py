#!/usr/bin/env python3
"""Athena (F14): the engine's Hermes inventory.

Lists every "Hermes" in engine text that a user or the model can read, with its route: covered by
which hook of the brand pass (``hermes_cli/athena_brand.py``), not text a reader sees (a log), or
open (still says Hermes in an Athena install). Mentions the naming rules keep (the version label,
a command, a path, code) are not listed. The Desktop has its own inventory
(``apps/desktop/src/athena/hermes-inventory.md``).

    python scripts/athena_brand_inventory.py           rewrite scripts/athena_brand_inventory.md
    python scripts/athena_brand_inventory.py --check   fail on anything new

``--check`` fails when

- a hook is no longer in its upstream file, or a file calls the pass without being listed
  (``athena_brand.HOOKS``);
- a mention is open and is not in the committed inventory (new upstream text that no hook
  covers): add a hook or a rule for it, or regenerate the inventory to record it as open.

It does not fail when covered text changes or open text goes away; regenerate then to keep the
counts current. ``tests/hermes_cli/test_athena_brand_inventory.py`` runs the check.
"""
from __future__ import annotations

import ast
import re
import subprocess
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

from hermes_cli import athena_brand

INVENTORY = REPO / "scripts" / "athena_brand_inventory.md"

#: Not the engine a user runs: tests, build output, docs, the Desktop (its own inventory), tooling.
SKIP = re.compile(
    r"^(tests|tests-js|build|website|docs|evals|scripts|nix|docker|contributors|assets|apps|node_modules|"
    r"plugin-catalog|optional-mcps|pm|hermes_agent\.egg-info)/|(^|/)(test_[^/]*|conftest)\.py$|"
    r"^hermes_cli/athena_brand\.py$|^hermes_constants_scratch")

COVERED, QUIET, OPEN = "covered", "not read", "open"


@dataclass(frozen=True)
class Route:
    name: str
    state: str
    how: str


R_LOG = Route("log", QUIET, "written to a log file, not shown as the product's voice")
R_INTERNAL = Route("internal", QUIET, "a marker, a pattern or a comparison the engine matches, not prose")
R_PROMPT = Route("system prompt", COVERED, "agent/system_prompt.py and agent/prompt_builder.py hooks")
R_TOOL = Route("tool description", COVERED, "tools/schemas.py get_tool_definitions (@branded_tools); a restored "
               "chat: tools/registry.py definition_for and agent/tool_snapshot.py (brand_descriptions)")
R_COMMAND = Route("slash command", COVERED, "hermes_cli/commands.py _localized")
R_CATALOG = Route("catalog message", COVERED, "agent/i18n.py t()")
R_ARGPARSE = Route("command-line help", COVERED, "hermes_cli/main.py install_cli (argparse output)")
R_SKILL = Route("skill body", COVERED, "tools/skills_tool.py skill_view (brand_skill_view)")
R_VOICE = Route("voice prompt", COVERED, "speech/voice/live.py live_instructions")
R_SOUL = Route("default identity file", COVERED, "athena_brand.default_soul / upgrade_default_soul")
R_RPC = Route("gateway RPC error or status", COVERED, "tui_gateway/server.py _err and _emit")
R_SKILL_FILE = Route("skill supporting file", COVERED, "tools/skills_tool_plugin.py _serve_skill_file (brand_skill_file): "
                     "a Markdown or text file beside SKILL.md, read with skill_view(name, file_path)")
R_SKILL_CREDIT = Route("skill credit file", OPEN, "an ATTRIBUTION, LICENSE, NOTICE or CREDITS file beside SKILL.md: "
                       "says who made what")
R_SKILL_DOC = Route("skills tree doc", QUIET, "a contributor document at the top of skills/; skill_view does not serve it")
R_CLI = Route("command-line output", OPEN, "print() in the hermes command (setup, doctor, status, banners)")
R_TOOL_TEXT = Route("tool result text", COVERED, "tools/registry.py dispatch (brand_tool_result): the top-level prose "
                    "fields of a built-in tool's JSON result (error, message, note, hint, warning, *_note, *_hint)")
R_TOOL_RELAY = Route("tool result that may carry outside words", OPEN, "a tool whose error or status text can quote "
                     "a page, a script's output, a file, the screen or another model (browser, computer use, MCP, "
                     "execute_code; athena_brand.RELAYING_TOOLS): left as the tool wrote it")
R_TOOL_ELSEWHERE = Route("tool text outside a result", OPEN, "text of the tools' code that the model does not get in a "
                         "result field: an approval card's description, a page the browser shows after sign-in, a toolset's "
                         "description, a nested record, a value the model must type back, a voice-backend hint")
R_GENERATED = Route("generated code", QUIET, "a script or stub the engine writes and runs; nobody reads it as prose")
R_GATEWAY = Route("messaging gateway text", OPEN, "hard-coded messages of gateway/ and platform adapters")
R_ERROR = Route("error message", COVERED, "an exception's text, where it is shown: tui_gateway/server.py (_err, failed "
                "_ok results, error events, a failed turn's message.complete), the failed-turn text "
                "(tui_gateway/user_messages.py), a tool's result or exception (tools/registry.py)")
R_ERROR_HTTP = Route("error in an HTTP route", OPEN, "an exception or HTTPException detail of the web server's routes "
                     "(hermes_cli/web_server.py, web_routers/, the dashboard's sign-in plugin)")
R_AGENT = Route("agent status and failure text", COVERED, "agent/status_output.py (status, wait and notice lines), "
                "agent/turn_failure_copy.py, tui_gateway/user_messages.py, storage_user_copy.py, "
                "agent/onboarding_text.py; tui_gateway/server.py events, _err and failed _ok results")
R_AGENT_NOTE = Route("model-facing turn note", OPEN, "text the engine adds to the conversation for the model: a "
                     "worker or curator brief, a plan-mode or Mixture-of-Agents note, a compression or recovery marker")
R_AGENT_OTHER = Route("agent text on another path", OPEN, "agent, session-store or TUI-gateway text that leaves "
                      "through none of the hooked places (a turn result built in place, slash-command output, a stored "
                      "label)")
R_PLUGIN = Route("bundled plugin text", OPEN, "text of plugins/ (dashboards, providers, platforms' own UI)")
R_ACP = Route("ACP adapter text", OPEN, "text of acp_adapter/ (editors that drive the agent)")
R_NAME = Route("bare name passed as a value", OPEN, "\"Hermes\" or \"Hermes Agent\" alone: an attribution "
               "header, a keychain label, a default title")
R_SCRIPT = Route("skill script", QUIET, "code of a skill's scripts/ folder: the agent runs it, nobody reads it as prose")
R_OTHER = Route("other text", OPEN, "a string no rule places")
R_TUI = Route("terminal UI (ui-tui)", OPEN, "TypeScript text of the Ink terminal UI")
R_WEB = Route("web dashboard (web)", OPEN, "TypeScript text of the browser dashboard")

RECOMMEND = {
    R_SKILL_CREDIT.name: "Keep: a credit names the upstream project and its contributors truthfully "
                         "(athena_brand._SKILL_CREDIT_FILE).",
    R_CLI.name: "Leave while Athena's surface is the Desktop. If the terminal becomes a supported surface, route "
                "the CLI's print helpers through athena_brand.brand, one helper at a time; do not wrap stdout "
                "(it would rewrite model output).",
    R_TOOL_RELAY.name: "Leave: a rename could change words the model must quote back exactly. To cover a tool's "
                       "own refusals, rename them where they are made (one decorator on the helper), not at dispatch.",
    R_TOOL_ELSEWHERE.name: "Approval card: rename the description in tui_gateway/server.py _approval_request_payload "
                           "if the Desktop shows it raw. The skill linter's 'Hermes Agent' is the value it checks for: "
                           "keep. MCP sign-in pages and toolset descriptions are not Athena surfaces today.",
    R_GATEWAY.name: "Every messaging platform is off in Athena (managed-base.yaml). Move a message into the "
                    "catalog (locales/en.yaml) upstream if a platform is ever turned on.",
    R_ERROR_HTTP.name: "These reach the browser dashboard (not an Athena surface) and the few Desktop calls to "
                       "those routes, which the Desktop brands where it shows them. Hook a route's error handler if a "
                       "raw one is reported.",
    R_AGENT_NOTE.name: "The system prompt already tells the model it is Athena. Hook a note's producer (one "
                       "decorator) if the model is seen repeating its Hermes to a user. Notes stored in history must "
                       "be renamed where they are made, never afterwards (prompt caching).",
    R_AGENT_OTHER.name: "Read each one: find where it leaves (a slash command's output, a turn result built in "
                        "place, an RPC success result) and hook that place, or give it a route here.",
    R_PLUGIN.name: "Athena's catalog decides which plugins a role gets; rename in a plugin only when it is offered.",
    R_ACP.name: "Not an Athena surface.",
    R_NAME.name: "Mostly provider attribution and keychain labels, which Athena's UI does not show. Read new ones.",
    R_OTHER.name: "Read each one after a merge: give it a route in this script.",
    R_TUI.name: "Not shipped as an Athena surface. Needs a pass like the Desktop's if it ever is.",
    R_WEB.name: "Not shipped as an Athena surface (the Desktop does not serve it). Same as the terminal UI.",
}

_LOG_CALL = re.compile(
    r"(^|\.)(debug|info|warning|warn|error|exception|critical|log)$")
_LOG_OWNER = re.compile(r"(^|\.|_)(log|logger|logging|_log|LOG|LOGGER|warnings)(\.|$)", re.IGNORECASE)
_ARGPARSE_CALL = re.compile(
    r"(^|\.)(add_argument|add_parser|ArgumentParser|add_subparsers|add_argument_group|"
    r"add_mutually_exclusive_group|set_defaults|build_\w+_parser|_light_chat_parser)$")
_PROMPT_FILES = re.compile(
    r"^(agent/(prompt_builder|system_prompt|coding_context|skill_commands|environment_probe)|bots/roster_probe)\.py$")
#: The packages that hold the tools' code (v0.23.6 split tools/ into them).
_TOOL_CODE = ("tools/", "approval/", "speech/", "browser/", "bots/", "terminal_backends/", "agent/subagents/")
_INTERNAL_NAMES = re.compile(r"(RUNTIME_ENVIRONMENT_(HEADING|END)|_RE$|_PATTERN$|_MARKER$|_SENTINEL$|_PREFIX$)")


def _dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{_dotted(node.value)}.{node.attr}"
    if isinstance(node, ast.Call):
        return _dotted(node.func)
    return ""


@dataclass
class Mention:
    file: str
    text: str
    route: Route


def _flat(text: str, limit: int = 110) -> str:
    flat = " ".join(text.split())
    return (flat[:limit - 1] + "…" if len(flat) > limit else flat).replace("|", "\\|")


class _Scan(ast.NodeVisitor):
    """Every string of one module that still says Hermes after the naming rules, with what holds it."""

    def __init__(self, file: str) -> None:
        self.file = file
        self.stack: list[ast.AST] = []
        self.found: list[tuple[str, list[ast.AST]]] = []

    def visit(self, node: ast.AST) -> None:
        text = None
        if isinstance(node, ast.JoinedStr):
            text = "".join(v.value if isinstance(v, ast.Constant) and isinstance(v.value, str) else "{}"
                           for v in node.values)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            if not any(isinstance(p, ast.JoinedStr) for p in self.stack[-1:]):
                text = node.value
        if text and "Hermes" in text and not self._is_docstring(node) and athena_brand.residue(text):
            self.found.append((text, list(self.stack)))
        self.stack.append(node)
        self.generic_visit(node)
        self.stack.pop()

    def _is_docstring(self, node: ast.AST) -> bool:
        """A bare string statement: a docstring, or a comment written as a string."""
        return bool(self.stack) and isinstance(self.stack[-1], ast.Expr)


def _route(file: str, text: str, stack: list[ast.AST]) -> Route:
    calls = [_dotted(node.func) for node in stack if isinstance(node, ast.Call)]
    nearest = calls[-1] if calls else ""
    raised = any(isinstance(node, ast.Raise) for node in stack)
    assigned = ""
    for node in stack:
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            target = node.targets[0] if isinstance(node, ast.Assign) else node.target
            assigned = _dotted(target)
    keys = [k.value for node in stack if isinstance(node, ast.Dict)
            for k in node.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)]
    compared = any(isinstance(node, (ast.Compare, ast.Subscript)) for node in stack[-2:]) or any(
        c.split(".")[-1] in ("startswith", "endswith", "compile", "match", "search", "sub", "replace", "split",
                             "get", "getenv", "pop", "setdefault", "strip", "removeprefix")
        for c in calls[-1:])

    if any(_LOG_CALL.search(c) and _LOG_OWNER.search(c) for c in calls):
        return R_LOG
    if re.search(r"^(optional-)?skills/.*/scripts/", file):
        return R_SCRIPT
    if compared or _INTERNAL_NAMES.search(assigned or ""):
        return R_INTERNAL
    if file == "hermes_cli/default_soul.py":
        return R_SOUL
    if file == "speech/voice/live.py":
        return R_VOICE
    if any(_ARGPARSE_CALL.search(c) for c in calls):
        return R_ARGPARSE
    if _PROMPT_FILES.search(file):
        return R_PROMPT
    if file == "hermes_cli/commands.py" and "CommandDef" in calls:
        return R_COMMAND
    if file.startswith((*_TOOL_CODE, "plugins/")) or file == "toolsets.py":
        if "description" in keys or assigned.endswith(("_SCHEMA", "_DESCRIPTION", "_schema", "description")):
            return R_TOOL
    if file.startswith("tui_gateway/") and any(c.split(".")[-1] in ("_err", "_emit") for c in calls):
        return R_RPC
    if raised or nearest.endswith(("Error", "Exception", "Exit")):
        return _error_route(file)
    if file.startswith(_TOOL_CODE) or file == "toolsets.py":
        return _tool_route(file, text, calls)
    if file.startswith(("gateway/", "plugins/platforms/", "cron/")):
        return R_GATEWAY
    if text.strip() in ("Hermes", "Hermes Agent"):
        return R_NAME
    if file.startswith("hermes_cli/") or file in ("cli.py", "hermes_bootstrap.py", "setup.py"):
        return R_CLI
    if file == "plugins/memory/__init__.py":  # why a memory provider is off: the agent's startup warning
        return R_AGENT
    if file.startswith("plugins/"):
        return R_PLUGIN
    if file.startswith("acp_adapter/"):
        return R_ACP
    if file.startswith(("agent/", "tui_gateway/", "persistence/", "session_rules/", "providers/")) or "/" not in file:
        return _agent_route(file, text, calls)
    return R_OTHER


#: The agent's status rail (agent/status_output.py): each of these reaches the driver's status,
#: wait or notice callback, which the pass renames.
_STATUS_RAIL = frozenset({
    "_emit_status", "_emit_warning", "_emit_diagnostic_status", "_emit_startup_warning", "_buffer_status",
    "_buffer_diagnostic_status", "_emit_wait_notice", "_emit_diagnostic_wait", "_emit_notice", "AgentNotice"})
#: Printed by the hermes command only (``fail_turn``'s notices go to the verbose printer).
_PRINTS = frozenset({"print", "_print", "_cprint", "_vprint", "_safe_print", "_vlines", "_plines", "fail_turn"})
#: Modules whose copy leaves through a hooked function (see athena_brand.HOOKS), or whose every exit to
#: the Desktop is hooked (TUI gateway: events, _err, failed _ok results, tool results).
_AGENT_COPY = re.compile(
    r"^(agent/(turn_failure_copy|onboarding_text|turn_facade_lease|primary_auth_fallback|agent_init_plugin_deps)\.py|"
    r"storage_user_copy\.py|session_rules/onboarding_first_tasks\.py|"
    r"tui_gateway/(user_messages|contracts/registry|methods_config|methods_groups|session_lifecycle)\.py)$")
#: Agent and gateway modules whose text is a built-in tool's result (a read refusal, a delegation
#: refusal, a GUI request no Desktop window answered).
_AGENT_TOOL_TEXT = re.compile(
    r"^(agent/(file_safety|subagent_lifecycle)\.py|tui_gateway/(server|server_requests|theme_bridge)\.py)$")
_AGENT_NOTES = re.compile(
    r"^(agent/(acp_client|codex_runtime_history_seed|compression_marker|curator|kanban_stop|learn_prompt|moa_loop|"
    r"plan_prompt|replay_cleanup|tool_executor|transports/hermes_tools_mcp_server)\.py|tui_gateway/methods_prompt\.py)$")
#: Labels and identifiers stored or sent as values: a keychain item, a git trailer, a user agent.
_AGENT_LABELS = re.compile(
    r"^(agent/(anthropic_adapter|checkpoints/manager|codex_headers|vault_backends/local|vault_keychain)\.py|"
    r"tui_gateway/(hosted_room_peer_http|methods_vault|methods_session)\.py)$")


#: Tools whose results relaying words from outside the engine are left alone (athena_brand.RELAYING_TOOLS,
#: MCP servers' tools), and the GUI read tools' and preview's own modules where they share that fate.
_TOOL_RELAY = re.compile(r"^(tools/(browser_\w+|computer_use/\w+|mcp/\w+)|browser/\w+|bots/desktop/\w+)\.py$")
_TOOL_ELSEWHERE = re.compile(
    r"^(toolsets|tools/(toolsets|skill_linter|file_operations_lint|tool_search|deferral)|approval/detection/patterns|"
    r"agent/subagents/live_log|speech/(voice|wake_word)/\w+|bots/dm_\w+)\.py$")


_ERROR_HTTP = re.compile(r"^(hermes_cli/(web_server|web_routers/\w+)\.py|plugins/dashboard_auth/)")
#: Raised only where the hermes command (or a process start) prints it: an update, a launch, a
#: backup, a plugin scaffold, a config backend that stops the process.
_ERROR_CLI = re.compile(
    r"^(hermes_cli/(_early_recovery|update_cmd_windows|venv_sync|source_completion|kanban_db_dispatch|plugin_dev|"
    r"gateway_migrate_backends_host|backup)\.py|plugins/config_backends/)")


def _error_route(file: str) -> Route:
    if _ERROR_HTTP.search(file):
        return R_ERROR_HTTP
    if _ERROR_CLI.search(file):
        return R_CLI
    if _TOOL_RELAY.search(file):
        return R_TOOL_RELAY
    return R_ERROR


def _tool_route(file: str, text: str, calls: list[str]) -> Route:
    names = {c.split(".")[-1] for c in calls}
    stripped = text.lstrip()
    if stripped.startswith(('"""Auto-generated', "#!/")):
        return R_GENERATED
    if re.search(r"%[sdr]", text):  # a printf-style template: a log message
        return R_LOG
    if names & _PRINTS:
        return R_CLI
    if text.strip() == "Hermes":
        return R_NAME
    if "_prompt_unavailable" in names:  # tools/browser_vault_tool.py, renamed where it is made
        return R_TOOL_TEXT
    if file == "tools/code_execution_tool.py" and stripped.startswith("Scripts run"):
        return R_TOOL  # execute_code's description, built per session
    if stripped.startswith("<") or _TOOL_ELSEWHERE.search(file):
        return R_TOOL_ELSEWHERE
    if _TOOL_RELAY.search(file):
        return R_TOOL_RELAY
    return R_TOOL_TEXT


def _agent_route(file: str, text: str, calls: list[str]) -> Route:
    names = {c.split(".")[-1] for c in calls}
    if names & _STATUS_RAIL or _AGENT_COPY.search(file):
        return R_AGENT
    if _AGENT_TOOL_TEXT.search(file):
        return R_TOOL_TEXT
    if names & _PRINTS:
        return R_CLI
    if re.search(r"%[sdr]", text):  # a printf-style template: in these modules, a log message
        return R_LOG
    if _AGENT_LABELS.search(file) or (file == "agent/anthropic_credentials.py" and "Authorize" not in text):
        return R_NAME
    if _AGENT_NOTES.search(file) and "is not supported by" not in text:
        return R_AGENT_NOTE
    return R_AGENT_OTHER


_FILES: list[str] | None = None


def _tracked(pattern: str) -> list[str]:
    """Tracked files (one ``git ls-files`` for the whole run) whose path matches ``pattern``."""
    global _FILES
    if _FILES is None:
        out = subprocess.run(["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True).stdout
        _FILES = sorted({line for line in out.splitlines() if line})
    wanted = re.compile(pattern)
    return [file for file in _FILES if wanted.search(file) and not SKIP.search(file)]


def scan_python() -> list[Mention]:
    mentions: list[Mention] = []
    for file in _tracked(r"\.py$"):
        try:
            source = (REPO / file).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if "Hermes" not in source:
            continue
        try:
            tree = ast.parse(source)
        except SyntaxError:
            continue
        scan = _Scan(file)
        scan.visit(tree)
        mentions += [Mention(file, text, _route(file, text, stack)) for text, stack in scan.found]
    return mentions


def scan_catalogs() -> list[Mention]:
    """One row per English catalog message that says Hermes (the other languages follow it)."""
    from agent import i18n_layers

    path = REPO / "locales" / "en.yaml"
    flat = i18n_layers.parse_locale_file(path) if path.is_file() else {}
    return [Mention("locales/en.yaml", f"{key}: {value}", R_CATALOG)
            for key, value in sorted(flat.items()) if isinstance(value, str) and athena_brand.residue(value)]


def _skill_route(file: str) -> Route:
    if file.endswith("/SKILL.md"):
        return R_SKILL
    if file.endswith("/DESCRIPTION.md"):
        return R_PROMPT  # a category's description, in the skills index of the system prompt
    if file.count("/") < 2:
        return R_SKILL_DOC  # skills/AGENTS.md: beside the categories, inside no skill
    if athena_brand._SKILL_CREDIT_FILE.search(file):
        return R_SKILL_CREDIT
    return R_SKILL_FILE


def scan_skills() -> list[Mention]:
    """Markdown of the bundled and optional skills, counted per file (prose outside code only)."""
    mentions: list[Mention] = []
    for file in _tracked(r"^(optional-)?skills/.*\.md$"):
        try:
            text = (REPO / file).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        left = athena_brand.residue(text)
        route = _skill_route(file)
        mentions += [Mention(file, hit, route) for hit in left]
    return mentions


_TS_LINE = re.compile(r"\bHermes\b")
_TS_SKIP = re.compile(r"(\.test\.|\.spec\.|__tests__|/test/|\.d\.ts$|fixtures?/)")


def scan_typescript(root: str, route: Route) -> list[Mention]:
    mentions: list[Mention] = []
    for file in _tracked(rf"^{re.escape(root)}/.*\.tsx?$"):
        if _TS_SKIP.search(file):
            continue
        try:
            lines = (REPO / file).read_text(encoding="utf-8").splitlines()
        except (OSError, UnicodeDecodeError):
            continue
        for line in lines:
            code = line.strip()
            if code.startswith(("//", "*", "/*")) or not _TS_LINE.search(code):
                continue
            if re.search(r"\b(console|logger|log)\.\w+\(", code) or not athena_brand.residue(code.replace("`", "'")):
                continue
            mentions.append(Mention(file, code, route))
    return mentions


def scan() -> list[Mention]:
    return (scan_python() + scan_catalogs() + scan_skills()
            + scan_typescript("ui-tui/src", R_TUI) + scan_typescript("web/src", R_WEB))


# ── hooks ────────────────────────────────────────────────────────────────────


def hook_problems() -> list[str]:
    """Hooks missing from their file, and upstream files that call the pass without being listed."""
    problems = []
    for file, call, what in athena_brand.HOOKS:
        path = REPO / file
        if not path.is_file() or call not in path.read_text(encoding="utf-8"):
            problems.append(f"hook lost: {file} no longer has `{call}` ({what})")
    listed = {file for file, _call, _what in athena_brand.HOOKS}
    out = subprocess.run(["git", "grep", "-l", "-F", "athena_brand", "--", "*.py"],
                         cwd=REPO, capture_output=True, text=True, check=False).stdout
    for file in sorted(out.splitlines()):
        if file in listed or SKIP.search(file) or file.startswith(("tests/", "scripts/")):
            continue
        problems.append(f"unlisted hook: {file} calls athena_brand but is not in athena_brand.HOOKS")
    return problems


# ── the document ─────────────────────────────────────────────────────────────

ROUTES = [R_PROMPT, R_SOUL, R_VOICE, R_TOOL, R_COMMAND, R_CATALOG, R_SKILL, R_RPC, R_ARGPARSE,
          R_AGENT, R_AGENT_NOTE, R_AGENT_OTHER, R_TOOL_TEXT, R_TOOL_RELAY, R_TOOL_ELSEWHERE, R_ERROR, R_ERROR_HTTP,
          R_CLI, R_GATEWAY, R_PLUGIN, R_ACP, R_NAME, R_SKILL_FILE, R_SKILL_CREDIT, R_TUI, R_WEB,
          R_OTHER, R_LOG, R_INTERNAL, R_SCRIPT, R_GENERATED, R_SKILL_DOC]

#: Open routes listed row by row (new rows fail the check); the others are counted per file.
ROW_ROUTES = (R_AGENT_NOTE.name, R_AGENT_OTHER.name, R_TOOL_RELAY.name, R_TOOL_ELSEWHERE.name, R_CLI.name,
              R_ERROR_HTTP.name, R_GATEWAY.name, R_PLUGIN.name, R_ACP.name,
              R_NAME.name, R_OTHER.name)
COUNT_ROUTES = (R_SKILL_CREDIT.name, R_TUI.name, R_WEB.name)


def open_rows(mentions: list[Mention]) -> set[tuple[str, str]]:
    return {(m.file, _flat(m.text)) for m in mentions if m.route.name in ROW_ROUTES}


def open_counts(mentions: list[Mention]) -> dict[tuple[str, str], int]:
    return dict(Counter((m.route.name, m.file) for m in mentions if m.route.name in COUNT_ROUTES))


def render(mentions: list[Mention]) -> str:
    by_route: dict[str, list[Mention]] = defaultdict(list)
    for mention in mentions:
        by_route[mention.route.name].append(mention)
    lines = [
        "# Engine Hermes inventory (generated)",
        "",
        'Every "Hermes" in engine text that a user or the model can read, after the naming rules',
        "(`hermes_cli/data/athena_brand_rules.json`) have set aside what they keep (the version label, a",
        "command, a path, code, a URL). **covered**: a hook of the brand pass renames it in an Athena",
        "install. **not read**: a log or an internal marker. **open**: still says Hermes in an Athena",
        "install; see the recommendation. Comments, docstrings, tests, docs and the Desktop are not listed",
        "(the Desktop has `apps/desktop/src/athena/hermes-inventory.md`).",
        "",
        "Generated by `scripts/athena_brand_inventory.py`; do not edit by hand.",
        "",
        "```sh",
        "python scripts/athena_brand_inventory.py           # rewrite",
        "python scripts/athena_brand_inventory.py --check   # fail on a lost hook or a new open mention",
        "```",
        "",
        "## Summary",
        "",
        "| Route | State | Mentions | Files | How |",
        "|---|---|---|---|---|",
    ]
    for route in ROUTES:
        rows = by_route.get(route.name, [])
        lines.append(f"| {route.name} | {route.state} | {len(rows)} | {len({m.file for m in rows})} | {route.how} |")
    lines += ["", "## Hooks", "", "Where upstream code calls the pass (`athena_brand.HOOKS`).", "",
              "| File | Call | Covers |", "|---|---|---|"]
    lines += [f"| {file} | `{call}` | {what} |" for file, call, what in athena_brand.HOOKS]
    lines += ["", "## Open, with a recommendation", ""]
    for route in ROUTES:
        if route.state != OPEN:
            continue
        rows = by_route.get(route.name, [])
        lines += [f"### {route.name} ({len(rows)})", "", RECOMMEND[route.name], ""]
        if not rows:
            lines += ["None.", ""]
        elif route.name in COUNT_ROUTES:
            lines += ["| File | Mentions |", "|---|---|"]
            lines += [f"| {file} | {n} |" for file, n in sorted(Counter(m.file for m in rows).items())]
            lines.append("")
        else:
            lines += ["| File | Text |", "|---|---|"]
            lines += [f"| {file} | {text} |" for file, text in sorted({(m.file, _flat(m.text)) for m in rows})]
            lines.append("")
    return "\n".join(lines)


_ROW = re.compile(r"^\| ([^|]+?) \| (.*) \|$")


def recorded(document: str) -> tuple[set[tuple[str, str]], dict[tuple[str, str], int]]:
    """The open rows and the per-file counts written in a committed inventory."""
    rows: set[tuple[str, str]] = set()
    counts: dict[tuple[str, str], int] = {}
    section = ""
    for line in document.split("## Open, with a recommendation", 1)[-1].splitlines():
        if line.startswith("### "):
            section = line[4:].rsplit(" (", 1)[0]
            continue
        match = _ROW.match(line)
        if not match or match.group(1) in ("File", "---"):
            continue
        if section in COUNT_ROUTES:
            if match.group(2).isdigit():
                counts[(section, match.group(1))] = int(match.group(2))
        elif section in ROW_ROUTES:
            rows.add((match.group(1), match.group(2)))
    return rows, counts


def problems(mentions: list[Mention] | None = None) -> list[str]:
    """Why the check fails; empty when nothing is new."""
    found = hook_problems()
    try:
        rows, counts = recorded(INVENTORY.read_text(encoding="utf-8"))
    except OSError:
        return [*found, "scripts/athena_brand_inventory.md is missing: run scripts/athena_brand_inventory.py"]
    mentions = scan() if mentions is None else mentions
    for file, text in sorted(open_rows(mentions) - rows):
        found.append(f"new open mention: {file}: {text}")
    for (route, file), n in sorted(open_counts(mentions).items()):
        if n > counts.get((route, file), 0):
            found.append(f"new open mentions: {file} ({route}): {n}, the inventory records {counts.get((route, file), 0)}")
    return found


def main(argv: list[str]) -> int:
    mentions = scan()
    if "--check" in argv:
        found = problems(mentions)
        for line in found:
            print(line, file=sys.stderr)
        if found:
            print("\nAdd a hook or a rule, or regenerate the inventory to record the text as open "
                  "(see apps/desktop/src/athena/UPSTREAM-MERGE-BRANDING.md).", file=sys.stderr)
            return 1
        print("athena_brand_inventory.md: no lost hook, no new open mention")
        return 0
    INVENTORY.write_text(render(mentions) + "\n", encoding="utf-8")
    print(f"wrote {INVENTORY.relative_to(REPO)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
