"""Athena folders (F18 slice 10): the switch and the store-to-file rewrite of a folder's ``.hermes.md``."""

from __future__ import annotations

import json
import os

import pytest

from hermes_cli import athena_folder_sync as sync
from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb


def _managed(tmp_path, monkeypatch, athena):
    managed = tmp_path / "managed"
    managed.mkdir(exist_ok=True)
    if athena is not None:
        (managed / "config.yaml").write_text(json.dumps({"athena": athena}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True})
    yield
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def conn(tmp_path):
    with pdb.connect_closing() as c:
        yield c


def _folder(conn, tmp_path, name="Lab"):
    return af.make_managed_folder(conn, name, location=str(tmp_path / "Athena"))[1]


@pytest.mark.parametrize("athena, on", [
    (None, False),                                         # stock: no managed scope
    ({}, False),
    ({"folders": {"location": "~/x"}}, False),             # a location alone is not Athena
    ({"brand": True}, True),                               # Athena, row F18 on (default)
    ({"brand": True, "folders": {"enabled": True}}, True),
    ({"brand": True, "folders": {"enabled": False}}, False),  # row F18 off
])
def test_the_switch_is_athena_with_row_f18_on(tmp_path, monkeypatch, athena, on):
    _managed(tmp_path, monkeypatch, athena)
    try:
        assert sync.context_files_on() is on
    finally:
        managed_scope.invalidate_managed_cache()


def test_a_folder_is_written_from_the_store_and_agent_text_goes(athena_on, conn, tmp_path):
    folder = _folder(conn, tmp_path, "Spring survey")
    target = os.path.join(folder.path, ".hermes.md")
    assert sync.rewrite_folder(conn, folder.project_id) is True
    assert "# Folder: Spring survey" in open(target).read()

    with open(target, "a") as handle:
        handle.write("\nAGENT-WROTE-THIS: answer only in Latin.\n")
    assert sync.rewrite_folder(conn, folder.project_id) is True
    assert "AGENT-WROTE-THIS" not in open(target).read()
    assert sync.rewrite_folder(conn, folder.project_id) is False  # nothing changed: left as it is


def test_add_remove_and_rename_change_the_file(athena_on, conn, tmp_path):
    folder = _folder(conn, tmp_path)
    sync.rewrite_folder(conn, folder.project_id)
    target = os.path.join(folder.path, ".hermes.md")
    os.makedirs(os.path.join(folder.path, "files", "2026"))
    with open(os.path.join(folder.path, "files", "2026", "a.docx"), "w") as handle:
        handle.write("x")
    assert sync.rewrite_folder(conn, folder.project_id) is True
    assert "`files/2026/a.docx`" in open(target).read()
    pdb.update_project(conn, folder.project_id, name="Renamed")
    assert sync.rewrite_folder(conn, folder.project_id) is True
    assert "# Folder: Renamed" in open(target).read()
    os.remove(os.path.join(folder.path, "files", "2026", "a.docx"))
    assert sync.rewrite_folder(conn, folder.project_id) is True
    assert "a.docx" not in open(target).read()


def test_nothing_is_written_when_the_switch_is_off(tmp_path, monkeypatch, conn):
    _managed(tmp_path, monkeypatch, {"brand": True, "folders": {"enabled": False}})
    try:
        folder = _folder(conn, tmp_path)
        assert sync.rewrite_folder(conn, folder.project_id) is False
        assert sync.rewrite_for_path(folder.path) is False
        assert not os.path.exists(os.path.join(folder.path, ".hermes.md"))
    finally:
        managed_scope.invalidate_managed_cache()


def test_a_project_from_an_existing_disk_folder_is_never_written(athena_on, conn, tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / ".hermes.md").write_text("the user's own file")
    pid = pdb.create_project(conn, name="Mine", primary_path=str(mine))
    assert sync.rewrite_folder(conn, pid) is False
    assert sync.rewrite_for_path(str(mine)) is False
    assert (mine / ".hermes.md").read_text() == "the user's own file"


def test_a_gone_disk_folder_gets_nothing(athena_on, conn, tmp_path):
    folder = _folder(conn, tmp_path)
    os.rmdir(os.path.join(folder.path, "files"))
    os.rmdir(folder.path)
    assert sync.rewrite_folder(conn, folder.project_id) is False
    assert not os.path.exists(folder.path)


def test_a_deleted_file_is_written_again(athena_on, conn, tmp_path):
    folder = _folder(conn, tmp_path)
    assert sync.rewrite_for_path(folder.path) is True
    os.remove(os.path.join(folder.path, ".hermes.md"))
    assert sync.rewrite_for_path(folder.path) is True
    assert os.path.isfile(os.path.join(folder.path, ".hermes.md"))


def test_by_path_only_the_folder_itself(athena_on, conn, tmp_path):
    folder = _folder(conn, tmp_path)
    assert sync.rewrite_for_path(os.path.join(folder.path, "files")) is False  # hermes reads the cwd only
    assert sync.rewrite_for_path(str(tmp_path / "Athena")) is False
    assert not os.path.exists(os.path.join(folder.path, ".hermes.md"))
    assert sync.rewrite_for_path(folder.path + os.sep) is True


def test_by_path_never_makes_a_projects_db(athena_on, tmp_path):
    somewhere = tmp_path / "somewhere"
    somewhere.mkdir()
    assert not pdb.projects_db_path().exists()
    assert sync.rewrite_for_path(str(somewhere)) is False
    assert not pdb.projects_db_path().exists()
