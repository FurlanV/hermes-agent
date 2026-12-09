"""Athena folders (``folders.*``, F18): projects whose disk folder the backend makes and owns.

Added by the Athena fork beside ``projects.*`` (``projects_pets.py``); no ``projects.*`` method
changes. The Athena Desktop calls these only with feature row F18 on, and its JSON-RPC seam
refuses ``rpc:folders.*`` while the row is off. Every method is profile-scoped like the
project methods.
"""

from __future__ import annotations

from .common import ProfileParams
from .base import Result
from .projects_pets import ProjectInfo
from .registry import method


class ManagedFolderInfo(Result):
    """``hermes_cli/athena_folders.py::ManagedFolder.to_dict``: one managed folder."""

    project_id: str
    path: str
    location: str
    created_at: int


class FoldersCreateParams(ProfileParams):
    """The Desktop sends ``projects.create``'s shape (its ``createProject``). A managed folder has one
    folder, which the backend makes, so ``folders`` and ``primary_path`` must be empty, and ``slug`` /
    ``board_slug`` are refused (5063). ``location`` overrides where the folder is made, unless an
    administrator locked it."""

    name: str
    description: str | None = None
    icon: str | None = None
    color: str | None = None
    use: bool = False
    location: str | None = None
    folders: list[str] | None = None
    primary_path: str | None = None
    slug: str | None = None
    board_slug: str | None = None


class FoldersCreateResult(Result):
    project: ProjectInfo
    folder: ManagedFolderInfo


method("folders.create", params=FoldersCreateParams, result=FoldersCreateResult,
       doc="Make a managed folder: a new directory under the folders location, registered as a project. An "
           "unwritable location answers 5063 with data.reason location_unwritable and the setting's name.")


class FoldersListResult(Result):
    folders: list[ManagedFolderInfo]


method("folders.list", params=ProfileParams, result=FoldersListResult,
       doc="Every managed folder of the profile (the projects Athena made), oldest first.")
