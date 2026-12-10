/**
 * F18, project folders: moving a chat into a folder (slice 32).
 *
 * Upstream already moves a chat: "Move to project" in its menu, a drag onto a project, the composer's folder picker
 * and the agent's `desktop_project` tool. Each changes the chat's working folder, and the chat is then listed under
 * the project that holds that path. While Athena's folders are on:
 *
 * - the words of the move say "folder" (`MOVE_WORDS`: in the chat's menu through `useFolderI18n()`, in the left
 *   panel through `FOLDER_WORDS`, in thrown errors through `moveTextNow`), and so does the card shown when a chat's
 *   working folder is gone (`folderErrorCopy`);
 * - before the menu, a drag or the folder picker moves a chat into a managed folder, `checkFolderMove` asks the
 *   backend to get the folder ready (`folders.prepare`, `./folder-move.ts`). That refuses a folder whose disk folder is
 *   gone, with slice 30's message, and writes the folder's context file again, so the prompt hermes rebuilds at the
 *   chat's next turn reads it as it is now.
 *
 * Off (row F18 off, a stock build, no snapshot) every function here gives upstream's words and the call sites skip the
 * check. This module stays light (no store imports): `store/projects.ts` imports it.
 */

import { useMemo } from 'react'

import { translateNow, type Translations, useI18n } from '@/i18n'
import type { ErrorCardCopy } from '@/i18n/types'

import { athenaFoldersActive, useAthenaFolders } from './gate'

type ProjectsText = Translations['sidebar']['projects']

/** The move's words that upstream's catalog says with "project". */
export const MOVE_WORDS = {
  moveNoFolder: 'That folder has no disk folder to move into',
  moveNoProjects: 'No other folders',
  moveToProject: 'Move to folder'
} as const satisfies Partial<ProjectsText>

export const MOVE_TEXT = {
  workspaceGone:
    'The folder this chat works in was moved or deleted, so your message was not run. Recreate the folder, or use Move to folder to give the chat another one, then retry.'
} as const

/** One of the move's words, for code outside React: Athena's while its folders are on, else the catalog's. */
export function moveTextNow(key: keyof typeof MOVE_WORDS): string {
  return athenaFoldersActive() ? MOVE_WORDS[key] : translateNow(`sidebar.projects.${key}`)
}

/** `useI18n()`, with the move's words saying "folder" while Athena's folders are on. */
export function useFolderI18n(): ReturnType<typeof useI18n> {
  const i18n = useI18n()
  const on = useAthenaFolders()

  return useMemo(() => {
    if (!on) {
      return i18n
    }

    const { sidebar } = i18n.t

    return { ...i18n, t: { ...i18n.t, sidebar: { ...sidebar, projects: { ...sidebar.projects, ...MOVE_WORDS } } } }
  }, [i18n, on])
}

/** The error card's words for `code`: "Move to folder" in the card for a chat whose working folder is gone. */
export function folderErrorCopy(code: string, copy: ErrorCardCopy): ErrorCardCopy {
  return code === 'workspace_unavailable' && athenaFoldersActive() ? { ...copy, body: MOVE_TEXT.workspaceGone } : copy
}

/**
 * Before a chat moves into `cwd`, while Athena's folders are on: rejects (with slice 30's message) when `cwd` is a
 * managed folder whose disk folder is gone; otherwise the folder's context file has just been written again. Loaded
 * on first use, so `store/projects.ts` does not import the folder stores.
 */
export async function checkFolderMove(cwd: string): Promise<void> {
  const { refuseGoneFolderMove } = await import('./folder-move')

  await refuseGoneFolderMove(cwd)
}

/**
 * `run()` (a move), after `checkFolderMove(cwd)` while Athena's folders are on; at once, with no wait, while they are
 * off, so upstream's move runs exactly as before. A refused check rejects without running the move.
 */
export function afterFolderMoveCheck<T>(cwd: string, run: () => Promise<T>): Promise<T> {
  return athenaFoldersActive() ? checkFolderMove(cwd).then(run) : run()
}
