"""Athena folders (F18 slice 09): a dropped directory arrives in ``files/`` with its sub-folders."""

from __future__ import annotations

import errno
import os
import shutil
import sys
from pathlib import Path

import pytest

from hermes_cli import athena_folder_files as aff


@pytest.fixture
def folder(tmp_path) -> Path:
    disk = tmp_path / "Athena" / "Lab"
    (disk / "files").mkdir(parents=True)
    return disk


@pytest.fixture
def outside(tmp_path) -> Path:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    return elsewhere


def _src(directory: Path, name: str, content: str = "data") -> Path:
    path = directory / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    return path


def _paths(folder: Path) -> list[str]:
    return [f.path for f in aff.list_files(str(folder))]


def _on_disk(folder: Path) -> list[str]:
    root = folder / "files"
    return sorted(str(p.relative_to(root)).replace(os.sep, "/") for p in root.rglob("*") if p.is_file())


# ── directories (slice 09) ────────────────────────────────────────────────────


def test_a_directory_arrives_with_its_sub_folders_and_every_file(folder, outside):
    tree = outside / "Survey"
    _src(tree, "readme.txt")
    _src(tree / "raw" / "2026", "wave1.csv")
    _src(tree / "raw", "wave0.csv")
    _src(tree, ".hidden")

    result = aff.add_files(str(folder), [str(tree)])

    assert result.failed == []
    assert [f.path for f in result.added] == ["Survey/raw/2026/wave1.csv", "Survey/raw/wave0.csv",
                                              "Survey/readme.txt"]
    assert _paths(folder) == ["Survey/raw/2026/wave1.csv", "Survey/raw/wave0.csv", "Survey/readme.txt"]


def test_a_directory_whose_name_is_there_is_not_merged_or_replaced(folder, outside):
    _src(folder / "files" / "Survey", "mine.txt", "mine")
    tree = outside / "Survey"
    _src(tree, "theirs.txt")

    aff.add_files(str(folder), [str(tree)])

    assert sorted(os.listdir(folder / "files" / "Survey")) == ["mine.txt"]
    assert _paths(folder) == ["Survey 2/theirs.txt", "Survey/mine.txt"]


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_links_inside_a_dropped_directory_are_not_copied(folder, outside, tmp_path):
    secret = _src(tmp_path / "private", "id_rsa", "key")
    tree = outside / "Drop"
    _src(tree, "a.txt")
    os.symlink(secret, tree / "key")
    os.symlink(secret.parent, tree / "keys")

    aff.add_files(str(folder), [str(tree)])

    assert _on_disk(folder) == ["Drop/a.txt"]


def test_a_failed_directory_copy_leaves_nothing(folder, outside, monkeypatch):
    tree = outside / "Survey"
    _src(tree, "a.txt")
    _src(tree, "b.txt")
    calls = []

    def fail_second(src, dst, *args, **kwargs):
        calls.append(src)
        if len(calls) == 2:
            raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))
        Path(dst).write_text("x")

    monkeypatch.setattr(shutil, "copyfile", fail_second)
    result = aff.add_files(str(folder), [str(tree)])

    assert result.failed[0].name == "Survey"
    assert os.listdir(folder / "files") == []


def test_the_folder_itself_cannot_be_added_into_itself(folder):
    result = aff.add_files(str(folder), [str(folder)])
    assert result.failed and result.added == []
    assert os.listdir(folder / "files") == []
