/**
 * Under a chat's name, that the chat is about a ticket (F39 slice 16), with the way to it: its card on the board, or the
 * ticket's page when the board is off or the ticket is not on it. A new chat has no name yet, so there it is the ticket's.
 */

import { useStore } from '@nanostores/react'

import { sessionTitle } from '@/lib/chat-runtime'
import { requestRoute } from '@/store/recovery-requests'
import { $sessions, sessionMatchesStoredId } from '@/store/session'

import { QUIET_LINK } from '../folders/overview-sources'
import { idsOf } from '../panel/chats'

import { BOARD_TAB, projectPagePath, ticketPath } from './address'
import { columnOf } from './board-columns'
import { TALK_TEXT } from './decision-words'
import { $projectBoardOn, $suggestionsOn } from './gate'
import { useProjectWork } from './store'
import { $openTalk } from './talk'

/** The name of a chat with nothing sent yet that is about a ticket. */
export function DraftTicketName() {
  const talk = useStore($openTalk)

  return talk ? (
    <span className="flex min-w-0 items-center px-2.5 text-foreground" data-slot="chat-name">
      <span className="truncate text-body font-medium">{talk.title}</span>
    </span>
  ) : null
}

/** `chat`: null for a new one. */
export function TicketLine({ chat, projectId }: { chat: null | string; projectId: string }) {
  const on = useStore($suggestionsOn)
  const board = useStore($projectBoardOn)
  const talk = useStore($openTalk)
  const { items } = useProjectWork(on ? projectId : '')
  const session = useStore($sessions).find(row => chat !== null && sessionMatchesStoredId(row, chat))
  const ids = new Set([chat, ...(session ? idsOf(session) : [])])

  const item = items?.find(one => (one.talk ? ids.has(one.talk.session_id) : one.id === talk?.item))
  const id = item?.id ?? talk?.item
  const title = item?.title ?? talk?.title

  if (!on || !id || !title) {
    return null
  }

  const shown = board && item && columnOf(item, new Date()) !== null
  const name = session ? sessionTitle(session) : title

  return (
    <p
      className="flex min-w-0 flex-wrap gap-x-1 ps-8 pe-4 pb-1.5 text-label text-(--ui-text-tertiary)"
      data-testid="athena-ticket-line"
    >
      <span className="min-w-0 truncate">{TALK_TEXT.working(name === title ? null : title)}</span>
      <button
        className={`${QUIET_LINK} text-primary hover:text-primary`}
        onClick={() => requestRoute(shown ? projectPagePath(projectId, BOARD_TAB) : ticketPath(projectId, id))}
        type="button"
      >
        {shown ? TALK_TEXT.showOnBoard : TALK_TEXT.openTicket}
      </button>
    </p>
  )
}
