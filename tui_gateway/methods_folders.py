"""Athena folders RPC surface (``folders.*``, F18): managed project folders. Also a project's overview (``overview.*``,
F37 slice 28).

An addition beside ``methods_projects.py``; no ``projects.*`` handler changes. The work is in
``hermes_cli/athena_folders.py`` so the agent's ``desktop_project`` tool makes the same folders.
Bodies are rebound onto server.py's globals at install (method_ctx.bind_module), so every name
here carries a ``_folders`` prefix.
"""

from __future__ import annotations

from .method_ctx import HandlerRegistry, bind_module

_registry = HandlerRegistry()
method = _registry.method

# The projects RPCs' codes: generic failure / invalid argument (the location error included).
_FOLDERS_E_FAILED, _FOLDERS_E_ARG = 5061, 5063
_FOLDERS_NOT_MANAGED_PARAMS = ("folders", "primary_path", "slug", "board_slug")
_FOLDERS_UPDATE_FIELDS = ("name", "description", "icon", "color", "board_slug")


def _folders_method(name: str):
    """Register a ``folders.*`` RPC: profile-scoped, with a projects DB connection, and the error mapping
    of ``projects.*`` plus ``error.data`` for an unusable folders location."""
    def decorator(fn):
        @method(name)
        @_registry.profile_scoped
        def handler(rid, params: dict) -> dict:
            from hermes_cli import athena_folders as af
            from hermes_cli import projects_db as pdb
            try:
                with pdb.connect_closing() as conn:
                    return _ok(rid, fn(params, af, conn))
            except ValueError as e:  # the folders' own errors (location, missing disk folder, ...) carry data
                data = e.data() if callable(getattr(e, "data", None)) else None
                return _err(rid, _FOLDERS_E_ARG, str(e), data=data)
            except Exception as e:
                return _err(rid, _FOLDERS_E_FAILED, str(e))
        return handler
    return decorator


def _folders_write_context(conn, project_id: str) -> None:
    """Write the folder's ``.hermes.md`` again from the store (F18 slice 10); only in an Athena install with row
    F18 on (``hermes_cli/athena_folder_sync.py``). Never fails the request: the hooks write it again before a chat."""
    try:
        from hermes_cli.athena_folder_sync import rewrite_folder
        rewrite_folder(conn, project_id)
    except Exception:  # health: allow BLE001 -- the folder change itself succeeded
        import logging
        logging.getLogger(__name__).warning("folder context file not written for %s", project_id, exc_info=True)


@_folders_method("folders.create")
def _(params, af, conn) -> dict:
    given = [key for key in _FOLDERS_NOT_MANAGED_PARAMS if params.get(key)]
    if given:
        raise ValueError(f"A project made here takes no {', '.join(given)}: Athena makes its one folder")
    project, folder = af.make_managed_folder(
        conn, str(params.get("name") or ""), location=params.get("location") or None, path=params.get("path") or None,
        description=params.get("description"), icon=params.get("icon"), color=params.get("color"),
        use=bool(params.get("use")))
    _folders_write_context(conn, folder.project_id)
    return {"project": project.to_dict(), "folder": folder.to_dict()}


@_folders_method("folders.check")
def _(params, af, conn) -> dict:
    """Where ``folders.create`` would make the project's folder, and the line the new-project dialog shows for it
    (F37 slice 32). Makes nothing. A location that cannot be used is an answer here, not an error."""
    from hermes_cli import athena_folder_place as place
    from hermes_cli.athena_folders_location import FolderLocationError, resolve_location
    name, path, current = str(params.get("name") or "").strip(), params.get("path") or None, resolve_location()
    answer = {"location": current.location, "location_path": current.path, "locked": current.locked}
    if not name and not path:
        return {**answer, "state": "no_name", "ok": False, "path": "", "line": ""}
    try:
        _, found = af.check_new(conn, name, path)
    except FolderLocationError as e:
        return {**answer, "state": e.reason, "ok": False, "path": str(path or ""), "line": str(e)}
    return {**answer, "state": found.state, "ok": found.ok, "path": place.shown(found.path), "line": found.line}


