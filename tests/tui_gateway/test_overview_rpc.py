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


def _set(project_id, **sections):
    return _call("overview.set", {"id": project_id, "sections": {**EMPTY, **sections}})


def _refused(project_id, **sections):
    resp = server._methods["overview.set"](1, {"id": project_id, "sections": {**EMPTY, **sections}})
    assert resp["error"]["code"] == 5063
    return resp["error"]["data"]


def _texts(view):
    return {section: [line["text"] for line in view[section]] for section in overview.SECTIONS}


@pytest.fixture
def project(tmp_path):
    return _call("folders.create", {"name": "Lab", "location": str(tmp_path / "Athena")})["folder"]


def test_a_project_starts_without_an_overview(project):
    assert _call("overview.get", {"id": project["project_id"]}) == {"folder": project, **EMPTY, "updated_at": None}


def test_the_lines_are_stored_in_order_as_the_users(project, monkeypatch):
    monkeypatch.setattr(overview.time, "time", lambda: 1_766_600_000.7)
    saved = _set(project["project_id"], question=["Do both cohorts\n show  the same rate?\u200b ", "", "  "],
                 decided=["GRCh38 for both", "Report carriers", "GRCh38 for both"])
    assert _texts(saved) == {**EMPTY, "question": ["Do both cohorts show the same rate?"],
                             "decided": ["GRCh38 for both", "Report carriers"]}
    assert {line["owner"] for section in overview.SECTIONS for line in saved[section]} == {"user"}
    assert saved["updated_at"] == 1_766_600_000 and saved["folder"] == project
    assert _call("overview.get", {"id": project["project_id"]}) == saved


def test_a_line_that_did_not_change_keeps_its_id(project, monkeypatch):
    clock = [100]
    monkeypatch.setattr(overview.time, "time", lambda: clock[0])
    first = _set(project["project_id"], now=["a", "b", "c"], open=["d"])
    ids = {line["text"]: line["id"] for section in overview.SECTIONS for line in first[section]}
    clock[0] = 200
    assert _set(project["project_id"], now=["a", "b", "c"], open=["d"]) == first  # nothing changed, the time too
    second = _set(project["project_id"], now=["c", "a", "b, but later"], decided=["d"])
    assert _texts(second) == {**EMPTY, "now": ["c", "a", "b, but later"], "decided": ["d"]}
    assert [line["id"] for line in second["now"][:2]] == [ids["c"], ids["a"]]
    assert second["now"][2]["id"] not in ids.values()
    assert second["decided"][0]["id"] == ids["d"]  # answered: moved to another section
    assert second["updated_at"] == 200


def test_a_line_of_athenas_becomes_the_users_when_it_is_edited_or_moved(project):
    pid = project["project_id"]
    _set(pid, now=["kept", "edited", "moved"])
    with pdb.connect_closing() as conn:
        conn.execute(f"UPDATE {overview.LINES} SET owner = 'athena'")
        conn.commit()
    saved = _set(pid, now=["kept", "edited by me"], decided=["moved"])
    assert [(line["text"], line["owner"]) for line in saved["now"] + saved["decided"]] == [
        ("kept", "athena"), ("edited by me", "user"), ("moved", "user")]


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
    for sections in ({"now": ["a"]}, None, []):
        assert server._methods["overview.set"](1, {"id": pid, "sections": sections})["error"]["code"] == 5063
    assert _call("overview.get", {"id": pid}) == before


def test_an_emptied_overview_is_as_one_never_written(project):
    _set(project["project_id"], now=["a"])
    assert _set(project["project_id"]) == {"folder": project, **EMPTY, "updated_at": None}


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
