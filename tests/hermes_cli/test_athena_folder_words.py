"""F24 slice 02: what the gateway tells the user calls a project a project; "folder" is only the folder on disk.

Reads the text out of the modules whose errors reach the Desktop. The Desktop's own text is checked the same way by
``apps/desktop/src/athena/folders/project-words.test.ts``. What the agent reads (the context file, the notes and the
``desktop_project`` tool: ``athena_folder_context``, ``_notes``, ``_agent``) is not checked here, and neither is
``athena_folder_place``: each line of it is about the folder on disk the user typed or picked."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MODULES = [
    "hermes_cli/athena_folders.py",
    "hermes_cli/athena_folders_location.py",
    "hermes_cli/athena_folder_convert.py",
    "hermes_cli/athena_folder_files.py",
    "hermes_cli/athena_folder_instructions.py",
    "hermes_cli/athena_folder_texts.py",
    "hermes_cli/athena_overview.py",
    "tui_gateway/methods_folders.py",
]
DISK_FOLDER = re.compile(
    r"\bproject's folder\b|\bproject folders?\b|\bwhose folder\b|\b(?:an existing|a|its one|no) folder\b"
    r"|\bthis folder belongs to\b", re.IGNORECASE)
"""What "folder" may mean: the folder on disk."""


def says_folder(text: str) -> bool:
    return "folder" in DISK_FOLDER.sub("", text).lower()


def shown_text(source: str) -> list[str]:
    """Strings with a space in them, ``{}`` for each value; not docstrings, SQL or what goes to the log."""
    found: list[str] = []

    def visit(node: ast.AST) -> None:
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            return  # a docstring
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in (
                "debug", "info", "warning", "execute", "executemany"):
            return
        if isinstance(node, ast.JoinedStr):
            text = "".join(str(v.value) if isinstance(v, ast.Constant) else "{}" for v in node.values)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            text = node.value
        else:
            for child in ast.iter_child_nodes(node):
                visit(child)
            return
        if " " in text.strip() and "CREATE TABLE" not in text:
            found.append(text)

    visit(ast.parse(source))
    return found


@pytest.mark.parametrize("module", MODULES)
def test_no_message_says_folder_for_a_project(module):
    assert [t for t in shown_text((ROOT / module).read_text(encoding="utf-8")) if says_folder(t)] == []


def test_the_check_finds_the_old_words():
    source = '"""Doc folder."""\ndef f(p):\n    """A folder."""\n    raise ValueError(f"No such file in this folder: {p}")\n'
    assert [t for t in shown_text(source) if says_folder(t)] == ["No such file in this folder: {}"]
    assert not says_folder("The project's folder is missing: {}")
