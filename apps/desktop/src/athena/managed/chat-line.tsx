/**
 * One line above a chat's message box, for what needs the user or is out of sight (F37 slice 21, row F37c). It takes
 * the place of the HPC session chip, and says one thing, the first of these that is so:
 *
 * 1. a proposal waits for the user's answer (Review);
 * 2. the HPC is not connected, in a chat with a session or a job there (Connect);
 * 3. a command runs now (Stop);
 * 4. the agent is paused (Resume);
 * 5. the environment setup of the session failed (Edit session);
 * 6. jobs of this chat run or wait and their cards are not on screen (Show scrolls to the newest).
 *
 * In every other case there is no line. A job is named only from a state that is current: what was last read long ago
 * may have ended. The rest of the chip's popover is in the chat's menu (chat-session-dialog.tsx).
 *
 * It is a `composer.top` contribution, but it is drawn above the box and not in it: the dock is fixed at the bottom
 * and grows upward, so the line never moves the text being typed, and it stays readable while the box is dimmed.
 */

import { useStore } from '@nanostores/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import { requestComposerFocus } from '@/app/chat/composer/focus'
import { useComposerScope, useComposerSession } from '@/app/chat/composer/scope'
import { Button } from '@/components/ui/button'
import { registry } from '@/contrib/registry'
import { requestRoute } from '@/store/recovery-requests'

import { useAthenaLook } from '../look/look'

import { $jobCardsInView, cardPlace, type ChatJob, chatJobsStore, showJobCard, withListedJobs } from './chat-jobs'
import { openExpeditionPage } from './expedition-page'
import { useHpcComposerOffer } from './hpc-connect-offers'
import { $hpcConnection, connectToHpc, type HpcConnection, pauseHpcAgent } from './hpc-connection'
import { $hpcJobsReadable, $hpcJobsView, useHpcChatJobs } from './hpc-jobs-view'
import { $hpcPageOn, HPC_PAGE_ROUTE } from './hpc-page'
import { reviewHpcSession } from './hpc-session'
import { HPC_CHIP } from './hpc-session-chip'
import { HPC_SESSIONS, hpcSessionFailure, useHpcCommandElapsed } from './hpc-sessions-section'
import { HPC_STATUS } from './hpc-status-item'
import { editHpcChat, type HpcViewSession, interruptHpcChat, useHpcChatSession } from './hpc-view'
import { JOB_CARD } from './job-card-words'
import { $jobCardsOn } from './job-cards-row'
import { $jobRecords, $jobsClock, jobIsCurrent, type JobRecord } from './job-records'
import { timeWords } from './job-time'

/** The id of the line's contribution to `composer.top`. */
export const CHAT_LINE_ID = 'athena-chat-line'

export const CHAT_LINE = {
  command: 'A command is running on HPC',
  connect: 'Connect',
  fromChat: (what: string, verb: string, also: boolean) => {
    const words = `${verb} from this chat: ${what}`

    return also ? `Also ${words}` : words.charAt(0).toUpperCase() + words.slice(1)
  },
  jobs: (count: number, verb: string) => `${count} jobs are ${verb}`,
  paused: 'The agent is paused on HPC',
  review: 'Review',
  reviewGone: 'This proposal is no longer waiting.',
  setupFailed: 'The environment setup of the HPC session failed',
  show: 'Show',
  waiting: 'Athena is waiting for your answer about HPC'
} as const

export type ChatLineKind = 'command' | 'connect' | 'connecting' | 'jobs' | 'paused' | 'setup_failed' | 'waiting'

/** What the line is about; null: no line. `jobs`: how many run or wait out of sight. Pure. */
export function chatLineKind(
  session: null | Pick<HpcViewSession, 'command' | 'dialogOpen' | 'environment'>,
  connection: Pick<HpcConnection, 'paused' | 'state'>,
  { hpcJobs, jobs }: { hpcJobs: boolean; jobs: number }
): ChatLineKind | null {
  if (session?.dialogOpen) {
    return 'waiting'
  }

  if ((session || hpcJobs) && connection.state !== 'connected' && connection.state !== 'paused') {
    return connection.state === 'connecting' ? 'connecting' : 'connect'
  }

  if (session?.command) {
    return 'command'
  }

  if (session && connection.paused) {
    return 'paused'
  }

  if (session?.environment === 'failed') {
    return 'setup_failed'
  }

  return jobs > 0 ? 'jobs' : null
}

