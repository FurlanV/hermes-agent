"""Athena folders (``folders.*``, F18): projects whose disk folder the backend makes, or uses where it is.

Added by the Athena fork beside ``projects.*`` (``projects_pets.py``); no ``projects.*`` method
changes. The Athena Desktop calls these only with feature row F18 on, and its JSON-RPC seam
refuses ``rpc:folders.*`` while the row is off; ``overview.*`` (F37 slice 28) is row F37d's in
the same way. Every method is profile-scoped like the project methods.
"""

from __future__ import annotations

from typing import Literal

from .common import ProfileParams
from .base import Params, Result
from .projects_pets import ProjectInfo, ProjectResult, ProjectsPayload, ProjectsUpdateParams
from .registry import method


class ManagedFolderInfo(Result):
    """``hermes_cli/athena_folders.py::ManagedFolder.to_dict``: one project's folder. ``had_files``: Athena did not
    make it, so it writes nothing there but the files the user adds, and removes nothing (F37 slice 32)."""

    project_id: str
    path: str
    location: str
    created_at: int
    had_files: bool


class FoldersCreateParams(ProfileParams):
    """The Desktop sends ``projects.create``'s shape (its ``createProject``). A managed folder has one
    folder, which the backend makes, so ``folders`` and ``primary_path`` must be empty, and ``slug`` /
    ``board_slug`` are refused (5063). ``path`` is the project's folder itself, new or there already, as
    ``folders.check`` judges it (data.reason ``path_<state>`` when it is refused). Without it the backend names a new
    folder under ``location`` or the setting. An administrator's lock refuses both."""

    name: str
    description: str | None = None
    icon: str | None = None
    color: str | None = None
    use: bool = False
    location: str | None = None
    path: str | None = None
    folders: list[str] | None = None
    primary_path: str | None = None
    slug: str | None = None
    board_slug: str | None = None


class FoldersCreateResult(Result):
    project: ProjectInfo
    folder: ManagedFolderInfo


method("folders.create", params=FoldersCreateParams, result=FoldersCreateResult,
       doc="Make a project with its folder: a new directory under the folders location, or the folder at path. An "
           "unwritable location answers 5063 with data.reason location_unwritable and the setting's name.")


class FoldersCheckParams(ProfileParams):
    """``name``: the new project's. ``path``: the folder the user typed or picked; without it, the one the backend would
    make for ``name``."""

    name: str | None = None
    path: str | None = None


class FoldersCheckResult(Result):
    """``state``: ``new``, ``empty`` or ``files`` (``ok``), else why not: ``project``, ``too_high``, ``athena``,
    ``not_full``, ``not_a_folder``, ``bad_name``, ``unwritable``, ``location_unwritable``, ``location_locked``, or
    ``no_name`` (nothing to check yet). ``line`` says it to the user. ``path``: the folder as the user reads it.
    ``location``, ``location_path``, ``locked``: as ``folders.location``."""

    state: str
    ok: bool
    path: str
    line: str
    location: str
    location_path: str
    locked: bool


method("folders.check", params=FoldersCheckParams, result=FoldersCheckResult,
       doc="Where folders.create would put a new project's folder, and what it would do there. Makes nothing.")


class FoldersListResult(Result):
    folders: list[ManagedFolderInfo]


method("folders.list", params=ProfileParams, result=FoldersListResult,
       doc="The folder of every project of the profile that has one, oldest project first.")


class FoldersLocationInfo(Result):
    """``hermes_cli/athena_folders_location.py::FoldersLocation.to_dict``: where new folders are made."""

    location: str
    path: str
    source: str
    locked: bool
    default: str
    setting: str


method("folders.location", params=ProfileParams, result=FoldersLocationInfo,
       doc='"Where project folders are kept": the location new folders are made in, and who set it.')


class FoldersSetLocationParams(ProfileParams):
    """``location`` ``null`` or empty: back to the default. Must be a full path once ``~`` is expanded."""

    location: str | None = None


