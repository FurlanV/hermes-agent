/**
 * F18, project folders: deleting a managed folder (slice 13).
 *
 * - **Without its files and chats:** upstream's `deleteProject` (`projects.delete`). The disk folder and the chats stay;
 *   a chat belongs to a project by its working folder, so with the project gone its chats are listed under Home.
 * - **With them:** `folders.delete` with `delete_files` first, through upstream's `deleteProject` (so the project list,
 *   the tree and an open chat of the folder update as for any project delete, and a refusal puts them back). The
 *   backend checks the disk folder before it touches any chat: only the directory Athena made for the folder, under
 *   the location it was made in (`hermes_cli/athena_folders.py::remove_disk_folder`), else it refuses and nothing is
 *   closed or deleted. Then it closes the folder's chats that are open, deletes each with `session.delete` itself and
 *   removes the directory. Only once it answered does the renderer drop those chats from its own caches, as upstream's
 *   sidebar delete does: their rows (tombstones and the listed sessions), their tabs and their cached transcripts.
 */

import { latestProjectSessions } from '@/app/chat/sidebar/projects/model'
import type { SessionInfo } from '@/hermes'
import { isUnderPath } from '@/lib/path-compare'
import { notify } from '@/store/notifications'
import { deleteProject, fetchProjectSessions } from '@/store/projects'
import { sessionMatchesStoredId, setSessions } from '@/store/session'
import { tombstoneRowIds, tombstoneSessions } from '@/store/session-removal'

import { FOLDERS_DELETE_RPC } from '../../../electron/athena/project-folders-types'
import { $projectWorkOn } from '../projects/gate'

import { $folderFiles } from './files'
import { $managedFolders } from './store'

/** The folder's chats as the left panel lists them (every lane, not only the preview), read before the delete. */
async function folderChats(projectId: string): Promise<SessionInfo[]> {
  const tree = await fetchProjectSessions(projectId, { supersedable: false }).catch(() => null)
  const chats = tree ? latestProjectSessions(tree, Infinity) : []
  const path = $managedFolders.get().get(projectId)?.path

  // A project with more folders (F39 slice 04): the backend deletes the chats of its own folder alone.
  return $projectWorkOn.get() && path ? chats.filter(chat => chat.cwd && isUnderPath(path, chat.cwd)) : chats
}

/** After the backend deleted them: drop the chats from the renderer's caches, as the sidebar's own delete does. */
async function forgetChats(chats: readonly SessionInfo[]): Promise<void> {
  if (!chats.length) {
    return
  }

  tombstoneSessions(chats.flatMap(tombstoneRowIds))
  setSessions(prev => prev.filter(session => !chats.some(chat => sessionMatchesStoredId(session, chat.id))))

  // Loaded here, not at import: these stores wire themselves to the layout store when they load.
  const [{ closeSessionTile }, { dropTranscriptTailEverywhere }] = await Promise.all([
    import('@/store/session-states'),
    import('@/store/transcript-tail-cache')
  ])

  for (const chat of chats) {
    closeSessionTile(chat.id)
    dropTranscriptTailEverywhere(chat.id)
  }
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
      const chats = await folderChats(projectId)

      await deleteProject(projectId, { params: { delete_files: true }, rpcMethod: FOLDERS_DELETE_RPC })
      await forgetChats(chats)
    } else {
      await deleteProject(projectId)
    }
  } catch (error) {
    notify({ kind: 'error', message: error instanceof Error ? error.message : String(error) })

    throw error
  }

  forget(projectId)
}
