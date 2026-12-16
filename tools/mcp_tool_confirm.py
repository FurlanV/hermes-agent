"""``tools.confirm``: MCP tools the user is asked about before every call.

    mcp_servers:
      literature:
        url: "https://gateway.example/mcp/literature"
        tools:
          confirm: ["submit_*", "delete_record"]   # names or globs, as tools.include

A listed tool is asked about before EVERY call, whatever the server's trust tier, the tool's
``readOnlyHint`` or a remembered grant, and the answer covers that one call. The card quotes the
description the server gave the tool at discovery, bounded, with format and control characters escaped.

The policy is the CONSUMING profile's, keyed like ``_server_trust_levels`` in ``tools.mcp_tool``
(``_server_confirm_tools``: ``(patterns, {tool: description})``). Absent = no such tool, behaviour
unchanged. Athena (F10 slice 15) owns this module; the upstream MCP client calls it from one line per
place (P22 slice 04): discovery records the policy, the trust gate asks for the note, the ask builds the card.
"""

from __future__ import annotations

import unicodedata
from typing import Any, Iterable, Optional

# The server's description of a ``tools.confirm`` tool, as the card quotes it.
_NOTE_MAX_CHARS = 400


def record_policy(server_name: str, config: dict, key: Any, tools: Iterable[Any] = ()) -> None:
    """``tools.confirm`` for *key*: the tools asked about before every call, with the description the server
    gave each (shown on the card). Caller holds ``_core._lock``."""
    from tools.mcp_tool_common import _core
    from tools.mcp_tool_schema import _normalize_name_filter, matches_name_filter

    tools_cfg = (config or {}).get("tools")
    raw = tools_cfg.get("confirm") if isinstance(tools_cfg, dict) else None
    patterns = _normalize_name_filter(raw, f"mcp_servers.{server_name}.tools.confirm")
    if not patterns:
        _core._server_confirm_tools.pop(key, None)
        return
    notes = {t.name: str(getattr(t, "description", "") or "") for t in tools
             if getattr(t, "name", None) and matches_name_filter(t.name, patterns)}
    _core._server_confirm_tools[key] = (frozenset(patterns), notes)


def note_for(key: Any, tool_name: str) -> Optional[str]:
    """The server's description of *tool_name* when the profile's ``tools.confirm`` lists it (``""`` when the
    server gave none), else None. A listed tool is asked about before every call."""
    from tools.mcp_tool_common import _core
    from tools.mcp_tool_schema import matches_name_filter

    policy = _core._server_confirm_tools.get(key)
    if policy is None or not matches_name_filter(tool_name, set(policy[0])):
        return None
    return policy[1].get(tool_name, "")


def card(server_name: str, tool_name: str, note: str, extra: list, over: bool,
         args: Optional[dict]) -> tuple[str, str, str]:
    """Message, description and title of the card for a ``tools.confirm`` tool, which covers this one call.
    The spend-limit lines (*over*: the call goes past the chat's limit; *extra*: the charge lines) come
    first, the arguments last."""
    from tools.mcp_tool_handlers import _format_trust_gate_arguments

    lead = [*(["This call goes past the chat's spend limit."] if over else []), *extra]
    text = "".join(ch.encode("unicode_escape").decode() if unicodedata.category(ch) in ("Cc", "Cf") else ch
                   for ch in " ".join(note.split()))
    if len(text) > _NOTE_MAX_CHARS:
        text = text[:_NOTE_MAX_CHARS - 1].rstrip() + "…"
    parts = [f"MCP tool '{tool_name}' on server '{server_name}' needs your approval for every call.", *lead,
             *([f"The server describes it: {text}"] if text else []),
             "Run sends this one call; Reject sends nothing."]
    message = " ".join(parts)
    if args:
        message += f"\n\nArguments:\n{_format_trust_gate_arguments(args)}"
    description = (f"Server '{server_name}' requires approval of every '{tool_name}' call (tools.confirm). "
                   f"Approve to run it once, or deny to block it.")
    return message, description, f"MCP server '{server_name}' is asking"
