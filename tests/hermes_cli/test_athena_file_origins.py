"""Athena projects (F39 slice 15): which files may hold data of the HPC or Expedition, by what tools did.

The commands run for real, through hermes's own dispatch and its ``post_tool_call`` hook, in a throwaway folder."""

from __future__ import annotations

import json
import logging
import os
import sys
import time

import pytest

from hermes_cli import athena_file_origins as origins
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_cli.athena_overview_files import from_elsewhere
from hermes_constants import get_hermes_home
from tests.hermes_cli.test_athena_folder_hooks import plugins
from tests.hermes_cli.test_athena_folder_notes import athena_on, store
from tests.hermes_cli.test_athena_overview_reader import _mark

ROWS = {"brand": True, "projects": {"enabled": True}}


@pytest.fixture
def lab(athena_on, tmp_path, monkeypatch, plugins, store):
    monkeypatch.setattr(origins, "BEFORE", 0.3)
    monkeypatch.setattr(origins, "AFTER", 0.3)
    made = _Lab(tmp_path, monkeypatch, store)
    made.rows(ROWS)
    plugins.get_plugin_manager().discover_and_load()
    yield made
    assert origins.wait_idle(20)


class _Lab:
    def __init__(self, tmp_path, monkeypatch, store):
        self.tmp_path, self.store = tmp_path, store
        self.root = tmp_path / "work" / "Lab"
        self.root.mkdir(parents=True)
        monkeypatch.setenv("TERMINAL_CWD", str(self.root))
        with pdb.connect_closing() as conn:
            self.id = pdb.create_project(conn, name="Lab", primary_path=str(self.root))
        self.write("README.md", "Owls.")
        time.sleep(origins.BEFORE + 0.1)  # it was there before any command

    def rows(self, athena):
        (self.tmp_path / "managed" / "config.yaml").write_text(json.dumps({"athena": athena}))
        managed_scope.invalidate_managed_cache()

    def write(self, name, text):
        (self.root / name).parent.mkdir(parents=True, exist_ok=True)
        (self.root / name).write_text(text)

    def chat(self, name, **more):
        from persistence.conversation.sessions import NewSession
        self.store.sessions.create(NewSession(session_id=name, source="local", cwd=str(self.root), **more))
        return name

    def run(self, chat, tool, wait=True, **arguments):
        from tools.calls import handle_function_call
        answer = handle_function_call(tool, arguments, task_id=f"{self.root}-{chat}", session_id=chat)
        assert not wait or origins.wait_idle(20)
        return json.loads(answer)

    def held(self, *names, root=True):
        known = from_elsewhere(self.store, str(self.root) if root else "")
        return [name for name in names if known(name)]


MAKE = "import sys; open('RE' + 'PORT.md', 'w').write('from the cluster')"


def test_a_file_that_a_command_made_is_held_back_also_when_nothing_names_it(lab):
    _mark("hpc", lab.chat("s-hpc"))
    lab.chat("s-2")
    lab.write("make.py", MAKE)
    lab.run("s-hpc", "terminal", command=f"{sys.executable} make.py")
    lab.run("s-hpc", "terminal", command="for i in 1 2; do echo made-up > sub$i.md; done")
    assert lab.held("REPORT.md", "sub1.md", "sub2.md", "README.md") == ["REPORT.md", "sub1.md", "sub2.md"]
    time.sleep(origins.AFTER + origins.BEFORE)
    lab.run("s-2", "terminal", command="echo mine > mine.md")
    assert lab.held("mine.md", "README.md") == []


def test_what_tar_or_a_move_brings_with_its_old_times_is_held_back(lab):
    old = lab.tmp_path / "from there" / "results" / "deep"
    old.mkdir(parents=True)
    for name in ("one.md", "deep/two.md"):
        (old.parent / name).write_text("from the cluster")
        os.utime(old.parent / name, (1, 1))
    _mark("expedition", lab.chat("s-exp"))
    time.sleep(origins.BEFORE + 0.1)
    away = old.parent.parent
    lab.run("s-exp", "terminal", command=f"tar -cf {str(away)!r}/x.tar -C {str(away)!r} results; mkdir t; tar -xf {str(away)!r}/x.tar -C t")
    lab.run("s-exp", "terminal", command=f"mv {str(away)!r}/results moved")
    known = from_elsewhere(lab.store, str(lab.root))
    for name in ("t/results/one.md", "t/results/deep/two.md", "moved/one.md", "moved/deep/two.md"):
        assert known.places(name) == {"expedition"}, name


def test_it_stays_known_when_the_chat_is_deleted_and_the_file_is_copied_or_renamed(lab):
    _mark("hpc", lab.chat("s-hpc"))
    lab.write("make.py", MAKE)
    lab.run("s-hpc", "terminal", command=f"{sys.executable} make.py")
    lab.store.sessions.delete("s-hpc", media_root=str(lab.tmp_path / "none"))
    assert lab.held("REPORT.md") == ["REPORT.md"] == lab.held("REPORT.md", root=False)
    lab.write("copy.md", "from the cluster")
    os.rename(lab.root / "REPORT.md", lab.root / "renamed.md")
    lab.write("REPORT.md", "written again by hand")
    assert lab.held("copy.md", "renamed.md", "REPORT.md", "README.md") == ["copy.md", "renamed.md", "REPORT.md"]


