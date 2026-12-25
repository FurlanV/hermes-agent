/**
 * F18, project folders: the check before a chat moves into a project (F18 slice 32).
 *
 * Upstream already moves a chat: "Move to project" in its menu, a drag onto a project, the composer's folder picker
 * and the agent's `desktop_project` tool. Each changes the chat's working folder, and the chat is then listed under
 * the project that holds that path. The words of the move are upstream's own, in every language (F24 slice 02).
 *
 * While Athena's folders are on, before the menu, a drag or the folder picker moves a chat into a managed folder,
 * `checkFolderMove` asks the backend to get the folder ready (`folders.prepare`, `./folder-move.ts`). That refuses a
 * project whose folder is gone, with slice 30's message, and writes the folder's context file again, so the prompt
 * hermes rebuilds at the chat's next turn reads it as it is now.
 *
 * Off (row F18 off, a stock build, no snapshot) the call sites skip the check. This module stays light (no store
 * imports): `store/projects.ts` imports it.
 */

import { athenaFoldersActive } from './gate'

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
