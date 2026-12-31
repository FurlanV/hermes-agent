"""Athena projects (F39 slice 12): what is in a folder on this computer, and where its repository stands beside its other
copies."""

from __future__ import annotations

import os
import subprocess
import sys

import pytest

from hermes_cli import athena_folder_listing as listing
from hermes_cli.athena_folder_places import git_now
from tests.hermes_cli.test_athena_chat_project import _git, _repo

posix = pytest.mark.skipif(sys.platform == "win32", reason="names and links as on macOS and Linux")


@pytest.fixture
def put(tmp_path):
    root = tmp_path / "study"
    root.mkdir()

    def write(path: str, text: str = "x"):
        file = root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        return str(root)

    return write


def _kinds(path, **limits):
    found, more = listing.list_place(path, **limits)
    return {entry.path: (entry.kind, entry.more) for entry in found}, more


def test_names_sizes_and_dates_come_nearest_the_top_first(put):
    put("raw/2024/counts.csv", "a,b\n")
    root = put("notes.md", "four")
    os.utime(os.path.join(root, "notes.md"), (1_700_000_000, 1_700_000_000))
    found, more = listing.list_place(root)
    assert more == ""
    assert [entry.path for entry in found] == ["notes.md", "raw", "raw/2024", "raw/2024/counts.csv"]
    assert found[0].to_dict() == {"path": "notes.md", "kind": "file", "size": 4, "modified": 1_700_000_000,
                                  "more": False, "exact": True}
    assert (found[1].kind, found[1].size, found[1].more) == ("folder", None, False)


def test_a_folder_below_the_fourth_level_is_named_and_not_opened(put):
    root = put("a/b/c/d/deep.txt")
    assert _kinds(root)[0] == {"a": ("folder", False), "a/b": ("folder", False), "a/b/c": ("folder", False),
                               "a/b/c/d": ("folder", True)}


def test_a_folder_with_many_files_gives_the_first_part(put):
    put("a/1.txt")
    put("a/2.txt")
    root = put("b/3.txt")
    kinds, more = _kinds(root, names=3)
    assert more == "names"
    assert kinds == {"a": ("folder", True), "b": ("folder", True), "a/1.txt": ("file", False)}
    assert _kinds(root, names=5)[1] == ""
    assert _kinds(root, seconds=-1) == ({}, "time")


def test_what_is_hidden_or_made_again_is_left_out_but_a_secret_file_is_named(put):
    for path in (".git/config", ".cache/x", ".DS_Store", ".gitignore", "node_modules/p/i.js", "app/__pycache__/m.pyc"):
        put(path)
    root = put(".env", "KEY=1")
    kinds, _ = _kinds(root)
    assert kinds == {".env": ("file", False), "app": ("folder", False)}


def test_a_repository_inside_the_folder_is_known_by_its_git(put):
    put("tool/.git/HEAD")
    assert _kinds(put("tool/run.py"))[0] == {"tool": ("repository", False), "tool/run.py": ("file", False)}


@posix
def test_a_link_is_named_and_not_followed(put, tmp_path):
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "elsewhere" / "secret.csv").touch()
    root = put("a.txt")
    os.symlink(tmp_path / "elsewhere", os.path.join(root, "out"))
    assert _kinds(root)[0] == {"a.txt": ("file", False), "out": ("link", False)}


@posix
def test_a_folder_that_may_not_be_opened_does_not_stop_the_rest(put):
    root = put("closed/x.txt")
    put("open/y.txt")
    os.chmod(os.path.join(root, "closed"), 0)
    try:
        kinds, _ = _kinds(root)
    finally:
        os.chmod(os.path.join(root, "closed"), 0o700)
    assert kinds == {"closed": ("folder", True), "open": ("folder", False), "open/y.txt": ("file", False)}
    with pytest.raises(OSError):
        listing.list_place(os.path.join(root, "gone"))


@posix
def test_any_name_a_disk_can_hold_is_text(put):
    root = put("two\nlines 'and' \"quotes\".txt")
    try:
        open(os.fsencode(root) + b"/caf\xe9.txt", "w").close()
    except OSError:
        pass  # macOS keeps no such name
    found, _ = listing.list_place(root)
    for entry in found:
        entry.path.encode()
    assert "two\nlines 'and' \"quotes\".txt" in {entry.path for entry in found if entry.exact}
    assert listing._shown("caf\udce9.txt") == ("caf\\udce9.txt", False)