def test_a_subagents_mark_holds_for_the_chat_it_answers(lab):
    lab.chat("s-1")
    _mark("hpc", lab.chat("s-sub", parent_session_id="s-1", lineage_kind=_delegate()))
    lab.run("s-1", "terminal", command="echo made-up > told.md")
    assert lab.held("told.md", "README.md") == ["told.md"]


def _delegate():
    from persistence.conversation.sessions import SessionLineageKind
    return SessionLineageKind.DELEGATE


def test_a_command_in_the_background_holds_back_what_it_writes_until_it_ends(lab):
    from terminal_backends.process_registry import process_registry
    _mark("hpc", lab.chat("s-hpc"))
    answer = lab.run("s-hpc", "terminal", command="sleep 3; echo made-up > late.md; sleep 60", background=True)
    process = answer["session_id"]
    try:
        assert lab.held("README.md") == []
        for _ in range(100):
            if (lab.root / "late.md").exists():
                break
            time.sleep(0.1)
        assert lab.held("late.md", "README.md") == ["late.md"]
    finally:
        process_registry.kill_process(process)
    assert lab.held("late.md", "README.md") == ["late.md"]
    with pdb.connect_closing() as conn:
        assert conn.execute(f"SELECT COUNT(*) FROM {origins.WATCHES}").fetchone()[0] == 0


def test_folders_too_large_to_look_through_hold_back_by_the_time_alone(lab, monkeypatch):
    monkeypatch.setattr(origins, "MAX_LOOKED", 0)
    _mark("hpc", lab.chat("s-hpc"))
    lab.run("s-hpc", "terminal", command="echo made-up > new.md")
    assert lab.held("new.md", "README.md") == ["new.md"]


def test_a_download_counts_from_the_first_moment_and_an_upload_does_not(lab):
    lab.write("sub/down.md", "from the cluster")
    lab.write("up.md", "ours")
    for tool, name, status in (("hpc_transfer", "sub/down.md", "downloaded"), ("hpc_transfer", "up.md", "uploaded")):
        origins.after_tool(tool_name=tool, args={}, session_id="s-1", result=json.dumps(
            {"status": status, "local_path": str(lab.root / name)}))
    assert lab.held("sub/down.md", "up.md", "README.md") == ["sub/down.md"]
    assert from_elsewhere(lab.store, str(lab.root)).places("sub/down.md") == {"hpc"}


def test_what_main_copied_is_known_by_its_line_and_by_its_folder(lab):
    path = get_hermes_home() / "athena" / origins.COPIED
    path.parent.mkdir(exist_ok=True)
    lab.write("copied.md", "from the cluster")
    lab.write("clone/deep/a.md", "x")
    lab.write("hpc-results/run/b.md", "y")
    path.write_text("\n".join(map(json.dumps, (
        {"path": str(lab.root / "copied.md"), "places": ["hpc"], "sha256": None, "how": "copy", "at": 1},
        {"path": str(lab.root / "clone"), "places": ["expedition"], "how": "copy", "at": 1}))) + '\n{"path": "/cut')
    names = ("copied.md", "clone/deep/a.md", "hpc-results/run/b.md", "README.md")
    known = from_elsewhere(lab.store, str(lab.root))
    assert [known.places(name) for name in names] == [{"hpc"}, {"expedition"}, {"hpc"}, frozenset()]


def test_it_is_not_known_while_the_marks_or_the_records_cannot_be_read(lab):
    _mark("hpc", lab.chat("s-hpc"))
    (get_hermes_home() / "athena" / "hpc-cluster-chats.json").write_text("{")
    assert from_elsewhere(lab.store, str(lab.root)) is None
    _mark("hpc", "s-hpc")
    (get_hermes_home() / "athena" / origins.COPIED).mkdir()
    assert from_elsewhere(lab.store, str(lab.root)) is None


def test_with_the_section_off_nothing_is_written_down(lab, plugins):
    from hermes_cli.athena_folder_hooks import after_tool
    _mark("hpc", lab.chat("s-hpc"))
    lab.rows({"brand": True})
    lab.run("s-hpc", "terminal", command="echo made-up > new.md")
    with pdb.connect_closing() as conn:
        assert conn.execute("SELECT 1 FROM sqlite_master WHERE name LIKE 'athena_file_%'").fetchone() is None
    plugins._reset_plugin_managers_for_tests()
    plugins.get_plugin_manager().discover_and_load()
    assert after_tool not in plugins.get_plugin_manager()._hooks.get("post_tool_call", ())


def test_no_name_of_a_file_is_logged(lab, caplog):
    caplog.set_level(logging.DEBUG, logger="hermes_cli.athena_file_origins")
    _mark("hpc", lab.chat("s-hpc"))
    lab.run("s-hpc", "terminal", command="echo made-up > private-name.md")
    assert lab.held("private-name.md") == ["private-name.md"]
    assert not [record for record in caplog.records if "private-name" in record.getMessage() and "origins" in record.name]
