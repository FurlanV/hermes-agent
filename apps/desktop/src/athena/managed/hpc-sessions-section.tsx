/**
 * The "Agent sessions" section of the HPC page (F20 slice 09): the chats in which the agent holds a session on the
 * cluster, as main lists them (`$hpcSessionsView`, hpc-view.ts).
 *
 * - One row per session: the chat's title, the working directory, the account and partition, where the environment
 *   setup stands, a proposal that waits for the user, and the running command with how long it has run.
 * - The title is the renderer's own (`$sessions`, the list the sidebar shows), found by the chat's stored id. A chat
 *   this window does not know shows its working directory only. The Profile's shell (`chat: null`: the commands of
 *   requests that name no chat) is named as such.
 * - "Stop" (only while a command runs) stops the command; "End" asks once, then ends the session; "Open chat" opens
 *   the chat. Each sends the chat's id and nothing else, and the row follows what main sends after. Edit is in the
 *   chat's chip (slice 10).
 * - Not connected, the section says in one line that it needs the connection (the page's own notice has the Connect
 *   button).
 *
 * It is there only while rows F19 and F20 are on in the Athena build (`installHpcSessionsSection`, from boot.ts),
 * and edits no upstream file.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { sessionTitle } from '@/lib/chat-runtime'
import { $sessions, sessionMatchesStoredId } from '@/store/session'
import type { SessionInfo } from '@/types/hermes'

import type { HpcViewSessionFailure } from '../../../electron/athena/hpc-view-types'

import { openHpcJobChat } from './hpc-jobs-section'
import { $hpcPageOn, type HpcPageSectionProps, registerHpcPageSection } from './hpc-page'
import { $hpcSessionsView, endHpcChat, type HpcViewCommand, type HpcViewSession, interruptHpcChat } from './hpc-view'

/** The id of the section. */
export const HPC_SESSIONS_ID = 'sessions'

export const HPC_SESSIONS = {
  account: 'Account',
  empty: 'The agent has no session on the cluster.',
  end: 'End',
  endConfirm: 'End session',
  endDescription:
    'The running command is stopped and the shell of this chat on the cluster is reset. The agent asks for a session again when it next needs the cluster.',
  endDone: 'Ended',
  endKeep: 'Keep it',
  endTitle: 'End this session?',
  ending: 'Ending…',
  environment: {
    applied: 'Environment applied',
    failed: 'Environment setup failed',
    not_applied: 'Environment not applied yet'
  },
  noSession: 'No session accepted yet',
  notConnected: "Connect to the HPC to see the agent's sessions.",
  openChat: 'Open chat',
  partition: 'Partition',
  profileShell: 'Commands with no chat (the shell every such command shares)',
  running: 'Running',
  stop: 'Stop',
  title: 'Agent sessions',
  waiting: 'Waiting for your answer'
} as const

/** Why an act on a chat's session was not done, in words. */
export const HPC_SESSION_FAILURES: Readonly<Record<HpcViewSessionFailure, string>> = {
  bad_request: 'Athena could not do that. Try again.',
  dialog_open: 'The session dialog for this chat is already open.',
  no_command: 'No command is running in this chat.',
  no_session: 'This chat has no session on the cluster.',
  no_window: 'Athena could not show the session dialog. Try again.',
  too_many_dialogs: 'Too many session dialogs are open. Answer one of them first.'
}

/** What is said when main did not answer at all. */
export const HPC_SESSION_NO_ANSWER = 'Athena could not do that. Try again.'

/** An act's answer in words: null when it was done. */
export function hpcSessionFailure(
  result: { failure: HpcViewSessionFailure; ok: false } | { ok: true } | null
): null | string {
  if (!result) {
    return HPC_SESSION_NO_ANSWER
  }

  return result.ok ? null : (HPC_SESSION_FAILURES[result.failure] ?? HPC_SESSION_NO_ANSWER)
}

/** Have main end the chat's session; a refusal is thrown in words, for the dialog to show. */
export async function endHpcChatOrSay(chat: null | string): Promise<void> {
  const failure = hpcSessionFailure(await endHpcChat(chat))

  if (failure) {
    throw new Error(failure)
  }
}

