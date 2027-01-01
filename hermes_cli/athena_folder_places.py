"""Athena projects (F39 slice 04): the folders and repositories of a project, on this computer and elsewhere.

A project has its main folder (``hermes_cli/athena_folders.py``) and, while the Project section is on
(:func:`hermes_cli.athena_chat_project.section_on`), more of them: folders on this computer, which hermes keeps in
``project_folders``, folders on the HPC and projects on Expedition. The plugin ``athena_projects`` writes what the user
adds; its table :data:`LOCATIONS` is only read here.

- :func:`places_of` lists them, and :func:`context_lines` says them to a chat in the project, for the context file or
  the system prompt (``hermes_cli/athena_folder_sync.py``). A chat is told where a folder is, never that it may do
  something there: what is allowed is decided where the command runs.
- :func:`look` says what a folder on this computer is as a further folder of a project, before the user adds it. Only
  names are read, so a file that OneDrive keeps online stays there. Nothing is written.
- :func:`git_now` says where a repository stands beside its other copies, for the project's list of files.
- :func:`cluster_place` gives the folder a session on the HPC starts in when the chat did not name one.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import urlsplit, urlunsplit

LOCATIONS = "athena_work_locations"
LAPTOP, HPC, EXPEDITION = "laptop", "hpc", "expedition"
MAX_NAMES = 200
"""Most names :func:`look` gives of what is in a folder."""
MAX_CONTEXT_CHARS = 4_000
"""Most characters of the list a chat is given, so the file list keeps most of the context file."""
_PLACE_WORDS = {LAPTOP: "On this computer", HPC: "On the HPC", EXPEDITION: "On Expedition"}


@dataclass(frozen=True)
class Place:
    """One folder of a project. ``path`` of an Expedition project is its id, and ``label`` its name."""

    place: str
    path: str
    label: str = ""
    holds: str = ""
    """What the user said it holds: ``code``, ``data``, ``documents`` or ``mixed``."""
    main_folder: bool = False
    """The project's own folder, where its files are."""
    copy_of: str = ""
    """The path of the main copy, for another copy of the same code."""


def _rows(conn, project_id: str) -> list[Any]:
    made = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (LOCATIONS,)).fetchone()
    if made is None:
        return []
    return conn.execute(f"SELECT id, place, path, label, holds, is_main, same_as FROM {LOCATIONS} WHERE project_id = ? "
                        "ORDER BY rowid", (project_id,)).fetchall()


def _main_copies(rows: list[Any]) -> dict[str, str]:
    """The path of the main copy by the id of each other copy of its repository."""
    group = {row["id"]: row["same_as"] or row["id"] for row in rows}
    main = {group[row["id"]]: row for row in rows if row["is_main"]}
    return {row["id"]: main[group[row["id"]]]["path"] for row in rows
            if group[row["id"]] in main and main[group[row["id"]]]["id"] != row["id"]}


def places_of(conn, project_id: str) -> list[Place]:
    """The project's folders: the main one, the others on this computer, then those elsewhere in the order they were
    added."""
    from hermes_cli import projects_db as pdb
    project = pdb.get_project(conn, project_id)
    if project is None:
        return []
    rows = _rows(conn, project_id)
    copy_of = _main_copies(rows)
    said = {(row["place"], row["path"]): row for row in rows}

    def one(place: str, path: str, row: Optional[Any], main: bool = False) -> Place:
        if row is None:
            return Place(place, path, main_folder=main)
        return Place(place, path, str(row["label"] or ""), str(row["holds"] or ""), main, copy_of.get(row["id"], ""))

    here = [one(LAPTOP, f.path, said.get((LAPTOP, f.path)), f.path == project.primary_path) for f in project.folders]
    return here + [one(row["place"], row["path"], row) for row in rows if row["place"] != LAPTOP]


# ── what a chat is told ───────────────────────────────────────────────────────


def _line(place: Place) -> str:
    from hermes_cli.athena_folder_context import _code
    where = f'the project "{place.label}" ({_code(place.path)})' if place.place == EXPEDITION else _code(place.path)
    notes = [note for note in ("the project's main folder" if place.main_folder else "",
                               place.holds if place.holds in ("code", "data", "documents") else "",
                               f"another copy of the code in {_code(place.copy_of)}, which is the main one"
                               if place.copy_of else "") if note]
    return f"- {_PLACE_WORDS[place.place]}: {where}" + (f" ({'; '.join(notes)})" if notes else "")


