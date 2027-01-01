"""Athena (F39 slice 08): a chat as athena's plugin ``athena_projects`` may read it, to find what the user wants done.

The Project section picks up tasks from a chat. What a chat is, what in it the user typed, who may read it and when are
the rules of a project's overview (``hermes_cli/athena_overview_reader.py``), and this module only lends them. Nothing
here writes, and nothing here is asked unless that plugin does.

- :func:`chat_of`: the messages of a chat a person has, each with who said it, and the places whose data it holds: the
  Desktop's marks of the chat and of every chat its text came from, and the places whose tools it called.
- :func:`route_for`: the model that may read it. An administrator chose it for overviews, and for a chat with data of
  the HPC or Expedition it is one allowed for each of them. Without one there is no route, so no request.
- :func:`ask`: one request on that route. Hermes's hook (``athena_folder_hooks.pre_auxiliary_call``) refuses it on any
  other model, and asks again whether this one may still read the chat. Without the hook nothing is sent.
- :class:`Queue`: one chat at a time, once it was quiet, three tries.
- :func:`chats_now`, :func:`row_of` and :func:`keys_at`: what a chat is called now, where a message of it is, for a link
  to it, and which messages are at a place.
"""

from __future__ import annotations

import contextlib
import logging
import time
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from typing import Any, Optional

from hermes_cli import athena_overview_reader as reader
from hermes_cli.athena_chat_access import chat_places, sources_of
from hermes_cli.athena_overview_writer import PROJECT_TASKS, Message, NotRead, Route, TextRefused, request

__all__ = ["Chat", "Message", "NotRead", "Queue", "Route", "TextRefused", "answered_until", "ask", "chat_of",
           "chats_now", "keys_at", "model_chosen", "route_for", "row_of"]

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Chat:
    """``parts``: the ids it has had, a compressed chat's earlier ones too. ``places``: ``None`` while the marks cannot
    be read, and then nobody may read it. It has the places of ``called`` too, whose call may have been refused: strict
    when a model is chosen for the chat, and no permission to give the chat such data. For that, only the marks count
    (:func:`hermes_cli.athena_chat_access.chat_places` of each of its ``sources_of``)."""

    session_id: str
    title: str
    cwd: str
    messages: tuple[Message, ...]
    parts: frozenset[str]
    called: frozenset[str]
    places: Optional[frozenset[str]]


def model_chosen() -> bool:
    """Whether an administrator chose a model that reads chats."""
    return reader.writer_models() is not None


def answered_until(session_id: str) -> float:
    """When the chat's last answer ended; 0 without one."""
    return reader._answered_until(session_id)


def chat_of(session_id: str) -> Optional[Chat]:
    """The chat; ``None`` for one that is gone, hidden, archived, a subagent's or a scheduled run's."""
    from persistence.conversation.messages import TranscriptRead, TranscriptView
    with reader._chat_store() as store:
        record = store.sessions.get(session_id)
        if not reader._readable(record):
            return None
        rows = store.messages.read_transcript(
            session_id, TranscriptRead(view=TranscriptView.DISPLAY, include_lineage=True))
        sources = sources_of(session_id, store)
    messages, called = reader.messages_of(rows)
    return Chat(session_id, str(record.title or ""), str(record.cwd or ""), tuple(messages),
                frozenset({session_id, *(str(row.session_id) for row in rows)}), called, _places(sources, called))


@contextlib.contextmanager
def chats_now() -> Iterator[Callable[[str], Optional[tuple[str, str]]]]:
    """A lookup by an id a chat has had: the id it has now (a compressed chat goes on under a new one) and what the left
    panel calls it. ``None`` when there is no such chat, or it cannot be read now."""
    with contextlib.ExitStack() as stack:
        opened: list[Any] = []
        known: dict[str, Optional[tuple[str, str]]] = {}

        def now(session_id: str) -> Optional[tuple[str, str]]:
            if session_id not in known:
                known[session_id] = None
                try:
                    if not opened:
                        opened.append(stack.enter_context(reader._chat_store()))
                    current = str(opened[0].lineage.tip(session_id))
                    chat = opened[0].sessions.summary(current, compact_rows=True)
                    if chat is not None:
                        known[session_id] = (current, str(chat.session.title or chat.preview or ""))
                except Exception as exc:  # health: allow BLE001 -- the next look asks again
                    logger.debug("a chat could not be read: %s", type(exc).__name__)
            return known[session_id]

        yield now


