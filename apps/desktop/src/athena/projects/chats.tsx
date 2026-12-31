/**
 * A project's Chats tab (F39 slice 03): every chat of the project, with when it was last used and what it is at, a
 * search over their names, and New chat. A chat has here what its row in the left panel has: a click opens it (with ⌘
 * in a new tab, with ⇧⌘ in a window), its menu is under the dots and the right button, and it can be dragged onto
 * another project's row or beside an open chat.
 */

import { useStore } from '@nanostores/react'
import { IconDots, IconPin } from '@tabler/icons-react'
import { useMemo, useState } from 'react'

import { startSessionDrag } from '@/app/chat/session-drag'
import { PROJECT_SESSION_PAGE, useRevealedRows } from '@/app/chat/sidebar/projects/model'
import { SessionActionsMenu, SessionContextMenu } from '@/app/chat/sidebar/session-actions-menu'
import { openSession, openSessionIntentFromModifiers } from '@/app/open-session'
import { Button } from '@/components/ui/button'
import { SearchField } from '@/components/ui/search-field'
import type { SessionInfo } from '@/hermes'
import { useI18n } from '@/i18n'
import { sessionTitle } from '@/lib/chat-runtime'
import { fmtDateTime, relativeTime } from '@/lib/time'
import { useStoreSelector } from '@/lib/use-session-slice'
import { cn } from '@/lib/utils'
import { $pinnedSessionIds, pinSession, unpinSession } from '@/store/layout'
import { notifyError } from '@/store/notifications'
import { $projectTree, requestStartWorkSession } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'
import { sessionPinId } from '@/store/session'
import { $sessionDotStateById } from '@/store/session-dot-state'
import { $removedSessionIds } from '@/store/session-removal'
import { sessionTileDelegate } from '@/store/session-states'
import { markSessionUnread } from '@/store/session-unread-remote'

import { folderGone } from '../folders/folder-gone'
import { projectChatsStore } from '../folders/project-chats'
import { $managedFolders } from '../folders/store'
import { type ChatJobs, type ChatRowMark, chatRowMark } from '../managed/job-attention'
import { $jobsByChat } from '../managed/job-attention-store'
import { JOB_CARD } from '../managed/job-card-words'
import { leaveProjectOf } from '../panel/scope'

import { useProjectChatList } from './chat-list'
import type { ProjectTabProps } from './tabs'

export const CHATS_TAB = {
  empty: 'No chats yet',
  emptyHint: 'A chat you start here uses this project’s files.',
  failed: 'The older chats could not be read.',
  list: 'Chats of this project',
  loading: 'Reading the older chats…',
  marks: {
    failed: (place: string) => `${place} job failed`,
    'job-running': (place: string) => `Job running on ${place}`,
    unread: () => 'Unread',
    waiting: () => 'Needs you',
    working: () => 'Athena is working'
  } satisfies Record<ChatRowMark, (place: string) => string>,
  more: (count: number) => `Show ${count} more`,
  newChat: 'New chat',
  none: 'No chat has this in its name.',
  partial: 'Only the chats used last are here.',
  pinned: 'Pinned',
  search: 'Search chats',
  tryAgain: 'Try again'
} as const

/** The number after the tab's name. Nothing until the projects have been read. */
export function ChatCount({ projectId }: { projectId: string }) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))
  const filed = useStore($projectTree).find(project => project.id === projectId)?.sessionIds
  const removed = useStore($removedSessionIds)
  // The tree is a snapshot: a chat deleted since is still in its count.
  const count = (chats?.count ?? 0) - (filed ?? []).filter(id => removed.has(id)).length

  return count > 0 ? count : null
}

const placeOf = (jobs: ChatJobs | undefined): string => {
  const place = jobs?.failed ?? jobs?.running[0]

  return place ? JOB_CARD.place[place] : ''
}

function ChatMark({ chat }: { chat: string }) {
  const jobs = useStoreSelector($jobsByChat, chats => chats[chat])
  const mark = useStoreSelector($sessionDotStateById, dots => chatRowMark(dots[chat] ?? 'idle', jobs))

  return (
    mark && (
      <span
        className={cn(
          'shrink-0 text-label',
          mark === 'failed'
            ? 'text-(--status-danger)'
            : mark === 'waiting'
              ? 'text-(--status-warning)'
              : 'text-(--ui-text-secondary)'
        )}
        data-testid="athena-chat-mark"
      >
        {CHATS_TAB.marks[mark](placeOf(jobs))}
      </span>
    )
  )
}

/** What the chat's menu does, as its row in the left panel does it. */
function useChatActions(chat: SessionInfo) {
  const { t } = useI18n()
  const pinned = useStore($pinnedSessionIds).includes(sessionPinId(chat))
  const unread = chat.unread === true

  return {
    archived: Boolean(chat.archived),
    onArchive: () => void sessionTileDelegate()?.archiveSession(chat.id),
    onBranch: () => void sessionTileDelegate()?.branchSession(chat.id),
    onDelete: () => void sessionTileDelegate()?.deleteSession(chat.id),
    onPin: () => (pinned ? unpinSession : pinSession)(sessionPinId(chat)),
    onToggleUnread: () =>
      void markSessionUnread(chat.id, !unread).catch((error: unknown) =>
        notifyError(error, t.sidebar.row.unreadFailed)
      ),
    pinned,
    profile: chat.profile,
    sessionId: chat.id,
    title: sessionTitle(chat),
    unread
  }
}

