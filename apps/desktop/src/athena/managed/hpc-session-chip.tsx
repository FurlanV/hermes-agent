/**
 * The session chip of a chat (F20 slice 10): a small pill in the composer, before the model pill, for a chat in
 * which the agent holds a session on the HPC cluster.
 *
 * - It is a contribution to `composer.actions` (`installHpcSessionChip`, from boot.ts), there only while rows F19
 *   and F20 are on in the Athena build. It reads the chat's stored id from `useComposerSession()`, the id main
 *   lists the sessions by (`HpcViewSession.chat`), and shows only when main lists that chat: it has a session, a
 *   proposal that waits, or a running command. In every other chat it renders nothing, and the composer is as it
 *   was. A chat with no session gets none here: the agent proposes one.
 * - The chip says, in this order: the HPC is not connected; a proposal waits for the user's answer; a command runs
 *   (a spinner and the elapsed time); the agent is paused; the environment setup failed; else the working
 *   directory's last folder and the account.
 * - A click opens a popover: the session's values, the running command with "Stop", this chat's jobs that run or
 *   wait, and "Edit session" (the session dialog, with the current values), "End session" (asks once), "Pause
 *   agent" or "Resume agent", and "Open HPC". Each act sends the chat's id and nothing else (hpc-view.ts).
 * - With row F37c on (F37 slice 21) the chip is not drawn: the line above the message box (chat-line.tsx) says what
 *   needs the user, and the popover's content is in the chat's menu (chat-session-dialog.tsx).
 * - The chip truncates and may shrink, so it does not push the model pill out of a narrow window.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'

import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import { useComposerSession } from '@/app/chat/composer/scope'
import { navigateToWorkspacePage } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { GlyphSpinner } from '@/components/ui/glyph-spinner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { registry } from '@/contrib/registry'
import { cn } from '@/lib/utils'
import { requestRoute } from '@/store/recovery-requests'

import { $hpcConnection, type HpcConnection, pauseHpcAgent } from './hpc-connection'
import { HPC_JOBS } from './hpc-jobs-section'
import { $hpcJobsReadable, readHpcJobsView, useHpcChatJobs } from './hpc-jobs-view'
import { $hpcPageOn, HPC_PAGE, HPC_PAGE_ROUTE } from './hpc-page'
import {
  endHpcChatOrSay,
  HPC_SESSIONS,
  HpcSessionCommand,
  hpcSessionFailure,
  useHpcCommandElapsed
} from './hpc-sessions-section'
import { HPC_STATUS } from './hpc-status-item'
import { editHpcChat, type HpcViewSession, interruptHpcChat, useHpcChatSession } from './hpc-view'
import { $jobCardsOn } from './job-cards-row'

/** The id of the chip's contribution to `composer.actions`. */
export const HPC_SESSION_CHIP_ID = 'athena-hpc-session-chip'

export const HPC_CHIP = {
  account: 'Account',
  connecting: 'HPC connecting…',
  edit: 'Edit session',
  end: 'End session',
  environment: 'Environment',
  environmentStates: { applied: 'Applied', failed: 'Setup failed', not_applied: 'Not applied yet' },
  jobs: 'Jobs of this chat',
  name: 'HPC',
  none: 'None',
  notConnected: 'HPC not connected',
  notConnectedHint: 'The agent cannot use the cluster in this chat until you connect to the HPC.',
  paused: 'Agent paused',
  partition: 'Partition',
  setupFailed: 'Setup failed',
  setupFailedHint: 'The environment setup of this session failed. Edit the session to change it.',
  title: 'The session of this chat on the HPC',
  waiting: 'Waiting for your answer',
  workingDirectory: 'Working directory'
} as const

/** What the chip says. */
export type HpcChipState = 'connected' | 'not_connected' | 'paused' | 'running' | 'setup_failed' | 'waiting'

/** The chip's state, from main's entry for the chat and the connection. Pure. */
export function hpcChipState(
  session: Pick<HpcViewSession, 'command' | 'dialogOpen' | 'environment'>,
  connection: Pick<HpcConnection, 'paused' | 'state'>
): HpcChipState {
  if (connection.state !== 'connected' && connection.state !== 'paused') {
    return 'not_connected'
  }

  if (session.dialogOpen) {
    return 'waiting'
  }

  if (session.command) {
    return 'running'
  }

  if (connection.paused) {
    return 'paused'
  }

  return session.environment === 'failed' ? 'setup_failed' : 'connected'
}

/** The last folder of a path on the cluster: `/hpf/projects/lab/run/` → `run`. */
export function hpcLastFolder(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? '/'
}

