/**
 * F18, project folders: the renderer's cache of Athena's managed folders and the create flow (slice 05).
 *
 * The backend makes the disk folder and records the project as managed (`folders.create`, `hermes_cli/athena_folders.py`
 * in the fork); this file only asks and caches. A folder is upstream's project: `createProject` (store/projects.ts)
 * runs the create with `rpcMethod: 'folders.create'`, so the new project lands in the project list, the left panel and
 * an entered scope exactly as one made with upstream's dialog does.
 *
 * - `createFolder(name, path)`: make a project with its folder and enter it.
 * - `checkProjectFolder(name, path)`: where that folder would be, and what making it there would do (F37 slice 32).
 * - `$managedFolders` / `refreshManagedFolders()` / `isManagedFolder(id)`: the projects with a page (the backend's
 *   `folders.list`): those whose folder Athena made and, with the Athena look on, those on a folder that had files
 *   (`had_files`), where Athena only adds the user's files. With the look off such a project is upstream's, as before.
 * - `$existingFolderChoice` / `chooseExistingFolder(name)`: the create dialog's second option, "Use an existing
 *   folder", which hands the open dialog back to upstream's project dialog (today's behaviour).
 */

import { atom } from 'nanostores'

import { activeGateway, ensureActiveGatewayOpen } from '@/store/gateway'
import {
  $newProjectDropPlacement,
  $projectDialog,
  createProject,
  enterProject,
  type ProjectDialogState,
  projectProfile
} from '@/store/projects'
import type { ProjectInfo } from '@/types/hermes'

import {
  FOLDERS_CHECK_RPC,
  FOLDERS_CREATE_RPC,
  FOLDERS_LIST_RPC
} from '../../../electron/athena/project-folders-types'
import { $athenaLook } from '../look/look'

/** `hermes_cli/athena_folders.py::ManagedFolder.to_dict` (the gateway contract's `ManagedFolderInfo`). */
export interface ManagedFolderInfo {
  created_at: number
  /** The folder had files before the project: Athena removes nothing from it and never deletes it (F37 slice 32). */
  had_files?: boolean
  location: string
  path: string
  project_id: string
}

/** Projects with a page, by project id. Empty until `refreshManagedFolders()` or a create. */
export const $managedFolders = atom<ReadonlyMap<string, ManagedFolderInfo>>(new Map())

/** Whether the backend has answered: until then a project that is not in `$managedFolders` may have a page. */
export const $managedFoldersKnown = atom(false)

/** Whether this project has a page (as far as the cache knows). */
export function isManagedFolder(projectId: string): boolean {
  return $managedFolders.get().has(projectId)
}

/** A `folders.*` request on the active gateway, for the open profile unless `params` names another. */
export async function foldersRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  let gateway = activeGateway()

  if (!gateway || gateway.connectionState !== 'open') {
    gateway = await ensureActiveGatewayOpen()
  }

  if (!gateway) {
    throw new Error('Not connected')
  }

  const profile = params.profile ?? projectProfile()

  return gateway.request<T>(method, profile ? { ...params, profile } : params)
}

/** Re-read the projects' folders of the profile from the backend. */
export async function refreshManagedFolders(): Promise<void> {
  const { folders } = await foldersRequest<{ folders: ManagedFolderInfo[] }>(FOLDERS_LIST_RPC).finally(() =>
    $managedFoldersKnown.set(true)
  )

  const shown = folders.filter(folder => !folder.had_files || $athenaLook.get())

  $managedFolders.set(new Map(shown.map(folder => [folder.project_id, folder])))
}

/** `folders.check`'s answer (the contract's `FoldersCheckResult`). */
export interface ProjectFolderCheck {
  /** What will happen there, or why the project's folder cannot be there. */
  line: string
  /** Where project folders are kept, as written. */
  location: string
  /** `location` made absolute. */
  location_path: string
  /** An administrator fixed where project folders are kept. */
  locked: boolean
  ok: boolean
  /** The folder as the user reads it (`~` for the home folder). Can be sent back as `path`. */
  path: string
  state: string
}

/** Ask the backend where the folder of a new project `name` would be; with `path`, whether it can be there. Makes
 *  nothing. */
export function checkProjectFolder(name: string, path?: string): Promise<ProjectFolderCheck> {
  return foldersRequest<ProjectFolderCheck>(FOLDERS_CHECK_RPC, path ? { name, path } : { name })
}

/**
 * Make a project named `name`, make it the active one and enter it. Its folder is at `path`, else where the backend
 * puts it. Throws the backend's error (an unwritable location names the "Where project folders are kept" setting).
 */
export async function createFolder(name: string, path?: string): Promise<null | ProjectInfo> {
  const created = await createProject({
    dropPlacement: $newProjectDropPlacement.get() ?? undefined,
    name,
    params: path ? { path } : undefined,
    rpcMethod: FOLDERS_CREATE_RPC,
    use: true
  })

  if (created) {
    enterProject(created.id)
    void refreshManagedFolders().catch(() => undefined)
  }

  return created
}

/**
 * The open create dialog whose user chose "Use an existing folder": upstream's dialog shows for exactly that dialog
 * state. A new "New project" sets a new state object, so the name-only dialog shows again.
 */
export const $existingFolderChoice = atom<null | ProjectDialogState>(null)

/** "Use an existing folder": hand the open create dialog to upstream's project dialog, keeping the typed name. */
export function chooseExistingFolder(name: string): void {
  const next: ProjectDialogState = name.trim() ? { mode: 'create', name: name.trim() } : { mode: 'create' }

  $existingFolderChoice.set(next)
  $projectDialog.set(next)
}