method("folders.set_location", params=FoldersSetLocationParams, result=FoldersLocationInfo,
       doc='Store the user\'s "Where project folders are kept"; refused (5063) when it is not a full path or an '
           "administrator locked it.")


class FolderTextInfo(Result):
    """A document's markdown copy (F18 slice 15, ``hermes_cli/athena_folder_texts.py::text_info``). ``status``:
    ``converting`` (queued or running, in the background), ``ready`` (``markdown``: the copy's path from the disk
    folder), ``failed`` (no copy; ``reason`` says why) or ``waiting`` (not converted yet)."""

    status: str
    markdown: str | None = None
    reason: str | None = None
    no_text_pages: list[int] | None = None


class FolderFileInfo(Result):
    """``hermes_cli/athena_folder_files.py::FolderFile.to_dict``: one file under the folder's ``files/``. ``text``
    only for a document (PDF, Word, ...), and only in an Athena install with row F18 on."""

    path: str
    name: str
    size: int
    modified: float
    text: FolderTextInfo | None = None


class FolderFailedCopy(Result):
    """A source that was not added: its name, the path given, and why (``not found``, a disk error, ...)."""

    name: str
    source: str
    reason: str


class FoldersFilesParams(ProfileParams):
    """``id``: the project's id. A project with no folder is refused."""

    id: str


class FoldersFilesResult(Result):
    """``status`` ``missing``: the disk folder is gone (``files`` empty; nothing is made at its path). ``ok``:
    every file under ``files/``, sub-folders included, each with its path from there; hidden files and links
    leading outside are left out. For a folder with ``had_files``: the folder's own files, and ``more`` when only the
    first of them are listed."""

    folder: ManagedFolderInfo
    status: str
    files: list[FolderFileInfo]
    more: bool = False


method("folders.files.list", params=FoldersFilesParams, result=FoldersFilesResult,
       doc="A managed folder's files and whether its disk folder is there. Makes files/ again when only it is "
           "missing; never makes the disk folder.")


method("folders.prepare", params=FoldersFilesParams, result=FoldersFilesResult,
       doc="Before a chat moves into a managed folder (F18 slice 32): look at files/ (as folders.files.list does) "
           "and write the folder's context file again, so the prompt hermes builds at the chat's next turn reads it "
           "as it is now. Answers as folders.files.list; status missing when the disk folder is gone.")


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
           "link leading outside is refused (5063), and so is every file of a folder with had_files.")


class FoldersDeleteParams(FoldersFilesParams):
    """``delete_files``: also delete the disk folder Athena made and the folder's chats. Without it only the
    project goes; the disk folder and the chats stay (the chats then show under Home)."""

    delete_files: bool = False


class FoldersDeleteResult(ProjectsPayload):
    """``projects.delete``'s payload, plus what was deleted."""

    deleted: str
    deleted_sessions: list[str]
    removed_path: str | None = None


method("folders.delete", params=FoldersDeleteParams, result=FoldersDeleteResult,
       doc="Delete a managed folder. With delete_files, once its disk folder is checked (only the directory Athena "
           "made under the location it was made in; anything else is refused before any chat is touched): its chats "
           "(an open one is closed, then each is deleted as session.delete does), then the disk folder.")


method("folders.update", params=ProjectsUpdateParams, result=ProjectResult,
       doc="projects.update (the name and look of any project), then, for a managed folder, its context file "
           "(.hermes.md) written again with the new name. The disk folder is never renamed or moved, so the "
           "folder's chats stay with it. An unknown project answers 5063.")


class FoldersInstructionsResult(Result):
    """``instructions``: the stored text (``""`` when none). ``refused``: the pattern ids hermes's context scan matches
    in it now; empty unless the text was stored before hermes's patterns changed (the context file then leaves it out).
    """

    folder: ManagedFolderInfo
    instructions: str
    refused: list[str]


method("folders.instructions.get", params=FoldersFilesParams, result=FoldersInstructionsResult,
       doc="A managed folder's instructions, from the project store (never read back from the context file).")