def context_lines(conn, project_id: str) -> list[str]:
    """The section on the project's folders, for a chat in it. Empty for a project with its main folder alone, and with
    the Project section off."""
    from hermes_cli.athena_chat_project import section_on
    from hermes_cli.athena_folder_context import defuse
    if not section_on():
        return []
    places = [place for place in places_of(conn, project_id) if place.place in _PLACE_WORDS]
    if len(places) < 2:
        return []
    lines, used, left_out = [], 0, 0
    for place in places:
        shown, _changed = defuse(_line(place))
        if not shown or used + len(shown) + 1 > MAX_CONTEXT_CHARS:
            left_out += 1
            continue
        lines.append(shown)
        used += len(shown) + 1
    text = ["## Where this project lives", "", "The user put these folders in the project:", "", *lines]
    if left_out:
        text += ["", f"{left_out} more are on the project's page."]
    if any(place.place != LAPTOP for place in places):
        text += ["", "What is on the HPC or on Expedition is not on this computer: the file tools and the terminal here "
                     "cannot open it. Use the HPC tools or the Expedition tools for it, when this chat has them."]
    if any(place.place == HPC for place in places):
        text += ["A session on the HPC that is opened without a working directory starts in the project's folder there."]
    return [*text, ""]


# ── the folder of a session on the HPC ────────────────────────────────────────


def cluster_place(cwd: str, wanted: str = "") -> Optional[dict[str, Any]]:
    """For a chat that works in ``cwd``: its project and the folder a session on the HPC starts in, as
    ``{"project": {"id", "name"}, "folder"}``. The folder is the main copy of a repository, else the first one added;
    with ``wanted``, a path there, it is the folder of the project that holds that path. ``None`` for a chat of no
    project, for a project with no such folder, and with the Project section off."""
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_chat_project import project_of, section_on
    if not cwd or not section_on() or not pdb.projects_db_path().exists():
        return None
    with pdb.connect_closing() as conn:
        project_id = project_of(conn, cwd)
        there = [p for p in places_of(conn, project_id) if p.place == HPC] if project_id is not None else []
        if wanted:
            there = [p for p in there if f"{wanted.rstrip('/')}/".startswith(f"{p.path}/")]
        if not there:
            return None
        first = next((p for p in there if not p.copy_of), there[0])
        return {"project": {"id": project_id, "name": pdb.get_project(conn, project_id).name}, "folder": first.path}


# ── a folder on this computer, before it is added ─────────────────────────────


def clean_remote(url: str) -> str:
    """A repository's address without the name, password or token it may hold; an ``ssh`` one keeps the name, which
    git needs there."""
    url = url.strip()
    if not re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", url):
        return url  # a path, or user@host:path, which has no place for a password
    try:
        parts = urlsplit(url)
        host = parts.netloc.rpartition("@")[2]
    except ValueError:
        return ""
    name = parts.username if parts.scheme in ("ssh", "git+ssh") else None
    return urlunsplit((parts.scheme, f"{name}@{host}" if name else host, parts.path, "", ""))


def git_of(path: str) -> Optional[dict[str, str]]:
    """The repository whose top folder is ``path``: ``remote`` (without a password), ``branch`` and ``head``, each empty
    when there is none. ``None`` for any other folder."""
    from hermes_cli.athena_folder_place import same_place
    from tui_gateway.git_probe import run_git
    top = run_git(path, "rev-parse", "--show-toplevel")
    if not top or not same_place(top, path):
        return None
    remotes = run_git(path, "remote").splitlines()
    name = "origin" if "origin" in remotes else (remotes or [""])[0]
    remote = run_git(path, "config", "--get", f"remote.{name}.url") if name else ""
    return {"remote": clean_remote(remote), "branch": run_git(path, "symbolic-ref", "--short", "-q", "HEAD"),
            "head": run_git(path, "rev-parse", "-q", "--verify", "HEAD")}


def _ask(path: str, *args: str, env: Optional[dict[str, str]] = None, seconds: float = 3.0) -> Optional[tuple[int, str]]:
    """What git answered, with its exit code. ``None`` when it did not in time, or is not here."""
    from hermes_cli._subprocess_compat import NO_LAZY_FETCH_ENV, bounded_probe_run, noninteractive_git_env
    done = bounded_probe_run(["git", "-C", path, *args], timeout=seconds,
                             env={**(env or noninteractive_git_env()), **NO_LAZY_FETCH_ENV})
    return None if done is None else (done.returncode, (done.stdout or "").strip())


def _changed(path: str) -> Optional[int]:
    """How many files of the repository changed since its last commit; ``None`` when that cannot be known. A repository
    may name programs that git runs while it compares, so they are turned off, or the question is not asked."""
    from hermes_cli._subprocess_compat import noninteractive_repo_git_env
    env = noninteractive_repo_git_env(path)
    told = _ask(path, "status", "--porcelain", "--no-renames", env=env, seconds=5.0) if env is not None else None
    return len(told[1].splitlines()) if told is not None and told[0] == 0 else None


