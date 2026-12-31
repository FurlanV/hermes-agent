"""Athena folders (F18 slice 10): write a managed folder's ``.hermes.md`` before hermes reads it in a chat.

Hermes reads the working folder's ``.hermes.md`` when a chat builds its system prompt: at the chat's first turn,
and again when the prompt is rebuilt (a compression, a model or working-folder change). The agent can write the
file with its tools. So Athena writes it again from the store (``hermes_cli/athena_folder_sync.py``) at these
hermes hooks, which hermes already fires; no hermes turn code is changed:

- ``on_session_open`` — a chat was created or opened on the gateway (the Desktop's local backend), before its first
  turn; hermes holds that first turn until the hook is done (``gateway/session_open.py``, bounded wait). The chat's
  working folder is read from its stored row.
- ``pre_llm_call`` — every turn, before the turn-start compression and the first model request
  (``agent/turn_context.py``). It runs *after* the turn restored or rebuilt the system prompt, so a rebuild for a
  model or working-folder change at that turn reads the file as it was before this hook.
- ``post_llm_call`` — every turn, once the reply is final (``agent/turn_finalizer.py``): text the agent wrote into
  the file during the turn is gone before the next turn, a model change or a new chat reads the file.

Each runs in the chat's own context, so the working folder is the one hermes reads the file from. A write that would
not change the file leaves it untouched (no new time, no prompt change), so a chat whose file nobody touched is not
affected. Callbacks return ``None``. Before a turn, the chat's note (slice 12: files uploaded to its folder since
its last message; slice 32: a move on a route that kept its system prompt) and its project's overview (F37 slice 28,
``hermes_cli/athena_overview.py``) are put on hermes's own per-turn note of the agent (:func:`_stage_note`,
:func:`_stage_overview`); a chat with nothing to be told gets nothing added to its user message.

**Where they live.** Not a plugin: :func:`register` is called by hermes's plugin discovery for each profile's
plugin manager (one line in ``hermes_cli/plugins.py``) and adds the callbacks to that manager's hook table, as the
config shell hooks are added (``agent/shell_hooks.py``). It adds nothing unless
:func:`hermes_cli.athena_folder_sync.context_files_on` (an Athena install with row ``F18`` on, from managed scope),
so a stock hermes runs exactly as before: no callback, no thread, no file. A force reload of plugins clears the
table and discovery calls :func:`register` again.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from hermes_cli import athena_folder_sync as sync

logger = logging.getLogger(__name__)


def _session_cwd(session_id: Optional[str]) -> Optional[str]:
    """The stored working folder of ``session_id`` in this profile's chat store."""
    if not session_id:
        return None
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as store:
        record = store.sessions.get(str(session_id))
    cwd = getattr(record, "cwd", None) if record is not None else None
    return str(cwd) if cwd else None


def _turn_cwd() -> Optional[str]:
    """The folder this turn's prompt reads context files from (``agent.system_prompt._context_files_part``)."""
    from agent.runtime_cwd import resolve_context_cwd
    cwd = resolve_context_cwd()
    return str(cwd) if cwd is not None else None


def on_session_open(session_id: Optional[str] = None, **_: Any) -> None:
    """Before a new or reopened chat's first turn: look at its folder's ``files/`` (slice 31: files arranged by hand
    are queued for conversion, never waited for) and write its folder's context file."""
    try:
        sync.scan_and_rewrite_for_path(_session_cwd(session_id))
    except Exception:  # health: allow BLE001 -- fail-open: a chat never fails on the folder's context file
        logger.warning("Athena folder context not written at session open (%s)", session_id, exc_info=True)


def _prompt_elsewhere(prompt: Optional[str]) -> bool:
    """Whether ``prompt`` was built for another working folder: hermes's own check for a stored prompt
    (``agent/conversation_loop.py``, ``_stored_prompt_matches_runtime``), on its ``Current working directory`` line."""
    if not prompt:
        return False
    from agent.runtime_cwd import resolve_agent_cwd
    from agent.surface_switch import runtime_host_value
    stored = runtime_host_value(prompt, "Current working directory")
    return bool(stored) and stored != str(resolve_agent_cwd())


def _told_agent() -> Any:
    """The agent running this turn, to put a note on; ``None`` for a delegated child, which is told nothing."""
    from agent.subagent_lifecycle import get_active_subagent_parent
    agent = get_active_subagent_parent()
    return None if getattr(agent, "platform", None) == "subagent" else agent


def _stage_note(session_id: Optional[str], cwd: Optional[str]) -> None:
    """Before a turn (F18 slices 12, 32): put what the chat must be told (files uploaded to its folder since its last
    message; a move on a route that kept its system prompt; ``hermes_cli/athena_folder_notes.py``) on hermes's one-shot
    per-turn note of the agent running this turn, which ``agent/turn_context.py`` appends to this turn's user
    message."""
    agent = _told_agent()
    if agent is None:
        return
    from hermes_cli.athena_folder_notes import note_for_turn
    prompt = getattr(agent, "_cached_system_prompt", None)
    note = note_for_turn(session_id or getattr(agent, "session_id", None), cwd, prompt,
                         prompt_elsewhere=_prompt_elsewhere(prompt))
    if note:
        from agent.onboarding_session import append_turn_note
        append_turn_note(agent, note)


