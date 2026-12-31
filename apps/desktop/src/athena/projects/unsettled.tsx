/**
 * A run whose submission nobody has confirmed (F39 slice 02), under its values on the ticket's page. There is no Submit
 * while it is so: another one could run the job twice.
 *
 * - `intended`: main asks the HPC whether it took the job. The user has nothing to do but to connect, when main cannot
 *   ask.
 * - `unknown`: the HPC cannot say, so the user does: it is one of their jobs, or it was not submitted. Main looks once
 *   more before it takes the answer.
 *
 * - `unknown` on Expedition (slice 18): it answers, and does not let main look for the job. Main never started that job,
 *   so there is one answer: to go on without it.
 *
 * The words over it are the page's own status line (ticket.tsx). A run of a chat, or of another ticket, that is in the way
 * of this one is settled here too, under the refusal of Submit.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import type { ProjectRunCandidatesResult, ProjectRunSettle } from '../../../electron/athena/project-run-types'
import { $expedition, type ExpeditionState } from '../managed/expedition'
import { openExpeditionSettings } from '../managed/expedition-settings-page'
import { $hpcConnection, connectToHpc, type HpcConnection } from '../managed/hpc-connection'

import { EXPEDITION_TEXT, jobPlace, lookYourself } from './expedition-job'
import { Choices } from './next-run'
import { $projectRuns, readCandidates, settleRun } from './store'
import { candidateWords, lateWords, settleRefusal, TICKET_TEXT } from './words'
import type { NoAnswer, WorkItem, WorkRun } from './work-types'

type LostRun = Pick<WorkRun, 'place' | 'state' | 'token'>

/** Resolves when the page has the ticket as it is now. `settled`: main took the user's word, or had its own. */
type OnSettled = (settled: boolean) => Promise<void>

/** What keeps main from asking Expedition, that the user can do something about; null when there is nothing. */
export const cannotAskExpedition = (state: ExpeditionState | null): 'key' | 'paused' | null =>
  !state || !state.key.saved || state.key.refused ? 'key' : state.paused ? 'paused' : null

/** What keeps main from asking the HPC; null when it can. */
export const cannotAsk = ({ paused, state }: HpcConnection): 'offline' | 'paused' | null =>
  state === 'not_connected' || state === 'lost' || state === 'connecting' ? 'offline' : paused ? 'paused' : null

/** What helps when Expedition cannot be asked whether it took the job: its key, or the pause (slice 18). */
function ToExpedition() {
  return cannotAskExpedition(useStore($expedition)) ? (
    <Button onClick={() => openExpeditionSettings()} size="sm" type="button" variant="outline">
      {EXPEDITION_TEXT.settings}
    </Button>
  ) : null
}

function ToTheHpc() {
  const connection = useStore($hpcConnection)
  const connecting = connection.state === 'connecting'

  switch (cannotAsk(connection)) {
    case 'offline':
      return (
        <Button disabled={connecting} onClick={() => connectToHpc()} size="sm" type="button" variant="outline">
          {connecting ? TICKET_TEXT.connecting : TICKET_TEXT.connect}
        </Button>
      )

    case 'paused':
      return (
        <Button onClick={() => requestRoute(HPC_PAGE_ROUTE)} size="sm" type="button" variant="outline">
          {TICKET_TEXT.openHpc}
        </Button>
      )

    default:
      return null
  }
}

/** The jobs it could be, or why there are none to choose from. */
function Jobs({
  chosen,
  disabled,
  found,
  onChoose,
  onRetry
}: {
  chosen: null | string
  disabled: boolean
  found: NoAnswer | null | ProjectRunCandidatesResult
  onChoose: (jobId: string) => void
  onRetry: () => void
}): ReactNode {
  if (!found) {
    return (
      <p className="text-body text-(--ui-text-tertiary)" role="status">
        {TICKET_TEXT.lookingForJobs}
      </p>
    )
  }

  if (found.status !== 'ok') {
    return (
      <div className="grid justify-items-start gap-2">
        <p className="text-body text-(--ui-text-secondary)" role="alert">
          {TICKET_TEXT.noJobList}
        </p>
        <Button onClick={onRetry} size="sm" type="button" variant="outline">
          {TICKET_TEXT.tryAgain}
        </Button>
      </div>
    )
  }

  return found.jobs.length === 0 ? (
    <p className="text-body text-(--ui-text-secondary)">{TICKET_TEXT.noJobs}</p>
  ) : (
    <Choices
      choices={found.jobs.map(job => ({ id: job.jobId, text: candidateWords(job), title: TICKET_TEXT.job(job.jobId) }))}
      chosen={chosen}
      disabled={disabled}
      legend={TICKET_TEXT.whichJob}
      onChoose={onChoose}
    />
  )
}