@_folders_method("folders.update")
def _(params, af, conn) -> dict:
    """``projects.update``'s change (F18 slice 28), then the folder's context file with the new name. Only the
    store changes: the disk folder keeps the name it was made with, so the chats under it stay the folder's."""
    from hermes_cli import projects_db as pdb
    project = pdb.get_project(conn, str(params.get("id") or ""))
    if project is None:
        raise ValueError("no such project")
    pdb.update_project(conn, project.id, **{key: params.get(key) for key in _FOLDERS_UPDATE_FIELDS})
    _folders_write_context(conn, project.id)
    return {"project": pdb.get_project(conn, project.id).to_dict()}


@_folders_method("folders.location")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_folders_location import resolve_location
    return resolve_location().to_dict()


@_folders_method("folders.set_location")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_folders_location import set_user_location
    return set_user_location(params.get("location")).to_dict()


@_folders_method("folders.list")
def _(params, af, conn) -> dict:
    return {"folders": [f.to_dict() for f in af.project_folders(conn)]}


# ── a managed folder's files (F18 slices 08, 09, 30) ──────────────────────────


def _folders_require(af, conn, params: dict):
    """The folder of the project ``params['id']``: a managed one, or the user's own (``had_files``)."""
    folder = af.project_folder(conn, str(params.get("id") or ""))
    if folder is None:
        raise ValueError("This project has no folder.")
    return folder


def _folders_queue_texts(conn, folder, paths) -> None:
    """Convert the folder's new documents to markdown in the background (F18 slice 15); only in an Athena install
    with row F18 on. Never fails or holds the request."""
    try:
        from hermes_cli.athena_folder_sync import queue_texts
        queue_texts(conn, folder, paths)
    except Exception:  # health: allow BLE001 -- the files were added; their text copies are made later
        import logging
        logging.getLogger(__name__).warning("folder text conversion not queued for %s", folder.path, exc_info=True)


def _folders_note_uploads(conn, folder, paths) -> None:
    """Record the files just uploaded, for the chats open in the folder (F18 slice 12: they are told on their next
    message); only in an Athena install with row F18 on. Never fails the request."""
    try:
        from hermes_cli.athena_folder_sync import context_files_on
        if paths and context_files_on():
            from hermes_cli.athena_folder_notes import record_uploads
            record_uploads(conn, folder.project_id, paths)
    except Exception:  # health: allow BLE001 -- the files were added; an open chat still finds them in files/
        import logging
        logging.getLogger(__name__).warning("folder uploads not recorded for %s", folder.path, exc_info=True)


def _folders_text_infos(conn, folder, listed) -> dict:
    """Each listed file's text copy as the folder page shows it (F18 slice 15); empty unless Athena's folders are on."""
    from hermes_cli.athena_folder_sync import context_files_on
    if conn is None or folder.had_files or not context_files_on():
        return {}
    from hermes_cli import athena_folder_text_jobs as jobs
    from hermes_cli import athena_folder_texts as texts
    return texts.file_infos(conn, folder, listed, jobs.converting(folder.path))


def _folders_files_payload(folder, files=None, conn=None) -> dict:
    """``{folder, status, files}``: ``status`` is ``missing`` when the disk folder is gone (no files then; nothing
    is made at its path), else ``ok`` with every file under ``files/`` (made again if only it was missing). With
    ``conn``, in an Athena install with row F18 on, each document also has ``text``: its markdown copy's state."""
    from hermes_cli import athena_folder_files as aff
    if not aff.disk_folder_present(folder.path):
        return {"folder": folder.to_dict(), "status": "missing", "files": []}
    more = False
    if folder.had_files:
        listed, more = aff.list_own_files(folder.path)
    else:
        listed = aff.list_files(folder.path) if files is None else files
    infos = _folders_text_infos(conn, folder, listed)
    return {"folder": folder.to_dict(), "status": "ok", "more": more,
            "files": [{**f.to_dict(), **({"text": infos[f.path]} if infos.get(f.path) else {})} for f in listed]}


def _folders_scan(conn, folder) -> None:
    """Look at the folder's files/ for files arranged by hand (F18 slice 31): convert, move or remove their markdown
    copies (conversions in the background), then write the context file if that changed it. Never fails the list."""
    try:
        from hermes_cli.athena_folder_sync import scan
        if scan(conn, folder):
            _folders_write_context(conn, folder.project_id)
    except Exception:  # health: allow BLE001 -- the list itself is still answered
        import logging
        logging.getLogger(__name__).warning("folder files not scanned for %s", folder.path, exc_info=True)