def _stage_overview(session_id: Optional[str], cwd: Optional[str], history: Any) -> None:
    """The same for the project's overview (F37 slice 28), when the chat does not have it as it is now."""
    agent = _told_agent()
    if agent is None:
        return
    from agent.onboarding_session import append_turn_note
    from hermes_cli.athena_overview import note_for_turn
    append_turn_note(agent, note_for_turn(session_id or getattr(agent, "session_id", None), cwd, history))


def _overview_turn(before: bool, cwd: Optional[str], kwargs: dict[str, Any]) -> None:
    """Around a turn (F37 slice 28): what is planned to be read of the chat waits while it answers, and is planned again
    after it (``hermes_cli/athena_overview_reader.py``)."""
    session_id = str(kwargs.get("session_id") or "")
    if not session_id or kwargs.get("platform") == "subagent":
        return
    from hermes_cli import athena_overview_reader as reader
    if before:
        reader.turn_starts(session_id, cwd)
    else:
        reader.turn_ends(session_id)


def around_turn(**kwargs: Any) -> None:
    """Before and after each turn (``pre_llm_call``, ``post_llm_call``): write the chat's folder's context file.
    Before a turn (only ``pre_llm_call`` passes ``is_first_turn``) also stage the chat's notes (:func:`_stage_note`,
    :func:`_stage_overview`)."""
    cwd = None
    try:
        cwd = _turn_cwd()
        sync.rewrite_for_path(cwd)
    except Exception:  # health: allow BLE001 -- fail-open: a turn never fails on the folder's context file
        logger.warning("Athena folder context not written around a turn", exc_info=True)
    before = "is_first_turn" in kwargs and "assistant_response" not in kwargs
    try:
        _overview_turn(before, cwd, kwargs)
    except Exception:  # health: allow BLE001 -- fail-open: a turn never fails on the project's overview
        logger.warning("Athena did not plan to read a chat for its project's overview", exc_info=True)
    if not before:
        return
    try:
        _stage_note(kwargs.get("session_id"), cwd)
    except Exception:  # health: allow BLE001 -- fail-open: a turn never fails on the folder's note
        logger.warning("Athena folder note not staged before a turn", exc_info=True)
    try:
        _stage_overview(kwargs.get("session_id"), cwd, kwargs.get("conversation_history"))
    except Exception:  # health: allow BLE001 -- fail-open: a turn never fails on the project's overview
        logger.warning("Athena project overview not staged before a turn", exc_info=True)


def on_session_delete(session_id: Optional[str] = None, deleted_ids: Any = None, reason: str = "", **_: Any) -> None:
    """A chat was deleted, not only archived or moved by a repair: its words leave its project's overview (F37 slice
    28)."""
    if reason in ("archive", "profile_repair"):
        return
    try:
        from hermes_cli import projects_db as pdb
        from hermes_cli.athena_overview import ensure_schema
        from hermes_cli.athena_overview_lines import chats_deleted
        if pdb.projects_db_path().exists():
            with pdb.connect_closing() as conn:
                ensure_schema(conn)
                chats_deleted(conn, {str(i) for i in (session_id, *(deleted_ids or ())) if i})
    except Exception:  # health: allow BLE001 -- fail-open: deleting a chat never fails on the overview
        logger.warning("Athena project overview not told of a deleted chat", exc_info=True)


def pre_auxiliary_call(**kwargs: Any) -> Optional[dict[str, str]]:
    """The overview's request (F37 slice 28), and one of the Project section's (F39 slice 08), go to the model chosen
    for it, or to none."""
    from hermes_cli.athena_overview_writer import is_checked
    if not is_checked(kwargs.get("aux_task")):
        return None
    try:
        from hermes_cli.athena_overview_writer import only_chosen_model
        return only_chosen_model(**kwargs)
    except Exception:  # health: allow BLE001 -- fail-closed: a request that cannot be checked is not sent
        logger.warning("Athena overview request refused: its check failed", exc_info=True)
        return {"action": "block", "message": "The model that reads a chat for its project could not be checked."}


CALLBACKS = (("on_session_open", on_session_open), ("pre_llm_call", around_turn), ("post_llm_call", around_turn),
             ("on_session_delete", on_session_delete), ("pre_auxiliary_call", pre_auxiliary_call))
"""The hooks and what each runs."""


def after_tool(**kwargs: Any) -> None:
    """After each tool, with the Project section on (F39 slice 15): write down which files may hold data of the HPC or
    Expedition (``hermes_cli/athena_file_origins.py``)."""
    from hermes_cli import athena_file_origins
    athena_file_origins.after_tool(**kwargs)


def _callbacks() -> tuple[tuple[str, Any], ...]:
    from hermes_cli.athena_chat_project import section_on
    return (*CALLBACKS, ("post_tool_call", after_tool)) if section_on() else CALLBACKS


def register(manager) -> bool:
    """Add :func:`_callbacks` to ``manager``'s hook table when context files are on; ``True`` when added."""
    try:
        if not sync.context_files_on():
            return False
        wanted = _callbacks()
    except Exception:  # health: allow BLE001 -- fail-closed: discovery never fails on Athena's switch
        logger.debug("Athena folder hooks not registered", exc_info=True)
        return False
    for name, callback in wanted:
        callbacks = manager._hooks.setdefault(name, [])
        if callback not in callbacks:
            callbacks.append(callback)
    return True
