"""Athena folders (F18 slice 05): a typed folder name becomes a directory name every system accepts.

The rules are the same on every system (a Profile's folders may be opened from Windows), so these run
everywhere; the directory is made for real to show this system accepts it too.
"""

from __future__ import annotations

import unicodedata

import pytest

from hermes_cli.athena_folder_names import FALLBACK_NAME, MAX_NAME_CHARS, numbered, safe_dir_name

WINDOWS_UNSAFE = set('<>:"/\\|?*')
RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(10)), *(f"LPT{i}" for i in range(10))}


def _windows_ok(name: str) -> bool:
    stem = name.split(".", 1)[0].rstrip(" ").upper()
    return (bool(name) and not (set(name) & WINDOWS_UNSAFE) and all(ord(c) >= 32 for c in name)
            and name[-1] not in " ." and stem not in RESERVED and len(name.encode("utf-8")) <= 255)


@pytest.mark.parametrize("typed", [
    "CON", "con", "Con.txt", "aux ", "NUL.tar.gz", "COM1", "lpt9", "COM¹",
    "a:b", "a/b", "a\\b", 'say "hi"', "what?", "x*y", "<tag>", "pipe|d",
    "trailing.", "trailing ", "trailing. . .", ".hidden", "   spaced   ",
    "line\nbreak", "tab\there", "bell\x07",
    "x" * 300, "é" * 300, "📁" * 100,
    "...", "///", "", "   ",
])
def test_every_typed_name_gives_a_name_windows_and_this_system_accept(typed, tmp_path):
    name = safe_dir_name(typed)
    assert _windows_ok(name), name
    assert len(name) <= MAX_NAME_CHARS + 1  # a reserved stem gets one "_"
    (tmp_path / name).mkdir()


@pytest.mark.parametrize("typed, expected", [
    ("Grant 2027", "Grant 2027"),
    ("CON", "CON_"),
    ("con.txt", "con_.txt"),
    ("a:b/c", "a-b-c"),
    ("trailing...", "trailing"),
    ("..hidden", "hidden"),
    ("Données 研究", "Données 研究"),
    ("...", FALLBACK_NAME),
    ("", FALLBACK_NAME),
])
def test_names_keep_what_they_can(typed, expected):
    assert safe_dir_name(typed) == expected


def test_a_name_is_nfc_whatever_form_it_was_typed_in():
    assert safe_dir_name(unicodedata.normalize("NFD", "Café")) == unicodedata.normalize("NFC", "Café")


def test_a_long_name_is_cut_and_still_takes_a_number():
    base = safe_dir_name("y" * 200)
    assert len(base) == MAX_NAME_CHARS
    second = numbered(base, 2)
    assert second.endswith(" 2") and len(second) == MAX_NAME_CHARS
    assert numbered(base, 1) == base


def test_a_numbered_name_is_still_safe():
    assert numbered("CON", 1) == "CON"  # the caller passes a safe base; 1 is the base itself
    assert numbered(safe_dir_name("CON"), 3) == "CON_ 3"
    assert _windows_ok(numbered(safe_dir_name("a. . ." + "b" * 70), 12))

