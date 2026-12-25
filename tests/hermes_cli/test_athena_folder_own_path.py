"""Athena projects (F37 slice 32): making a project at a path the user chose, and a folder that already had files.

What must hold whatever goes wrong: no file of the user's is moved, replaced or deleted, nothing is written in a folder
that had files but the copies the user adds, and a create that fails leaves nothing on disk and no project."""

from __future__ import annotations

import hashlib
import os
import shutil
import sys
from pathlib import Path

import pytest

from hermes_cli import athena_folder_files as aff
from hermes_cli import athena_folder_place as place
from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folder_place import FolderPathRefused


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    user_home = tmp_path / "home"
    user_home.mkdir()
    monkeypatch.setenv("HOME", str(user_home))
    monkeypatch.setenv("USERPROFILE", str(user_home))
    return user_home


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


def _snapshot(root) -> dict:
    """Every entry under ``root``: a file's content and times, a directory's entry only."""
    found = {}
    for path in sorted(Path(root).rglob("*")):
        st = path.lstat()
        found[str(path.relative_to(root))] = (
            "dir" if path.is_dir() else (hashlib.sha256(path.read_bytes()).hexdigest(), st.st_mtime_ns, st.st_ino))
    return found


@pytest.fixture
def mine(home):
    folder = home / "My data é"
    (folder / "sub").mkdir(parents=True)
    (folder / "a.csv").write_text("1,2")
    (folder / "sub" / "b.csv").write_text("3")
    (folder / ".hermes.md").write_text("my own context")
    (folder / "AGENTS.md").write_text("my agents")
    return folder


def test_a_new_folder_with_its_missing_parents(conn, home):
    path = home / "Études 2027" / "a b" / "Cohorts"
    project, folder = af.make_managed_folder(conn, "SHANK3", path=str(path))
    assert folder.path == project.primary_path == str(path)
    assert not folder.had_files and af.is_managed(conn, project.id)
    assert os.listdir(path) == ["files"]
    assert not (home / "Documents").exists()


def test_a_folder_the_user_named_is_athenas_to_delete_only_when_asked(conn, home):
    _, folder = af.make_managed_folder(conn, "Lab", path=str(home / "Lab"))
    assert af.disk_folder_to_remove(folder) == os.path.realpath(home / "Lab")


def test_an_empty_folder_is_used(conn, home):
    (home / "Empty").mkdir()
    (home / "Empty" / ".DS_Store").write_text("x")
    _, folder = af.make_managed_folder(conn, "Lab", path=str(home / "Empty"))
    assert not folder.had_files
    assert sorted(os.listdir(folder.path)) == [".DS_Store", "files"]


def test_a_folder_with_files_is_unchanged_when_made_used_and_deleted(conn, mine, tmp_path):
    before = _snapshot(mine)
    project, folder = af.make_managed_folder(conn, "Mine", path=str(mine))
    assert folder.had_files and not af.is_managed(conn, project.id)
    assert af.project_folder(conn, project.id) == folder and af.project_folders(conn) == [folder]
    assert _snapshot(mine) == before

    listed, more = aff.list_own_files(folder.path)
    assert [f.path for f in listed] == ["a.csv", "AGENTS.md", "sub/b.csv"] and not more

    source = tmp_path / "a.csv"
    source.write_text("new")
    added = aff.add_files(folder.path, [str(source)], had_files=True)
    assert [f.path for f in added.added] == ["a 2.csv"] and not added.failed
    assert (mine / "a 2.csv").read_text() == "new" and source.read_text() == "new"
    (mine / "a 2.csv").unlink()
    assert _snapshot(mine) == before

    with pytest.raises(af.FolderDeleteRefused):
        af.remove_disk_folder(folder)
    pdb.delete_project(conn, project.id)
    assert _snapshot(mine) == before


def test_a_file_already_in_the_project_is_not_copied_beside_itself(conn, mine):
    af.make_managed_folder(conn, "Mine", path=str(mine))
    before = _snapshot(mine)
    result = aff.add_files(str(mine), [str(mine / "sub" / "b.csv"), str(mine / "sub"), str(mine)], had_files=True)
    assert not result.added and len(result.failed) == 3
    assert _snapshot(mine) == before


def test_a_file_that_appears_during_the_copy_is_kept(mine, tmp_path, monkeypatch):
    source = tmp_path / "late.csv"
    source.write_text("new")
    copy = shutil.copyfile

    def copy_then_appear(src, dest, **kw):
        copy(src, dest, **kw)
        (mine / "late.csv").write_text("theirs")
    monkeypatch.setattr(aff.shutil, "copyfile", copy_then_appear)
    added = aff.add_files(str(mine), [str(source)], had_files=True)
    assert [f.path for f in added.added] == ["late 2.csv"]
    assert (mine / "late.csv").read_text() == "theirs"


@pytest.mark.skipif(sys.platform == "win32", reason="a rename never replaces a file there")
def test_a_disk_without_hard_links_never_replaces_a_file(mine, tmp_path, monkeypatch):
    source = tmp_path / "late.csv"
    source.write_text("new")

    def no_links(src, dest):
        Path(dest).write_text("theirs") if dest.endswith("late.csv") else None  # appears after the check for a free name
        raise OSError(1, "Operation not permitted")
    monkeypatch.setattr(aff.os, "link", no_links)
    added = aff.add_files(str(mine), [str(source)], had_files=True)
    assert [f.path for f in added.added] == ["late 2.csv"]
    assert (mine / "late.csv").read_text() == "theirs" and (mine / "late 2.csv").read_text() == "new"
    assert not [n for n in os.listdir(mine) if n.startswith(".athena-upload-")]


