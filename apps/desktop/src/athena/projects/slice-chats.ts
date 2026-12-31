/**
 * The chat that works on a slice of a plan (F39 slice 11). When Athena has to write something for a slice, the window
 * opens a chat in the project with a first message to send, and tells the plugin which chat that is (`slice.link`) before
 * the message is sent: the plugin then gives the chat its slice.
 *
 * As with a ticket's chat (talk.ts), a new chat has no id until then, so this window remembers which draft is of which
 * slice. `installSliceChats` is called once at boot.
 */

import { atom } from 'nanostores'

import { NEW_CHAT_ROUTE } from '@/app/routes'
import { $freshDraftKey } from '@/store/composer'
import { notifyError } from '@/store/notifications'
import { requestRoute } from '@/store/recovery-requests'
import { $selectedStoredSessionId } from '@/store/session'

import { type ChatText, doSlice, editSliceText } from './chat-texts'
import { $planningOn } from './gate'
import type { Plan, PlanSlice } from './plan-store'
import { SLICE_RPC } from './slice-store'
import { SLICE_TEXT } from './slice-words'
import { askPlugin, itemNow, keepOne } from './store'
import { isChatOf, isInProject, openChatWith, openDraftIn, talkThrough } from './talk'
import type { WorkItem } from './work-types'

export const $sliceDraft = atom<null | { draft: string; project: string; slice: string }>(null)

/** Opens the chat of a slice that was started, or a new one. `text`: what its message box starts with. */
export async function openSliceChat(item: WorkItem, plan: Plan, slice: PlanSlice, text?: ChatText): Promise<void> {
  const { project_id: project } = item
  const chat = slice.work?.chat

  if (chat) {
    openChatWith(chat.session_id, text)

    return
  }

  const last = $sliceDraft.get()

  // What the user typed there is still there.
  if (last?.slice === slice.id && last.draft === $freshDraftKey.get() && !$selectedStoredSessionId.get()) {
    requestRoute(NEW_CHAT_ROUTE)

    return
  }

  await openDraftIn(
    project,
    draft => $sliceDraft.set({ draft, project, slice: slice.id }),
    text ?? doSlice(itemNow(item), plan, slice)
  )
}

/** "Edit script": the slice's chat, or the ticket's for one that does not run, with what to ask there. */
export function editSliceScript(item: WorkItem, plan: Plan, slice: PlanSlice): Promise<void> {
  const text = editSliceText(item, plan, slice)

  return slice.work?.chat || slice.status === 'starting' ? openSliceChat(item, plan, slice, text) : talkThrough(item, text)
}

export function installSliceChats(): () => void {
  return $selectedStoredSessionId.listen((chat, before) => {
    const mine = $sliceDraft.get()

    if (!mine || !isChatOf(mine.draft, chat, before)) {
      return
    }

    $sliceDraft.set(null)

    if ($planningOn.get() && isInProject(chat, mine.project)) {
      void askPlugin<WorkItem>(SLICE_RPC.link, { session_id: chat, slice_id: mine.slice }).then(keepOne, (error: unknown) =>
        notifyError(error, SLICE_TEXT.notLinked)
      )
    }
  })
}
