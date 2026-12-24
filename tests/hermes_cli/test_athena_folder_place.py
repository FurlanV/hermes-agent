"""Athena projects (F37 slice 32): where a project's folder may be. Every state of ``athena_folder_place.check_path``,
the paths it takes for the same place, and that looking writes nothing."""

from __future__ import annotations

import os
import sys
import unicodedata

import pytest

from hermes_cli import athena_folder_place as place
from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb

posix = pytest.mark.skipif(sys.platform == "win32", reason="POSIX paths, modes and links")


@pytest.fixture
def home(tmp_path, monkeypatch):
    user_home = tmp_path / "users" / "home"
    user_home.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


@pytest.fixture
def check(conn, home):
    """The check, with project folders kept in ``<home>/Documents/Athena``; it must leave the disk as it was."""
    def run(path):
        before = _tree(home.parent)
        found = place.check_path(conn, str(path), str(home / "Documents" / "Athena"))
        assert _tree(home.parent) == before
        return found
    return run


def _tree(root):
    return sorted((d, tuple(sorted(dirs)), tuple(sorted(files))) for d, dirs, files in os.walk(root))


def test_a_folder_that_is_not_there(check, home):
    found = check(home / "Été 2027" / "SHANK3 cohorts")
    assert (found.state, found.ok) == ("new", True)
    assert found.line == "Athena will make this folder for the project's files."
    assert found.path == str(home / "Été 2027" / "SHANK3 cohorts")


def test_an_empty_folder(check, home):
    (home / "Empty").mkdir()
    (home / "Empty" / ".DS_Store").write_text("")
    found = check(home / "Empty")
    assert (found.state, found.line) == ("empty", "Athena will use this empty folder.")


@pytest.mark.parametrize("name", ["a.txt", ".hidden", ".localized", "desktop.ini"])
def test_a_folder_with_files(check, home, name):
    (home / "Data").mkdir()
    (home / "Data" / name).write_text("x")
    found = check(home / "Data")
    assert (found.state, found.ok) == ("files", True)
    assert found.line == ("This folder already has files. Athena will use it where it is, and will not move or delete "
                          "them.")


def test_a_projects_folder_one_inside_it_and_one_around_it(check, conn, home):
    _, folder = af.make_managed_folder(conn, "SHANK3 cohorts", location=str(home / "Work"))
    around = home / "Work"
    for path in (folder.path, os.path.join(folder.path, "files", "more"), around):
        found = check(path)
        assert (found.state, found.ok, found.project) == ("project", False, "SHANK3 cohorts")
        assert found.line == "This folder belongs to SHANK3 cohorts."
    assert check(folder.path + " 2").ok


def test_an_archived_project_and_a_gone_folder_still_own_their_place(check, conn, home):
    project, folder = af.make_managed_folder(conn, "Old", location=str(home / "Work"))
    pdb.archive_project(conn, project.id)
    os.rmdir(os.path.join(folder.path, "files"))
    os.rmdir(folder.path)
    assert check(folder.path).state == check(os.path.join(folder.path, "in")).state == "project"


def test_a_project_on_the_home_folder_does_not_take_everything(check, conn, home):
    pdb.create_project(conn, name="Home", folders=[str(home)], primary_path=str(home))
    assert check(home / "Data").ok
    assert check(home).state == "too_high"


def test_the_home_folder_a_disk_and_what_holds_them(check, home):
    for path in ("~", home, home.parent, os.path.abspath(os.sep), home / "Documents", home / "Documents" / "Athena"):
        found = check(path)
        assert (found.state, found.ok, found.line) == ("too_high", False, "Choose a folder inside this one."), path


def test_athenas_own_files(check, home, monkeypatch, tmp_path):
    own = home / ".hermes"
    (own / "profiles" / "work").mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(own))
    install = home / "Library" / "Athena"
    install.mkdir(parents=True)
    monkeypatch.setenv("ATHENA_INSTALL_ROOT", str(install))
    for path in (own, own / "profiles" / "work" / "x", install, install / "app",
                 os.path.dirname(os.path.abspath(place.__file__))):
        found = check(path)
        assert (found.state, found.line) == ("athena", "Athena keeps its own files here. Choose another folder."), path
    assert check(home / "Library").state == "too_high"  # it would hold them


@posix
def test_what_is_not_a_full_path(check):
    for path in ("Notes", "./Notes", "../Notes"):
        found = check(path)
        assert (found.state, found.ok, found.line) == ("not_full", False, "This is not a full path. Start with ~ or /.")


