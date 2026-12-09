/**
 * F18, project folders: no new chat in a managed folder whose disk folder is gone (slice 30).
 *
 * The disk folder of a managed folder is in the user's documents, where the user, a sync service or a clean-up tool
 * can move or delete it. Before a new chat starts in a managed folder from the left panel (its "+", or the drag of
 * that "+" onto a chat zone), `useFolderNewChatGuard` asks the backend (`folders.files.list`, which never makes the
 * disk folder again); when it is gone nothing starts and the user is told the path. The folder page does the same
 * (`folder-page.tsx`). Any other path, and every path while Athena's folders are off, starts as upstream's.
 */

import { useMemo } from 'react'

import type { NewSessionSplitHandler } from '@/app/chat/new-session-drag'
import { notify } from '@/store/notifications'
import type { AgentProfileRoute } from '@/store/profile'

import { loadFolderFiles } from './files'
import { athenaFoldersActive, useAthenaFolders } from './gate'
import { $managedFolders, type ManagedFolderInfo } from './store'

export const GONE_TEXT = {
  missing: (path: string) => `This folder's disk folder is missing: ${path}`
} as const

/** The managed folder whose disk folder is `path`, if any. */
export function managedFolderAt(path: null | string | undefined): ManagedFolderInfo | undefined {
  const target = (path ?? '').trim()

  return target ? [...$managedFolders.get().values()].find(folder => folder.path === target) : undefined
}

/**
 * Before a new chat starts in `path`: true (and the user told why) when `path` is a managed folder whose disk folder
 * is gone, so no chat starts there and nothing is made at the path. Asks the backend, so a folder put back works at
 * once. False for any other path, and whenever Athena's folders are off.
 */
export async function folderGone(path: null | string | undefined): Promise<boolean> {
  const folder = athenaFoldersActive() ? managedFolderAt(path) : undefined

  if (!folder) {
    return false
  }

  const view = await loadFolderFiles(folder.project_id).catch(() => null)

  if (view?.status !== 'missing') {
    return false
  }

  notify({ kind: 'error', message: GONE_TEXT.missing(folder.path) })

  return true
}

type StartInWorkspace = (path: null | string, owner?: AgentProfileRoute) => void

/** `start`, except in a managed folder whose disk folder is gone: then nothing starts and the user is told why. */
export function guardFolderNewChat(start: StartInWorkspace): StartInWorkspace {
  return (path, owner) => {
    if (!managedFolderAt(path)) {
      start(path, owner)

      return
    }

    void folderGone(path).then(gone => {
      if (!gone) {
        start(path, owner)
      }
    })
  }
}

/** `guardFolderNewChat` for the drag of a folder's "+" onto a chat zone. */
export function guardFolderNewSessionSplit(start: NewSessionSplitHandler): NewSessionSplitHandler {
  return (dir, options) => {
    if (!managedFolderAt(options?.cwd)) {
      start(dir, options)

      return
    }

    void folderGone(options?.cwd).then(gone => {
      if (!gone) {
        start(dir, options)
      }
    })
  }
}

/** The sidebar's new-chat handlers, guarded while Athena's folders are on; upstream's own otherwise. */
export function useFolderNewChatGuard(
  start: StartInWorkspace,
  split: NewSessionSplitHandler
): { onNewSessionInWorkspace: StartInWorkspace; onNewSessionSplit: NewSessionSplitHandler } {
  const on = useAthenaFolders()

  return useMemo(
    () =>
      on
        ? { onNewSessionInWorkspace: guardFolderNewChat(start), onNewSessionSplit: guardFolderNewSessionSplit(split) }
        : { onNewSessionInWorkspace: start, onNewSessionSplit: split },
    [on, split, start]
  )
}
