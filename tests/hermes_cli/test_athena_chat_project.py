"""Athena projects (F39 slice 04): which project a chat is in. The left panel's own builder is asked beside the rule, so
the two cannot come apart."""

from __future__ import annotations

import json
import os
import subprocess

import pytest

from hermes_cli import athena_overview_reader as reader
from hermes_cli import managed_scope
from hermes_cli import projects_db as pdb
from hermes_cli.athena_chat_project import chats_that_change, project_of, section_on
from hermes_cli.athena_folder_sync import folder_at
from tests.hermes_cli.test_athena_folder_notes import store
from tui_gateway import git_probe

ON = {"brand": True, "projects": {"enabled": True}}


@pytest.fixture
def switch(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))

    def put(athena):
        (managed / "config.yaml").write_text(json.dumps({"athena": athena}))
        managed_scope.invalidate_managed_cache()
    put(ON)
    git_probe.invalidate()
    yield put
    managed_scope.invalidate_managed_cache()
    git_probe.invalidate()


@pytest.fixture
def conn():
    with pdb.connect_closing() as opened:
        yield opened


@pytest.fixture
def disk(tmp_path):
    """``disk("a/b")``: a folder, made."""
    def make(path):
        (tmp_path / "disk" / path).mkdir(parents=True, exist_ok=True)
        return str(tmp_path / "disk" / path)
    return make


def _git(folder, *args):
    subprocess.run(["git", "-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.org", *args],
                   check=True, capture_output=True)


def _repo(folder):
    _git(folder, "init", "-b", "main")
    _git(folder, "commit", "--allow-empty", "-m", "first")
    return folder


def _chat(store, name, cwd, source="local", root=None):
    from persistence.conversation.messages import NewMessage
    from persistence.conversation.sessions import NewSession
    store.sessions.create(NewSession(session_id=name, source=source, cwd=cwd, git_repo_root=root))
    store.messages.append(name, NewMessage(role="user", content="hello"))
    return name


def _in_the_panel(store, name):
    """The project the left panel lists the chat in."""
    from tui_gateway import server
    tree, _active = server._build_project_tree(None, preview_limit=0, hydrate=False, session_limit=100,
                                               include_discovered=False, persistence=store)
    return next((p["id"] for p in tree["projects"] if name in p["sessionIds"] and p["id"].startswith("p_")), None)


@pytest.mark.parametrize("athena, on", [
    (None, False), ({}, False), ({"brand": True}, False), (ON, True),
    ({"brand": True, "projects": {"enabled": "true"}}, False),
    ({"projects": {"enabled": True}}, False),
    ({**ON, "folders": {"enabled": False}}, False)])
def test_the_switch(switch, athena, on):
    switch(athena)
    assert section_on() is on


def test_a_chat_is_in_the_project_the_panel_lists_it_in(switch, conn, disk, store, tmp_path):
    main, code, inner = disk("main"), _repo(disk("code")), disk("main/inner/deep")
    lab = pdb.create_project(conn, name="Lab", folders=[main, code], primary_path=main)
    nested = pdb.create_project(conn, name="Nested", primary_path=disk("main/inner"))
    _git(code, "worktree", "add", str(tmp_path / "disk" / "code-fix"))
    link = tmp_path / "disk" / "link"
    link.symlink_to(main)
    for number, (cwd, project) in enumerate({
            main: lab, disk("main/sub"): lab, code: lab, disk("code/src"): lab, str(tmp_path / "disk" / "code-fix"): lab,
            inner: nested, disk("mainly"): None, disk("other"): None}.items()):
        assert project_of(conn, cwd) == project, cwd
        assert _in_the_panel(store, _chat(store, f"s-{number}", cwd)) == project, cwd
    assert project_of(conn, str(link)) == lab  # as before: a link to the folder is the folder
    assert folder_at(conn, disk("code/src")).path == main  # what is told there is about the project's main folder


