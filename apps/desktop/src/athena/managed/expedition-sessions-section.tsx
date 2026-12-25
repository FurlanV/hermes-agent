/**
 * The last two sections of the Expedition page (F28 slice 36, design F), registered with `registerExpeditionPageSection`
 * (`installExpeditionSessionsSections`, from boot.ts), with no edit to an upstream file. The twins of the HPC page's
 * Agent sessions and Trash sections (hpc-sessions-section.tsx, hpc-trash-section.tsx).
 *
 * - **Agent sessions** (order 30): each chat that has an accepted Expedition session, as main lists them for the label
 *   by the chat input (`$expeditionChatSessions`, slice 22): the chat's title (the sidebar's, found by its stored id),
 *   its project, "End" and "Open chat". End asks once, then main ends the session
 *   (`athena:expedition:view:end`): the chat's next tool call that needs one answers `session_required` once, saying the
 *   user ended it and not to propose one again unless asked. Nothing on the workbench changes. Open chat opens the chat
 *   that holds the session. The Profile's session (a request with no chat) has no Open chat.
 * - **Trash** (order 40): the list of the Trash row of Settings › Expedition (`ExpeditionTrashList`, slice 26), so the
 *   two show the same items, with Restore and "Empty trash" behind its confirm. Under level `read` main answers
 *   `canChange: false` and the list shows neither; main refuses both anyway.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { $sessions } from '@/store/session'

import { $expedition } from './expedition'
import { $expeditionPageOn, type ExpeditionPageSectionProps, registerExpeditionPageSection } from './expedition-page'
import { $expeditionChatSessions, type ExpeditionChatSession } from './expedition-session'
import { EXPEDITION_TRASH, ExpeditionTrashList } from './expedition-trash'
import { endExpeditionChat } from './expedition-view'
import { openHpcJobChat } from './hpc-jobs-section'
import { hpcChatTitle } from './hpc-sessions-section'

/** The ids of the sections. */
export const EXPEDITION_SESSIONS_ID = 'sessions'
export const EXPEDITION_TRASH_ID = 'trash'

export const EXPEDITION_SESSIONS = {
  empty: 'The agent has no session on the workbench.',
  end: 'End',
  endConfirm: 'End session',
  endDescription:
    'The agent stops working on the workbench in this chat. Its runs go on and its files stay. It proposes a session again only if you ask it to.',
  endDone: 'Ended',
  endKeep: 'Keep it',
  endTitle: 'End this session?',
  ending: 'Ending…',
  failed: 'Athena could not end the session. Try again.',
  noSession: 'This chat has no session any more.',
  openChat: 'Open chat',
  profile: 'Requests with no chat',
  project: 'Project',
  title: 'Agent sessions',
  unknownChat: 'A chat this window does not show'
} as const

/** Have main end the chat's session; a refusal is thrown in words, for the dialog to show. */
export async function endExpeditionChatOrSay(chat: null | string): Promise<void> {
  const result = await endExpeditionChat(chat)

  if (!result?.ok) {
    throw new Error(result?.failure === 'no_session' ? EXPEDITION_SESSIONS.noSession : EXPEDITION_SESSIONS.failed)
  }
}

const rowKey = (session: ExpeditionChatSession): string => session.chat ?? 'profile'

function SessionRow({ session, title }: { session: ExpeditionChatSession; title: string }) {
  const [ending, setEnding] = useState(false)
  const heading = session.chat === null ? EXPEDITION_SESSIONS.profile : title || EXPEDITION_SESSIONS.unknownChat

  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-(--ui-stroke-tertiary) px-3 py-2 first:border-t-0"
      data-testid={`athena-expedition-session-${rowKey(session)}`}
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="truncate text-body was-14px text-foreground" data-testid="athena-expedition-session-title">
          {heading}
        </p>
        <p className="truncate text-label text-(--ui-text-secondary)" data-testid="athena-expedition-session-project">
          {EXPEDITION_SESSIONS.project} {session.projectName}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button onClick={() => setEnding(true)} size="sm" variant="outline">
          {EXPEDITION_SESSIONS.end}
        </Button>
        {session.chat ? (
          <Button onClick={() => openHpcJobChat(session.chat!)} size="sm" variant="outline">
            {EXPEDITION_SESSIONS.openChat}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        busyLabel={EXPEDITION_SESSIONS.ending}
        cancelLabel={EXPEDITION_SESSIONS.endKeep}
        confirmLabel={EXPEDITION_SESSIONS.endConfirm}
        description={`${heading}\n${EXPEDITION_SESSIONS.endDescription}`}
        destructive
        doneLabel={EXPEDITION_SESSIONS.endDone}
        onClose={() => setEnding(false)}
        onConfirm={() => endExpeditionChatOrSay(session.chat)}
        open={ending}
        title={EXPEDITION_SESSIONS.endTitle}
      />
    </li>
  )
}

/** The Agent sessions section: main's list, followed as it changes. */
export function ExpeditionSessionsSection(_props: ExpeditionPageSectionProps) {
  const sessions = useStore($expeditionChatSessions)
  const chats = useStore($sessions)

  if (sessions.length === 0) {
    return (
      <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-expedition-sessions-empty">
        {EXPEDITION_SESSIONS.empty}
      </p>
    )
  }

  return (
    <ul
        className="rounded-lg border border-(--ui-stroke-tertiary)"
        data-slot="athena-job-list"
        data-testid="athena-expedition-sessions"
      >
      {sessions.map(session => (
        <SessionRow key={rowKey(session)} session={session} title={hpcChatTitle(chats, session.chat)} />
      ))}
    </ul>
  )
}

/** The Trash section: the settings row's own list. */
export function ExpeditionTrashSection({ ready }: ExpeditionPageSectionProps) {
  const state = useStore($expedition)

  return (
    <div className="grid gap-2">
      <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_TRASH.hint}</p>
      <ExpeditionTrashList
        notReady={state?.key.refused ? EXPEDITION_TRASH.failedKeyRefused : EXPEDITION_TRASH.needsKey}
        ready={ready}
      />
    </div>
  )
}

/**
 * Put the two sections on the Expedition page while row F28 is on; take them out when it goes off. Called once at
 * boot. Returns the removal.
 */
export function installExpeditionSessionsSections(): () => void {
  let remove: (() => void) | null = null

  const off = $expeditionPageOn.subscribe(on => {
    if (on && !remove) {
      const removals = [
        registerExpeditionPageSection({
          id: EXPEDITION_SESSIONS_ID,
          order: 30,
          Section: ExpeditionSessionsSection,
          title: EXPEDITION_SESSIONS.title
        }),
        registerExpeditionPageSection({
          id: EXPEDITION_TRASH_ID,
          order: 40,
          Section: ExpeditionTrashSection,
          title: EXPEDITION_TRASH.title
        })
      ]

      remove = () => removals.forEach(removal => removal())
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
