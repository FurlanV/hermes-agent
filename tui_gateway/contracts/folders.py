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


class FoldersLocationInfo(Result):
    """``hermes_cli/athena_folders_location.py::FoldersLocation.to_dict``: where new folders are made."""

    location: str
    path: str
    source: str
    locked: bool
    default: str
    setting: str


method("folders.location", params=ProfileParams, result=FoldersLocationInfo,
       doc='"Where folders are kept": the location new folders are made in, and who set it.')


class FoldersSetLocationParams(ProfileParams):
    """``location`` ``null`` or empty: back to the default. Must be a full path once ``~`` is expanded."""

    location: str | None = None


method("folders.set_location", params=FoldersSetLocationParams, result=FoldersLocationInfo,
       doc='Store the user\'s "Where folders are kept"; refused (5063) when it is not a full path or an '
           "administrator locked it.")


class FolderFileInfo(Result):
    """``hermes_cli/athena_folder_files.py::FolderFile.to_dict``: one file under the folder's ``files/``."""

    path: str
    name: str
    size: int
    modified: float


class FolderFailedCopy(Result):
    """A source that was not added: its name, the path given, and why (``not found``, a disk error, ...)."""

    name: str
    source: str
    reason: str


class FoldersFilesParams(ProfileParams):
    """``id``: the project id of a managed folder. A project made from an existing disk folder is refused."""

    id: str


class FoldersFilesResult(Result):
    """``status`` ``missing``: the disk folder is gone (``files`` empty; nothing is made at its path). ``ok``:
    every file under ``files/``, sub-folders included, each with its path from there; hidden files and links
    leading outside are left out."""

    folder: ManagedFolderInfo
    status: str
    files: list[FolderFileInfo]


method("folders.files.list", params=FoldersFilesParams, result=FoldersFilesResult,
       doc="A managed folder's files and whether its disk folder is there. Makes files/ again when only it is "
           "missing; never makes the disk folder.")


class FoldersFilesAddParams(FoldersFilesParams):
    """``paths``: full paths on the backend's machine (the Desktop's own: a local gateway). A directory is copied
    with its sub-folders."""

    paths: list[str]


class FoldersFilesAddResult(FoldersFilesResult):
    added: list[FolderFileInfo]
    failed: list[FolderFailedCopy]


method("folders.files.add", params=FoldersFilesAddParams, result=FoldersFilesAddResult,
       doc="Copy files and directories into a managed folder's files/, never replacing or merging into one that "
           "is there (a free name is picked). A failed copy is listed in failed by name and leaves nothing. "
           "Refused (5063, data.reason folder_missing) when the disk folder is gone.")


class FoldersFilesRemoveParams(FoldersFilesParams):
    """``path``: the file's path from ``files/``, as listed."""

    path: str


method("folders.files.remove", params=FoldersFilesRemoveParams, result=FoldersFilesResult,
       doc="Delete one listed file of a managed folder. A path outside files/, a hidden one, a directory or a "
           "link leading outside is refused (5063).")
