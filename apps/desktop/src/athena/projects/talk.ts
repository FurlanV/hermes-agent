/**
 * The chat in which a ticket is talked through (F39 slice 16). The plugin keeps which chat that is (`item.talk`), and
 * tells the chat its ticket with the user's first message.
 *
 * `talkThrough(item)` opens the ticket's chat, or a new one in the project. A new chat has no id before its first message
 * is sent, so until then this window remembers which draft is about which ticket (`$talk`). The moment the draft gets its
 * chat, and before its message is sent, the plugin is told: `installTicketChats`, called once at boot. A draft that the
 * user takes out of the project is about no ticket.
 */

import { atom, computed } from 'nanostores'

import { NEW_CHAT_ROUTE, sessionRoute } from '@/app/routes'
import { $freshDraftKey, newSessionDraftAnnouncedFor } from '@/store/composer'
import { notifyError } from '@/store/notifications'
import { projectIdForCwd, requestStartWorkSession } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'
import { $selectedStoredSessionId, $sessions, sessionMatchesStoredId } from '@/store/session'

import { folderGone } from '../folders/folder-gone'
import { $newChatPlace } from '../folders/new-chat-project'
import { $managedFolders } from '../folders/store'

import { TALK_TEXT } from './decision-words'
import { $suggestionsOn } from './gate'
import { askPlugin, keepOne, WORK_RPC } from './store'
import type { WorkItem } from './work-types'

interface Talk {
  /** The chat, from when it has an id until the plugin has it. */
  chat: null | string
  /** The key of the draft. */
  draft: string
  item: string
  project: string
  title: string
}

export const $talk = atom<null | Talk>(null)

/** The ticket of the chat in the main place, while only this window knows it. */
export const $openTalk = computed(
  [$talk, $freshDraftKey, $selectedStoredSessionId, $newChatPlace, $suggestionsOn],
  (talk, draft, selected, { project }, on) =>
    on && talk && (selected ? talk.chat === selected : talk.draft === draft && project?.id === talk.project)
      ? talk
      : null
)

export async function talkThrough({ id, project_id: project, talk, title }: WorkItem): Promise<void> {
  if (talk) {
    requestRoute(sessionRoute(talk.session_id))

    return
  }

  const last = $talk.get()

  // What the user typed there is still there.
  if (last && last.item === id && last.draft === $freshDraftKey.get() && !last.chat && !$selectedStoredSessionId.get()) {
    requestRoute(NEW_CHAT_ROUTE)

    return
  }

  const path = $managedFolders.get().get(project)?.path

  if (!path || (await folderGone(path))) {
    return
  }

  const off = $freshDraftKey.listen(draft => {
    off()
    $talk.set({ chat: null, draft, item: id, project, title })
  })

  requestStartWorkSession(path)
}

export function installTicketChats(): () => void {
  return $selectedStoredSessionId.listen((chat, before) => {
    const talk = $talk.get()

    // Another chat that is opened is not the draft's: only the draft's own was announced.
    if (!chat || before || talk?.draft !== $freshDraftKey.get() || !newSessionDraftAnnouncedFor(chat)) {
      return
    }

    const cwd = $sessions.get().find(row => sessionMatchesStoredId(row, chat))?.cwd

    if (!$suggestionsOn.get() || (cwd && projectIdForCwd(cwd) !== talk.project)) {
      $talk.set(null)

      return
    }

    $talk.set({ ...talk, chat })

    void askPlugin<WorkItem>(WORK_RPC.talk, { item_id: talk.item, session_id: chat })
      .then(keepOne, (error: unknown) => notifyError(error, TALK_TEXT.failed))
      .finally(() => {
        if ($talk.get()?.chat === chat) {
          $talk.set(null)
        }
      })
  })
}
