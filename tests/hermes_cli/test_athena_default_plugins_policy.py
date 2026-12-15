"""P22 slice 06: in Athena the default-plugins preflight fetches nothing.

Upstream v0.23.5 installs the catalog's default plugins before the local gateway starts
(``hermes_cli.default_plugins``). Nothing is fetched where ``security.allow_lazy_installs`` is off, and
Athena turns it off in managed scope (athena ``client/profiles/managed-base.yaml``). These pin that the
policy reads the managed overlay: denied with Athena's managed config, allowed without one.
"""

import os
import textwrap
from pathlib import Path

import pytest

from hermes_cli import default_plugins
from hermes_yaml import safe_load


def _home(tmp_path: Path, monkeypatch, managed_yaml: str | None, user_yaml: str = "") -> Path:
    home = tmp_path / "home"
    home.mkdir()
    (home / "config.yaml").write_text(textwrap.dedent(user_yaml), encoding="utf-8")
    monkeypatch.delenv("HERMES_DISABLE_LAZY_INSTALLS", raising=False)
    if managed_yaml is None:
        monkeypatch.delenv("HERMES_MANAGED_DIR", raising=False)
    else:
        managed = tmp_path / "managed"
        managed.mkdir()
        (managed / "config.yaml").write_text(textwrap.dedent(managed_yaml), encoding="utf-8")
        monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    from hermes_cli import managed_scope

    managed_scope.invalidate_managed_cache()
    return home


def test_athena_managed_scope_denies_the_fetch(tmp_path, monkeypatch):
    home = _home(tmp_path, monkeypatch, "security:\n  allow_lazy_installs: false\n")
    assert default_plugins.fetch_policy(home) == "denied"
    assert default_plugins.fetch_allowed(home) is False


def test_a_profile_cannot_turn_it_back_on_under_managed_scope(tmp_path, monkeypatch):
    home = _home(tmp_path, monkeypatch, "security:\n  allow_lazy_installs: false\n",
                 user_yaml="security:\n  allow_lazy_installs: true\n")
    assert default_plugins.fetch_policy(home) == "denied"


def test_without_managed_scope_the_stock_default_allows_it(tmp_path, monkeypatch):
    home = _home(tmp_path, monkeypatch, None)
    assert default_plugins.fetch_policy(home) == "allowed"


@pytest.mark.skipif(not os.environ.get("ATHENA_REPO"), reason="needs an athena checkout (ATHENA_REPO)")
def test_athenas_own_managed_base_denies_the_fetch(tmp_path, monkeypatch):
    base = Path(os.environ["ATHENA_REPO"]) / "client" / "profiles" / "managed-base.yaml"
    doc = safe_load(base.read_text(encoding="utf-8"))
    assert doc["security"]["allow_lazy_installs"] is False
    home = _home(tmp_path, monkeypatch, base.read_text(encoding="utf-8"))
    assert default_plugins.fetch_policy(home) == "denied"
