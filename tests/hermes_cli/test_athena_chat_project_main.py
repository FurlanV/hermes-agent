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
from hermes_cli.athena_project_level import level_of, rule_of_chat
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
    (None, "asks"), ("{", "asks"), ("[]", "asks"), ('{"v": 2, "projects": {"p": {"level": "suggests"}}}', "asks"),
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
