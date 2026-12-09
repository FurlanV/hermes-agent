"""Athena folders (F18 slice 29): the folders location an administrator sets, and may lock, for a role.

Athena's applier writes it into the managed scope (``$HERMES_MANAGED_DIR/config.yaml``):
``athena.folders.default_location`` (a default the user may change) or ``athena.folders.location`` (locked).
"""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folders_location import (
    DEFAULT_LOCATION,
    SETTING_NAME,
    FolderLocationError,
    FolderLocationLocked,
    resolve_location,
    set_user_location,
)


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


@pytest.fixture
def home(tmp_path, monkeypatch):
    user_home = tmp_path / "home"
    user_home.mkdir()
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


@pytest.fixture
def admin(tmp_path, monkeypatch):
    """Write the managed scope's ``athena.folders`` (``None``: no managed file at all)."""
    managed = tmp_path / "managed"
    managed.mkdir()
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))

    def write(folders):
        doc = {"athena": {"brand": True, **({"folders": folders} if folders is not None else {})}}
        (managed / "config.yaml").write_text(json.dumps(doc), encoding="utf-8")
        managed_scope.invalidate_managed_cache()

    yield write
    managed_scope.invalidate_managed_cache()


def test_no_admin_location_is_slice_07(home, admin):
    admin(None)
    loc = resolve_location()
    assert (loc.location, loc.source, loc.locked) == (DEFAULT_LOCATION, "default", False)


def test_an_admin_location_replaces_the_default(conn, home, admin):
    admin({"default_location": "~/Research/Athena"})
    loc = resolve_location()
    assert (loc.location, loc.source, loc.locked, loc.default) == (
        "~/Research/Athena", "admin", False, "~/Research/Athena")
    assert loc.path == str(home / "Research" / "Athena")
    _, folder = af.make_managed_folder(conn, "Lab")
    assert os.path.dirname(folder.path) == str(home / "Research" / "Athena")


def test_a_users_own_choice_wins_over_an_unlocked_admin_location(conn, home, admin, tmp_path):
    admin({"default_location": "~/Research/Athena"})
    set_user_location(str(tmp_path / "Mine"))
    loc = resolve_location()
    assert (loc.source, loc.location, loc.default) == ("user", str(tmp_path / "Mine"), "~/Research/Athena")
    _, folder = af.make_managed_folder(conn, "Lab")
    assert os.path.dirname(folder.path) == str(tmp_path / "Mine")


def test_a_locked_location_wins_over_the_users_stored_choice(conn, home, admin, tmp_path):
    set_user_location(str(tmp_path / "Mine"))  # chosen before the lock
    admin({"location": "~/Locked"})
    loc = resolve_location()
    assert (loc.location, loc.source, loc.locked) == ("~/Locked", "admin", True)
    _, folder = af.make_managed_folder(conn, "Lab")
    assert os.path.dirname(folder.path) == str(home / "Locked")


def test_a_locked_location_cannot_be_changed(home, admin, tmp_path):
    admin({"location": "~/Locked"})
    for attempt in (str(tmp_path / "Elsewhere"), None):
        with pytest.raises(FolderLocationLocked) as caught:
            set_user_location(attempt)
        assert "set by your administrator" in str(caught.value)
        assert caught.value.data()["reason"] == "location_locked"
    assert resolve_location().location == "~/Locked"


def test_a_direct_request_for_another_place_is_refused_while_locked(conn, home, admin, tmp_path):
    admin({"location": "~/Locked"})
    with pytest.raises(FolderLocationLocked):
        af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Elsewhere"))
    assert pdb.list_projects(conn, include_archived=True) == []
    assert not (tmp_path / "Elsewhere").exists()
    # Naming the locked place itself is fine.
    _, folder = af.make_managed_folder(conn, "Lab", location=str(home / "Locked"))
    assert os.path.dirname(folder.path) == str(home / "Locked")


def test_an_unwritable_admin_location_says_it_is_set_by_the_administrator(conn, home, admin, tmp_path):
    blocker = tmp_path / "a-file"
    blocker.write_text("x")
    admin({"location": str(blocker)})
    with pytest.raises(FolderLocationError) as caught:
        af.make_managed_folder(conn, "Lab")
    assert SETTING_NAME in str(caught.value) and "set by your administrator" in str(caught.value)
    assert caught.value.data()["source"] == "admin"
    assert pdb.list_projects(conn, include_archived=True) == []


def test_folders_made_before_a_change_stay(conn, home, admin):
    admin(None)
    _, before = af.make_managed_folder(conn, "Before")
    admin({"location": "~/Locked"})
    _, after = af.make_managed_folder(conn, "After")
    assert os.path.isdir(before.path) and os.path.dirname(before.path) == str(home / "Documents" / "Athena")
    assert af.managed_folder(conn, before.project_id).path == before.path
    assert os.path.dirname(after.path) == str(home / "Locked")


def test_the_users_own_config_cannot_set_the_admin_keys(home, admin):
    """``default_location`` is read from managed scope only; in the Profile's config it is ignored."""
    admin(None)
    from hermes_cli.config import get_config_path
    from hermes_cli.config_backend import write_config_key

    write_config_key(get_config_path(), "athena.folders.default_location", "~/Sneaky")
    assert resolve_location().location == DEFAULT_LOCATION