def test_a_large_folder_lists_the_files_nearest_the_top(mine, monkeypatch):
    monkeypatch.setattr(aff, "MAX_LISTED", 2)
    listed, more = aff.list_own_files(str(mine))
    assert [f.path for f in listed] == ["a.csv", "AGENTS.md"] and more
    monkeypatch.setattr(aff, "MAX_LISTED", 3)
    assert aff.list_own_files(str(mine))[1] is False


# ── refused, and failures ─────────────────────────────────────────────────────


def _nothing_made(conn, root, before):
    assert _snapshot(root) == before
    assert pdb.list_projects(conn, include_archived=True) == [] and af.project_folders(conn) == []


@pytest.mark.parametrize("path, state", [
    ("~", "too_high"), ("Lab", "not_full"), ("~/a.txt", "not_a_folder"), ("~/a.txt/in", "not_a_folder"),
    ("~/Documents", "too_high"),
])
def test_a_refused_path_makes_nothing(conn, home, path, state):
    (home / "a.txt").write_text("x")
    before = _snapshot(home)
    with pytest.raises(FolderPathRefused) as refused:
        af.make_managed_folder(conn, "Lab", path=path)
    assert refused.value.data()["reason"] == f"path_{state}"
    _nothing_made(conn, home, before)


def test_a_project_that_cannot_be_recorded_leaves_nothing(conn, home, monkeypatch):
    before = _snapshot(home)

    def fail(*_a, **_k):
        raise RuntimeError("the store is full")
    monkeypatch.setattr(af.pdb, "create_project", fail)
    with pytest.raises(RuntimeError):
        af.make_managed_folder(conn, "Lab", path=str(home / "a" / "b" / "Lab"))
    monkeypatch.undo()
    _nothing_made(conn, home, before)


def test_a_failed_mkdir_removes_the_parents_it_made(conn, home, monkeypatch):
    before = _snapshot(home)
    mkdir = os.mkdir

    def fail_at_the_last(path, *a, **k):
        if os.path.basename(path) == "Lab":
            raise OSError(28, "No space left on device")
        mkdir(path, *a, **k)
    monkeypatch.setattr(af.os, "mkdir", fail_at_the_last)
    with pytest.raises(FolderPathRefused, match="No space left on device"):
        af.make_managed_folder(conn, "Lab", path=str(home / "a" / "b" / "Lab"))
    _nothing_made(conn, home, before)


def test_a_folder_that_appears_between_the_check_and_the_create_is_looked_at_again(conn, home, monkeypatch):
    path, make = home / "Lab", af._make_dirs

    def appear(target):
        path.mkdir()
        (path / "theirs.txt").write_text("keep")
        monkeypatch.setattr(af, "_make_dirs", make)
        return make(target)
    monkeypatch.setattr(af, "_make_dirs", appear)
    _, folder = af.make_managed_folder(conn, "Lab", path=str(path))
    assert folder.had_files and os.listdir(path) == ["theirs.txt"]


def test_an_empty_folder_that_fills_after_the_check_counts_as_one_with_files(conn, home, monkeypatch):
    path, prepare = home / "Lab", af._prepare
    path.mkdir()

    def fill(check):
        (path / "theirs.txt").write_text("keep")
        return prepare(check)
    monkeypatch.setattr(af, "_prepare", fill)
    _, folder = af.make_managed_folder(conn, "Lab", path=str(path))
    assert folder.had_files and os.listdir(path) == ["theirs.txt"]


def test_two_creates_at_the_same_moment_leave_one_project(conn, home, monkeypatch, tmp_path):
    register = af._register

    def other_first(c, check, had_files, location, **kw):
        monkeypatch.setattr(af, "_register", register)
        with pdb.connect_closing(tmp_path / "projects.db") as second:  # another window, past the check already
            pdb.create_project(second, name="First", folders=[str(home / "Lab")], primary_path=str(home / "Lab"))
        return register(c, check, had_files, location, **kw)
    monkeypatch.setattr(af, "_register", other_first)
    with pytest.raises(FolderPathRefused, match="This folder belongs to First."):
        af.make_managed_folder(conn, "Second", path=str(home / "Lab" / "in"))
    assert [p.name for p in pdb.list_projects(conn, include_archived=True)] == ["First"]
    assert not (home / "Lab").exists()


def test_checking_makes_nothing(conn, home):
    before = _snapshot(home)
    _, found = af.check_new(conn, "Grant: 2027")
    assert found.state == place.NEW and found.path == str(home / "Documents" / "Athena" / "Grant- 2027")
    assert _snapshot(home) == before


def test_the_checked_name_is_the_one_made(conn, home):
    af.make_managed_folder(conn, "Lab")
    _, found = af.check_new(conn, "Lab")
    _, folder = af.make_managed_folder(conn, "Lab")
    assert found.path == folder.path == str(home / "Documents" / "Athena" / "Lab 2")
