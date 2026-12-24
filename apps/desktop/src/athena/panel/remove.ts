/**
 * F24 slice 11: take a chat out of its project. A chat is in a project by its working folder, so it moves to the folder
 * a new chat with no project starts in. Hermes's own move does the rest: it refuses while the chat is working, and it
 * changes no message and no file.
 *
 * Offered by the chat's menu (`RemoveFromProjectItem`) and by a drop on the Chats section (`chatsDropTargets`).
 */

import { computed } from 'nanostores'

import { queryAllVisible } from '@/components/pane-shell/pane-visibility'
import { translateNow } from '@/i18n'
import { notifyError } from '@/store/notifications'
import { moveSessionToCwd } from '@/store/projects'

import { $athenaFoldersOn } from '../folders/gate'
import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

import { folderWithNoProject, projectOfChat } from './chat-place'
import { sayMove } from './moved'

/** Row F24 with Athena's folders. Not only while the panel has its three sections: the menu is on a chat's tab too. */
export const $removeFromProjectOn = computed(
  [$clientConfig, $athenaFoldersOn],
  (snapshot, folders) => folders && rowIsOn(snapshot, 'F24')
)

/** Take the chat out of its project. Says why when it cannot. */
export async function removeFromProject(sessionId: string, profile?: null | string): Promise<void> {
  try {
    await sayMove(sessionId, profile, null, async () =>
      moveSessionToCwd(sessionId, await folderWithNoProject(), profile)
    )
  } catch (error) {
    notifyError(error, translateNow('sidebar.projects.moveFailed'))
  }
}

/** The Chats section, for a chat that is dragged out of a project. Nothing to drop on for any other. */
export const chatsDropTargets = (sessionId: string): HTMLElement[] =>
  $removeFromProjectOn.get() && projectOfChat(sessionId)
    ? queryAllVisible('[data-panel-chats] > [data-session-unpin-drop]')
    : []
