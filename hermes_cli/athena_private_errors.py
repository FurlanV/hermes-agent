"""Athena projects (F39 slice 09): no text of a chat or a file in the log when a model's server answers with an error.

A server may repeat the request in its error, and hermes's auxiliary client logs the error. While a request of Athena's
runs (:func:`private_errors`), the client's lines have the kind and the status of an error in its place, and no
traceback. It is a filter on the client's own loggers, so no file of hermes changes. Every other request is logged as
before.
"""

from __future__ import annotations

import contextlib
import logging
from collections.abc import Iterator
from contextvars import ContextVar
from typing import Any

_LOGGERS = ("agent.auxiliary_client", "agent.auxiliary_call_outcome", "agent.auxiliary_hooks")
_PRIVATE: ContextVar[bool] = ContextVar("athena_private_errors", default=False)


def kind_of(error: BaseException) -> str:
    """``BadRequestError 400``: what may be said of an error."""
    status = getattr(error, "status_code", None)
    return f"{type(error).__name__} {status}" if isinstance(status, int) else type(error).__name__


def _said(value: Any) -> Any:
    return kind_of(value) if isinstance(value, BaseException) else value


def _without_text(record: logging.LogRecord) -> bool:
    if _PRIVATE.get():
        if isinstance(record.args, tuple):
            record.args = tuple(map(_said, record.args))
        if record.exc_info:
            record.exc_info = record.exc_text = None
    return True


@contextlib.contextmanager
def private_errors() -> Iterator[None]:
    """In this block, the auxiliary client logs no text of an error."""
    for name in _LOGGERS:
        logging.getLogger(name).addFilter(_without_text)
    token = _PRIVATE.set(True)
    try:
        yield
    finally:
        _PRIVATE.reset(token)
