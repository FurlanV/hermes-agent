"""Athena projects: a large copy into a project holds up no other request (F37 slice 32)."""

from __future__ import annotations

import queue
import threading

from hermes_cli import athena_folder_files as aff
from tui_gateway import server


class _Transport:
    def __init__(self):
        self.frames = queue.Queue()

    def write(self, frame):
        self.frames.put(frame)
        return True


def test_another_request_is_answered_while_files_are_copied(tmp_path, monkeypatch):
    made = server._methods["folders.create"](1, {"name": "Lab", "location": str(tmp_path / "Athena")})["result"]
    pid = made["folder"]["project_id"]
    (tmp_path / "big.bin").write_text("x")
    started, finish, copy = threading.Event(), threading.Event(), aff.add_files

    def slow_copy(*args, **kwargs):
        started.set()
        assert finish.wait(30)
        return copy(*args, **kwargs)
    monkeypatch.setattr(aff, "add_files", slow_copy)

    transport = _Transport()
    add = {"id": "add", "method": "folders.files.add", "params": {"id": pid, "paths": [str(tmp_path / "big.bin")]}}
    try:
        assert server.dispatch(add, transport) is None  # on the pool: the reader is free at once
        assert started.wait(30)
        other = server.dispatch({"id": "other", "method": "folders.location", "params": {}}, transport)
        assert "result" in other
    finally:
        finish.set()
    answer = transport.frames.get(timeout=30)
    assert answer["id"] == "add" and [f["path"] for f in answer["result"]["added"]] == ["big.bin"]


def test_every_call_that_reads_or_writes_many_files_is_on_the_pool():
    slow = {"folders.check", "folders.create", "folders.delete", "folders.files.add", "folders.files.list",
            "folders.files.remove", "folders.prepare"}
    assert slow <= server._LONG_HANDLERS and slow <= set(server._methods)
    assert "folders.instructions.set" not in server._LONG_HANDLERS
