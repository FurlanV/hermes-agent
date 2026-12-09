"""Athena folders RPC surface (``folders.*``, F18): managed project folders.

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
            except af.FolderLocationError as e:
                return _err(rid, _FOLDERS_E_ARG, str(e), data=e.data())
            except ValueError as e:
                return _err(rid, _FOLDERS_E_ARG, str(e))
            except Exception as e:
                return _err(rid, _FOLDERS_E_FAILED, str(e))
        return handler
    return decorator


@_folders_method("folders.create")
def _(params, af, conn) -> dict:
    given = [key for key in _FOLDERS_NOT_MANAGED_PARAMS if params.get(key)]
    if given:
        raise ValueError(f"a managed folder takes no {', '.join(given)}: the backend makes its one folder")
    project, folder = af.make_managed_folder(
        conn, str(params.get("name") or ""), location=params.get("location") or None,
        description=params.get("description"), icon=params.get("icon"), color=params.get("color"),
        use=bool(params.get("use")))
    return {"project": project.to_dict(), "folder": folder.to_dict()}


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
    return {"folders": [f.to_dict() for f in af.managed_folders(conn)]}


def register(server) -> None:
    """Publish this module's helpers + handlers onto ``server``, rebound to its globals."""
    bind_module(globals(), server, skip=("_",))
