"""Athena projects (F37 slice 28): the overview a user writes for a project, stored and read over ``overview.*``."""

from __future__ import annotations

import os

import pytest

from hermes_cli import athena_overview as overview
from hermes_cli import projects_db as pdb
from tui_gateway import server

EMPTY = {section: [] for section in overview.SECTIONS}


def _call(method, params):
    resp = server._methods[method](1, params)
    assert "error" not in resp, resp.get("error")
    return resp["result"]


OFF = {"state": "off", "working": False, "earlier_chats": 0, "left_out": 0}
"""Nothing is written by Athena: no administrator chose a model."""
NONE = {**EMPTY, "updated_at": None, "update": None, "writer": OFF}


def _params(project_id, seen=None, **sections):
    """What the page sends: the lines it opened with (all there are, unless ``seen`` is given), and each line that was
    there with its id; ``(text, id)`` for one the user changed."""
    now = _call("overview.get", {"id": project_id})
    there = [{"id": line["id"], "text": line["text"]} for section in EMPTY for line in now[section]]
    seen = there if seen is None else seen
    ids = {line["text"]: line["id"] for line in seen}

    def line(entry):
        text, line_id = entry if isinstance(entry, tuple) else (entry, ids.get(entry))
        return {"text": text, "id": line_id}
    return {"id": project_id, "seen": seen, "sections": {
        section: [line(entry) for entry in sections.get(section, ())] for section in EMPTY}}


def _set(project_id, **sections):
    return _call("overview.set", _params(project_id, **sections))


def _refused(project_id, **sections):
    resp = server._methods["overview.set"](1, _params(project_id, **sections))
    assert resp["error"]["code"] == 5063
    return resp["error"]["data"]


def _texts(view):
    return {section: [line["text"] for line in view[section]] for section in overview.SECTIONS}


@pytest.fixture
def project(tmp_path):
    return _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]


def test_a_project_starts_without_an_overview(project):
    assert _call("overview.get", {"id": project["project_id"]}) == {"folder": project, **NONE}


def test_the_lines_are_stored_in_order_as_the_users(project, monkeypatch):
    monkeypatch.setattr(overview.time, "time", lambda: 1_766_600_000.7)
    saved = _set(project["project_id"], question=["Do both cohorts\n show  the same rate?\u200b ", "", "  "],
                 decided=["GRCh38 for both", "Report carriers", "GRCh38 for both"])
    assert _texts(saved) == {**EMPTY, "question": ["Do both cohorts show the same rate?"],
                             "decided": ["GRCh38 for both", "Report carriers"]}
    assert {line["owner"] for section in overview.SECTIONS for line in saved[section]} == {"user"}
    assert saved["question"][0]["sources"] == [
        {"kind": "user", "session_id": None, "title": None, "path": None, "quote": None, "gone": False}]
    assert saved["updated_at"] == 1_766_600_000 and saved["folder"] == project
    assert _call("overview.get", {"id": project["project_id"]}) == saved


def test_a_line_keeps_its_id_when_it_is_kept_moved_or_edited(project, monkeypatch):
    clock = [100]
    monkeypatch.setattr(overview.time, "time", lambda: clock[0])
    first = _set(project["project_id"], now=["a", "b", "c"], open=["d"])
    ids = {line["text"]: line["id"] for section in EMPTY for line in first[section]}
    clock[0] = 200
    assert _set(project["project_id"], now=["a", "b", "c"], open=["d"]) == first  # nothing changed, the time too
    second = _set(project["project_id"], now=["c", "a", ("b, but later", ids["b"])], decided=["d"])
    assert _texts(second) == {**EMPTY, "now": ["c", "a", "b, but later"], "decided": ["d"]}
    assert [line["id"] for line in second["now"]] == [ids["c"], ids["a"], ids["b"]]
    assert second["decided"][0]["id"] == ids["d"]  # answered: moved to another section
    assert second["updated_at"] == 200


def _athenas(project_id, *lines):
    """Lines as Athena writes them, ``(section, text)``, resting on a chat."""
    from hermes_cli.athena_overview_lines import Change, apply
    source = overview.Source("chat", "s-1", "m1", quote="as I said", typed=True, at=50.0)
    with pdb.connect_closing() as conn:
        overview.ensure_schema(conn)
        conn.commit()
        with pdb.write_txn(conn):
            apply(conn, project_id, "s-1", [Change("add", section, text, (source,)) for section, text in lines],
                  frozenset(), 100.0)
    return _call("overview.get", {"id": project_id})


def test_a_line_of_athenas_becomes_the_users_when_it_is_edited_or_moved(project):
    pid = project["project_id"]
    before = _athenas(pid, ("now", "kept as is"), ("now", "edited"), ("now", "moved elsewhere"))
    ids = {line["text"]: line["id"] for line in before["now"]}
    saved = _set(pid, now=["kept as is", ("edited by me", ids["edited"])], decided=["moved elsewhere"])
    assert [(line["text"], line["owner"], line["sources"][0]["kind"]) for line in saved["now"] + saved["decided"]] == [
        ("kept as is", "athena", "chat"), ("edited by me", "user", "user"), ("moved elsewhere", "user", "chat")]


