"""Athena (F39 slice 09): the model that turns a ticket into a plan, and one request to it.

The plugin ``athena_projects`` writes the request and reads the answer (athena ``client/athena_projects``, ``planning.py``
and ``planner.py``). This module only says which model that may be, and sends:

- :func:`models` are the ones an administrator chose for it (``projects.planning_models`` of the client config, in
  hermes's managed scope as ``athena.projects.planning.models``; no Profile can change it). With feature row F39c off,
  or none chosen, there is none, so no request.
- :func:`route` is the first of them that can be reached.
- :func:`elsewhere` says which files of a folder may hold data of the HPC or Expedition: none of them is sent.
- :func:`ask` sends the messages to it. Hermes's hook (``athena_folder_hooks.pre_auxiliary_call``) refuses them on any
  other model, and asks again, at that moment, whether this one is still chosen. Without the hook nothing is sent.

Nothing here keeps or logs what is sent or answered.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Optional

from hermes_cli.athena_overview_reader import _base_url, _chat_store
from hermes_cli.athena_overview_writer import PROJECT_TASKS, NotRead, Route, TextRefused, answer

__all__ = ["NotRead", "Route", "TextRefused", "ask", "elsewhere", "id_of", "models", "planning_on", "route"]

TASK = f"{PROJECT_TASKS}_plan"
MAX_TOKENS = 16_000
"""Most tokens of one answer, with the model's thinking: what the trial of the models gave them
(athena ``client/athena_projects/evals/model_client.py``)."""


@dataclass(frozen=True)
class Model:
    """``provider`` is ``""`` while it cannot be reached (a local model, the HPC not connected)."""

    id: str
    provider: str
    model: str


def _planning() -> Optional[Mapping[str, Any]]:
    from hermes_cli.athena_folder_sync import _managed_athena
    projects = _managed_athena().get("projects")
    if not isinstance(projects, Mapping) or projects.get("enabled") is not True:
        return None
    planning = projects.get("planning")
    return planning if isinstance(planning, Mapping) else None


def planning_on() -> bool:
    """Whether a ticket may become a plan: rows F39 and F39c."""
    return _planning() is not None


def models() -> tuple[Model, ...]:
    """The chosen models in the administrator's order."""
    listed = (_planning() or {}).get("models")
    found = []
    for entry in listed if isinstance(listed, list) else ():
        if isinstance(entry, Mapping) and entry.get("id"):
            provider, model = entry.get("provider"), entry.get("model")
            reached = isinstance(provider, str) and isinstance(model, str) and bool(provider and model)
            found.append(Model(str(entry["id"]), *((str(provider), str(model)) if reached else ("", ""))))
    return tuple(found)


def route() -> Optional[Route]:
    """The model to ask now; ``None`` when none was chosen, or none can be reached."""
    model = next((model for model in models() if model.provider), None)
    if model is None:
        return None
    return Route(model.provider, model.model, _base_url(model.provider), lambda: model in models(), TASK)


def id_of(to: Route) -> str:
    """The route's model as the administrator's list names it, which is how the window knows it."""
    return next((model.id for model in models() if (model.provider, model.model) == (to.provider, to.model)), to.model)


def elsewhere(root: str) -> Optional[Callable[[str], bool]]:
    """Whether a file, by its path from the folder ``root``, may hold data of the HPC or Expedition; ``None`` while that
    cannot be known (:func:`~hermes_cli.athena_overview_files.from_elsewhere`)."""
    from hermes_cli.athena_overview_files import from_elsewhere
    with _chat_store() as store:
        return from_elsewhere(store, root)


def ask(to: Route, messages: list[dict[str, str]], response_format: dict[str, Any], timeout: float) -> str:
    """What the model answers, as text. Raises :class:`NotRead` without an answer, :class:`TextRefused` when the
    provider's filter refused the text."""
    said = answer(to, messages, response_format, timeout=timeout, max_tokens=MAX_TOKENS).choices[0].message
    for text in (getattr(said, "content", None), getattr(said, "reasoning_content", None)):
        if isinstance(text, str) and text.strip():
            return text
    raise NotRead("the model's answer is empty")