/** The user's word on its way to main, and why main did not take it. */
function useSettle(onSettled: OnSettled) {
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<null | string>(null)
  const pressed = useRef<HTMLButtonElement | null>(null)

  // It lost the focus while it was busy.
  useEffect(() => {
    if (refusal) {
      pressed.current?.focus()
    }
  }, [refusal])

  const settle = async (answer: ProjectRunSettle, button: HTMLButtonElement) => {
    pressed.current = button
    setBusy(true)
    setRefusal(null)

    const refused = settleRefusal(await settleRun(answer))

    await onSettled(refused === null)
    setBusy(false)
    setRefusal(refused)
  }

  return { busy, forget: () => setRefusal(null), refusal, settle }
}

function Refused({ children }: { children: null | string }) {
  return children ? (
    <p className="text-label break-words text-(--status-danger)" role="alert">
      {children}
    </p>
  ) : null
}

/** A job on Expedition that main may not look for: where the user looks, and the way on. */
function GoOn({ onSettled, run: { token } }: { onSettled: OnSettled; run: LostRun }) {
  const { busy, refusal, settle } = useSettle(onSettled)
  const project = useStore($projectRuns).get(token)?.expedition?.projectName
  const hint = useId()

  return (
    <div className="grid min-w-0 gap-3">
      <p className="max-w-prose text-body break-words text-(--ui-text-secondary)">{lookYourself(token, project)}</p>
      <Refused>{refusal}</Refused>
      <div className="grid justify-items-start gap-2">
        <Button
          aria-describedby={hint}
          disabled={busy}
          onClick={event => void settle({ notSubmitted: true, token }, event.currentTarget)}
          type="button"
          variant="outline"
        >
          {EXPEDITION_TEXT.goOn}
        </Button>
        <p className="text-label text-(--ui-text-tertiary)" id={hint}>
          {EXPEDITION_TEXT.goOnHint}
        </p>
      </div>
    </div>
  )
}

/** The user's two answers. */
function Decide({ onSettled, run }: { onSettled: OnSettled; run: LostRun }) {
  const { token } = run
  const [found, setFound] = useState<NoAnswer | null | ProjectRunCandidatesResult>(null)
  const [asked, setAsked] = useState(0)
  const [chosen, setChosen] = useState<null | string>(null)
  const { busy, forget, refusal, settle } = useSettle(onSettled)
  const hint = useId()

  useEffect(() => {
    let there = true

    setFound(null)
    void readCandidates(token).then(answer => there && setFound(answer))

    return () => {
      there = false
    }
  }, [asked, token])

  return (
    <div className="grid min-w-0 gap-4">
      <Jobs
        chosen={chosen}
        disabled={busy}
        found={found}
        onChoose={jobId => {
          setChosen(jobId)
          forget()
        }}
        onRetry={() => setAsked(count => count + 1)}
      />
      <Refused>{refusal}</Refused>
      <div className="flex flex-wrap items-center gap-2">
        {found?.status === 'ok' && found.jobs.length > 0 ? (
          <Button
            disabled={busy || chosen === null}
            onClick={event => void settle({ jobId: chosen!, token }, event.currentTarget)}
            type="button"
          >
            {TICKET_TEXT.isThisJob}
          </Button>
        ) : null}
        <Button
          aria-describedby={hint}
          disabled={busy}
          onClick={event => void settle({ notSubmitted: true, token }, event.currentTarget)}
          type="button"
          variant="outline"
        >
          {TICKET_TEXT.wasNotSubmitted}
        </Button>
      </div>
      <p className="text-label text-(--ui-text-tertiary)" id={hint}>
        {TICKET_TEXT.wasNotSubmittedHint}
      </p>
    </div>
  )
}

/** The last try of a ticket that had a job after the user said that it had none. */
export function LateJob({ item }: { item: WorkItem }) {
  const kept = useStore($projectRuns)
  const late = item.runs.map(({ token }) => kept.get(token)?.late).find(Boolean)

  return late ? (
    <p className="text-body text-(--ui-text-secondary)" data-testid="athena-ticket-late" role="status">
      {lateWords(late)}
    </p>
  ) : null
}

export function UnsettledRun({ onSettled, run }: { onSettled: OnSettled; run: LostRun }) {
  const blocked = cannotAsk(useStore($hpcConnection))
  const workbench = cannotAskExpedition(useStore($expedition))

  if (jobPlace(run) === 'expedition') {
    return run.state === 'unknown' && !workbench ? <GoOn key={run.token} onSettled={onSettled} run={run} /> : <ToExpedition />
  }

  // While paused the user can still answer: main reads the queue for the user, not for the agent.
  return run.state === 'unknown' && blocked !== 'offline' ? (
    <Decide key={run.token} onSettled={onSettled} run={run} />
  ) : blocked ? (
    <div>
      <ToTheHpc />
    </div>
  ) : null
}
