// F18, project folders: the names of its two feature rows and of the entries row F18p gives upstream's Projects.
// Pure constants, shared by main, the renderer and the tests; `feature-registry.ts` writes the same strings (it
// imports nothing), and `feature-registry-f18.test.ts` fails when the two differ.

/** Upstream's Projects as the fork ships it: the project tree, the project dialog and the project RPCs. */
export const PROJECTS_FEATURE = 'F18p'

/** Athena's folders, built on upstream's Projects. Later F18 slices list their entries under this row. */
export const FOLDERS_FEATURE = 'F18'

/** The project tree in the left panel: the sidebar's "Project" grouping (store/layout.ts reads it). */
export const PROJECT_TREE_ENTRY = 'pane:project-tree'

/** The project dialog (create, rename, add a folder): `openProjectCreate` and the blank state's "New project". */
export const PROJECT_DIALOG_ENTRY = 'dialog:project'

/** Every project JSON-RPC (`projects.create`, `projects.tree`, …), refused at the renderer's JSON-RPC seam. */
export const PROJECTS_RPC_ENTRY = 'rpc:projects.*'

/** The all-profiles project tree, read over REST (`refreshProjectTreeAcrossProfiles`), refused at main's REST seam. */
export const PROJECTS_TREE_REST_ENTRY = 'rest:/api/profiles/projects/tree'

/** The command palette's Projects group: "Open folder…" (`project-open-folder`) and one row per project. */
export const PROJECTS_PALETTE_ENTRY = 'palette:project-*'

/** "Open folder as project" (⌘O, and the palette row's action). */
export const OPEN_FOLDER_KEYBIND_ENTRY = 'keybind:workspace.openFolder'

/** Row F18p's entries, in the registry's order. */
export const PROJECTS_ENTRIES = [
  PROJECTS_RPC_ENTRY,
  PROJECTS_TREE_REST_ENTRY,
  PROJECT_TREE_ENTRY,
  PROJECT_DIALOG_ENTRY,
  PROJECTS_PALETTE_ENTRY,
  OPEN_FOLDER_KEYBIND_ENTRY
] as const

/** Athena's managed-folder JSON-RPCs (`folders.create`, `folders.list`, `folders.location`, …), refused at the JSON-RPC
 *  seam (row F18). */
export const FOLDERS_RPC_ENTRY = 'rpc:folders.*'

/** The RPC that makes a managed folder from a name (F18 slice 05). */
export const FOLDERS_CREATE_RPC = 'folders.create'

/** The RPC that says where a new project's folder would be and what making it there would do (F37 slice 32). */
export const FOLDERS_CHECK_RPC = 'folders.check'

/** The RPC that lists the folders of the profile's projects (F18 slice 05, F37 slice 32). */
export const FOLDERS_LIST_RPC = 'folders.list'

/** "Where project folders are kept" in Settings › Sessions (F18 slice 07). */
export const FOLDERS_LOCATION_CONTROL = 'settings-control:folders-location'

/** The RPC that answers where new folders are made, and who set it (F18 slice 07). */
export const FOLDERS_LOCATION_RPC = 'folders.location'

/** The RPC that stores the user's "Where project folders are kept" (F18 slice 07). */
export const FOLDERS_SET_LOCATION_RPC = 'folders.set_location'

/** The RPC that lists a managed folder's files and says whether its disk folder is there (F18 slices 08, 30). */
export const FOLDERS_FILES_LIST_RPC = 'folders.files.list'

/** The RPC that copies files and directories into a managed folder's `files/` (F18 slices 08, 09). */
export const FOLDERS_FILES_ADD_RPC = 'folders.files.add'

/** The RPC that deletes one file of a managed folder (F18 slice 08). */
export const FOLDERS_FILES_REMOVE_RPC = 'folders.files.remove'

/** The RPC that deletes a managed folder, with its disk folder and chats when asked (F18 slice 13). */
export const FOLDERS_DELETE_RPC = 'folders.delete'

/** The RPC that renames a project (`projects.update`'s fields) and writes a managed folder's context file again
 *  (F18 slice 28). The disk folder keeps its name. */
export const FOLDERS_UPDATE_RPC = 'folders.update'

/** The RPC that reads a managed folder's instructions from the project store (F18 slice 11). */
export const FOLDERS_INSTRUCTIONS_GET_RPC = 'folders.instructions.get'

/** The RPC that stores a managed folder's instructions and writes its context file again (F18 slice 11). */
export const FOLDERS_INSTRUCTIONS_SET_RPC = 'folders.instructions.set'

/** The RPC that, before a chat moves into a managed folder, looks at its `files/` and writes its context file again;
 *  it answers as `folders.files.list` (F18 slice 32). */
export const FOLDERS_PREPARE_RPC = 'folders.prepare'

/** The folder page: a page in the main area for one managed folder, `/folder?id=<project id>` (F18 slice 08). */
export const FOLDER_PAGE_ROUTE = '/folder'

/** The folder page's entry: in-app links and OS deep links to it are judged by row F18 (F18 slice 08). */
export const FOLDER_PAGE_ENTRY = `route:${FOLDER_PAGE_ROUTE}`