def _beside(path: str, commit: str) -> Optional[dict[str, Optional[list[int]]]]:
    """``commit`` beside the commit this copy is at: how many commits this copy has that it lacks, and how many it has
    that this copy lacks. ``None`` for them when this copy does not have ``commit``; nothing when git did not answer."""
    there = _ask(path, "cat-file", "-e", f"{commit}^{{commit}}")
    if there is None:
        return None
    if there[0] != 0:
        return {commit: None}
    counted = _ask(path, "rev-list", "--left-right", "--count", f"HEAD...{commit}")
    counts = counted[1].split() if counted is not None and counted[0] == 0 else []
    return {commit: [int(count) for count in counts]} if len(counts) == 2 else None


def git_now(path: str, commits: list[str]) -> Optional[dict[str, Any]]:
    """The repository at ``path`` as it is now: what :func:`git_of` says, ``committed_at``, how many files ``changed``
    since, whether it is ``shallow`` (it lacks old commits), and :func:`_beside` for each of ``commits``, the commits its
    other copies are at. Nothing is fetched. ``None`` for a folder that is no repository."""
    git = git_of(path)
    if git is None:
        return None
    last = _ask(path, "rev-list", "-1", "--timestamp", "HEAD") if git["head"] else None
    committed = last[1].partition(" ")[0] if last is not None and last[0] == 0 else ""
    shallow = _ask(path, "rev-parse", "--is-shallow-repository")
    beside: dict[str, Optional[list[int]]] = {}
    for commit in commits if git["head"] else []:
        if re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", commit):
            beside.update(_beside(path, commit) or {})
    return {**git, "committed_at": int(committed) if committed.isdigit() else None, "changed": _changed(path),
            "shallow": shallow is None or shallow[1] != "false", "beside": beside}


def _names(path: str) -> list[str]:
    """Names in the folder, a folder's with ``/`` at its end; at most :data:`MAX_NAMES`. Raises ``OSError``."""
    from hermes_cli.athena_folder_place import SYSTEM_LITTER
    names: list[str] = []
    with os.scandir(path) as entries:
        for entry in entries:
            if entry.name not in SYSTEM_LITTER:
                names.append(entry.name + ("/" if entry.is_dir() else ""))
            if len(names) == MAX_NAMES:
                break
    return sorted(names)


def _refused(conn, path: str, project_id: str) -> str:
    """Why ``path`` cannot be a further folder of the project; ``""`` when it can."""
    from hermes_cli import athena_folder_place as afp
    from hermes_cli import projects_db as pdb
    from hermes_cli.athena_folders_location import expand_location, location_for_new_folder
    project = pdb.get_project(conn, project_id) if project_id else None
    if project is not None and any(afp.same_place(path, folder.path) for folder in project.folders):
        return "This folder is already in the project."
    refusal = afp.refusal(conn, path, expand_location(location_for_new_folder().location), exclude=project_id)
    return refusal.line if refusal is not None else ""


def look(conn, typed: str, project_id: str = "") -> dict[str, Any]:
    """What the folder ``typed`` is, for the project it may be added to (none while the project is being made):
    ``state`` is ``ok``, ``read_only``, ``missing`` or ``refused``, and ``line`` says why it is not ``ok``. ``path``,
    ``names`` and ``git`` say what is there, ``chats`` how many chats would come to the project with it."""
    from hermes_cli import athena_folder_place as afp
    from hermes_cli.athena_chat_project import chats_that_change
    found: dict[str, Any] = {"state": "refused", "line": "", "path": typed, "names": [], "git": None, "chats": 0}
    path = afp.full_path(typed)
    if path is None or "\x00" in path:
        return {**found, "line": afp.check_path(conn, typed, "").line}
    if os.path.islink(path) or os.path.isjunction(path):
        path = os.path.realpath(path)
    found["path"] = path
    if not os.path.isdir(path):
        there = os.path.lexists(path)
        return {**found, "state": "refused" if there else "missing",
                "line": "This is a file, not a folder." if there else "There is no folder here."}
    if line := _refused(conn, path, project_id):
        return {**found, "line": line}
    try:
        names = _names(path)
    except OSError:
        return {**found, "line": "Athena may not open this folder."}
    writable = os.access(path, os.W_OK | os.X_OK)
    return {**found, "names": names, "git": git_of(path), "chats": chats_that_change(conn, project_id, add=path),
            "state": "ok" if writable else "read_only", "line": "" if writable else "Athena cannot write here."}