function ChatRow({ chat }: { chat: SessionInfo }) {
  const { t } = useI18n()
  const actions = useChatActions(chat)
  const { pinned, title } = actions
  const used = (chat.last_active || chat.started_at) * 1000

  return (
    <SessionContextMenu {...actions}>
      <li
        className="group/chat relative -mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 after:absolute after:inset-x-2 after:bottom-0 after:border-b after:border-(--ui-stroke-tertiary) hover:bg-(--ui-row-hover-background)"
        data-testid="athena-project-chat"
        onPointerDown={event => {
          if (!(event.target as HTMLElement).closest('[data-row-actions]')) {
            startSessionDrag({ id: chat.id, profile: chat.profile || 'default', title }, event)
          }
        }}
      >
        <button
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.75 self-stretch rounded-sm text-left text-body text-foreground outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onClick={event => {
            leaveProjectOf(chat)
            openSession(chat.id, requestRoute, openSessionIntentFromModifiers(event))
          }}
          type="button"
        >
          {pinned ? (
            <IconPin aria-label={CHATS_TAB.pinned} className="size-3.5 shrink-0 text-(--ui-text-tertiary)" role="img" stroke={1.6} />
          ) : null}
          <span className="truncate">{title}</span>
        </button>
        <ChatMark chat={chat.id} />
        {used > 0 ? (
          <time
            className="shrink-0 text-right text-label text-(--ui-text-tertiary)"
            dateTime={new Date(used).toISOString()}
            title={fmtDateTime.format(used)}
          >
            {relativeTime(used)}
          </time>
        ) : null}
        <span className="flex shrink-0" data-row-actions>
          <SessionActionsMenu {...actions}>
            <Button
              aria-label={`${t.sidebar.row.sessionActions}: ${title}`}
              className="text-(--ui-text-tertiary)"
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <IconDots aria-hidden className="size-4" stroke={1.6} />
            </Button>
          </SessionActionsMenu>
        </span>
      </li>
    </SessionContextMenu>
  )
}

function ChatRows({ chats }: { chats: readonly SessionInfo[] }) {
  const { more, showMore, shown } = useRevealedRows([...chats], PROJECT_SESSION_PAGE)

  return (
    <>
      <ul aria-label={CHATS_TAB.list}>
        {shown.map(chat => (
          <ChatRow chat={chat} key={chat.id} />
        ))}
      </ul>
      {more > 0 ? (
        <Button className="-ml-2 justify-self-start" onClick={showMore} size="sm" type="button" variant="ghost">
          {CHATS_TAB.more(more)}
        </Button>
      ) : null}
    </>
  )
}

export function ChatsTab({ projectId }: ProjectTabProps) {
  const [query, setQuery] = useState('')
  const { chats, error, loading, partial, reload } = useProjectChatList(projectId)
  const path = useStore($managedFolders).get(projectId)?.path
  const wanted = query.trim().toLowerCase()

  const found = useMemo(
    () => (chats ?? []).filter(chat => sessionTitle(chat).toLowerCase().includes(wanted)),
    [chats, wanted]
  )

  const newChat = async () => {
    if (path && !(await folderGone(path))) {
      requestStartWorkSession(path)
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex min-h-7 items-center justify-between gap-4">
        {chats?.length ? (
          <SearchField
            aria-label={CHATS_TAB.search}
            containerClassName="w-64"
            onChange={setQuery}
            placeholder={CHATS_TAB.search}
            value={query}
          />
        ) : (
          <span />
        )}
        <Button className="shrink-0" disabled={!path} onClick={() => void newChat()} size="sm" type="button">
          {CHATS_TAB.newChat}
        </Button>
      </div>
      {found.length > 0 ? <ChatRows chats={found} key={wanted} /> : null}
      {chats?.length === 0 && !loading && !partial ? (
        <div className="text-body">
          <p className="text-(--ui-text-secondary)">{CHATS_TAB.empty}</p>
          <p className="mt-0.5 text-label text-(--ui-text-tertiary)">{CHATS_TAB.emptyHint}</p>
        </div>
      ) : null}
      {chats?.length && found.length === 0 && !loading ? (
        <p className="text-body text-(--ui-text-secondary)">{CHATS_TAB.none}</p>
      ) : null}
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-body text-(--ui-text-secondary)" role="alert">
          <p>{CHATS_TAB.failed}</p>
          <Button onClick={reload} size="sm" type="button" variant="outline">
            {CHATS_TAB.tryAgain}
          </Button>
        </div>
      ) : loading || partial ? (
        <p className="text-label text-(--ui-text-tertiary)" role="status">
          {loading ? CHATS_TAB.loading : CHATS_TAB.partial}
        </p>
      ) : null}
    </div>
  )
}