@_folders_method("folders.files.list")
def _(params, af, conn) -> dict:
    folder = _folders_require(af, conn, params)
    _folders_scan(conn, folder)
    return _folders_files_payload(folder, conn=conn)


@_folders_method("folders.prepare")
def _(params, af, conn) -> dict:
    """Before a chat moves into the folder (F18 slice 32): scan files/ and write the context file again, as before a
    new chat (``on_session_open``), so a prompt rebuilt from the new working folder reads it as it is now."""
    folder = _folders_require(af, conn, params)
    _folders_scan(conn, folder)
    _folders_write_context(conn, folder.project_id)
    return _folders_files_payload(folder, conn=conn)


@_folders_method("folders.files.add")
def _(params, af, conn) -> dict:
    from hermes_cli import athena_folder_files as aff
    folder = _folders_require(af, conn, params)
    paths = params.get("paths")
    if not isinstance(paths, list) or not paths or not all(isinstance(p, str) for p in paths):
        raise ValueError("paths must be a non-empty list of full paths")
    result = aff.add_files(folder.path, paths, folder.had_files)
    _folders_queue_texts(conn, folder, [f.path for f in result.added])
    _folders_write_context(conn, folder.project_id)
    _folders_note_uploads(conn, folder, [f.path for f in result.added])
    return {**_folders_files_payload(folder, conn=conn), **result.to_dict()}


@_folders_method("folders.files.remove")
def _(params, af, conn) -> dict:
    from hermes_cli import athena_folder_files as aff
    folder = _folders_require(af, conn, params)
    if folder.had_files:
        raise aff.FolderFileError("Athena deletes no file of a project's folder that had files before the project. "
                                  "Delete it yourself, on your disk.", reason="own_folder", path=folder.path)
    from hermes_cli.athena_folder_texts import remove_text
    path = str(params.get("path") or "")
    aff.remove_file(folder.path, path)
    remove_text(conn, folder.project_id, folder.path, path)
    _folders_write_context(conn, folder.project_id)
    return _folders_files_payload(folder, conn=conn)


# ── a managed folder's instructions (F18 slice 11) ────────────────────────────


def _folders_instructions_payload(conn, folder) -> dict:
    from hermes_cli.athena_folder_instructions import instructions_view
    return {"folder": folder.to_dict(), **instructions_view(conn, folder.project_id)}


@_folders_method("folders.instructions.get")
def _(params, af, conn) -> dict:
    return _folders_instructions_payload(conn, _folders_require(af, conn, params))


@_folders_method("folders.instructions.set")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_folder_instructions import set_instructions
    folder = _folders_require(af, conn, params)
    set_instructions(conn, folder.project_id, params.get("instructions"))
    _folders_write_context(conn, folder.project_id)
    return _folders_instructions_payload(conn, folder)


# ── a project's overview (F37 slice 28) ───────────────────────────────────────


def _folders_overview(params, af, conn, change=None) -> dict:
    """``change(project_id)``, then the overview as the page shows it."""
    from hermes_cli.athena_overview import ensure_schema
    from hermes_cli.athena_overview_reader import page_view
    folder = _folders_require(af, conn, params)
    ensure_schema(conn)
    if change is not None:
        change(folder.project_id)
    return {"folder": folder.to_dict(), **page_view(conn, folder.project_id)}


@_folders_method("overview.get")
def _(params, af, conn) -> dict:
    return _folders_overview(params, af, conn)


@_folders_method("overview.set")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview import set_overview
    return _folders_overview(params, af, conn, lambda project_id: set_overview(
        conn, project_id, params.get("sections"), params.get("seen")))


@_folders_method("overview.add")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview_saved import save
    added: list[int] = []
    view = _folders_overview(params, af, conn, lambda project_id: added.append(save(
        conn, project_id, params.get("section"), params.get("text"), session_id=params.get("session_id"),
        row=params.get("row_id"), newest=params.get("newest_role"), starts=params.get("starts"))))
    return {**view, "line": added[0]}


@_folders_method("overview.source")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_chat_reading import chats_now, row_of
    session_id, message = str(params.get("session_id") or ""), str(params.get("message") or "")
    with chats_now() as chats:
        now = chats(session_id)
    return {"session_id": now[0] if now else None, "row": row_of(now[0], message) if now and message else None}