def test_a_file_and_a_folder_in_a_file(check, home):
    (home / "a.txt").write_text("x")
    assert check(home / "a.txt").line == "This is a file, not a folder."
    found = check(home / "a.txt" / "in")
    assert (found.state, found.line) == ("not_a_folder", "a.txt is a file, so no folder can be made in it.")


@posix
def test_a_folder_that_cannot_be_written(check, home):
    if os.geteuid() == 0:
        pytest.skip("root writes anywhere")
    shut = home / "Shut"
    shut.mkdir()
    shut.chmod(0o555)
    try:
        for path in (shut, shut / "in"):
            found = check(path)
            assert (found.state, found.ok) == ("unwritable", False)
            assert found.line == "Athena cannot write in this folder (Permission denied). Choose another one."
    finally:
        shut.chmod(0o755)


def test_a_name_the_disk_does_not_take(check, home):
    found = check(home / ("x" * 300))
    assert (found.state, found.ok) == ("bad_name", False) and "too long" in found.line
    assert check(str(home / "a\0b")).state == "bad_name"


# ── the same place, written another way ───────────────────────────────────────


def test_dots_and_trailing_separators(check, conn, home):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(home / "Work"))
    name = os.path.basename(folder.path)
    for path in (folder.path + os.sep, folder.path + os.sep * 3, os.path.join(folder.path, "."),
                 os.path.join(folder.path, "gone", ".."), os.path.join(home, "Work", "x", "..", name)):
        assert check(path).state == "project", path
    assert check(os.path.join(str(home), "x", "..")).state == "too_high"


@posix
def test_links(check, conn, home):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(home / "Work"))
    (home / "to-lab").symlink_to(folder.path)
    (home / "to-work").symlink_to(home / "Work")
    (home / "to-home").symlink_to(home)
    (home / "gone").symlink_to(home / "nowhere")
    assert check(home / "to-lab").state == check(home / "to-lab" / "in").state == "project"
    assert check(home / "to-work" / "Lab" / "in").state == "project"
    assert check(home / "to-home").state == "too_high"
    assert check(home / "gone").line == "gone is a link to something that is gone."
    (home / "Data").mkdir()
    (home / "to-data").symlink_to(home / "Data")
    assert check(home / "to-data").path == os.path.realpath(home / "Data")  # the project is on the folder itself


@posix
def test_another_letter_case_is_the_same_folder_where_the_disk_says_so(check, conn, home):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(home / "Work"))
    other = os.path.join(os.path.dirname(folder.path), "LAB")
    if os.path.exists(other):  # this disk does not tell them apart
        assert check(other).state == check(os.path.join(other, "in")).state == "project"
    else:
        assert check(other).ok or sys.platform == "darwin"


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS compares names without letter case and form")
def test_a_gone_folder_is_compared_without_letter_case_and_form(check, conn, home):
    _, folder = af.make_managed_folder(conn, "Été", location=str(home / "Work"))
    os.rmdir(os.path.join(folder.path, "files"))
    os.rmdir(folder.path)
    for name in (unicodedata.normalize("NFD", "Été"), unicodedata.normalize("NFC", "ÉTÉ")):
        assert check(home / "Work" / name).state == "project"


# ── Windows paths (the rules are plain functions, so they run here too) ───────


@pytest.mark.parametrize("path, full", [
    ("C:\\Users\\Ana\\Étude 1", True), ("C:/Users/Ana", True), ("\\\\server\\share\\Lab", True),
    ("C:Lab", False), ("\\Lab", False), ("Lab", False), ("\\\\?\\C:\\Lab", False), ("\\\\.\\C:\\Lab", False), ("", False),
])
def test_a_full_path_on_windows(path, full):
    assert place.is_full(path, windows=True) is full


@pytest.mark.parametrize("name, taken", [
    ("Étude 1", True), ("a:b", False), ("a?", False), ("ends.", False), ("ends ", False), ("CON", False),
    ("nul.txt", False), ("Contract", True),
])
def test_a_folder_name_on_windows(name, taken):
    assert (place.name_problem(name, windows=True) == "") is taken


def test_the_path_as_the_user_reads_it(home):
    path = str(home / "Documents" / "Athena")
    assert place.shown(path) == (path if sys.platform == "win32" else "~/Documents/Athena")
    assert place.shown(str(home) + "-other") == str(home) + "-other"
