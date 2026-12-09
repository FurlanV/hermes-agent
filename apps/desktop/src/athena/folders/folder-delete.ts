/**
 * F18, project folders: deleting a managed folder (slice 13).
 *
 * - **Without its files and chats:** upstream's `deleteProject` (`projects.delete`). The disk folder and the chats stay;
 *   a chat belongs to a project by its working folder, so with the project gone its chats are listed under Home.
 * - **With them:** first each chat the left panel knows goes through the sidebar's own delete (the session tile
 *   delegate's `deleteSession`: it stops a running turn, closes the chat and its tabs, then deletes it in the session
 *   store). Then `folders.delete` with `delete_files` (through upstream's `deleteProject`, so the project list and the
 *   open chat update as for any delete): the backend deletes any chat still stored under the folder's disk folder as
 *   `session.delete` does, refusing a live one before anything is removed, and then removes only the directory Athena
 *   made for the folder, under the location it was made in (`hermes_cli/athena_folders.py::remove_disk_folder`).
 */

import { latestProjectSessions } from '@/app/chat/sidebar/projects/model'
import { notify } from '@/store/notifications'
import { deleteProject, fetchProjectSessions } from '@/store/projects'

import { FOLDERS_DELETE_RPC } from '../../../electron/athena/project-folders-types'

import { $folderFiles } from './files'
import { $managedFolders } from './store'

/** The stored ids of the folder's chats as the left panel lists them (every lane, not only the preview). */
async function folderChatIds(projectId: string): Promise<string[]> {
  const tree = await fetchProjectSessions(projectId, { supersedable: false }).catch(() => null)

  return tree ? latestProjectSessions(tree, Infinity).map(session => session.id) : []
}

function forget(projectId: string): void {
  const managed = new Map($managedFolders.get())

  managed.delete(projectId)
  $managedFolders.set(managed)

  const { [projectId]: _gone, ...files } = $folderFiles.get()

  $folderFiles.set(files)
}

/** Delete a managed folder; with `withFiles`, also its disk folder and its chats. Throws (and says so) on failure. */
export async function deleteFolder(projectId: string, withFiles: boolean): Promise<void> {
  try {
    if (withFiles) {
      // Loaded here, not at import: the session store wires itself to the layout store when it loads.
      const delegate = (await import('@/store/session-states')).sessionTileDelegate()

      for (const id of delegate ? await folderChatIds(projectId) : []) {
        await delegate?.deleteSession(id)
      }

      await deleteProject(projectId, { params: { delete_files: true }, rpcMethod: FOLDERS_DELETE_RPC })
    } else {
      await deleteProject(projectId)
    }
  } catch (error) {
    notify({ kind: 'error', message: error instanceof Error ? error.message : String(error) })

    throw error
  }

  forget(projectId)
}
