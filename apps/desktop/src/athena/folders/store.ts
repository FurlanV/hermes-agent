/**
 * F18, project folders: the renderer's cache of Athena's managed folders and the create flow (slice 05).
 *
 * The backend makes the disk folder and records the project as managed (`folders.create`, `hermes_cli/athena_folders.py`
 * in the fork); this file only asks and caches. A folder is upstream's project: `createProject` (store/projects.ts)
 * runs the create with `rpcMethod: 'folders.create'`, so the new project lands in the project list, the left panel and
 * an entered scope exactly as one made with upstream's dialog does.
 *
 * - `createFolder(name)`: make a managed folder and enter it.
 * - `$managedFolders` / `refreshManagedFolders()` / `isManagedFolder(id)`: which projects Athena made (the backend's
 *   `folders.list`). Later slices (the folder page, delete) read it.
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

import { FOLDERS_CREATE_RPC, FOLDERS_LIST_RPC } from '../../../electron/athena/project-folders-types'

/** `hermes_cli/athena_folders.py::ManagedFolder.to_dict` (the gateway contract's `ManagedFolderInfo`). */
export interface ManagedFolderInfo {
  created_at: number
  location: string
  path: string
  project_id: string
}

/** Managed folders by project id. Empty until `refreshManagedFolders()` or a create. */
export const $managedFolders = atom<ReadonlyMap<string, ManagedFolderInfo>>(new Map())

/** Whether Athena made this project's disk folder (as far as the cache knows). */
export function isManagedFolder(projectId: string): boolean {
  return $managedFolders.get().has(projectId)
}

/** A `folders.*` request on the active gateway, for the open profile. */
export async function foldersRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  let gateway = activeGateway()

  if (!gateway || gateway.connectionState !== 'open') {
    gateway = await ensureActiveGatewayOpen()
  }

  if (!gateway) {
    throw new Error('Not connected')
  }

  const profile = projectProfile()

  return gateway.request<T>(method, profile ? { ...params, profile } : params)
}

/** Re-read the managed folders of the profile from the backend. */
export async function refreshManagedFolders(): Promise<void> {
  const { folders } = await foldersRequest<{ folders: ManagedFolderInfo[] }>(FOLDERS_LIST_RPC)

  $managedFolders.set(new Map(folders.map(folder => [folder.project_id, folder])))
}

/**
 * Make a managed folder named `name` (the backend picks the disk folder), make it the active project and enter it.
 * Throws the backend's error (an unwritable location names the "Where project folders are kept" setting).
 */
export async function createFolder(name: string): Promise<null | ProjectInfo> {
  const created = await createProject({
    dropPlacement: $newProjectDropPlacement.get() ?? undefined,
    name,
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
