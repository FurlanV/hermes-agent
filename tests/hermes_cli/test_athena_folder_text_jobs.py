"""Athena folders (F18 slice 15): documents are converted on one background thread, never on the caller's."""

from __future__ import annotations

import json
import threading

import pytest

import hermes_scope
from hermes_cli import athena_folder_text_jobs as jobs
from hermes_cli import athena_folder_texts as texts
from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_constants import get_hermes_home


def _managed(tmp_path, monkeypatch, athena):
    managed = tmp_path / "managed"
    managed.mkdir(exist_ok=True)
    (managed / "config.yaml").write_text(json.dumps({"athena": athena}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    _managed(tmp_path, monkeypatch, {"brand": True})
    yield
    assert jobs.wait_idle(timeout=60)
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def folder(tmp_path):
    with pdb.connect_closing() as conn:
        return af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))[1]


@pytest.fixture
def seen(monkeypatch):
    """Record each conversion (thread, home) instead of converting; each waits for ``release``."""
    release = threading.Event()
    calls: list[tuple[str, str, str]] = []

    def record(conn, project_id, folder_path, path):
        assert release.wait(timeout=60)
        calls.append((path, threading.current_thread().name, str(get_hermes_home())))

    monkeypatch.setattr(texts, "convert_file", record)
    yield release, calls
    release.set()


def test_queue_returns_at_once_and_one_thread_converts_in_turn(athena_on, folder, seen):
    release, calls = seen
    added = jobs.queue(pdb.projects_db_path(), folder.project_id, folder.path, ["a.pdf", "b.pdf"])
    assert added == ["a.pdf", "b.pdf"]
    assert jobs.converting(folder.path) == {"a.pdf", "b.pdf"}
    assert jobs.queue(pdb.projects_db_path(), folder.project_id, folder.path, ["a.pdf"]) == []  # not twice
    assert calls == []
    release.set()
    assert jobs.wait_idle(timeout=60)
    assert [c[0] for c in calls] == ["a.pdf", "b.pdf"]
    assert {c[1] for c in calls} == {"athena-folder-text"}
    assert jobs.converting(folder.path) == set()


def test_a_job_runs_in_the_profile_it_was_queued_from(athena_on, folder, seen, tmp_path):
    release, calls = seen
    other = tmp_path / "other-profile"
    other.mkdir()
    token = hermes_scope.push_state(home=str(other))
    try:
        db_path = pdb.projects_db_path()
        assert str(other) in str(db_path)
        jobs.queue(db_path, folder.project_id, folder.path, ["a.pdf"])
    finally:
        hermes_scope.pop_state(token)
    release.set()
    assert jobs.wait_idle(timeout=60)
    assert calls == []  # that profile's store has no such folder: nothing is converted in it


def test_nothing_is_converted_once_folders_are_switched_off(tmp_path, monkeypatch, folder, seen):
    release, calls = seen
    _managed(tmp_path, monkeypatch, {"brand": True, "folders": {"enabled": False}})
    try:
        jobs.queue(pdb.projects_db_path(), folder.project_id, folder.path, ["a.pdf"])
        release.set()
        assert jobs.wait_idle(timeout=60)
        assert calls == []
    finally:
        managed_scope.invalidate_managed_cache()


def test_a_folder_no_longer_managed_is_left_alone(athena_on, folder, seen):
    release, calls = seen
    with pdb.connect_closing() as conn:
        pdb.delete_project(conn, folder.project_id)
    jobs.queue(pdb.projects_db_path(), folder.project_id, folder.path, ["a.pdf"])
    release.set()
    assert jobs.wait_idle(timeout=60)
    assert calls == []
