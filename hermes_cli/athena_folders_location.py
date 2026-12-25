"""Athena folders (F18): where new managed folders are made, "Where project folders are kept".

The backend makes a folder's directory, so the backend reads this setting. It lives in the
Profile's ``config.yaml``, as hermes keeps any behaviour (no environment variable):

- ``athena.folders.location``: the user's own choice, written by the Desktop's setting
  (``folders.set_location``). Absent or empty: no choice, the default applies.

An administrator sets the location for a role in the client config (``folders.location``,
``folders.location_locked``, F18 slice 29). Athena's applier writes it into the *managed scope*
(``$HERMES_MANAGED_DIR/config.yaml``), which is the only place it is read from:

- ``athena.folders.default_location``: replaces :data:`DEFAULT_LOCATION` as the default; a
  user's own choice still wins;
- ``athena.folders.location``: locked. Managed scope pins the key the user's setting writes, so
  the user's stored value never applies, :func:`set_user_location` refuses, and a caller that
  names another place (:func:`location_for_new_folder`) is refused too.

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
SETTING_NAME = "Where project folders are kept"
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


class FolderLocationLocked(FolderLocationError):
    """An administrator fixed the location: it cannot be changed, and no folder is made elsewhere."""

    reason = "location_locked"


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


def _admin_section() -> dict[str, Any]:
    """``athena.folders`` of the managed scope only (``{}`` without one)."""
    from hermes_cli import managed_scope
    return _section(managed_scope.load_managed_config())


def resolve_location(config: Optional[dict[str, Any]] = None) -> FoldersLocation:
    """The location a new folder is made in. ``config`` is the Profile's loaded config (default
    :func:`hermes_cli.config.load_config`); the administrator's values come from managed scope."""
    admin = _admin_section()
    locked = _text(admin.get("location"))
    if locked:
        return _here(locked, "admin", True, locked)
    admin_default = _text(admin.get("default_location"))
    default, default_source = (admin_default, "admin") if admin_default else (DEFAULT_LOCATION, "default")
    if config is None:
        from hermes_cli.config import load_config
        config = load_config()
    user = _text(_section(config).get("location"))
    if user:
        return _here(user, "user", False, default)
    return _here(default, default_source, False, default)


def _locked_message(current: FoldersLocation) -> str:
    return (f'"{SETTING_NAME}" is set by your administrator ({current.location}) and cannot be changed. '
            "New projects are kept there.")


def location_for_new_folder(requested: Optional[str] = None,
                            config: Optional[dict[str, Any]] = None) -> FoldersLocation:
    """Where a folder is made: ``requested`` (a caller that names a place), else the setting. While an
    administrator locked the location, a request for another place is refused
    (:class:`FolderLocationLocked`)."""
    current = resolve_location(config)
    asked = _text(requested)
    if asked is None:
        return current
    if current.locked:
        if os.path.normcase(_path(asked)) != os.path.normcase(current.path):
            raise FolderLocationLocked(_locked_message(current), location=current.location, source="admin")
        return current
    return _here(asked, "user", False, current.default)


def refuse_other_path(current: FoldersLocation, path: Optional[str], given: Optional[str]) -> None:
    """While an administrator locked the location, a project's folder is ``given``, the one Athena picks there:
    refuses any other ``path`` (:class:`FolderLocationLocked`)."""
    if path is None or given is None or os.path.normcase(path) != os.path.normcase(given):
        raise FolderLocationLocked(_locked_message(current), location=current.location, source="admin")


def set_user_location(location: Optional[str]) -> FoldersLocation:
    """Store the user's choice (``None`` or empty: back to the default) and return what is in force.
    A value that is not a full path once ``~`` is expanded is refused (``ValueError``), and so is any
    change while an administrator locked the location (:class:`FolderLocationLocked`)."""
    from hermes_cli.config import get_config_path, load_config
    from hermes_cli.config_backend import CONFIG_MUTATION_LOCK, write_config_key

    current = resolve_location()
    if current.locked:
        raise FolderLocationLocked(_locked_message(current), location=current.location, source="admin")
    value = _text(location)
    if value is not None:
        expand_location(value)  # refuses a relative path
    with CONFIG_MUTATION_LOCK:
        write_config_key(get_config_path(), USER_KEY, value)
    return resolve_location(load_config())
