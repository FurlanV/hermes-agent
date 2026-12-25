/**
 * F18, project folders: the check before a chat moves into a managed folder (slice 32). See `./move-words.ts`.
 */

import { FOLDERS_PREPARE_RPC } from '../../../electron/athena/project-folders-types'

import type { FolderFilesView } from './files'
import { GONE_TEXT, managedFolderAt } from './folder-gone'
import { athenaFoldersActive } from './gate'
import { foldersRequest, refreshManagedFolders } from './store'

/**
 * Rejects with slice 30's message when `cwd` is a managed folder whose disk folder is gone, so the chat stays where it
 * is. Otherwise the backend has looked at the folder's `files/` and written its context file again
 * (`folders.prepare`), before the move. Resolves at once for any other path and while Athena's folders are off; a failed
 * check lets the move go on (the backend refuses a working folder that does not exist).
 */
export async function refuseGoneFolderMove(cwd: string): Promise<void> {
  if (!athenaFoldersActive() || !cwd.trim()) {
    return
  }

  if (!managedFolderAt(cwd)) {
    await refreshManagedFolders().catch(() => undefined)
  }

  const folder = managedFolderAt(cwd)

  if (!folder) {
    return
  }

  const view = await foldersRequest<FolderFilesView>(FOLDERS_PREPARE_RPC, { id: folder.project_id }).catch(() => null)

  if (view?.status === 'missing') {
    throw new Error(GONE_TEXT.missing(folder.path))
  }
}