class FoldersInstructionsSetParams(FoldersFilesParams):
    """``instructions``: the new text; empty removes it. At most 4,000 characters."""

    instructions: str | None = None


method("folders.instructions.set", params=FoldersInstructionsSetParams, result=FoldersInstructionsResult,
       doc="Store a managed folder's instructions and write its context file again; open chats keep their prompt. "
           "Refused (5063) when too long (data.reason instructions_too_long) or when hermes would drop the whole "
           "context file for them (data.reason instructions_blocked, data.findings, data.line: the first line that "
           "matches on its own).")


OverviewPlace = Literal["hpc", "expedition"]


class OverviewSource(Result):
    """Where a line comes from. ``chat``: a message of the chat ``session_id`` (``title``). ``file``: what that chat
    read at ``path`` (a file's path or a page's address). ``user``: the user wrote it here. ``quote``: the words it
    rests on; null once the chat is deleted (``gone``). ``message``: which of the chat's messages, for
    ``overview.source``."""

    kind: Literal["user", "chat", "file"]
    session_id: str | None = None
    message: str | None = None
    title: str | None = None
    path: str | None = None
    quote: str | None = None
    gone: bool = False


class OverviewSuggestion(Result):
    """What Athena would do with a line of the user's, which it never changes itself: ``replace`` it with ``text``, or
    ``remove`` it (``text`` is ``""``)."""

    id: int
    kind: Literal["replace", "remove"]
    text: str
    sources: list[OverviewSource]
    places: list[OverviewPlace]


class OverviewLine(Result):
    """``owner``: ``user`` for a line the user wrote or changed, which Athena never touches. ``places``: the HPC or
    Expedition, when what the line says came from there. ``changed``: Athena's last update wrote or changed it."""

    id: int
    text: str
    owner: Literal["user", "athena"]
    places: list[OverviewPlace]
    sources: list[OverviewSource]
    changed: bool
    suggestion: OverviewSuggestion | None


class OverviewUpdate(Result):
    """The last thing Athena wrote by itself, which ``overview.undo`` takes back: ``at`` in seconds, how many lines it
    changed, the chat it read, and the lines it took away."""

    id: int
    at: int
    changes: int
    session_id: str | None
    title: str | None
    removed: list[str]


class OverviewWriter(Result):
    """``state``: ``on``; ``paused`` by the user; ``off``: the administrator chose no model for it; ``waiting``: none
    of the chosen models can be reached now (a local model while the HPC is not connected). ``working``: Athena is
    reading a chat of this project now. ``earlier_chats``: chats with something Athena did not read, from before or from
    a pause; only ``overview.read_earlier`` reads it. ``left_out``: chats no chosen model may read (they used the HPC or
    Expedition)."""

    state: Literal["on", "paused", "off", "waiting"]
    working: bool
    earlier_chats: int
    left_out: int


class OverviewResult(Result):
    """A project's overview, each section's lines in their order. ``updated_at``: when it last changed, in seconds;
    null for a project without one. ``update``: null when Athena wrote nothing, or its last update was undone."""

    folder: ManagedFolderInfo
    question: list[OverviewLine]
    now: list[OverviewLine]
    decided: list[OverviewLine]
    open: list[OverviewLine]
    updated_at: int | None
    update: OverviewUpdate | None
    writer: OverviewWriter


method("overview.get", params=FoldersFilesParams, result=OverviewResult,
       doc="A project's overview (Athena, F37 slice 28), from the project store: what the user wrote, what Athena "
           "wrote from the project's chats, and whether it writes.")


class OverviewText(Params):
    """One line as the editor has it. ``id``: the line it was, null for a new one."""

    id: int | None = None
    text: str


class OverviewSeen(Params):
    """A line as it was when the editor opened."""

    id: int
    text: str


class OverviewSections(Params):
    question: list[OverviewText]
    now: list[OverviewText]
    decided: list[OverviewText]
    open: list[OverviewText]


