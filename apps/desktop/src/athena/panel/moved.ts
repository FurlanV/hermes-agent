/**
 * F37 slice 25: after a chat moves into, out of or between projects, a message says what changed, with Undo. With the
 * look off a move says what it did before.
 *
 * Undo moves the chat back to the folder it worked in, so its context is the old one again from its next message. A
 * move changes neither the chat's time, its pin nor its place in an order made by hand, so its row is where it was.
 * Undo goes when a message is sent in the chat.
 */

import { computed } from 'nanostores'

import { getSession } from '@/hermes'
import { translateNow } from '@/i18n'
import { isEditableTarget } from '@/lib/keybinds/combo'
import { dismissNotification, notify, notifyError } from '@/store/notifications'
import { $projectTree, moveSessionToCwd } from '@/store/projects'
import { $sessions, sessionMatchesStoredId } from '@/store/session'
import { $workingSessionIds } from '@/store/session-states'

import { $athenaFoldersOn } from '../folders/gate'
import { $athenaLookRow } from '../look/look'

import { folderWithNoProject, projectOfChat } from './chat-place'
import { MOVED_TEXT } from './text'

const $sayMovesOn = computed([$athenaLookRow, $athenaFoldersOn], (look, folders) => look && folders)

const TOAST = 'athena-chat-moved'

const loadedChat = (id: string) => $sessions.get().find(row => sessionMatchesStoredId(row, id))

/** Stops listening for the message that is up. */
let off = () => {}

/** ⌘Z while the message is up: Undo's button is the last thing Tab comes to. Not in a text box, which has its own. */
function onUndoKey(run: () => void): () => void {
  const onKey = (event: KeyboardEvent) => {
    const undo = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z'

    if (undo && !event.defaultPrevented && !isEditableTarget(event.target)) {
      event.preventDefault()
      run()
    }
  }

  window.addEventListener('keydown', onKey)

  return () => window.removeEventListener('keydown', onKey)
}

/**
 * `move()`, which puts the chat in `projectId` (null: in no project), and the message. Resolves to false when it said
 * nothing, and rejects when the move did.
 */
export async function sayMove(
  id: string,
  profile: null | string | undefined,
  projectId: null | string,
  move: () => Promise<void>
): Promise<boolean> {
  if (!$sayMovesOn.get()) {
    await move()

    return false
  }

  const from = projectOfChat(id)
  // An older chat, which the panel has not loaded: ask for it. With no answer there is no folder to go back to.
  const chat = loadedChat(id) ?? (await getSession(id, profile ?? undefined).catch(() => null))

  await move()

  const to = projectId && $projectTree.get().find(node => node.id === projectId)

  const undo = async () => {
    try {
      await moveSessionToCwd(id, chat?.cwd || chat?.git_repo_root || (await folderWithNoProject()), profile)
      notify({ durationMs: 2_000, id: TOAST, kind: 'success', message: MOVED_TEXT.back(from?.label) })
    } catch (error) {
      notifyError(error, translateNow('sidebar.projects.moveFailed'))
    }
  }

  off()
  notify({
    action: chat ? { label: MOVED_TEXT.undo, onClick: () => void undo() } : undefined,
    id: TOAST,
    kind: 'success',
    message: to ? MOVED_TEXT.into(to.label) : MOVED_TEXT.out(from?.label),
    onDismiss: () => off()
  })

  if (chat) {
    const offKey = onUndoKey(() => {
      dismissNotification(TOAST)
      void undo()
    })

    const offSent = $workingSessionIds.listen(working => {
      if (working.some(other => other === id || sessionMatchesStoredId(chat, other))) {
        dismissNotification(TOAST)
      }
    })

    off = () => {
      off = () => {}
      offKey()
      offSent()
    }
  }

  return true
}