def _rows(session_id: str) -> list[Any]:
    """The messages of the chat that are not taken back, as they are stored."""
    from persistence.conversation.messages import RowVisibility, TranscriptRead, TranscriptView
    with reader._chat_store() as store:
        rows = store.messages.read_transcript(
            session_id, TranscriptRead(view=TranscriptView.DISPLAY, include_lineage=True))
    return [row for row in rows if row.visibility is not RowVisibility.REWOUND]


def _answer(rows: Sequence[Any], at: int) -> range:
    """The rows of the answer that row ``at`` is in: the window shows what the model and its tools wrote after one
    message of the user as one message, and finds it by its first row."""
    said = ("assistant", "tool")
    first = last = at
    while rows[at].role in said and first and rows[first - 1].role in said:
        first -= 1
    while rows[at].role in said and last + 1 < len(rows) and rows[last + 1].role in said:
        last += 1
    return range(first, last + 1)


def row_of(session_id: str, key: str) -> Optional[int]:
    """Where the window finds the message ``key`` (:class:`Message`) of a chat now; ``None`` when it is not there, such
    as after the user went back before it."""
    rows = _rows(session_id)
    at = next((at for at, row in enumerate(rows)
               if key in (row.message_uid, str(row.id), *(row.absorbed_message_uids or ()))), None)
    return None if at is None else int(rows[_answer(rows, at)[0]].id)


def keys_at(session_id: str, row_id: int) -> tuple[str, ...]:
    """The keys of what the window shows as the message at ``row_id``, in their order."""
    rows = _rows(session_id)
    at = next((at for at, row in enumerate(rows) if int(row.id) == row_id), None)
    return () if at is None else tuple(str(rows[n].message_uid or rows[n].id) for n in _answer(rows, at))


def _places(sources: tuple[str, ...], called: frozenset[str]) -> Optional[frozenset[str]]:
    marked = [chat_places(source) for source in sources]
    known = [places for places in marked if places is not None]
    return called.union(*known) if len(known) == len(marked) else None


def route_for(chat: Chat, task: str) -> Optional[Route]:
    """The model that may read ``chat`` now for ``task``; ``None`` when there is none, or it cannot be reached."""
    if not task.startswith(PROJECT_TASKS):
        raise ValueError(f"{task} is no task of the Project section")
    models = reader.writer_models()
    if models is None or chat.places is None:
        return None
    model = reader._model_for(models, chat.places)
    if model is None or not model.provider:
        return None
    held = chat.places  # with the marks of what it was made from, which do not go away
    return Route(model.provider, model.model, reader._base_url(model.provider),
                 lambda: reader._may_read(chat.session_id, model, held), task)


def ask(route: Route, prompt: str, response_format: dict[str, Any], text: str, name: str) -> list[Any]:
    """The list ``name`` of the model's JSON answer. Raises :class:`NotRead` without one, :class:`TextRefused` when the
    provider's filter refused the text."""
    return request(route, prompt, response_format, text, name)


class Queue:
    """Chats to be read once they are quiet. ``read(project_id, session_id)`` reads one; it raises :class:`NotRead` when
    a request failed, and is then called again twice, later and later."""

    def __init__(self, name: str, read: Callable[[str, str], object]) -> None:
        self._queue = reader._Queue(lambda key: read(key.project_id, key.session_id), name)

    def plan(self, project_id: str, session_id: str) -> None:
        self._queue.plan(reader._Key(reader._db(), project_id, session_id), time.monotonic() + reader.QUIET_SECONDS)

    def hold(self, session_id: str) -> None:
        """The chat is answering: it is planned again after that."""
        self._queue.hold(str(reader._db()), session_id)

    def wait_idle(self, timeout: Optional[float] = None) -> bool:
        return self._queue.wait_idle(timeout)
