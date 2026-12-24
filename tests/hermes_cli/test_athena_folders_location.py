"""Athena folders (F18 slice 07): "Where project folders are kept", read by the backend that makes the directories."""

from __future__ import annotations

import os
import stat
import sys

import pytest

from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folders_location import (
    DEFAULT_LOCATION,
    SETTING_NAME,
    USER_KEY,
    FolderLocationError,
    location_for_new_folder,
    resolve_location,
    set_user_location,
)
from hermes_cli.config import load_config


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


@pytest.fixture
def home(tmp_path, monkeypatch):
    """``~`` for this test, on every system."""
    user_home = tmp_path / "home"
    user_home.mkdir()
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


def test_the_default_is_documents_athena(home):
    loc = resolve_location()
    assert (loc.location, loc.source, loc.locked, loc.default) == (DEFAULT_LOCATION, "default", False, DEFAULT_LOCATION)
    assert loc.path == str(home / "Documents" / "Athena")
    assert loc.to_dict()["setting"] == SETTING_NAME


def test_the_users_choice_is_kept_in_the_profile_config(home, tmp_path):
    chosen = tmp_path / "Research"
    loc = set_user_location(str(chosen))
    assert (loc.location, loc.source, loc.path) == (str(chosen), "user", str(chosen))
    assert load_config()["athena"]["folders"]["location"] == str(chosen)
    assert resolve_location().location == str(chosen)
    assert USER_KEY == "athena.folders.location"


def test_a_choice_may_start_with_the_home(home):
    loc = set_user_location("~/Lab folders")
    assert loc.location == "~/Lab folders"
    assert loc.path == str(home / "Lab folders")


def test_clearing_the_choice_goes_back_to_the_default(home, tmp_path):
    set_user_location(str(tmp_path / "x"))
    for cleared in (None, "", "   "):
        assert set_user_location(cleared).source == "default"
    assert resolve_location().location == DEFAULT_LOCATION


def test_a_relative_location_is_refused_and_nothing_stored(home):
    with pytest.raises(FolderLocationError):
        set_user_location("Documents/Elsewhere")
    assert resolve_location().source == "default"


def test_the_next_folder_is_made_in_the_new_location_and_older_ones_stay(conn, home, tmp_path):
    _, before = af.make_managed_folder(conn, "Before")
    assert os.path.dirname(before.path) == str(home / "Documents" / "Athena")

    set_user_location(str(tmp_path / "Elsewhere"))
    project, after = af.make_managed_folder(conn, "After")

    assert os.path.dirname(after.path) == str(tmp_path / "Elsewhere")
    assert after.location == str(tmp_path / "Elsewhere")
    assert os.path.isdir(before.path)
    kept = af.managed_folder(conn, before.project_id)
    assert kept is not None and kept.path == before.path
    assert pdb.project_for_path(conn, before.path).id == before.project_id
    assert pdb.project_for_path(conn, after.path).id == project.id


def test_a_caller_may_name_a_place(home, tmp_path):
    loc = location_for_new_folder(str(tmp_path / "Asked"))
    assert (loc.location, loc.source) == (str(tmp_path / "Asked"), "user")
    assert location_for_new_folder(None).source == "default"


@pytest.mark.skipif(sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
                    reason="POSIX mode bits; root writes anywhere")
def test_an_unwritable_location_names_the_setting(conn, home, tmp_path):
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(stat.S_IRUSR | stat.S_IXUSR)
    set_user_location(str(locked))
    try:
        with pytest.raises(FolderLocationError) as caught:
            af.make_managed_folder(conn, "A")
        assert SETTING_NAME in str(caught.value) and "Settings" in str(caught.value)
        assert caught.value.data() == {"reason": "location_unwritable", "setting": SETTING_NAME,
                                       "location": str(locked), "source": "user"}
        assert pdb.list_projects(conn, include_archived=True) == []
    finally:
        locked.chmod(stat.S_IRWXU)
