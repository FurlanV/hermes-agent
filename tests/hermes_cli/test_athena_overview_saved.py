"""Athena (F39 slice 16): what the user saves from a chat into a project's overview: with a click under a message
(``overview.add``), or as a decision that the plugin ``athena_projects`` stores together with its ticket.

Turns run in hermes's real agent loop, on the real chat store and ``projects.db``.
"""

from __future__ import annotations

import sqlite3

import pytest

from hermes_cli import athena_chat_reading as reading
from hermes_cli import athena_overview as overview
from hermes_cli import athena_overview_lines as lines
from hermes_cli import athena_overview_reader as reader
from hermes_cli import athena_overview_saved as saved
from hermes_cli import projects_db as pdb
from hermes_cli.sqlite_util import write_txn
from tests.hermes_cli.test_athena_overview_reader import (
    _asked,
    _Chosen,
    _decides,
    _mark,
    athena,
    athena_on,
    chosen,
    in_folder,
    model_url,
    store,
)
from tui_gateway import server

SAID = "Sample S05 stays out of every count"


def _call(method, **params):
    answer = server._methods[method](1, params)
    assert "error" not in answer, answer.get("error")
    return answer["result"]


def _refused(**params):
    answer = server._methods["overview.add"](1, params)
    assert answer["error"]["code"] == 5063
    return (answer["error"].get("data") or {}).get("reason") or answer["error"]["message"]


@pytest.fixture
def lab(athena):
    """A project with one chat, which Athena does not read by itself; the ids of the project and of the window's rows."""
    folder = athena.project()
    with pdb.connect_closing() as conn:
        reader.pause(conn, folder["project_id"], True)
    athena.say(f"{SAID}. Thanks!", folder=folder)
    athena.folder = folder
    athena.base = {"id": folder["project_id"], "section": "decided", "session_id": "s-1"}
    return athena


def _rows(chat="s-1"):
    return {row.role: int(row.id) for row in reading._rows(chat)}


def test_a_message_is_saved_as_the_users_line_with_its_message(lab):
    answer = _call("overview.add", **lab.base, text=f"{SAID}\u200b", row_id=_rows()["user"])
    [line] = answer["decided"]
    assert (line["id"], line["text"], line["owner"], line["places"]) == (answer["line"], SAID, "user", [])
    [source] = line["sources"]
    assert (source["kind"], source["session_id"], source["quote"]) == ("chat", "s-1", f"{SAID}. Thanks!")
    assert _call("overview.source", session_id="s-1", message=source["message"]) == {
        "session_id": "s-1", "row": _rows()["user"]}
    assert _call("overview.source", session_id="gone", message=source["message"]) == {"session_id": None, "row": None}


def test_a_message_that_was_just_written_is_the_newest_of_its_role(lab):
    answer = _call("overview.add", **lab.base, text="MODEL-ANSWER", newest_role="assistant")
    message = answer["decided"][0]["sources"][0]["message"]
    assert _call("overview.source", session_id="s-1", message=message)["row"] == _rows()["assistant"]


def test_an_earlier_message_of_this_run_is_found_by_how_it_starts(lab):
    from persistence.conversation.messages import NewMessage
    for role, content in (("user", "And the second one?"), ("assistant", "It is newer.")):
        lab.store.messages.append("s-1", NewMessage(role=role, content=content))
    answer = _call("overview.add", **lab.base, text="Kept", newest_role="assistant", starts="MODEL-ANSWER")
    message = answer["decided"][0]["sources"][0]["message"]
    assert _call("overview.source", session_id="s-1", message=message)["row"] == _rows_all()[1]


def test_an_answer_in_several_parts_is_found_by_its_first_row(lab):
    """The window shows what the model and its tools wrote after one message of the user as one message."""
    from persistence.conversation.messages import NewMessage
    lab.store.messages.append("s-1", NewMessage(role="assistant", content="I look into the table first."))
    lab.store.messages.append("s-1", NewMessage(role="assistant", content="The table has 40 rows."))
    start = _rows_all()[1]
    answer = _call("overview.add", **lab.base, text="The table has 40 rows", row_id=start)
    source = answer["decided"][0]["sources"][0]
    assert source["quote"] == "The table has 40 rows."
    assert _call("overview.source", session_id="s-1", message=source["message"])["row"] == start


def _rows_all():
    return [int(row.id) for row in reading._rows("s-1")]


def test_what_is_not_saved_and_why(lab):
    row = _rows()["user"]
    assert _refused(**lab.base, text="x" * 501, row_id=row) == "overview_too_long"
    assert _refused(**lab.base, text=SAID, row_id=999_999) == "overview_no_message"
    assert _refused(**lab.base, text=SAID) == "overview_no_message"
    assert _refused(**{**lab.base, "session_id": "gone"}, text=SAID, row_id=row) == "overview_no_message"
    assert "nothing to save" in _refused(**lab.base, text=" \u200b ", row_id=row)
    assert "Now, Decided or Open" in _refused(**{**lab.base, "section": "question"}, text=SAID, row_id=row)
    _call("overview.add", **lab.base, text=SAID, row_id=row)
    assert _refused(**lab.base, text=f"  {SAID.upper()} ", row_id=row) == "overview_there"
    for number in range(9):
        _call("overview.add", **lab.base, text=f"Line {number}", row_id=row)
    assert _refused(**lab.base, text="One more", row_id=row) == "overview_too_many"
    assert len(_call("overview.get", id=lab.base["id"])["decided"]) == 10


