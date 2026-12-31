"""Athena (F39 slice 05): what ``ssh`` makes of a name. A stand-in for ``ssh`` notes how it was called."""

from __future__ import annotations

import os
import shutil
import sys

import pytest

from hermes_cli import athena_ssh_names as names


@pytest.fixture
def ssh(tmp_path, monkeypatch):
    """A program ``ssh`` that notes its words; ``slow`` never answers in time."""
    if sys.platform == "win32":
        pytest.skip("the stand-in is a shell script")
    program = tmp_path / "ssh"
    program.write_text(f'#!/bin/sh\necho "$@" >> {tmp_path}/calls\n'
                       'for name; do :; done\n[ "$name" = slow ] && exec sleep 5\n'
                       'echo "hostname $name.example.org"\n')
    program.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(names, "_known", {})
    return lambda: (tmp_path / "calls").read_text().splitlines() if (tmp_path / "calls").exists() else []


def test_a_name_is_asked_about_once_and_never_connected_to(ssh, monkeypatch):
    for _ in range(3):
        assert names.settings_of("hpf") == "hostname hpf.example.org\n"
    assert ssh() == ["-G -o CanonicalizeHostname=no hpf"]
    monkeypatch.setattr(names.time, "monotonic", lambda clock=names.time.monotonic: clock() + names.KEPT + 1)
    names.settings_of("hpf")  # the settings may have changed
    assert len(ssh()) == 2


def test_no_answer_in_time_is_none_and_is_not_asked_again_at_once(ssh, monkeypatch):
    monkeypatch.setattr(names, "TIMEOUT", 0.3)
    assert names.settings_of("slow") == names.settings_of("slow") == ""
    assert len(ssh()) == 1


@pytest.mark.parametrize("name", ["-F/tmp/config", "-oProxyCommand=id", "a b", "a;id", "", "$(id)", "a\n"])
def test_what_is_no_name_is_never_given_to_it(ssh, name):
    assert names.settings_of(name) == "" and ssh() == []


def test_the_real_ssh_says_the_host_of_a_name(monkeypatch):
    if shutil.which("ssh") is None:
        pytest.skip("no ssh here")
    monkeypatch.setattr(names, "_known", {})
    assert "hostname nobody-has-this.invalid" in names.settings_of("nobody-has-this.invalid").splitlines()