@_folders_method("overview.undo")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview_lines import undo
    return _folders_overview(params, af, conn, lambda project_id: undo(
        conn, project_id, int(params.get("update") or 0), time.time()))


@_folders_method("overview.suggestion")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview_lines import answer_suggestion
    return _folders_overview(params, af, conn, lambda project_id: answer_suggestion(
        conn, project_id, int(params.get("suggestion") or 0), params.get("accept") is True, time.time()))


@_folders_method("overview.pause")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview_reader import pause
    return _folders_overview(params, af, conn, lambda project_id: pause(conn, project_id, params.get("paused") is True))


@_folders_method("overview.read_earlier")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview_reader import read_earlier
    return _folders_overview(params, af, conn, lambda project_id: read_earlier(conn, project_id))


@_folders_method("overview.forget_chat")
def _(params, af, conn) -> dict:
    from hermes_cli.athena_overview import ensure_schema
    from hermes_cli.athena_overview_lines import forget_chat
    ensure_schema(conn)
    return {"lines": forget_chat(conn, str(params.get("session_id") or ""), params.get("remove") is True, time.time())}


# ── deleting a folder (F18 slice 13) ──────────────────────────────────────────


def _folders_chat_ids(path: str, params: dict) -> list[str]:
    """The stored chats whose working folder is ``path`` or under it: the folder's chats as the project tree
    lists them (same excluded sources), archived ones included."""
    from persistence.conversation.sessions import SessionQuery, SessionWindow
    with _profile_db(params) as db, _persistence_for(db) as persistence:
        if db is None or persistence is None:
            raise RuntimeError("the chat store is not available")
        rows = persistence.sessions.list_sessions(
            SessionQuery(cwd_prefix=path, include_archived=True,
                         exclude_sources=tuple(_PROJECT_TREE_EXCLUDED_SOURCES)),
            SessionWindow(limit=None, offset=0), compact_rows=True)
        return [r.session.session_id for r in rows]


def _folders_delete_chats(path: str, params: dict) -> list[str]:
    """Delete the folder's chats. Called only once the directory check passed: each chat still open here is closed
    first (as onboarding closes the chats it discards), then deleted through ``session.delete`` itself. Stops at the
    first refusal, so the caller deletes no files after a chat it could not delete."""
    scope = {"profile": params["profile"]} if params.get("profile") else {}
    ids = _folders_chat_ids(path, params)
    for live in _live_session_ids(ids):
        _close_session_by_id(live, end_reason="folder_deleted")
    deleted: list[str] = []
    for sid in ids:
        resp = _methods["session.delete"](None, {"session_id": sid, **scope})
        error = resp.get("error")
        if error and error.get("code") != 4007:  # 4007: already gone
            raise RuntimeError(f"A chat of the project could not be deleted ({error.get('message')}). "
                               "Try again once its turn has ended.")
        deleted.append(sid)
    return deleted


@_folders_method("folders.delete")
def _(params, af, conn) -> dict:
    from hermes_cli import projects_db as pdb
    folder = _folders_require(af, conn, params)
    removed, chats = False, []
    if params.get("delete_files"):
        af.disk_folder_to_remove(folder)  # refuse before any chat is closed or deleted
        chats = _folders_delete_chats(folder.path, params)
        removed = af.remove_disk_folder(folder)
    pdb.delete_project(conn, folder.project_id)
    return {**_projects_payload(conn), "deleted": folder.project_id, "deleted_sessions": chats,
            "removed_path": folder.path if removed else None}


_FOLDERS_LONG_HANDLERS = frozenset({
    "folders.check", "folders.create", "folders.delete", "folders.files.add", "folders.files.list",
    "folders.files.remove", "folders.prepare"})
"""They copy, list, scan or delete files, or look at a disk that may answer slowly (a share), so they run on the RPC
pool and hold up no other request. The rest stay in order on the reader, as two quick saves of the instructions must."""


def register(server) -> None:
    """Publish this module's helpers + handlers onto ``server``, rebound to its globals."""
    bind_module(globals(), server, skip=("_",))
    server._LONG_HANDLERS = server._LONG_HANDLERS | _FOLDERS_LONG_HANDLERS