def test_windows_paths_are_compared_as_windows_does(switch, conn):
    from hermes_cli.athena_chat_project import ChatProjects
    project = pdb.Project("p_1", "a", "A", 0, folders=[pdb.ProjectFolder(r"C:\Users\ana\Pilot")])
    rule = ChatProjects([project])
    assert rule.of("c:\\users\\ANA\\pilot\\src") == "p_1"
    assert rule.of("C:/Users/ana/Pilot") == "p_1"
    assert rule.of(r"C:\Users\ana\Pilot2") is None


def test_an_archived_projects_chats_keep_it_unless_another_project_has_them(switch, conn, disk):
    old = pdb.create_project(conn, name="Old", primary_path=disk("old"))
    pdb.archive_project(conn, old)
    assert project_of(conn, disk("old")) == old
    new = pdb.create_project(conn, name="New", primary_path=disk("."))
    assert project_of(conn, disk("old")) == new


def test_with_the_row_off_only_the_main_folder_itself_counts(switch, conn, disk, store):
    switch({"brand": True})
    lab = pdb.create_project(conn, name="Lab", folders=[disk("main"), disk("code")], primary_path=disk("main"))
    for name, cwd in {"main": disk("main"), "sub": disk("main/sub"), "code": disk("code")}.items():
        _chat(store, name, cwd)
    assert folder_at(conn, disk("main")).project_id == lab
    assert folder_at(conn, disk("main/sub")) is None and folder_at(conn, disk("code")) is None
    assert [name for name, _last in reader._project_chats(conn, lab)] == ["main"]


def test_the_chats_read_for_the_overview_are_the_projects(switch, conn, disk, store):
    lab = pdb.create_project(conn, name="Lab", folders=[disk("main"), disk("code")], primary_path=disk("main"))
    for name, cwd in {"main": disk("main"), "sub": disk("main/sub"), "code": disk("code"), "away": disk("away")}.items():
        _chat(store, name, cwd)
    _chat(store, "planned", disk("main"), source="cron")
    assert {name for name, _last in reader._project_chats(conn, lab)} == {"main", "sub", "code"}


def test_how_many_chats_a_folder_brings_and_takes(switch, conn, disk, store):
    lab = pdb.create_project(conn, name="Lab", primary_path=disk("main"))
    other = pdb.create_project(conn, name="Other", primary_path=disk("code/theirs"))
    for name, cwd in {"main": disk("main"), "one": disk("code"), "two": disk("code/src"), "theirs": disk("code/theirs"),
                      "away": disk("away")}.items():
        _chat(store, name, cwd)
    _chat(store, "planned", disk("code"), source="cron")  # not in the panel
    code = disk("code")
    assert chats_that_change(conn, lab, add=code) == 2
    assert chats_that_change(conn, "", add=code) == 2  # a project that is being made
    pdb.add_folder(conn, lab, code)
    assert chats_that_change(conn, lab, remove=code) == 2
    assert chats_that_change(conn, lab, add=disk("main/sub")) == 0  # they are there already
    assert project_of(conn, disk("code/theirs")) == other
    pdb.remove_folder(conn, lab, code)
    assert os.path.isdir(disk("code/src")) and store.sessions.get("two") is not None


def test_the_script_lists_the_chats_that_change_project_on_a_copy(switch, conn, disk, store, tmp_path):
    import sys

    from hermes_constants import get_hermes_home
    pdb.create_project(conn, name="Lab", folders=[disk("main"), disk("code")], primary_path=disk("main"))
    for name, cwd in {"main": disk("main"), "code": disk("code/src"), "away": disk("away")}.items():
        _chat(store, name, cwd)
    script = os.path.join(os.path.dirname(pdb.__file__), "..", "scripts", "athena_chat_project_changes.py")

    def run(home):
        return subprocess.run([sys.executable, script, str(home)], capture_output=True, text=True, check=False)
    assert run(get_hermes_home()).returncode == 2
    copy = tmp_path / "copy"
    copy.mkdir()
    import sqlite3
    for name in ("projects.db", "state.db"):
        with sqlite3.connect(get_hermes_home() / name) as source, sqlite3.connect(copy / name) as target:
            source.backup(target)
    done = run(copy)
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == [f"none -> Lab\tcode\t{disk('code/src')}", "1 chats change project."]
