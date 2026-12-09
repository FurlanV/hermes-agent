"""Athena folders (F18 slice 30): a managed folder whose disk folder is gone is never made again."""

from __future__ import annotations

import os
import shutil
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


# ── a disk folder that is gone (slice 30) ─────────────────────────────────────


def test_a_gone_disk_folder_is_reported_and_never_made_again(folder, outside):
    shutil.rmtree(folder)

    for call in (lambda: aff.list_files(str(folder)),
                 lambda: aff.add_files(str(folder), [str(_src(outside, "a.txt"))]),
                 lambda: aff.remove_file(str(folder), "a.txt")):
        with pytest.raises(aff.FolderMissing) as err:
            call()
        assert err.value.data() == {"reason": "folder_missing", "path": str(folder)}
    assert not folder.exists()
    assert not aff.disk_folder_present(str(folder))


def test_the_folder_works_again_when_its_disk_folder_is_back(folder, outside, tmp_path):
    _src(folder / "files", "a.txt")
    moved = tmp_path / "moved"
    folder.rename(moved)
    with pytest.raises(aff.FolderMissing):
        aff.list_files(str(folder))
    moved.rename(folder)
    assert _paths(folder) == ["a.txt"]


def test_a_missing_files_directory_is_made_again(folder, outside):
    shutil.rmtree(folder / "files")
    assert _paths(folder) == []
    assert (folder / "files").is_dir()
    aff.add_files(str(folder), [str(_src(outside, "a.txt"))])
    assert _paths(folder) == ["a.txt"]
