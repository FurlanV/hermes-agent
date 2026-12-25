"""Athena folders (F18 slice 31): before a new chat starts in a folder, Athena looks at its ``files/``. A file put there
by hand is queued for conversion; the chat does not wait, and the context file lists the file with no markdown path
until its copy is made. The next new chat gets the copy's path."""

from __future__ import annotations

import json
import os
import threading

import pytest

from hermes_cli import athena_folder_hooks as hooks
from hermes_cli import athena_folder_text_jobs as jobs
from hermes_cli import athena_folder_texts as texts
from hermes_cli import athena_folders as af
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from tests.hermes_cli.athena_folder_pdfs import text_pdf


@pytest.fixture
def athena_on(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text(json.dumps({"athena": {"brand": True}}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    yield
    assert jobs.wait_idle(timeout=60)
    managed_scope.invalidate_managed_cache()


@pytest.fixture
def held(monkeypatch):
    release = threading.Event()
    real = texts.convert

    def slow(data, name):
        assert release.wait(timeout=60)
        return real(data, name)

    monkeypatch.setattr(texts, "convert", slow)
    yield release
    release.set()


def _session_row(session_id, cwd):
    from persistence.conversation.sessions import NewSession
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope()) as store:
        store.sessions.create(NewSession(session_id=session_id, source="desktop", cwd=str(cwd)))


def _context(folder) -> str:
    with open(os.path.join(folder.path, ".hermes.md"), encoding="utf-8") as handle:
        return handle.read()


def test_a_new_chat_does_not_wait_for_a_conversion_and_the_next_one_gets_the_copy(athena_on, tmp_path, held):
    with pdb.connect_closing() as conn:
        folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))[1]
    os.makedirs(os.path.join(folder.path, "files", "2026"))
    with open(os.path.join(folder.path, "files", "2026", "hand.pdf"), "wb") as handle:
        handle.write(text_pdf("HAND-PHRASE"))
    _session_row("s-first", folder.path)
    hooks.on_session_open(session_id="s-first", platform="desktop", reason="create")  # returns with the convert held
    assert jobs.converting(folder.path) == {"2026/hand.pdf"}
    assert "`files/2026/hand.pdf` (" in _context(folder) and "its text" not in _context(folder)
    held.set()
    assert jobs.wait_idle(timeout=60)
    _session_row("s-second", folder.path)
    hooks.on_session_open(session_id="s-second", platform="desktop", reason="create")
    assert "`files/2026/hand.pdf` (" in _context(folder)
    assert "its text: `.athena/text/2026/hand.pdf.md`" in _context(folder)


def test_a_chat_elsewhere_scans_nothing(athena_on, tmp_path):
    with pdb.connect_closing() as conn:
        folder = af.make_managed_folder(conn, "Lab", location=str(tmp_path / "Athena"))[1]
    with open(os.path.join(folder.path, "files", "hand.pdf"), "wb") as handle:
        handle.write(text_pdf("A"))
    outside = tmp_path / "outside"
    outside.mkdir()
    _session_row("s-out", outside)
    hooks.on_session_open(session_id="s-out", platform="desktop", reason="create")
    assert jobs.converting(folder.path) == set()
    assert not os.path.exists(os.path.join(folder.path, ".athena"))
    assert os.listdir(outside) == []
