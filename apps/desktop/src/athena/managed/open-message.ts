/**
 * Open a chat in the main place, at one of its messages (F39 slices 08 and 16): the chat of words the user said, of a
 * decision, or of a line of a project's overview. A chat takes a moment to load, so the message is looked for until the
 * chat is there. When the message is gone, the chat opens. What is asked for last is what opens.
 */

import { PRIMARY_SESSION_VIEW } from '@/app/chat/session-view'
import { sessionRoute } from '@/app/routes'
import { requestRoute } from '@/store/recovery-requests'

import { showMessage } from './chat-jobs'

/** How long a chat may take to load before the click is only an opened chat. */
const LOAD_MS = 15_000
const LOOK_AGAIN_MS = 100

export interface MessagePlace {
  /** The message in the chat; null when it is not there any more. */
  row: null | number
  /** The chat, by the id it has now; null when it is not there any more. */
  session_id: null | string
}

let asked = 0

export async function openMessage(find: () => Promise<MessagePlace>): Promise<void> {
  const mine = ++asked
  const { row, session_id: chat } = await find()

  if (mine !== asked || !chat) {
    return
  }

  requestRoute(sessionRoute(chat))

  const until = Date.now() + LOAD_MS

  const look = () => {
    const pane = document.querySelector('[data-composer-target="main"]')
    const { $messagesEmpty, $storedId } = PRIMARY_SESSION_VIEW

    if (mine !== asked || row === null) {
      return
    }

    if ($storedId.get() === chat && !$messagesEmpty.get() && pane?.querySelector('[data-slot="aui_thread-viewport"]')) {
      void showMessage(pane, row)
    } else if (Date.now() < until) {
      setTimeout(look, LOOK_AGAIN_MS)
    }
  }

  setTimeout(look, LOOK_AGAIN_MS)
}
