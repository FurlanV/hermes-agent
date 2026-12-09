"""Athena folders (F18 slice 05): making a managed folder and recording it as managed."""

from __future__ import annotations

import os
import sqlite3
import stat
import sys
from pathlib import Path

import pytest

from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folders_location import DEFAULT_LOCATION


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


def test_a_name_makes_a_directory_with_files_and_a_managed_project(conn, tmp_path):
    location = tmp_path / "Athena"
    project, folder = af.make_managed_folder(conn, "Grant 2027", location=str(location))

    assert folder.path == str(location / "Grant 2027")
    assert os.path.isdir(folder.path) and os.path.isdir(os.path.join(folder.path, af.FILES_DIR))
    assert project.name == "Grant 2027"
    assert project.primary_path == folder.path
    assert [f.path for f in project.folders] == [folder.path]
    assert af.is_managed(conn, project.id)
    assert af.managed_folder(conn, project.id) == folder
    assert [f.project_id for f in af.managed_folders(conn)] == [project.id]


def test_the_default_location_is_documents_athena_in_the_home(conn, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    _, folder = af.make_managed_folder(conn, "Notes")
    assert folder.path == str(tmp_path / "Documents" / "Athena" / "Notes")
    assert folder.location == DEFAULT_LOCATION


def test_two_folders_with_one_name_get_their_own_directories(conn, tmp_path):
    a, fa = af.make_managed_folder(conn, "Lab", location=str(tmp_path))
    b, fb = af.make_managed_folder(conn, "Lab", location=str(tmp_path))

    assert a.name == b.name == "Lab" and a.id != b.id
    assert fa.path != fb.path and os.path.basename(fb.path) == "Lab 2"
    Path(fa.path, af.FILES_DIR, "a.txt").write_text("only in the first")
    assert os.listdir(os.path.join(fb.path, af.FILES_DIR)) == []


def test_an_existing_directory_is_never_reused_or_written_over(conn, tmp_path):
    taken = tmp_path / "Lab"
    taken.mkdir()
    (taken / "mine.txt").write_text("keep")
    (tmp_path / "Lab 2").write_text("a file, not a directory")

    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path))

    assert os.path.basename(folder.path) == "Lab 3"
    assert sorted(os.listdir(taken)) == ["mine.txt"] and (taken / "mine.txt").read_text() == "keep"
    assert (tmp_path / "Lab 2").read_text() == "a file, not a directory"


def test_case_only_differences_do_not_share_a_directory(conn, tmp_path):
    _, upper = af.make_managed_folder(conn, "LAB", location=str(tmp_path))
    _, lower = af.make_managed_folder(conn, "lab", location=str(tmp_path))
    # A case-insensitive disk (macOS, Windows) refuses "lab" beside "LAB", so the second gets "lab 2".
    assert os.path.realpath(upper.path) != os.path.realpath(lower.path)


@pytest.mark.parametrize("typed", ["CON", "a:b/c", "trailing. ", "x" * 300, "Données 研究 📁"])
def test_an_invalid_directory_name_still_makes_a_folder_with_the_typed_name(conn, tmp_path, typed):
    project, folder = af.make_managed_folder(conn, typed, location=str(tmp_path))
    assert project.name == typed.strip()
    assert os.path.dirname(folder.path) == str(tmp_path) and os.path.isdir(folder.path)


def test_a_location_that_does_not_exist_yet_is_made(conn, tmp_path):
    _, folder = af.make_managed_folder(conn, "A", location=str(tmp_path / "deep" / "er"))
    assert os.path.isdir(folder.path)


def _no_project_and_nothing_made(conn, where) -> None:
    assert pdb.list_projects(conn, include_archived=True) == []
    assert af.managed_folders(conn) == []
    assert not os.path.exists(where) or os.listdir(where) == []


def test_a_location_that_is_a_file_fails_cleanly(conn, tmp_path):
    blocker = tmp_path / "Athena"
    blocker.write_text("not a directory")
    with pytest.raises(af.FolderLocationError) as caught:
        af.make_managed_folder(conn, "A", location=str(blocker))
    assert af.SETTING_NAME in str(caught.value) and str(blocker) in str(caught.value)
    assert caught.value.data()["reason"] == "location_unwritable"
    assert pdb.list_projects(conn, include_archived=True) == []


@pytest.mark.skipif(sys.platform == "win32" or (hasattr(os, "geteuid") and os.geteuid() == 0),
                    reason="POSIX mode bits; root writes anywhere")
def test_an_unwritable_location_fails_with_a_message_and_leaves_nothing(conn, tmp_path):
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(stat.S_IRUSR | stat.S_IXUSR)
    try:
        with pytest.raises(af.FolderLocationError) as caught:
            af.make_managed_folder(conn, "A", location=str(locked))
        assert af.SETTING_NAME in str(caught.value)
        _no_project_and_nothing_made(conn, locked)
    finally:
        locked.chmod(stat.S_IRWXU)


def test_a_failed_registration_removes_the_directory_it_made(conn, tmp_path, monkeypatch):
    def refuse(*_a, **_k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(pdb, "create_project", refuse)
    with pytest.raises(sqlite3.OperationalError):
        af.make_managed_folder(conn, "A", location=str(tmp_path / "loc"))
    _no_project_and_nothing_made(conn, tmp_path / "loc")


def test_a_relative_location_is_refused(conn):
    with pytest.raises(af.FolderLocationError):
        af.make_managed_folder(conn, "A", location="relative/place")


def test_an_empty_name_is_refused(conn, tmp_path):
    with pytest.raises(ValueError):
        af.make_managed_folder(conn, "   ", location=str(tmp_path / "loc"))
    assert not (tmp_path / "loc").exists()


def test_an_existing_folder_project_is_not_managed(conn, tmp_path):
    pid = pdb.create_project(conn, name="Mine", folders=[str(tmp_path)])
    assert not af.is_managed(conn, pid)


def test_deleting_the_project_forgets_it_is_managed(conn, tmp_path):
    project, folder = af.make_managed_folder(conn, "Gone", location=str(tmp_path))
    pdb.delete_project(conn, project.id)
    assert af.managed_folders(conn) == []
    assert os.path.isdir(folder.path)  # the directory is the user's to delete


def test_an_older_projects_db_opens_and_gets_the_table(tmp_path):
    db = tmp_path / "old.db"
    with pdb.connect_closing(db) as c:
        pdb.create_project(c, name="Before", folders=[str(tmp_path)])
    with pdb.connect_closing(db) as c:
        assert af.managed_folders(c) == []
        assert [p.name for p in pdb.list_projects(c)] == ["Before"]


def test_use_makes_it_the_active_project(conn, tmp_path):
    project, _ = af.make_managed_folder(conn, "Now", location=str(tmp_path), use=True)
    assert pdb.get_active_id(conn) == project.id
