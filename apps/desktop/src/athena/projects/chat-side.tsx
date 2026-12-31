/**
 * Beside a chat of a project (F39 slice 08): the tasks Athena picked up from it, and below them the project's chats.
 *
 * `ChatSide` is around the main chat (app/contrib/wiring.tsx). With row F39b off it is not there at all; with it on, the
 * chat keeps its place in the page whether or not the panel is shown, so opening a chat of a project draws nothing
 * again. In a narrow window there is no room: the suggestions are then on the Backlog tab, whose name counts them.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useId } from 'react'
import { useLocation } from 'react-router'

import { openSession, openSessionIntentFromModifiers } from '@/app/open-session'
import { routeSessionId } from '@/app/routes'
import { sessionTitle } from '@/lib/chat-runtime'
import { cn } from '@/lib/utils'
import { requestRoute } from '@/store/recovery-requests'
import { $selectedStoredSessionId, $sessions, sessionMatchesStoredId } from '@/store/session'

import { useChatProject } from '../folders/chat-project-item'
import { $managedFolders } from '../folders/store'
import { idsOf } from '../panel/chats'
import { leaveProjectOf } from '../panel/scope'

import { CHATS_TAB_ID, projectPagePath } from './address'
import { useProjectChatList } from './chat-list'
import { useChatCount } from './chats'
import { $suggestionsOn } from './gate'
import { KeepSendsNote } from './plan-sent'
import { useProjectWork } from './store'
import { useSorting } from './suggestion-store'
import { SUGGESTION_TEXT } from './suggestion-words'
import { SuggestionRows } from './suggestions'

const CHATS_SHOWN = 3

function Heading({ children, id }: { children: string; id: string }) {
  return (
    <h2 className="border-b border-(--ui-stroke-tertiary) pb-2 text-section text-foreground" id={id}>
      {children}
    </h2>
  )
}

function PickedUp({ chat, projectId }: { chat: string; projectId: string }) {
  const id = useId()
  const { items, on } = useProjectWork(projectId)
  const session = useStore($sessions).find(row => sessionMatchesStoredId(row, chat))
  const ids = new Set([chat, ...(session ? idsOf(session) : [])])

  const sorting = useSorting(items ?? [], ({ quotes }) =>
    quotes.some(({ session_id }) => session_id !== null && ids.has(session_id))
  )

  // Nothing is said while the first answer is awaited.
  return on && items ? (
    <section aria-labelledby={id} data-testid="athena-picked-up">
      <Heading id={id}>{SUGGESTION_TEXT.beside}</Heading>
      <div className="pt-3 empty:hidden">
        <KeepSendsNote waiting={sorting.waiting} />
      </div>
      <SuggestionRows label={id} sorting={sorting} />
      <p className="pt-3 text-label text-(--ui-text-tertiary)">
        {sorting.rows.length > 0 ? SUGGESTION_TEXT.later : SUGGESTION_TEXT.none}
      </p>
    </section>
  ) : null
}

const ROW =
  '-mx-2 w-[calc(100%+1rem)] cursor-pointer truncate rounded-md px-2 py-2 text-left text-body outline-none hover:bg-(--ui-row-hover-background) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

function ProjectChats({ chat, projectId }: { chat: string; projectId: string }) {
  const id = useId()
  const chats = useProjectChatList(projectId).chats ?? []
  const count = useChatCount(projectId)
  const open = chats.find(row => sessionMatchesStoredId(row, chat))
  const first = chats.slice(0, CHATS_SHOWN)
  // The open chat is always among them.
  const shown = open && !first.includes(open) ? [open, ...first.slice(0, CHATS_SHOWN - 1)] : first

  return shown.length > 0 ? (
    <section aria-labelledby={id} data-testid="athena-side-chats">
      <Heading id={id}>{SUGGESTION_TEXT.chats}</Heading>
      <ul>
        {shown.map(row => (
          <li className="border-b border-(--ui-stroke-tertiary)" key={row.id}>
            <button
              aria-current={row === open ? 'page' : undefined}
              className={cn(ROW, row === open ? 'font-medium text-foreground' : 'text-(--ui-text-secondary)')}
              onClick={event => {
                leaveProjectOf(row)
                openSession(row.id, requestRoute, openSessionIntentFromModifiers(event))
              }}
              type="button"
            >
              {sessionTitle(row)}
            </button>
          </li>
        ))}
      </ul>
      <button
        className={cn(ROW, 'text-(--ui-text-secondary)')}
        onClick={() => requestRoute(projectPagePath(projectId, CHATS_TAB_ID))}
        type="button"
      >
        {SUGGESTION_TEXT.showAll(Math.max(count, chats.length))}
      </button>
    </section>
  ) : null
}

function Side() {
  const chat = useStore($selectedStoredSessionId)
  const routed = routeSessionId(useLocation().pathname) !== null
  const project = useChatProject(chat)
  const managed = useStore($managedFolders)

  return chat && routed && project && managed.has(project.id) ? (
    // No <aside>: hermes takes the lines at the sides of one away in a pane (pane-shell/tree/renderer).
    <div
      aria-label={project.label}
      className="hidden w-75 shrink-0 content-start gap-7 overflow-y-auto border-l border-(--ui-stroke-tertiary) bg-(--ui-chat-surface-background) px-6 pt-5 pb-7 @min-[48rem]/beside:grid"
      data-slot="athena-chat-side"
      key={chat}
      role="complementary"
    >
      <PickedUp chat={chat} projectId={project.id} />
      <ProjectChats chat={chat} projectId={project.id} />
    </div>
  ) : null
}

export function ChatSide({ children }: { children: ReactNode }) {
  return useStore($suggestionsOn) ? (
    <div className="@container/beside flex h-full min-w-0">
      <div className="h-full min-w-0 flex-1">{children}</div>
      <Side />
    </div>
  ) : (
    children
  )
}