/** The chip's words, the running state's elapsed time apart. */
export function hpcChipLabel(
  state: HpcChipState,
  session: Pick<HpcViewSession, 'values'>,
  connection: Pick<HpcConnection, 'state'>
): string {
  switch (state) {
    case 'not_connected':
      return connection.state === 'connecting' ? HPC_CHIP.connecting : HPC_CHIP.notConnected

    case 'paused':
      return HPC_CHIP.paused

    case 'setup_failed':
      return HPC_CHIP.setupFailed

    case 'waiting':
      return HPC_CHIP.waiting
    default: {
      const { values } = session

      if (!values) {
        return HPC_CHIP.name
      }

      return [hpcLastFolder(values.workingDirectory), values.account].filter(Boolean).join(' · ')
    }
  }
}

// The look of the model pill beside it. It may shrink and its label truncates, and it is never wider than 11rem.
const CHIP = cn(
  'h-(--composer-control-size) max-w-44 min-w-0 shrink gap-1 rounded-md px-2 text-label font-normal',
  'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
)

const DOT: Readonly<Record<HpcChipState, string>> = {
  connected: 'bg-(--status-success)',
  not_connected: 'bg-(--ui-text-tertiary)',
  paused: 'bg-(--status-warning)',
  running: 'bg-(--status-success)',
  setup_failed: 'bg-destructive',
  waiting: 'bg-(--status-warning)'
}

function ChipRunning({ session }: { session: HpcViewSession }) {
  const elapsed = useHpcCommandElapsed(session.command)

  return (
    <>
      <GlyphSpinner ariaLabel={HPC_SESSIONS.running} className="shrink-0" spinner="braille" />
      <span className="truncate tabular-nums" data-testid="athena-hpc-chip-elapsed">
        {elapsed}
      </span>
    </>
  )
}

/** "Open HPC", where the composer is inside the app's router (it always is in the app). */
function OpenHpcInRouter({ close }: { close: () => void }) {
  const navigate = useNavigate()

  return (
    <Button
      onClick={() => {
        close()
        navigateToWorkspacePage(navigate, HPC_PAGE_ROUTE)
      }}
      size="sm"
      variant="outline"
    >
      {HPC_PAGE.open}
    </Button>
  )
}

function OpenHpc({ close }: { close: () => void }) {
  const routed = useInRouterContext()

  if (!useStore($hpcPageOn)) {
    return null
  }

  return routed ? (
    <OpenHpcInRouter close={close} />
  ) : (
    <Button
      onClick={() => {
        close()
        requestRoute(HPC_PAGE_ROUTE)
      }}
      size="sm"
      variant="outline"
    >
      {HPC_PAGE.open}
    </Button>
  )
}

const TERM = 'text-(--ui-text-tertiary)'