def test_what_athena_changed_while_the_editor_was_open_stays(project):
    pid = project["project_id"]
    opened = _athenas(pid, ("now", "first result"), ("now", "queue is waiting"))
    seen = [{"id": line["id"], "text": line["text"]} for line in opened["now"]]
    with pdb.connect_closing() as conn, conn:
        conn.execute(f"UPDATE {overview.LINES} SET text = 'first result, checked' WHERE id = ?", (seen[0]["id"],))
        conn.execute(f"DELETE FROM {overview.LINES} WHERE id = ?", (seen[1]["id"],))
    _athenas(pid, ("open", "Which reference?"))
    saved = _call("overview.set", _params(pid, seen, now=["first result", "queue is waiting", "mine"]))
    assert _texts(saved) == {**EMPTY, "now": ["first result, checked", "mine"], "open": ["Which reference?"]}
    assert saved["now"][0]["owner"] == "athena"


def test_the_pages_answers_to_athenas_lines_go_over_rpc(project):
    pid = project["project_id"]
    view = _athenas(pid, ("now", "12 samples were read"))
    assert view["update"] == {"id": view["update"]["id"], "at": 100, "changes": 1, "session_id": "s-1", "title": None,
                              "removed": []}
    assert view["now"][0]["changed"] is True
    stale = server._methods["overview.undo"](1, {"id": pid, "update": view["update"]["id"] + 1})
    assert (stale["error"]["code"], stale["error"]["data"]) == (5063, {"reason": "overview_not_last"})
    undone = _call("overview.undo", {"id": pid, "update": view["update"]["id"]})
    assert _texts(undone) == EMPTY and undone["update"] is None
    gone = server._methods["overview.suggestion"](1, {"id": pid, "suggestion": 7, "accept": True})
    assert gone["error"]["data"] == {"reason": "overview_no_suggestion"}
    assert _call("overview.pause", {"id": pid, "paused": True})["writer"] == OFF  # no model: nothing to pause yet
    assert _call("overview.read_earlier", {"id": pid})["writer"] == OFF
    _athenas(pid, ("open", "Which depth?"))
    assert _call("overview.forget_chat", {"session_id": "s-1", "remove": False}) == {"lines": 1}
    assert _call("overview.forget_chat", {"session_id": "s-1", "remove": True}) == {"lines": 1}
    assert _texts(_call("overview.get", {"id": pid})) == EMPTY


def test_a_line_too_long_and_too_many_lines_are_refused_and_nothing_is_stored(project):
    pid = project["project_id"]
    before = _set(pid, now=["x" * overview.MAX_LINE_CHARS], open=[str(n) for n in range(overview.MAX_LINES)])
    assert _refused(pid, decided=["x" * (overview.MAX_LINE_CHARS + 1)]) == {
        "reason": "overview_too_long", "section": "decided"}
    assert _refused(pid, open=[str(n) for n in range(overview.MAX_LINES + 1)]) == {
        "reason": "overview_too_many", "section": "open"}
    assert _call("overview.get", {"id": pid}) == before


def test_a_missing_section_is_an_error_and_not_an_emptied_one(project):
    pid = project["project_id"]
    before = _set(pid, now=["a"], open=["b"])
    for sections in ({"now": [{"text": "a"}]}, None, []):
        assert server._methods["overview.set"](1, {"id": pid, "sections": sections})["error"]["code"] == 5063
    assert _call("overview.get", {"id": pid}) == before


def test_an_emptied_overview_is_as_one_never_written(project):
    _set(project["project_id"], now=["a"])
    assert _set(project["project_id"]) == {"folder": project, **NONE}


def test_a_project_on_the_users_own_folder_has_one_too_and_nothing_is_written_there(tmp_path):
    mine = tmp_path / "mine"
    mine.mkdir()
    project = _call("projects.create", {"name": "Mine", "folders": [str(mine)]})["project"]
    assert _texts(_set(project["id"], question=["Why?"]))["question"] == ["Why?"]
    assert os.listdir(mine) == []


def test_projects_do_not_share_lines_and_a_deleted_one_takes_its_own_along(project, tmp_path):
    other = _call("folders.create", {"name": "Other", "location": str(tmp_path / "Athena")})["folder"]
    _set(project["project_id"], now=["same words"])
    _set(other["project_id"], now=["same words"])
    _call("projects.delete", {"id": project["project_id"]})
    assert _texts(_call("overview.get", {"id": other["project_id"]}))["now"] == ["same words"]
    with pdb.connect_closing() as conn:
        for table in (overview.LINES, overview.STATE):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 1


def test_an_unknown_project_is_refused():
    assert server._methods["overview.get"](1, {"id": "p_nothing"})["error"]["code"] == 5063
