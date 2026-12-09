"""Athena folders (F18 slice 13): removing the disk folder of a managed folder, and nothing else."""

from __future__ import annotations

import os
import sys
from dataclasses import replace

import pytest

from hermes_cli import athena_folders as af
from hermes_cli import projects_db as pdb
from hermes_cli.athena_folders_location import set_user_location


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing(tmp_path / "projects.db") as c:
        yield c


def test_the_disk_folder_goes_with_everything_in_it(conn, tmp_path):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))
    (tmp_path / "Athena" / "Lab" / "files" / "sub").mkdir()
    (tmp_path / "Athena" / "Lab" / "files" / "sub" / "a.txt").write_text("x")
    (tmp_path / "Athena" / "Other").mkdir()

    assert af.remove_disk_folder(folder) is True

    assert not os.path.exists(folder.path)
    assert os.listdir(tmp_path / "Athena") == ["Other"]
    assert af.remove_disk_folder(folder) is False  # already gone: nothing to do


def test_a_changed_location_does_not_move_the_delete(conn, tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "first"))
    later = tmp_path / "second"
    later.mkdir()
    (later / "Lab").mkdir()
    (later / "Lab" / "keep.txt").write_text("keep")
    set_user_location(str(later))

    af.remove_disk_folder(folder)

    assert not os.path.exists(folder.path)
    assert (later / "Lab" / "keep.txt").read_text() == "keep"


@pytest.mark.parametrize("bad", ["location", "parent", "home", "relative"])
def test_a_path_that_is_not_the_one_athena_made_is_refused(conn, tmp_path, bad):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))
    victim = {"location": str(tmp_path / "Athena"), "parent": str(tmp_path), "home": os.path.expanduser("~"),
              "relative": "Lab"}[bad]
    tampered = replace(folder, path=victim)

    with pytest.raises(af.FolderDeleteRefused):
        af.remove_disk_folder(tampered)
    assert os.path.isdir(folder.path)


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_a_disk_folder_replaced_by_a_link_is_refused(conn, tmp_path):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))
    precious = tmp_path / "precious"
    precious.mkdir()
    (precious / "thesis.docx").write_text("years of work")
    os.rename(folder.path, tmp_path / "moved")
    os.symlink(precious, folder.path)

    with pytest.raises(af.FolderDeleteRefused):
        af.remove_disk_folder(folder)
    assert (precious / "thesis.docx").read_text() == "years of work"


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_links_inside_are_removed_not_followed(conn, tmp_path):
    _, folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))
    precious = tmp_path / "precious"
    precious.mkdir()
    (precious / "thesis.docx").write_text("years of work")
    os.symlink(precious, os.path.join(folder.path, "files", "link"))

    af.remove_disk_folder(folder)

    assert not os.path.exists(folder.path)
    assert (precious / "thesis.docx").read_text() == "years of work"
