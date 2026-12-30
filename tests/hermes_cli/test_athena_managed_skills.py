"""A skill Athena turned off is not offered to the model.

Athena pins ``skills.disabled`` in the managed config (athena_shipper.tool_pins): every installed
skill whose entry is off. The pin stopped the skill from loading; the prompt still named it.
"""

from __future__ import annotations

import pytest

from agent.prompt_builder import build_skills_system_prompt, clear_skills_system_prompt_cache
from hermes_cli import managed_scope


@pytest.fixture
def athena(tmp_path, monkeypatch):
    """``write(managed, user)`` sets ``skills.disabled`` in each layer; None leaves the layer out."""
    home, managed = tmp_path / ".hermes", tmp_path / "managed"
    managed.mkdir()
    for name in ("literature", "hpc", "my-notes"):
        folder = home / "skills" / name
        folder.mkdir(parents=True)
        (folder / "SKILL.md").write_text(f"---\nname: {name}\ndescription: About {name}\n---\nBody\n", encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))

    def write(managed_off, user_off):
        pins = "athena:\n  brand: true\nagent:\n  coding_context: auto\n"
        if managed_off is not None:
            # The three keys as tool_pins writes them.
            pins += f"skills:\n  disabled: {managed_off}\n  external_dirs: []\n  project_discovery: false\n"
        (managed / "config.yaml").write_text(pins, encoding="utf-8")
        (home / "config.yaml").write_text(
            "skills: {}\n" if user_off is None else f"skills:\n  disabled: {user_off}\n", encoding="utf-8")
        managed_scope.invalidate_managed_cache()

    yield write
    managed_scope.invalidate_managed_cache()
    clear_skills_system_prompt_cache(clear_snapshot=True)


def _offered() -> set[str]:
    prompt = build_skills_system_prompt()
    return {name for name in ("literature", "hpc", "my-notes") if name in prompt}


def test_a_skill_that_athena_turned_off_is_not_named_in_a_new_chat(athena):
    athena("[hpc]", None)
    assert _offered() == {"literature", "my-notes"}


def test_a_new_chat_follows_the_managed_list_in_a_running_gateway(athena):
    athena("[]", None)
    assert _offered() == {"literature", "hpc", "my-notes"}
    athena("[hpc, literature]", None)
    assert _offered() == {"my-notes"}
    athena("[literature]", None)
    assert _offered() == {"hpc", "my-notes"}


def test_a_skill_the_user_turned_off_stays_off(athena):
    athena(None, "[my-notes]")
    assert _offered() == {"literature", "hpc"}
