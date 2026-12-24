"""Athena folders (F18 slice 08): a managed folder's files under ``files/``."""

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


# ── adding and listing ────────────────────────────────────────────────────────


def test_added_files_are_copied_into_files_and_listed_with_size_and_date(folder, outside):
    docx = _src(outside, "notes.docx", "word bytes")
    csv = _src(outside, "table.csv", "a,b\n1,2\n")

    result = aff.add_files(str(folder), [str(docx), str(csv)])

    assert result.failed == []
    assert sorted(f.path for f in result.added) == ["notes.docx", "table.csv"]
    assert (folder / "files" / "notes.docx").read_text() == "word bytes"
    listed = {f.path: f for f in aff.list_files(str(folder))}
    assert listed["table.csv"].size == len("a,b\n1,2\n")
    assert listed["table.csv"].modified > 0
    assert listed["notes.docx"].to_dict()["name"] == "notes.docx"
    assert docx.read_text() == "word bytes"  # the original is untouched


def test_a_name_already_there_is_not_replaced(folder, outside):
    first = _src(outside / "a", "report.docx", "first")
    second = _src(outside / "b", "report.docx", "second")
    third = _src(outside / "c", "report.docx", "third")

    aff.add_files(str(folder), [str(first)])
    added = aff.add_files(str(folder), [str(second), str(third)]).added

    assert [f.path for f in added] == ["report 2.docx", "report 3.docx"]
    assert (folder / "files" / "report.docx").read_text() == "first"
    assert (folder / "files" / "report 2.docx").read_text() == "second"


def test_a_file_the_user_put_there_is_not_replaced(folder, outside):
    _src(folder / "files", "data.csv", "mine")
    aff.add_files(str(folder), [str(_src(outside, "data.csv", "uploaded"))])
    assert (folder / "files" / "data.csv").read_text() == "mine"
    assert (folder / "files" / "data 2.csv").read_text() == "uploaded"


def test_sub_folders_are_listed_with_their_path(folder):
    _src(folder / "files" / "2026" / "spring", "a.pdf")
    _src(folder / "files", "b.txt")
    assert _paths(folder) == ["2026/spring/a.pdf", "b.txt"]


def test_hidden_files_and_hidden_folders_are_not_listed(folder):
    _src(folder / "files", ".DS_Store")
    _src(folder / "files" / ".git", "config")
    _src(folder / "files", "seen.txt")
    assert _paths(folder) == ["seen.txt"]


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_a_link_that_leads_outside_is_not_followed(folder, outside):
    secret = _src(outside, "secret.txt", "not yours")
    _src(outside / "dir", "deep.txt")
    os.symlink(secret, folder / "files" / "link.txt")
    os.symlink(outside / "dir", folder / "files" / "linkdir")
    inside = _src(folder / "files", "real.txt")
    os.symlink(inside, folder / "files" / "alias.txt")

    assert _paths(folder) == ["alias.txt", "real.txt"]
    with pytest.raises(aff.FolderFileError):
        aff.remove_file(str(folder), "link.txt")
    with pytest.raises(aff.FolderFileError):
        aff.remove_file(str(folder), "linkdir/deep.txt")
    assert secret.read_text() == "not yours"
    assert (outside / "dir" / "deep.txt").exists()


@pytest.mark.parametrize("name", ["../escape.txt", "..", "a/../../b.txt", "/etc/passwd"])
def test_a_copy_never_lands_outside_files_whatever_the_name(folder, tmp_path, name):
    weird = tmp_path / "src"
    weird.mkdir()
    source = _src(weird, "plain.txt", "x")
    before = sorted(str(p) for p in tmp_path.rglob("*"))

    result = aff.add_files(str(folder), [os.path.join(str(weird), name), str(source)])

    after = sorted(str(p) for p in tmp_path.rglob("*"))
    new = [p for p in after if p not in before]
    assert all(p.startswith(str(folder / "files")) for p in new), new
    assert "plain.txt" in [f.path for f in result.added]


def test_a_relative_source_is_refused(folder):
    result = aff.add_files(str(folder), ["notes.docx"])
    assert result.added == [] and result.failed[0].name == "notes.docx"


def test_a_missing_source_is_reported_by_name_and_leaves_nothing(folder, outside):
    good = _src(outside, "ok.csv")
    result = aff.add_files(str(folder), [str(outside / "gone.docx"), str(good)])

    assert [f.name for f in result.failed] == ["gone.docx"]
    assert result.failed[0].reason == "not found"
    assert [f.path for f in result.added] == ["ok.csv"]
    assert os.listdir(folder / "files") == ["ok.csv"]


def test_a_full_disk_is_reported_by_name_and_leaves_no_partial_copy(folder, outside, monkeypatch):
    big = _src(outside, "big.pdf", "x" * 1000)
    real_copy = shutil.copyfile

    def disk_full(src, dst, *args, **kwargs):
        with open(dst, "w") as half:
            half.write("x" * 10)
        raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))

    monkeypatch.setattr(shutil, "copyfile", disk_full)
    result = aff.add_files(str(folder), [str(big)])
    monkeypatch.setattr(shutil, "copyfile", real_copy)

    assert result.added == []
    assert result.failed[0].name == "big.pdf"
    assert result.failed[0].reason == os.strerror(errno.ENOSPC)
    assert os.listdir(folder / "files") == []


def test_a_hidden_source_is_refused(folder, outside):
    result = aff.add_files(str(folder), [str(_src(outside, ".env", "KEY=1"))])
    assert result.added == [] and result.failed[0].name == ".env"
    assert os.listdir(folder / "files") == []


# ── removing ──────────────────────────────────────────────────────────────────


def test_remove_deletes_that_file_only(folder, outside):
    original = _src(outside, "notes.docx", "keep me")
    aff.add_files(str(folder), [str(original)])
    _src(folder / "files" / "sub", "x.txt")
    _src(folder / "files" / "sub", "y.txt")

    aff.remove_file(str(folder), "sub/x.txt")
    aff.remove_file(str(folder), "notes.docx")

    assert _paths(folder) == ["sub/y.txt"]
    assert original.read_text() == "keep me"


@pytest.mark.parametrize("path", ["", "../Lab/files/x.txt", "/etc/hosts", "sub", ".hidden", "sub/../x.txt",
                                  "missing.txt"])
def test_remove_refuses_what_is_not_a_listed_file(folder, path):
    _src(folder / "files" / "sub", "x.txt")
    _src(folder / "files", ".hidden")
    with pytest.raises(aff.FolderFileError):
        aff.remove_file(str(folder), path)
    assert (folder / "files" / "sub" / "x.txt").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks need privileges on Windows")
def test_a_files_directory_that_is_a_link_is_refused(folder, outside):
    shutil.rmtree(folder / "files")
    os.symlink(outside, folder / "files")
    with pytest.raises(aff.FolderFileError):
        aff.add_files(str(folder), [str(_src(outside / "src", "a.txt"))])
    assert sorted(os.listdir(outside)) == ["src"]