/**
 * "annotate-cohorts is running on HPC, 12 min"; "3 jobs are running". With the look: "Running from this chat:
 * annotate-cohorts on HPC, 12 min", or "…: 3 jobs". `also`: the card of another job of the chat is in view.
 */
export function chatJobsWords(
  jobs: readonly { job: ChatJob; record: JobRecord }[],
  { also, look }: { also: boolean; look: boolean }
): string {
  const waiting = jobs.filter(({ record }) => record.phase === 'waiting').length
  const verb = waiting === 0 ? 'running' : waiting === jobs.length ? 'waiting' : 'running or waiting'

  if (jobs.length > 1) {
    return look ? CHAT_LINE.fromChat(`${jobs.length} jobs`, verb, also) : CHAT_LINE.jobs(jobs.length, verb)
  }

  const { job, record } = jobs[0]!
  // An array's time is one of its tasks'.
  const time = record.phase === 'running' && record.elapsed !== null && !record.tasks ? timeWords(record.elapsed) : ''

  const name = record.name || job.name
  const what = `${look ? name : `${name} is ${verb}`} on ${JOB_CARD.place[job.where]}`
  const words = [what, time].filter(Boolean).join(', ')

  return look ? CHAT_LINE.fromChat(words, verb, also) : words
}

function Elapsed({ session }: { session: HpcViewSession }) {
  return <span className="tabular-nums">, {useHpcCommandElapsed(session.command)}</span>
}

