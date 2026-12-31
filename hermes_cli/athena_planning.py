"""Athena (F39 slice 09): the model that turns a ticket into a plan, and one request to it.

The plugin ``athena_projects`` writes the request and reads the answer (athena ``client/athena_projects``, ``planning.py``
and ``planner.py``). This module only says which model that may be, and sends:

- :func:`models` are the ones an administrator chose for it (``projects.planning_models`` of the client config, in
  hermes's managed scope as ``athena.projects.planning.models``; no Profile can change it). With feature row F39c off,
  or none chosen, there is none, so no request.
- :func:`route` is the first of them that can be reached and may have what it is given. A file on the HPC or Expedition,
  its name too, goes only to a model that the administrator also allows there: the rule for reading a chat
  (:mod:`~hermes_cli.athena_overview_reader`), with the same lists. Among those that can be reached, one that may read
  the places a project has files on comes before one that may not (slice 10).
- :func:`reader` is the same model, for a request that asks what one script of such a place does.
- :func:`elsewhere` says which files of a folder here may hold data of the HPC or Expedition, and of which: they go by
  the same rule.
- :func:`ask` sends the messages to it. Hermes's hook (``athena_folder_hooks.pre_auxiliary_call``) refuses them on any
  other model, and asks again, at that moment, whether this one is still chosen. Without the hook nothing is sent.

Nothing here keeps or logs what is sent or answered.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, replace
from typing import Any, Optional

from hermes_cli.athena_overview_reader import _base_url, _chat_store
from hermes_cli.athena_overview_writer import PROJECT_TASKS, NotRead, Route, TextRefused, answer

__all__ = ["NotRead", "Route", "TextRefused", "ask", "elsewhere", "id_of", "models", "planning_on", "reader", "route"]

TASK = f"{PROJECT_TASKS}_plan"
READ_TASK = f"{PROJECT_TASKS}_read"
MAX_TOKENS = 16_000
"""Most tokens of one answer, with the model's thinking: what the trial of the models gave them
(athena ``client/athena_projects/evals/model_client.py``)."""


@dataclass(frozen=True)
class Model:
    """``provider`` is ``""`` while it cannot be reached (a local model, the HPC not connected). ``reads``: the places
    whose data it may be given, ``hpc`` and ``expedition``."""

    id: str
    provider: str
    model: str
    reads: frozenset[str] = frozenset()


@dataclass(frozen=True)
class PlanRoute(Route):
    """The model a plan is asked of. ``reads``: as :class:`Model` has it."""

    reads: frozenset[str] = frozenset()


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
            reads = entry.get("reads")
            found.append(Model(str(entry["id"]), *((str(provider), str(model)) if reached else ("", "")),
                               reads=frozenset(str(place) for place in reads) if isinstance(reads, list) else frozenset()))
    return tuple(found)


def route(holds: Collection[str] = (), wanted: Collection[str] = (),
          passed_over: Collection[str] = ()) -> Optional[PlanRoute]:
    """The model to ask now; ``None`` when none was chosen, or none can be reached that may have what it is given.
    ``holds``: the places whose data the ticket's own words may hold; ``wanted``: those with files of the project, where
    the model that may read most of them is taken; ``passed_over``: ids of models that did not answer."""
    may = [model for model in models()
           if model.provider and model.id not in passed_over and frozenset(holds) <= model.reads]
    if not may:
        return None
    model = max(may, key=lambda one: len(one.reads & frozenset(wanted)))  # the first of those that are equal
    return PlanRoute(model.provider, model.model, _base_url(model.provider), lambda: model in models(), TASK,
                     reads=model.reads)


def reader(to: PlanRoute) -> PlanRoute:
    """The same model, to be asked what one script does."""
    return replace(to, task=READ_TASK)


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