export function ChipPopover({
  chat,
  close,
  connection,
  onEnd,
  session,
  state
}: {
  chat: string
  close: () => void
  connection: HpcConnection
  onEnd: () => void
  session: HpcViewSession
  state: HpcChipState
}) {
  const jobs = useHpcChatJobs(chat)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const { command, environment, values } = session
  const { paused } = connection

  // The list is the one the status item keeps; opening the popover reads it again (main keeps a read for 30 s).
  useEffect(() => {
    if ($hpcJobsReadable.get()) {
      void readHpcJobsView()
    }
  }, [])

  async function run(action: () => Promise<null | string>) {
    setBusy(true)

    try {
      setFailure(await action())
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-2 text-label" data-testid="athena-hpc-chip-popover">
      <p className="text-foreground">{HPC_CHIP.title}</p>
      {state === 'not_connected' ? <p className={TERM}>{HPC_CHIP.notConnectedHint}</p> : null}
      {session.dialogOpen ? <p className="text-foreground">{HPC_CHIP.waiting}</p> : null}
      {paused ? <p className={TERM}>{HPC_STATUS.pausedHint}</p> : null}
      {environment === 'failed' ? <p className="text-destructive">{HPC_CHIP.setupFailedHint}</p> : null}
      {values ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5" data-testid="athena-hpc-chip-values">
          <dt className={TERM}>{HPC_CHIP.workingDirectory}</dt>
          <dd className="truncate font-mono text-foreground" title={values.workingDirectory}>
            {values.workingDirectory}
          </dd>
          <dt className={TERM}>{HPC_CHIP.account}</dt>
          <dd className="truncate text-foreground">{values.account ?? HPC_CHIP.none}</dd>
          <dt className={TERM}>{HPC_CHIP.partition}</dt>
          <dd className="truncate text-foreground">{values.partition ?? HPC_CHIP.none}</dd>
          <dt className={TERM}>{HPC_CHIP.environment}</dt>
          <dd className="truncate text-foreground">
            {environment ? HPC_CHIP.environmentStates[environment] : HPC_CHIP.none}
          </dd>
        </dl>
      ) : (
        <p className={TERM}>{HPC_SESSIONS.noSession}</p>
      )}
      {command ? (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <HpcSessionCommand command={command} />
          </div>
          <Button
            disabled={busy}
            onClick={() => void run(async () => hpcSessionFailure(await interruptHpcChat(chat)))}
            size="sm"
            variant="outline"
          >
            {HPC_SESSIONS.stop}
          </Button>
        </div>
      ) : null}
      {jobs.length > 0 ? (
        <div className="grid gap-1" data-testid="athena-hpc-chip-jobs">
          <p className={TERM}>{HPC_CHIP.jobs}</p>
          {jobs.map(job => (
            <div
              className="flex items-baseline justify-between gap-3"
              data-testid={`athena-hpc-chip-job-${job.id}`}
              key={job.id}
            >
              <span className="truncate text-foreground">
                <span className="tabular-nums">{job.id}</span> {job.name}
              </span>
              <span className={cn('shrink-0', TERM)}>
                {job.state} · {job.phase === 'waiting' ? job.reason || HPC_JOBS.waiting : job.elapsed}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {failure ? (
        <p className="text-destructive" data-testid="athena-hpc-chip-failure" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {values ? (
          <>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const refused = hpcSessionFailure(await editHpcChat(chat))

                  // The session dialog is the app's own window-wide dialog: the popover makes way for it.
                  if (!refused) {
                    close()
                  }

                  return refused
                })
              }
              size="sm"
              variant="outline"
            >
              {HPC_CHIP.edit}
            </Button>
            <Button disabled={busy} onClick={onEnd} size="sm" variant="outline">
              {HPC_CHIP.end}
            </Button>
          </>
        ) : null}
        {connection.cluster ? (
          <Button
            disabled={busy}
            onClick={() => void run(async () => ((await pauseHpcAgent(!paused)) ? null : HPC_STATUS.pauseFailed))}
            size="sm"
            variant="outline"
          >
            {paused ? HPC_STATUS.resume : HPC_STATUS.pause}
          </Button>
        ) : null}
        <OpenHpc close={close} />
      </div>
    </div>
  )
}

/** The question before a chat's session ends; it outlives the session. */
export function HpcSessionEndConfirm({
  chat,
  onClose,
  open,
  session
}: {
  chat: string
  onClose: () => void
  open: boolean
  session: HpcViewSession | null
}) {
  return (
    <ConfirmDialog
      busyLabel={HPC_SESSIONS.ending}
      cancelLabel={HPC_SESSIONS.endKeep}
      confirmLabel={HPC_SESSIONS.endConfirm}
      description={[session?.values?.workingDirectory, HPC_SESSIONS.endDescription].filter(Boolean).join('\n')}
      destructive
      doneLabel={HPC_SESSIONS.endDone}
      onClose={onClose}
      onConfirm={() => endHpcChatOrSay(chat)}
      open={open}
      title={HPC_SESSIONS.endTitle}
    />
  )
}

function Chip({ chat, session }: { chat: string; session: HpcViewSession }) {
  const connection = useStore($hpcConnection)
  const [open, setOpen] = useState(false)
  const [ending, setEnding] = useState(false)
  const state = hpcChipState(session, connection)
  const label = hpcChipLabel(state, session, connection)

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger asChild>
          <Button
            aria-label={`${HPC_CHIP.name}: ${state === 'running' ? HPC_SESSIONS.running : label}`}
            className={CHIP}
            data-athena-hpc-chip={state}
            data-testid="athena-hpc-chip"
            title={session.values?.workingDirectory}
            type="button"
            variant="ghost"
          >
            <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[state])} />
            {state === 'running' ? <ChipRunning session={session} /> : <span className="truncate">{label}</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-3" side="top">
          <ChipPopover
            chat={chat}
            close={() => setOpen(false)}
            connection={connection}
            onEnd={() => {
              // The question is a dialog of its own: it outlives the popover, which closes under it.
              setOpen(false)
              setEnding(true)
            }}
            session={session}
            state={state}
          />
        </PopoverContent>
      </Popover>
      <HpcSessionEndConfirm chat={chat} onClose={() => setEnding(false)} open={ending} session={session} />
    </>
  )
}

/**
 * The chip of the composer it is in. Nothing while a row is off, in a chat that is not stored yet, and in a chat
 * main lists nothing for.
 */
export function HpcSessionChip() {
  const line = useStore($jobCardsOn)
  const on = useStore($hpcPageOn) && !line
  const { storedSessionId } = useComposerSession()
  const session = useHpcChatSession(on ? storedSessionId : null)

  return on && storedSessionId && session ? <Chip chat={storedSessionId} session={session} /> : null
}

/**
 * Put the chip in the composer while rows F19 and F20 are on; take it out when one goes off. Called once at boot.
 * Returns the removal.
 */
export function installHpcSessionChip(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcPageOn.subscribe(on => {
    if (on && !remove) {
      remove = registry.register({
        area: COMPOSER_AREAS.actions,
        id: HPC_SESSION_CHIP_ID,
        render: () => <HpcSessionChip />,
        source: 'athena'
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
