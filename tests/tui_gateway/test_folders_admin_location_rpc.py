"""Athena folders (F18 slice 29): the gateway with a location an administrator locked."""

from __future__ import annotations

import json

import pytest

from hermes_cli import managed_scope
from tui_gateway import server


@pytest.fixture(autouse=True)
def _locked(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text(  # JSON is YAML
json.dumps({"athena": {"folders": {"location": "~/Locked"}}}))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    managed_scope.invalidate_managed_cache()
    yield home
    managed_scope.invalidate_managed_cache()


def _result(method, params=None):
    resp = server._methods[method](1, params or {})
    assert "error" not in resp, resp.get("error")
    return resp["result"]


def test_location_says_locked_by_the_administrator(_locked):
    loc = _result("folders.location")
    assert (loc["location"], loc["source"], loc["locked"]) == ("~/Locked", "admin", True)


def test_set_location_is_refused(tmp_path):
    resp = server._methods["folders.set_location"](1, {"location": str(tmp_path / "x")})
    assert resp["error"]["code"] == 5063 and resp["error"]["data"]["reason"] == "location_locked"
    assert _result("folders.location")["location"] == "~/Locked"


def test_a_direct_create_elsewhere_is_refused_and_the_locked_place_is_used(tmp_path, _locked):
    resp = server._methods["folders.create"](1, {"name": "A", "location": str(tmp_path / "Elsewhere")})
    assert resp["error"]["data"]["reason"] == "location_locked"
    assert _result("projects.list")["projects"] == []
    made = _result("folders.create", {"name": "A"})["folder"]
    assert made["path"] == str(_locked / "Locked" / "A")