function Line() {
  const { storedSessionId: chat } = useComposerSession()
  const scope = useComposerScope()
  const calls = useStore(useMemo(() => chatJobsStore(scope.$messages), [scope.$messages]))
  const listed = useHpcChatJobs(chat)
  const session = useHpcChatSession(chat)
  const connection = useStore($hpcConnection)
  const hpcOn = useStore($hpcPageOn)
  const records = useStore($jobRecords)
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const inView = useStore($jobCardsInView)
  // The box already offers Connect in a chat on a local model.
  const offered = useHpcComposerOffer() !== null
  const line = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ kind: ChatLineKind; text: string } | null>(null)

  useStore($jobsClock)

  const open = withListedJobs(calls, listed).flatMap(job => {
    const record = records[job.key]

    return record && record.phase !== 'ended' ? [{ job, record }] : []
  })

  const away = open.filter(
    ({ job, record }) => jobIsCurrent(job.key, record, { readable, view }) && !inView[cardPlace(scope.target, job.key)]
  )

  const look = useAthenaLook()
  const also = calls.some(job => inView[cardPlace(scope.target, job.key)])

  const found = chatLineKind(hpcOn ? session : null, connection, {
    hpcJobs: hpcOn && open.some(({ job }) => job.where === 'hpc'),
    jobs: away.length
  })

  const kind = offered && (found === 'connect' || found === 'connecting') ? (away.length > 0 ? 'jobs' : null) : found

  async function run(of: ChatLineKind, action: () => Promise<null | string>) {
    setBusy(true)

    try {
      const text = await action()

      setFailed(text ? { kind: of, text } : null)

      // The button goes with what it was for: the focus goes back to the message. A dialog has its own.
      if (!text && (of === 'command' || of === 'paused')) {
        requestComposerFocus(scope.target)
      }
    } finally {
      setBusy(false)
    }
  }

  async function show() {
    const { job } = away.at(-1)!
    const pane = line.current?.closest('[data-composer-target]')

    if (pane && (await showJobCard(pane, job))) {
      return
    }

    // The call is not in what is loaded: the page has the job.
    if (job.where === 'hpc') {
      requestRoute(HPC_PAGE_ROUTE)
    } else {
      openExpeditionPage()
    }
  }

  const LINES: Record<ChatLineKind, { act: (() => void) | null; button: string; text: string }> = {
    command: {
      act: () => void run('command', async () => hpcSessionFailure(await interruptHpcChat(chat))),
      button: HPC_SESSIONS.stop,
      text: CHAT_LINE.command
    },
    connect: { act: connectToHpc, button: CHAT_LINE.connect, text: HPC_CHIP.notConnected },
    connecting: { act: null, button: '', text: HPC_CHIP.connecting },
    jobs: {
      act: () => void show(),
      button: CHAT_LINE.show,
      text: away.length > 0 ? chatJobsWords(away, { also, look }) : ''
    },
    paused: {
      act: () => void run('paused', async () => ((await pauseHpcAgent(false)) ? null : HPC_STATUS.pauseFailed)),
      button: HPC_STATUS.resume,
      text: CHAT_LINE.paused
    },
    setup_failed: {
      act: () => void run('setup_failed', async () => hpcSessionFailure(await editHpcChat(chat))),
      button: HPC_CHIP.edit,
      text: CHAT_LINE.setupFailed
    },
    waiting: {
      act: () => void run('waiting', async () => ((await reviewHpcSession()) ? null : CHAT_LINE.reviewGone)),
      button: CHAT_LINE.review,
      text: CHAT_LINE.waiting
    }
  }

  const shown = kind ? LINES[kind] : null
  // Said once when it comes: what needs the user. A job that runs, and the time that passes, are not.
  const needs = shown && kind !== 'jobs' && kind !== 'command' && kind !== 'connecting' ? shown.text : ''

  return (
    <>
      <span className="sr-only" role="status">
        {needs}
      </span>
      {shown ? (
        <div
          className="pointer-events-auto mx-[5px] mb-1.5 flex min-w-0 items-center gap-2 rounded-lg bg-(--composer-fill,var(--dt-card)) px-2.5 py-1 text-label text-(--ui-text-secondary)"
          data-athena-chat-line={kind}
          data-slot="athena-chat-line"
          // The box is dragged by its edge: not from here.
          onPointerDown={event => event.stopPropagation()}
          ref={line}
        >
          <span
            aria-hidden
            className={
              kind === 'jobs' || kind === 'command' || kind === 'connecting'
                ? 'size-1.5 shrink-0 rounded-full bg-(--status-info)'
                : 'size-1.5 shrink-0 rounded-full bg-(--status-warning)'
            }
            data-slot="athena-chat-line-dot"
          />
          <span className="min-w-0 flex-1 truncate">
            {shown.text}
            {kind === 'command' && session ? <Elapsed session={session} /> : null}
          </span>
          {failed && failed.kind === kind ? (
            <span className="min-w-0 text-(--status-danger)" role="alert">
              {failed.text}
            </span>
          ) : null}
          {shown.act ? (
            <Button
              className="shrink-0 text-primary hover:text-primary"
              disabled={busy}
              onClick={shown.act}
              size="xs"
              type="button"
              variant="ghost"
            >
              {shown.button}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

/** The line of the composer it is in, drawn above the message box. */
export function ChatLine() {
  const on = useStore($jobCardsOn)
  const anchor = useRef<HTMLSpanElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const box = anchor.current?.closest('[data-slot="composer-root"]')

    if (!on || !box?.parentElement) {
      return
    }

    const place = document.createElement('div')

    box.parentElement.insertBefore(place, box)
    setHost(place)

    return () => {
      place.remove()
      setHost(null)
    }
  }, [on])

  return on ? (
    <>
      <span hidden ref={anchor} />
      {host ? createPortal(<Line />, host) : null}
    </>
  ) : null
}

/** Put the line in the composers. Called once at boot; returns the removal. */
export const installChatLine = (): (() => void) =>
  registry.register({ area: COMPOSER_AREAS.top, id: CHAT_LINE_ID, render: () => <ChatLine />, source: 'athena' })
