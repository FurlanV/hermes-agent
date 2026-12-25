/**
 * "HPC session…" and "Expedition session…" in a chat's menu (F37 slice 21, row F37c): the session actions menu, opened
 * from the tab and from the chat's row in the left panel. Each is there for a chat that has one, and opens a dialog
 * (chat-session-dialog.tsx). This file is what hermes's menu needs, and no more.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'

import { type MenuKit, renderActionItem } from '@/components/ui/actions-menu'
import { triggerHaptic } from '@/lib/haptics'
import { $sessions, sessionMatchesStoredId } from '@/store/session'

import { $expeditionChatSessions } from './expedition-session'
import { $hpcSessionsView } from './hpc-view'
import { $jobCardsOn } from './job-cards-row'

export const CHAT_SESSION = {
  expedition: 'Expedition session…',
  expeditionTitle: 'Expedition session',
  hpc: 'HPC session…',
  hpcTitle: 'HPC session',
  openExpedition: 'Open Expedition'
} as const

/** The session a dialog is open for, by hermes's id of its chat. */
export const $chatSessionDialog = atom<{ chat: string; where: 'expedition' | 'hpc' } | null>(null)

/** Main's id of the chat's session: the menu may hold another id of the same chat (a compressed chat has several). */
function sessionChat(entries: readonly { chat: null | string }[], sessionId: string): null | string {
  if (entries.some(entry => entry.chat === sessionId)) {
    return sessionId
  }

  const row = entries.length > 0 ? $sessions.get().find(session => sessionMatchesStoredId(session, sessionId)) : null

  return (row && entries.find(entry => entry.chat && sessionMatchesStoredId(row, entry.chat))?.chat) ?? null
}

/** The two items of a chat's menu. Nothing for a chat with no session, and with the row off. */
export function ChatSessionItems({ kit, onOpen, sessionId }: { kit: MenuKit; onOpen: () => void; sessionId: string }) {
  const on = useStore($jobCardsOn)
  const hpc = sessionChat(useStore($hpcSessionsView), sessionId)
  const expedition = sessionChat(useStore($expeditionChatSessions), sessionId)

  if (!on) {
    return null
  }

  const item = (where: 'expedition' | 'hpc', chat: string) =>
    renderActionItem(kit, {
      disabled: false,
      icon: where === 'hpc' ? 'server' : 'cloud',
      label: CHAT_SESSION[where],
      onSelect: () => {
        triggerHaptic('selection')
        onOpen()
        $chatSessionDialog.set({ chat, where })
      }
    })

  return (
    <>
      {hpc ? item('hpc', hpc) : null}
      {expedition ? item('expedition', expedition) : null}
    </>
  )
}