def test_a_chat_of_another_project_saves_nothing_here(lab):
    other = lab.project("Other")
    lab.say("Count the herons", "s-2", folder=other)
    assert _refused(**{**lab.base, "session_id": "s-2"}, text="Count", row_id=_rows("s-2")["user"]) == (
        "overview_no_message")


def test_a_line_from_a_chat_that_used_the_cluster_is_told_only_to_such_a_chat(lab, monkeypatch):
    _mark("hpc", "s-1", "s-hpc")
    [line] = _call("overview.add", **lab.base, text=SAID, row_id=_rows()["user"])["decided"]
    assert line["places"] == ["hpc"]
    told = {chat: overview.note_for_turn(chat, lab.folder["path"], []) for chat in ("s-plain", "s-hpc")}
    assert SAID not in told["s-plain"] and SAID in told["s-hpc"]
    monkeypatch.setattr(reading, "chat_places", lambda _chat: None)  # the marks cannot be read now
    assert _refused(**lab.base, text="Another", row_id=_rows()["user"]) == "overview_no_places"


def test_athena_reads_the_chat_later_and_neither_changes_nor_repeats_the_line(lab):
    """Athena would say it otherwise; from the same message it adds nothing about it."""
    _call("overview.add", **lab.base, text="No S05 in the counts", row_id=_rows()["user"])
    before = _call("overview.get", id=lab.base["id"])["decided"]
    with pdb.connect_closing() as conn:
        reader.pause(conn, lab.base["id"], False)
        reader.read_earlier(conn, lab.base["id"])
    _Chosen.answer = _decides("Every count is made without S05")
    assert reader.wait_idle(20) and _asked()
    assert _call("overview.get", id=lab.base["id"])["decided"] == before


def test_the_line_stays_when_its_chat_is_deleted_and_the_words_go(lab):
    _call("overview.add", **lab.base, text="No S05", row_id=_rows()["user"])
    with pdb.connect_closing() as conn:
        lines.chats_deleted(conn, ["s-1"])
        stored = "\n".join(conn.iterdump())
    [line] = _call("overview.get", id=lab.base["id"])["decided"]
    assert (line["text"], line["sources"][0]["gone"], line["sources"][0]["quote"]) == ("No S05", True, None)
    assert line["sources"][0]["message"] is None
    assert SAID not in stored


# ── together with the plugin's own tables ────────────────────────────────────


def _put(conn, project_id, text=SAID, now=100.0):
    return saved.put(conn, project_id, "decided", text, session_id="s-1", message="m-1", quote=SAID, at=1.0,
                     places={"hpc"}, now=now)


def _texts(conn, project_id):
    return [line.text for line in overview.lines_of(conn, project_id)]


def test_a_decision_is_in_the_callers_transaction_and_goes_with_it(lab):
    project = lab.base["id"]
    with pdb.connect_closing() as conn:
        saved.prepare(conn)
        conn.execute("CREATE TABLE ticket (state TEXT)")
        with pytest.raises(sqlite3.IntegrityError), write_txn(conn):
            conn.execute("INSERT INTO ticket VALUES ('done')")
            assert _put(conn, project)[0] == "added"
            raise sqlite3.IntegrityError("the plugin's part failed")
        assert _texts(conn, project) == [] and conn.execute("SELECT * FROM ticket").fetchall() == []
        with write_txn(conn):
            state, line = _put(conn, project)
        assert (state, _texts(conn, project)) == ("added", [SAID])
        with write_txn(conn):
            assert _put(conn, project, f"{SAID} ") == ("there", line)


def test_taking_it_back_leaves_what_the_user_changed_and_athena_does_not_write_it_again(lab):
    project = lab.base["id"]
    with pdb.connect_closing() as conn:
        saved.prepare(conn)
        with write_txn(conn):
            _state, line = _put(conn, project)
        with write_txn(conn):
            assert not saved.take_away(conn, project, line, "Other words", 101.0)
            assert saved.take_away(conn, project, line, f" {SAID}", 101.0)
            assert not saved.take_away(conn, project, line, SAID, 101.0)
        assert _texts(conn, project) == []
        source = overview.Source("chat", "s-1", "m-1", quote=SAID, typed=True, at=1.0)
        with write_txn(conn):
            applied = lines.apply(conn, project, "s-1", [lines.Change("add", "decided", "S05 is out", (source,))],
                                  frozenset({"hpc"}), 102.0)
        assert [why for _change, why in applied.refused] == ["the user took it away"]


def test_the_row_of_the_overview_decides_whether_there_is_one(athena):
    assert saved.on()
    athena.choose(overview={"enabled": False})
    assert not saved.on()
