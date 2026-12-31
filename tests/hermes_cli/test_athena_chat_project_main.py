"""Athena projects (F39 slice 05): the Desktop's main process works out for itself which project a chat is in
(``apps/desktop/electron/athena/project-chats.ts``), because what the agent may do depends on it. Here it is asked beside
hermes's own rule, on files hermes wrote, so the two cannot come apart."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from hermes_cli import projects_db as pdb
from hermes_cli.athena_project_level import level_of, paused, rule_of_chat, runs_small
from hermes_constants import get_hermes_home
from tests.hermes_cli.test_athena_chat_project import _chat, _git, _repo, conn, disk, switch
from tests.hermes_cli.test_athena_folder_notes import store

MAIN = Path(__file__).parents[2] / "apps/desktop/electron/athena/project-chats.ts"
ASK = """const { projectOfChat } = await import(process.argv[1]);
console.log(JSON.stringify(JSON.parse(process.argv[3]).map(chat => projectOfChat(process.argv[2], chat))));"""


def _main_says(chats):
    node = shutil.which("node")
    if node is None:
        pytest.skip("no node")
    asked = subprocess.run([node, "--input-type=module", "-e", ASK, MAIN.as_uri(), str(get_hermes_home()), json.dumps(chats)],
                           capture_output=True, text=True, timeout=60, check=False)
    if "ERR_UNKNOWN_FILE_EXTENSION" in asked.stderr or "ERR_UNKNOWN_BUILTIN_MODULE" in asked.stderr:
        pytest.skip("this node reads no TypeScript, or has no sqlite")
    assert asked.returncode == 0, asked.stderr
    return json.loads(asked.stdout)


def _written(name, data):
    folder = get_hermes_home() / "athena"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(json.dumps(data))


def test_main_and_hermes_say_the_same_project(switch, conn, disk, store, tmp_path):
    from persistence.conversation.sessions import NewSession
    main, code = disk("main"), _repo(disk("code"))
    pdb.create_project(conn, name="Lab", folders=[main, code], primary_path=main)
    pdb.create_project(conn, name="Nested", primary_path=disk("main/inner"))
    old = pdb.create_project(conn, name="Old", primary_path=disk("old"))
    pdb.archive_project(conn, old)
    _git(code, "worktree", "add", str(tmp_path / "disk" / "code-fix"))
    (tmp_path / "disk" / "link").symlink_to(main)
    places = [main, disk("main/sub"), disk("code/src"), str(tmp_path / "disk" / "code-fix"), disk("main/inner/deep"),
              disk("mainly"), disk("other"), str(tmp_path / "disk" / "link"), disk("old"), str(tmp_path / "gone"),
              main + "/gone", main.upper(), None]
    chats = [_chat(store, f"s-{number}", cwd) for number, cwd in enumerate(places)]
    store.sessions.create(NewSession(session_id="helper", source="local", parent_session_id=chats[0]))
    chats.append("helper")
    hermes = [rule and {"id": rule.project_id, "name": rule.name} for rule in map(rule_of_chat, chats)]
    assert [found and found["name"] for found in hermes] == [
        "Lab", "Lab", "Lab", "Lab", "Nested", None, None, "Lab", "Old", None, "Lab", None, None, "Lab"]
    assert _main_says(chats) == hermes


def test_a_folder_and_a_repository_in_two_projects_have_the_lower_level_in_both(switch, conn, disk, store):
    lab = pdb.create_project(conn, name="Lab", primary_path=disk("main"))
    code = _repo(disk("deep/code"))
    pdb.create_project(conn, name="Code", primary_path=code)
    _git(code, "worktree", "add", str(Path(disk("main")) / "fix"))
    chat = _chat(store, "s-1", str(Path(disk("main")) / "fix"))
    _written("project-rules.json", {"v": 1, "projects": {lab: {"level": "suggests"}}})
    assert _main_says([chat]) == [{"id": rule_of_chat(chat).project_id, "name": "Code", "other": {"id": lab, "name": "Lab"}}]
    assert (rule_of_chat(chat).name, rule_of_chat(chat).level) == ("Code", "suggests")


def test_a_chat_that_moved_keeps_the_lower_level_until_the_desktop_notes_the_move(switch, conn, disk, store):
    lab = pdb.create_project(conn, name="Lab", primary_path=disk("main"))
    free = pdb.create_project(conn, name="Free", primary_path=disk("free"))
    chats = [_chat(store, "s-1", disk("free")), _chat(store, "s-2", disk("other"))]
    _written("project-rules.json", {"v": 1, "projects": {lab: {"level": "suggests"}}})
    assert [rule and rule.level for rule in map(rule_of_chat, chats)] == ["asks", None]
    _written("project-note.json", {"v": 1, "projects": {}, "chats": dict.fromkeys(chats, lab)})
    assert [rule_of_chat(chat)[1:] for chat in chats] == [("Free", "suggests"), ("Lab", "suggests")]
    _written("project-note.json", {"v": 1, "projects": {}, "chats": {chats[0]: free}})
    assert [rule and rule.level for rule in map(rule_of_chat, chats)] == ["asks", None]


def test_without_the_file_of_the_projects_every_chat_has_the_lowest_level(switch, conn, disk, store):
    lab = pdb.create_project(conn, name="Lab", primary_path=disk("main"))
    chat = _chat(store, "s-1", disk("main"))
    pdb.projects_db_path().unlink()
    assert rule_of_chat(chat) is None
    _written("project-rules.json", {"v": 1, "projects": {lab: {"level": "asks"}}})
    assert rule_of_chat(chat).level == "suggests"


def test_no_rule_with_the_section_off_and_a_call_with_no_chat_goes_by_its_folder(switch, conn, disk, store):
    pdb.create_project(conn, name="Lab", primary_path=disk("main"))
    chat = _chat(store, "s-1", disk("main"))
    assert rule_of_chat(chat).name == rule_of_chat("", disk("main/sub")).name == rule_of_chat("none", disk("main")).name == "Lab"
    assert rule_of_chat("") is None
    # A chat hermes knows is where its row says, whatever folder a call names.
    assert rule_of_chat(_chat(store, "s-2", disk("other")), disk("main")) is None
    switch({"brand": True})
    assert rule_of_chat(chat) is None


@pytest.mark.parametrize("text, level", [
    (None, "asks"), ("{", "suggests"), ("[]", "suggests"), ('{"v": 2, "projects": {"p": {"level": "asks"}}}', "suggests"),
    ('{"v": 1, "projects": {"p": {"level": "suggests"}}}', "suggests"), ('{"v": 1, "projects": {"p": 3}}', "asks"),
    ('{"v": 1, "projects": {"p": {"level": "small"}}}', "asks"), ('{"v": 1, "projects": {}}', "asks"),
    ('{"v": 1, "max": "suggests", "projects": {}}', "suggests"),
    ('{"v": 1, "max": "asks", "projects": {"p": {"level": "suggests"}}}', "suggests")])
def test_the_level_of_a_project(tmp_path, monkeypatch, text, level):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "athena").mkdir()
    if text is not None:
        (tmp_path / "athena" / "project-rules.json").write_text(text)
    assert level_of("p") == level


@pytest.mark.parametrize("rules, note, key, level", [
    ("asks", "suggests", False, "suggests"), ("suggests", "asks", False, "suggests"), (None, "suggests", False, "suggests"),
    ("asks", "asks", False, "asks"), ("asks", "asks", True, "suggests"), ("asks", None, True, "suggests"),
    ("asks", "{", False, "suggests")])
def test_the_lower_of_the_file_and_the_desktops_note_counts(tmp_path, monkeypatch, rules, note, key, level):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    if rules:
        _written("project-rules.json", {"v": 1, "projects": {"p": {"level": rules}}})
    _written("project-note.json", {"v": 1, "projects": {"p": {"level": note, "name": "Lab"}}, "chats": {}})
    if note in (None, "{"):
        (tmp_path / "athena" / "project-note.json").unlink()
    if note == "{":
        (tmp_path / "athena" / "project-note.json").write_text("{")
    if key:
        (tmp_path / "athena" / "project-note-key.bin").write_bytes(b"sealed")
    assert level_of("p") == level


@pytest.mark.parametrize("rules, note, highest, small", [
    ("small", "small", None, True), ("small", "asks", None, False), ("asks", "small", None, False),
    ("small", None, None, False), (None, "small", None, False), ("small", "small", "asks", False)])
def test_small_jobs_are_said_to_start_alone_only_when_both_files_say_so(tmp_path, monkeypatch, rules, note, highest, small):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    if rules:
        _written("project-rules.json", {"v": 1, **({"max": highest} if highest else {}), "projects": {"p": {"level": rules}}})
    if note:
        _written("project-note.json", {"v": 1, "projects": {"p": {"level": note, "name": "Lab"}}, "chats": {}})
    assert runs_small("p") is small and not runs_small("q")
    assert level_of("p") == "asks"


def test_a_project_is_paused_when_the_file_or_the_desktops_note_says_so(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert not paused("p")
    kept, noted = {"level": "asks"}, {"level": "asks", "name": "Lab"}
    for in_file, in_note in ((True, True), (True, False), (False, True)):
        _written("project-rules.json", {"v": 1, "projects": {"p": {**kept, "paused": in_file}, "q": kept}})
        _written("project-note.json", {"v": 1, "projects": {"p": {**noted, "paused": in_note}}, "chats": {}})
        assert paused("p") and not paused("q")
    _written("project-rules.json", {"v": 1, "projects": {"p": {**kept, "paused": "yes"}}})
    (tmp_path / "athena" / "project-note.json").write_text("{")
    assert not paused("p") and level_of("p") == "suggests"