class OverviewSetParams(FoldersFilesParams):
    """``sections``: every line of the overview, in order. Empty and repeated lines are left out. ``seen``: every line
    the editor opened with. A line Athena wrote or changed since then stays as Athena left it, unless the user changed
    it too; one that was seen and is no longer in ``sections`` was deleted by the user."""

    sections: OverviewSections
    seen: list[OverviewSeen]


method("overview.set", params=OverviewSetParams, result=OverviewResult,
       doc="Store a project's overview, all four sections at once; a chat of the project is told with its next "
           "message. A line whose text did not change stays as it is; any other is the user's from then on. Refused "
           "(5063) with data.section when a line is over 500 characters (data.reason overview_too_long) or a section "
           "has over 10 lines (overview_too_many).")


class OverviewAddParams(FoldersFilesParams):
    """``section``: ``now``, ``decided`` or ``open``. ``text``: the line, at most 500 characters. The message it is saved
    from: ``row_id`` as the window has it. For one written since the chat was opened, which has none, ``newest_role``: the
    newest message of ``user`` or ``assistant``, or the newest that has the words ``starts``."""

    section: Literal["now", "decided", "open"]
    text: str
    session_id: str
    row_id: int | None = None
    newest_role: Literal["user", "assistant"] | None = None
    starts: str | None = None


class OverviewAddResult(OverviewResult):
    """The overview with the line in it. ``line``: the line's id."""

    line: int


method("overview.add", params=OverviewAddParams, result=OverviewAddResult,
       doc="Save a message of one of the project's chats as a line of its overview (Athena, F39 slice 16). The line is "
           "the user's, with the message as its source and the places of the chat, so a line from a chat that used the "
           "HPC is told only to such chats. Refused (5063) with data.reason: overview_too_long, overview_too_many (the "
           "section has 10 lines), overview_there (it has this line), overview_no_message, overview_no_places.")


class OverviewSourceParams(ProfileParams):
    """``session_id`` and ``message`` of a line's source (``OverviewSource``)."""

    session_id: str
    message: str


class OverviewSourceResult(Result):
    """``session_id``: the chat as it is stored now; null when it is not there. ``row``: where the window finds the
    message in it; null when the message is not there any more."""

    session_id: str | None
    row: int | None


method("overview.source", params=OverviewSourceParams, result=OverviewSourceResult,
       doc="Where a line of a project's overview comes from: the chat and the message to open (Athena, F39 slice 16).")


class OverviewUndoParams(FoldersFilesParams):
    """``update``: the update the page showed (``OverviewUpdate.id``)."""

    update: int


method("overview.undo", params=OverviewUndoParams, result=OverviewResult,
       doc="Take back Athena's last update of a project's overview. A line the user changed since stays as the user "
           "left it. Refused (5063, data.reason overview_not_last) when it is no longer the last one.")


class OverviewSuggestionParams(FoldersFilesParams):
    suggestion: int
    accept: bool


method("overview.suggestion", params=OverviewSuggestionParams, result=OverviewResult,
       doc="Accept or dismiss what Athena suggests for a line of the user's. An accepted text is the user's line. A "
           "dismissed one does not come back from what was said before. Refused (5063, data.reason "
           "overview_no_suggestion) when it is gone.")


class OverviewPauseParams(FoldersFilesParams):
    paused: bool


method("overview.pause", params=OverviewPauseParams, result=OverviewResult,
       doc="Whether Athena keeps this project's overview up to date. Paused, no model is asked for it; what is "
           "written stays, and chats are still told it.")


method("overview.read_earlier", params=FoldersFilesParams, result=OverviewResult,
       doc="Read the project's earlier chats too, from their beginning, in the background (writer.working).")


class OverviewForgetChatParams(ProfileParams):
    """``remove``: false only counts."""

    session_id: str
    remove: bool = False


class OverviewForgetChatResult(Result):
    lines: int


method("overview.forget_chat", params=OverviewForgetChatParams, result=OverviewForgetChatResult,
       doc="Before a chat is deleted: how many lines Athena wrote from that chat alone, in any project's overview, "
           "and with remove, remove them.")