/** How long something has run: "0:07", "12:05", "1:02:03". */
export function hpcElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const two = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)

  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`
}

/** How long a command has run, counted each second while the window is visible; '' when none runs. */
export function useHpcCommandElapsed(command: HpcViewCommand | null): string {
  const startedAt = command?.startedAt ?? null
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (startedAt === null) {
      return
    }

    let timer: null | ReturnType<typeof setInterval> = null

    const follow = () => {
      const visible = document.visibilityState !== 'hidden'

      if (visible && !timer) {
        setNow(Date.now())
        timer = setInterval(() => setNow(Date.now()), 1000)
      } else if (!visible && timer) {
        clearInterval(timer)
        timer = null
      }
    }

    follow()
    document.addEventListener('visibilitychange', follow)

    return () => {
      document.removeEventListener('visibilitychange', follow)

      if (timer) {
        clearInterval(timer)
      }
    }
  }, [startedAt])

  return startedAt === null ? '' : hpcElapsed(now - startedAt)
}

/** The title of a chat as the sidebar shows it, by its stored id; '' for a chat this window does not know. */
export function hpcChatTitle(sessions: readonly SessionInfo[], chat: null | string): string {
  const row = chat ? sessions.find(session => sessionMatchesStoredId(session, chat)) : undefined

  return row ? sessionTitle(row) : ''
}

/** "Account lab_acct · Partition short", with what the session sets. */
export function hpcSessionDefaults(values: NonNullable<HpcViewSession['values']>): string {
  return [
    values.account ? `${HPC_SESSIONS.account} ${values.account}` : '',
    values.partition ? `${HPC_SESSIONS.partition} ${values.partition}` : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The running command: its text on one line (all of it in the tooltip) and how long it has run. */
export function HpcSessionCommand({ command }: { command: HpcViewCommand }) {
  const elapsed = useHpcCommandElapsed(command)

  return (
    <p className="flex min-w-0 items-baseline gap-2 text-label" data-testid="athena-hpc-session-command">
      <span className="shrink-0 text-(--ui-text-tertiary)">{HPC_SESSIONS.running}</span>
      <code className="min-w-0 truncate font-mono text-foreground" title={command.text}>
        {command.text}
      </code>
      <span className="shrink-0 tabular-nums text-(--ui-text-secondary)" data-testid="athena-hpc-session-elapsed">
        {elapsed}
      </span>
    </p>
  )
}

const rowKey = (session: HpcViewSession): string => session.chat ?? 'profile'

function HpcSessionRow({ session, title }: { session: HpcViewSession; title: string }) {
  const [ending, setEnding] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const { chat, command, environment, values } = session
  const directory = values?.workingDirectory ?? ''
  const defaults = values ? hpcSessionDefaults(values) : ''
  // A chat this window does not know shows its working directory only.
  const heading = chat === null ? HPC_SESSIONS.profileShell : title

  async function stop() {
    setStopping(true)

    try {
      setFailure(hpcSessionFailure(await interruptHpcChat(chat)))
    } finally {
      setStopping(false)
    }
  }

  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-(--ui-stroke-tertiary) px-3 py-2 first:border-t-0"
      data-testid={`athena-hpc-session-${rowKey(session)}`}
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        {heading ? (
          <p className="truncate text-body was-14px text-foreground" data-testid="athena-hpc-session-title" title={heading}>
            {heading}
          </p>
        ) : null}
        {directory ? (
          <p
            className={`truncate font-mono text-label ${heading ? 'text-(--ui-text-secondary)' : 'text-foreground'}`}
            data-testid="athena-hpc-session-directory"
            title={directory}
          >
            {directory}
          </p>
        ) : (
          <p className="text-label text-(--ui-text-tertiary)">{HPC_SESSIONS.noSession}</p>
        )}
        {defaults || environment ? (
          <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-session-details">
            {[defaults, environment ? HPC_SESSIONS.environment[environment] : ''].filter(Boolean).join(' · ')}
          </p>
        ) : null}
        {session.dialogOpen ? (
          <p className="text-label text-foreground" data-testid="athena-hpc-session-waiting">
            {HPC_SESSIONS.waiting}
          </p>
        ) : null}
        {command ? <HpcSessionCommand command={command} /> : null}
        {failure ? (
          <p className="text-label text-destructive" data-testid="athena-hpc-session-failure" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {command ? (
          <Button disabled={stopping} onClick={() => void stop()} size="sm" variant="outline">
            {HPC_SESSIONS.stop}
          </Button>
        ) : null}
        {values ? (
          <Button onClick={() => setEnding(true)} size="sm" variant="outline">
            {HPC_SESSIONS.end}
          </Button>
        ) : null}
        {chat ? (
          <Button onClick={() => openHpcJobChat(chat)} size="sm" variant="outline">
            {HPC_SESSIONS.openChat}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        busyLabel={HPC_SESSIONS.ending}
        cancelLabel={HPC_SESSIONS.endKeep}
        confirmLabel={HPC_SESSIONS.endConfirm}
        description={[heading || directory, HPC_SESSIONS.endDescription].filter(Boolean).join('\n')}
        destructive
        doneLabel={HPC_SESSIONS.endDone}
        onClose={() => setEnding(false)}
        onConfirm={() => endHpcChatOrSay(chat)}
        open={ending}
        title={HPC_SESSIONS.endTitle}
      />
    </li>
  )
}

/** The section. It has no Connect button of its own. */
export function HpcSessionsSection({ connected }: HpcPageSectionProps) {
  const sessions = useStore($hpcSessionsView)
  const chats = useStore($sessions)

  if (!connected) {
    return (
      // One line: the page's own notice, above, has the Connect button.
      <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-sessions-not-connected">
        {HPC_SESSIONS.notConnected}
      </p>
    )
  }

  if (sessions.length === 0) {
    return (
      <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-sessions-empty">
        {HPC_SESSIONS.empty}
      </p>
    )
  }

  return (
    <ul
        className="rounded-lg border border-(--ui-stroke-tertiary)"
        data-slot="athena-job-list"
        data-testid="athena-hpc-sessions"
      >
      {sessions.map(session => (
        <HpcSessionRow key={rowKey(session)} session={session} title={hpcChatTitle(chats, session.chat)} />
      ))}
    </ul>
  )
}

/**
 * Put the section on the HPC page while rows F19 and F20 are on; take it out when one goes off. Called once at
 * boot. Returns the removal.
 */
export function installHpcSessionsSection(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcPageOn.subscribe(on => {
    if (on && !remove) {
      remove = registerHpcPageSection({
        id: HPC_SESSIONS_ID,
        order: 20,
        Section: HpcSessionsSection,
        title: HPC_SESSIONS.title
      })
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
