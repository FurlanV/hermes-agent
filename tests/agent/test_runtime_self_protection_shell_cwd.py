"""A relative delete is read from the shell's directory, not from the process's.

An installed gateway runs from inside its own venv. The delete floor read ``rm a.txt`` from there, so
every relative delete looked like a delete of the runtime and was refused, whatever directory the
shell was in.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

from agent import runtime_self_protection as rsp


@pytest.fixture
def install(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """The layout of an install: the process cwd is inside the venv it runs from."""
    root = tmp_path / "install"
    inside = root / "venv" / "lib"
    inside.mkdir(parents=True)
    exe = root / "venv" / "bin" / "python"
    exe.parent.mkdir()
    exe.write_text("", encoding="utf-8")
    monkeypatch.setattr(sys, "executable", str(exe))
    monkeypatch.setattr(sys, "prefix", str(root / "venv"))
    monkeypatch.chdir(inside)
    rsp._protected_snapshot.cache_clear()
    yield root
    rsp._protected_snapshot.cache_clear()


@pytest.fixture
def project(tmp_path: Path) -> Path:
    path = tmp_path / "project"
    path.mkdir()
    return path


@pytest.mark.parametrize("command", [
    "rm a.txt", "rm -rf build", "rm -rf .", "find . -name '*.pyc' -delete", "cd sub && rm a.txt", 'cd "$DIR" && rm a.txt',
    "cd - ; rm a.txt", "cd missing; rm a.txt", "if true; then cd sub; fi; rm a.txt",
])
def test_a_relative_delete_in_a_project_passes(install, project, command):
    (project / "sub").mkdir()
    assert rsp.command_deletes_runtime(command, str(project)) is None


@pytest.mark.parametrize("command", [
    "rm -rf venv", "rm -rf .", "rm venv/bin/python", "find . -delete", "cd venv && rm -rf bin", "cd missing; rm -rf venv",
    'cd "$DIR"; rm -rf venv', "cd - && rm -rf venv", "if true; then cd sub; fi; rm -rf venv",
])
def test_a_relative_delete_of_the_runtime_is_still_refused(install, command):
    assert rsp.command_deletes_runtime(command, str(install)) is not None


def test_leaving_the_project_for_the_runtime_is_refused(install, project):
    venv = install / "venv"
    for command in ("rm -rf ../install/venv", "cd ../install && rm -rf venv", f"rm -rf {venv}", f"cd {install}; rm -rf venv"):
        assert rsp.command_deletes_runtime(command, str(project)) is not None, command


def test_an_unknown_directory_judges_only_what_needs_none(install):
    assert rsp.command_deletes_runtime("rm a.txt", "") is None
    assert rsp.command_deletes_runtime(f"rm -rf {install / 'venv'}", "") is not None
    assert rsp.command_deletes_runtime(f"cd {install} && rm -rf venv", "") is not None


def test_without_a_directory_the_process_cwd_counts(install):
    assert rsp.command_deletes_runtime("rm a.txt") is not None


@pytest.fixture
def terminal(monkeypatch, tmp_path):
    """The real terminal tool on the local backend, with approvals off so only the floor can refuse."""
    from approval import gate
    from tools import terminal_tool as tt
    from terminal_backends.lifecycle import cleanup_vm

    monkeypatch.setenv("TERMINAL_ENV", "local")
    monkeypatch.setattr(gate, "_yolo_active", lambda: True)
    task = f"shell-cwd-{tmp_path.name}"

    def run(command, **kwargs):
        return json.loads(tt.terminal_tool(command, task_id=task, **kwargs))

    yield run, lambda cwd: tt.register_task_env_overrides(task, {"cwd": str(cwd)})
    tt.clear_task_env_overrides(task)
    cleanup_vm(task)


posix_shell = pytest.mark.skipif(sys.platform == "win32", reason="POSIX shell")


@posix_shell
def test_the_terminal_deletes_in_the_session_directory(install, project, terminal):
    run, start_in = terminal
    start_in(project)
    (project / "sub").mkdir()
    for path in ("a.txt", "sub/b.txt", "c.txt"):
        (project / path).write_text("", encoding="utf-8")
    assert run("rm a.txt")["exit_code"] == 0
    assert run("cd sub")["exit_code"] == 0  # the next command starts there
    assert run("rm b.txt")["exit_code"] == 0
    assert run("rm c.txt", workdir=str(project))["exit_code"] == 0
    assert sorted(os.listdir(project)) == ["sub"] and not os.listdir(project / "sub")


@posix_shell
def test_the_terminal_refuses_the_runtime_from_its_parent(install, project, terminal):
    run, start_in = terminal
    start_in(project)
    assert "delete of" in run("rm -rf venv", workdir=str(install))["error"]
    assert run(f"cd {install}")["exit_code"] == 0
    assert "delete of" in run("rm -rf venv")["error"]
    assert (install / "venv" / "bin" / "python").exists()


@posix_shell
def test_a_deleted_directory_is_read_as_the_parent_the_shell_falls_back_to(install, terminal):
    run, start_in = terminal
    gone = install / "gone"
    gone.mkdir()
    start_in(gone)
    assert run("true")["exit_code"] == 0
    gone.rmdir()
    assert "delete of" in run("rm -rf venv")["error"]
    assert (install / "venv" / "bin" / "python").exists()


@posix_shell
def test_text_typed_into_a_process_is_read_from_its_directory(install, project, monkeypatch):
    from approval import gate
    from terminal_backends.process_registry import ProcessRegistry

    monkeypatch.setattr(gate, "_yolo_active", lambda: True)
    registry = ProcessRegistry()
    for folder, command, refused in ((project, "rm a.txt", False), (install, "rm -rf venv", True)):
        (folder / "a.txt").write_text("", encoding="utf-8")
        session = registry.spawn_local("cat", cwd=str(folder), use_pty=True)
        try:
            result = registry.submit_stdin(session.id, command)
            assert (result["status"] != "ok") is refused, result
        finally:
            registry.kill_process(session.id)


def test_approvals_prepared_before_the_directory_is_known_leave_it_open(install, monkeypatch):
    """The prepared decision is what a batch of Desktop commands runs on: a refusal there is final."""
    from types import SimpleNamespace

    from agent import terminal_approval_batch as tab
    from approval import gate

    monkeypatch.setattr(gate, "_yolo_active", lambda: True)
    agent = SimpleNamespace(_interrupt_requested=False, session_id="s", _current_turn_id="t")
    slot = tab._TerminalSlot(SimpleNamespace(agent=agent, cancelled=SimpleNamespace(is_set=lambda: False)), None, 0)
    slot.release.set()
    for command, approved in (("rm a.txt", True), (f"rm -rf {install / 'venv'}", False)):
        slot.prepare(SimpleNamespace(args={"command": command}, call_id="c"))
        assert slot.decision["approved"] is approved, command


def test_a_bang_command_is_read_from_the_directory_it_runs_in(install, project, monkeypatch):
    from approval import gate
    from hermes_cli.bang_shell import check_bang_approval

    monkeypatch.setattr(gate, "_yolo_active", lambda: True)
    assert check_bang_approval("rm a.txt", cwd=str(project))["approved"] is True
    assert check_bang_approval("rm -rf venv", cwd=str(install))["approved"] is False
    # A recorded directory that is gone: the command runs in the process cwd.
    monkeypatch.chdir(install)
    assert check_bang_approval("rm -rf venv", cwd=str(project / "gone"))["approved"] is False
