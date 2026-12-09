"""Athena folders (F18): where new managed folders are made, "Where folders are kept".

The backend makes a folder's directory, so the backend reads this setting. It lives in the
Profile's ``config.yaml``, as hermes keeps any behaviour (no environment variable):

- ``athena.folders.location``: the user's own choice, written by the Desktop's setting
  (``folders.set_location``). Absent or empty: no choice, :data:`DEFAULT_LOCATION` applies.

A location may start with ``~``, which is the user's home on each system. It applies to
folders made afterwards; a folder already made keeps its directory (each managed folder
records its own path, ``hermes_cli/athena_folders.py``).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Optional

DEFAULT_LOCATION = "~/Documents/Athena"
"""Where folders are kept when nothing else says (owner decision 2 of F18)."""
SETTING_NAME = "Where folders are kept"
"""The setting's name as the Desktop shows it; error messages name it."""
USER_KEY = "athena.folders.location"
"""The user's own choice in the Profile's ``config.yaml``."""


class FolderLocationError(ValueError):
    """The folders location cannot be used: the message names the setting and the path."""

    reason = "location_unwritable"

    def __init__(self, message: str, *, location: str, source: str = "default") -> None:
        super().__init__(message)
        self.location = location
        self.source = source

    def data(self) -> dict[str, Any]:
        """What the gateway sends beside the message (``error.data``)."""
        return {"reason": self.reason, "setting": SETTING_NAME, "location": self.location, "source": self.source}


def expand_location(location: str) -> str:
    """An absolute directory from a location as written: ``~`` is the user's home on each system."""
    path = os.path.expanduser(str(location or "").strip())
    if not os.path.isabs(path):
        raise FolderLocationError(
            f'"{SETTING_NAME}" must be a full path, not {location!r}.', location=str(location or ""))
    return os.path.normpath(path)


@dataclass(frozen=True)
class FoldersLocation:
    """The folders location in force, and where it comes from."""

    location: str
    """As written (may start with ``~``)."""
    path: str
    """``location`` made absolute; empty when it cannot be (a relative value)."""
    source: str
    """``default`` (nobody chose), ``user`` (the user's setting) or ``admin`` (the role's)."""
    locked: bool
    """An administrator fixed it: the user's setting does not apply and cannot be changed."""
    default: str
    """What applies when the user has no choice of their own."""

    def to_dict(self) -> dict[str, Any]:
        return {"location": self.location, "path": self.path, "source": self.source, "locked": self.locked,
                "default": self.default, "setting": SETTING_NAME}


def _text(value: Any) -> Optional[str]:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _path(location: str) -> str:
    try:
        return expand_location(location)
    except ValueError:
        return ""


def _section(config: Any) -> dict[str, Any]:
    athena = config.get("athena") if isinstance(config, dict) else None
    folders = athena.get("folders") if isinstance(athena, dict) else None
    return folders if isinstance(folders, dict) else {}


def _here(location: str, source: str, locked: bool, default: str) -> FoldersLocation:
    return FoldersLocation(location, _path(location), source, locked, default)


def resolve_location(config: Optional[dict[str, Any]] = None) -> FoldersLocation:
    """The location a new folder is made in. ``config`` is the Profile's loaded config (default
    :func:`hermes_cli.config.load_config`)."""
    if config is None:
        from hermes_cli.config import load_config
        config = load_config()
    user = _text(_section(config).get("location"))
    if user:
        return _here(user, "user", False, DEFAULT_LOCATION)
    return _here(DEFAULT_LOCATION, "default", False, DEFAULT_LOCATION)


def location_for_new_folder(requested: Optional[str] = None,
                            config: Optional[dict[str, Any]] = None) -> FoldersLocation:
    """Where a folder is made: ``requested`` (a caller that names a place), else the setting."""
    current = resolve_location(config)
    asked = _text(requested)
    if asked is None:
        return current
    return _here(asked, "user", False, current.default)


def set_user_location(location: Optional[str]) -> FoldersLocation:
    """Store the user's choice (``None`` or empty: back to the default) and return what is in force.
    A value that is not a full path once ``~`` is expanded is refused (``ValueError``)."""
    from hermes_cli.config import get_config_path, load_config
    from hermes_cli.config_backend import CONFIG_MUTATION_LOCK, write_config_key

    value = _text(location)
    if value is not None:
        expand_location(value)  # refuses a relative path
    with CONFIG_MUTATION_LOCK:
        write_config_key(get_config_path(), USER_KEY, value)
    return resolve_location(load_config())