@pytest.mark.parametrize("path", [".env", ".ENV", "app/.env.local", "x\\.env.prod", "prod.env", ".envrc", "id_rsa",
                                  "keys/id_ed25519.old", "server.pem", "a.kdbx", ".netrc", ".ssh/config"])
def test_a_name_that_likely_holds_a_secret(path):
    assert listing.looks_secret(path)


@pytest.mark.parametrize("path", [".env.example", "id_rsa.pub", "environment.yml", "env", "id_table.csv", "notes.md"])
def test_a_name_that_only_looks_near_one(path):
    assert not listing.looks_secret(path)


# ── two copies of one repository ─────────────────────────────────────────────


def _head(folder):
    return subprocess.run(["git", "-C", folder, "rev-parse", "HEAD"], check=True, capture_output=True,
                          text=True).stdout.strip()


@pytest.fixture
def copies(tmp_path):
    first = tmp_path / "first"
    first.mkdir()
    _repo(str(first))
    _git(str(tmp_path), "clone", "-q", str(first), str(tmp_path / "second"))
    return str(first), str(tmp_path / "second")


def test_a_copy_that_has_the_others_commit_counts_both_ways(copies):
    first, second = copies
    _git(first, "commit", "--allow-empty", "-m", "more")
    now = git_now(first, [_head(second)])
    assert now["beside"] == {_head(second): [1, 0]}
    assert (now["branch"], now["head"], now["shallow"], now["changed"]) == ("main", _head(first), False, 0)
    assert now["committed_at"] > 1_700_000_000
    _git(second, "fetch", "-q")
    assert git_now(second, [_head(first)])["beside"] == {_head(first): [0, 1]}


def test_a_copy_that_lacks_the_others_commit_says_so_and_fetches_nothing(copies):
    first, second = copies
    _git(first, "commit", "--allow-empty", "-m", "more")
    assert git_now(second, [_head(first)])["beside"] == {_head(first): None}
    assert git_now(second, ["--upload-pack=x", "HEAD", ""])["beside"] == {}


def test_what_the_user_changed_is_counted_and_no_program_of_the_repository_runs(copies, tmp_path):
    first, _ = copies
    ran = tmp_path / "ran"
    for name in ("a.txt", "b.txt"):
        with open(os.path.join(first, name), "w") as file:
            file.write("x")
    _git(first, "add", "a.txt")
    _git(first, "commit", "-m", "a")
    _git(first, "config", "filter.odd.clean", f"touch {ran}; cat")
    _git(first, "config", "core.fsmonitor", f"touch {ran}")
    # Of the same size: only reading it through the filter tells git that it changed.
    with open(os.path.join(first, "a.txt"), "w") as file:
        file.write("y")
    with open(os.path.join(first, ".gitattributes"), "w") as file:
        file.write("* filter=odd\n")
    assert git_now(first, [])["changed"] == 3
    assert not ran.exists()


def test_a_detached_head_no_remote_no_commit_and_no_repository(copies, tmp_path):
    first, second = copies
    _git(second, "checkout", "-q", "--detach")
    assert (git_now(second, [])["branch"], git_now(second, [])["head"]) == ("", _head(second))
    assert git_now(first, [])["remote"] == ""
    empty, plain = tmp_path / "empty", tmp_path / "plain"
    empty.mkdir()
    plain.mkdir()
    _git(str(empty), "init", "-b", "main")
    now = git_now(str(empty), [_head(first)])
    assert (now["head"], now["committed_at"], now["beside"]) == ("", None, {})
    assert git_now(str(plain), []) is None


def test_a_copy_with_only_the_last_commits_says_that_it_lacks_old_ones(copies, tmp_path):
    first, _ = copies
    _git(first, "commit", "--allow-empty", "-m", "more")
    _git(str(tmp_path), "clone", "-q", "--depth", "1", f"file://{first}", str(tmp_path / "third"))
    assert git_now(str(tmp_path / "third"), [])["shallow"] is True
