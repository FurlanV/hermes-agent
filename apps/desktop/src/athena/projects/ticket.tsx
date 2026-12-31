/**
 * A ticket's page (F39 slice 01), at `/folder?id=<project>&item=<ticket>`: what happened to its job, and beside it the
 * next run. The plugin decides what state a ticket is in and which fixes there are; main submits, cancels and reads the
 * log. Only what Slurm said is told as a fact.
 *
 * The part at the right follows the ticket: a job that is not over has Cancel job; a result that waits for the user has
 * Done; a stopped job has its fixes (next-run.tsx), or its chat when code knows none. A page that opens has the focus on
 * the title, and what the user did is said aloud.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { LogView } from '@/components/ui/log-view'
import { CheckCircle2, ChevronLeft } from '@/lib/icons'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_PAGE_ROUTE, type HpcViewJobOutputFailure, type HpcViewJobOutputResult } from '../../../electron/athena/hpc-view-types'
import type { ProjectRunValues } from '../../../electron/athena/project-run-types'
import { $hpcConnection, connectToHpc } from '../managed/hpc-connection'
import { HPC_JOB_OUTPUT_FAILURES, HPC_JOBS, HpcJobOutputDialog, openHpcJobChat } from '../managed/hpc-jobs-section'
import { JobStateMark } from '../managed/job-state-mark'

import type { LeftTicket } from './needs-you'
import { NextRunForm, RunRows, runValues, usableFixes } from './next-run'
import {
  $projectRuns,
  answerAsk,
  cancelRun,
  type ProjectWork,
  readRunLog,
  refreshWork,
  submitRun,
  useProjectWork,
  WorkRefusal
} from './store'
import { cancelRefusal, checkHint, submitRefusal, TICKET_TEXT, ticketState } from './words'
import { activeRun, endedRun, type SubmitRefusal, type WorkItem, type WorkRun } from './work-types'

const LINK = '-ml-2 text-label text-primary hover:text-primary'

/** Main's answer as the output dialog of the HPC page reads it. */
async function readLog(token: string): Promise<HpcViewJobOutputResult> {
  const answer = await readRunLog(token)

  if ('text' in answer) {
    return { at: Date.now(), ok: true, size: answer.text.length, text: answer.text, truncated: answer.truncated }
  }

  const failure = answer.status === 'not_connected' ? 'not_signed_in' : answer.status

  return {
    failure: Object.hasOwn(HPC_JOB_OUTPUT_FAILURES, failure) ? (failure as HpcViewJobOutputFailure) : 'failed',
    ok: false
  }
}

function FullLog({ run }: { run: WorkRun }) {
  const [open, setOpen] = useState(false)
  const script = useStore($projectRuns).get(run.token)?.script

  return (
    <div>
      <Button className={LINK} onClick={() => setOpen(true)} size="xs" type="button" variant="ghost">
        {TICKET_TEXT.fullLog}
      </Button>
      {open ? (
        <HpcJobOutputDialog
          job={{ id: run.job_id ?? '', name: script?.split('/').pop() ?? '', state: run.end_state ?? undefined }}
          onClose={() => setOpen(false)}
          read={() => readLog(run.token)}
          title={TICKET_TEXT.logTitle(run.job_id)}
        />
      ) : null}
    </div>
  )
}

function Part({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-section text-foreground">{title}</h2>
      {children}
    </section>
  )
}

/** What the ticket is about, and what happened. */
function Story({ item }: { item: WorkItem }) {
  const run = endedRun(item)

  return (
    <div className="grid min-w-0 content-start gap-6">
      {item.goal ? (
        <Part title={TICKET_TEXT.goal}>
          <p className="text-body break-words whitespace-pre-wrap text-(--ui-text-secondary)">{item.goal}</p>
        </Part>
      ) : null}
      {item.checks.length > 0 ? (
        <Part title={TICKET_TEXT.doneWhen}>
          <ul className="grid gap-1.5">
            {item.checks.map(check => (
              <li key={check.id}>
                <label className="flex items-start gap-2.5 text-body text-(--ui-text-secondary)">
                  <Checkbox checked={check.done} disabled />
                  {check.text}
                </label>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {item.happened ? (
        <Part title={TICKET_TEXT.happened}>
          <p className="text-body break-words text-(--ui-text-secondary)">{item.happened.words}</p>
          {item.happened.raw ? <LogView className="max-h-40">{item.happened.raw}</LogView> : null}
          {run ? <FullLog run={run} /> : null}
        </Part>
      ) : null}
    </div>
  )
}

/** Why main did not submit, with what to do about it. */
function Refusal({ chat, refusal, run }: { chat: null | string; refusal: SubmitRefusal; run: WorkRun }) {
  const connecting = useStore($hpcConnection).state === 'connecting'
  const folder = useStore($projectRuns).get(run.token)?.folder ?? null
  const { action, text } = submitRefusal(refusal, folder)

  return (
    <div className="grid justify-items-start gap-2" data-testid="athena-ticket-refusal" role="alert">
      <p className="text-label break-words text-(--status-danger)">{text}</p>
      {action === 'connect' ? (
        <Button disabled={connecting} onClick={() => connectToHpc()} size="sm" type="button" variant="outline">
          {connecting ? TICKET_TEXT.connecting : TICKET_TEXT.connect}
        </Button>
      ) : action === 'hpc' ? (
        <Button onClick={() => requestRoute(HPC_PAGE_ROUTE)} size="sm" type="button" variant="outline">
          {TICKET_TEXT.openHpc}
        </Button>
      ) : action === 'chat' && chat ? (
        <Button onClick={() => openHpcJobChat(chat)} size="sm" type="button" variant="outline">
          {TICKET_TEXT.openChat}
        </Button>
      ) : null}
    </div>
  )
}

/** A job that was submitted on this page, as main took it. */
interface SentRun {
  jobId: string
  token: string
  values: ProjectRunValues
}

function StoppedRun({ item, onSent, run }: { item: WorkItem; onSent: (run: SentRun) => void; run: WorkRun }) {
  const [refusal, setRefusal] = useState<null | SubmitRefusal>(null)
  const { state } = useStore($hpcConnection)
  const fixes = usableFixes(item.fixes)

  // Once connected there is nothing left to do about "not connected" but to submit.
  useEffect(() => {
    if (state === 'connected') {
      setRefusal(last => (last && submitRefusal(last).action === 'connect' ? null : last))
    }
  }, [state])

  const submit = async (values: ProjectRunValues) => {
    setRefusal(null)

    const result = await submitRun({ item: item.id, previous: run.token, project: item.project_id, values })

    if (result.status === 'submitted') {
      onSent({ jobId: result.jobId, token: result.token, values })
    } else {
      setRefusal(result)
    }

    // Refused too: "already running" means that the page is behind.
    await refreshWork(item.project_id).catch(() => undefined)
  }

  if (fixes.length === 0) {
    return (
      <>
        <div className="text-body">
          <p className="text-(--ui-text-secondary)">{TICKET_TEXT.noFix}</p>
          {item.chat ? <p className="mt-0.5 text-label text-(--ui-text-tertiary)">{TICKET_TEXT.noFixHint}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {item.chat ? (
            <Button onClick={() => openHpcJobChat(item.chat!)} type="button" variant="outline">
              {TICKET_TEXT.openChat}
            </Button>
          ) : null}
          <Answers item={item} />
        </div>
      </>
    )
  }

  return (
    <NextRunForm
      fixes={fixes}
      onSubmit={submit}
      refusal={refusal ? <Refusal chat={item.chat} refusal={refusal} run={run} /> : null}
      refused={refusal?.status === 'invalid' ? refusal.problems : null}
      run={run}
    >
      <Answers item={item} />
    </NextRunForm>
  )
}

const failureWords = (error: unknown): string =>
  error instanceof WorkRefusal && error.code === 'stale'
    ? TICKET_TEXT.changed
    : TICKET_TEXT.failed(error instanceof Error ? error.message : String(error))

/** One of the user's answers, as a button. */
function Answer({ children, main = false, onAnswer }: { children: string; main?: boolean; onAnswer: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const button = useRef<HTMLButtonElement>(null)

  // It lost the focus while it was busy.
  useEffect(() => {
    if (failure) {
      button.current?.focus()
    }
  }, [failure])

  const answer = async () => {
    setBusy(true)
    setFailure(null)

    try {
      await onAnswer()
      setBusy(false)
    } catch (error) {
      setBusy(false)
      setFailure(failureWords(error))
    }
  }

  return (
    <>
      <Button
        disabled={busy}
        onClick={() => void answer()}
        ref={button}
        type="button"
        variant={main ? 'default' : 'ghost'}
      >
        {children}
      </Button>
      {failure ? (
        <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
    </>
  )
}

/** The answers to the question of a ticket. Those that are a fix start with Submit. */
function Answers({ item, main }: { item: WorkItem; main?: boolean }) {
  const { ask } = item
  const fixes = new Set(item.fixes.map(({ id }) => id))

  return ask?.options
    .filter(({ id }) => !fixes.has(id))
    .map(({ id, label }) => (
      <Answer key={id} main={main} onAnswer={() => answerAsk(item, ask.id, id)}>
        {label}
      </Answer>
    ))
}

function CancelJob({ onCancelled, run }: { onCancelled: () => void; run: WorkRun }) {
  const [asking, setAsking] = useState(false)

  return (
    <>
      <Button onClick={() => setAsking(true)} type="button" variant="outline">
        {TICKET_TEXT.cancelJob}
      </Button>
      <ConfirmDialog
        busyLabel={HPC_JOBS.cancelling}
        cancelLabel={HPC_JOBS.cancelKeep}
        confirmLabel={TICKET_TEXT.cancelConfirm}
        destructive
        doneLabel={HPC_JOBS.cancelDone}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          const refusal = cancelRefusal(await cancelRun(run.token))

          if (refusal) {
            throw new Error(refusal)
          }

          onCancelled()
        }}
        open={asking}
        title={TICKET_TEXT.cancelTitle(run.job_id)}
      />
    </>
  )
}

/** The words over a job that is not over. */
function runWords(item: WorkItem, run: WorkRun, sent: boolean): string {
  return run.state === 'unknown' || run.state === 'intended'
    ? TICKET_TEXT.unsettled
    : sent
      ? item.status === 'working'
        ? TICKET_TEXT.submitted
        : TICKET_TEXT.submittedOnly
      : run.state === 'running'
        ? TICKET_TEXT.runningNow
        : TICKET_TEXT.queued
}

/** The part at the right. Null when the ticket asks for nothing and nothing runs. */
function Side({ item }: { item: WorkItem }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [sent, setSent] = useState<null | SentRun>(null)
  /** The job that was cancelled on this page: it is not over until Slurm says so. */
  const [cancelled, setCancelled] = useState<null | string>(null)
  const active = activeRun(item)
  const ended = endedRun(item)

  // The plugin may be behind main: the job is submitted all the same, and Submit must not come back.
  const ahead: null | WorkRun =
    sent && ended && !item.runs.some(({ token }) => token === sent.token)
      ? {
          ...ended,
          asked_for: sent.values,
          job_id: sent.jobId,
          previous: ended.token,
          state: 'submitted',
          token: sent.token
        }
      : null

  const run = active ?? ahead
  const isSent = run !== null && run.token === sent?.token
  const check = !run && item.status === 'needs_you' && item.ask?.kind === 'check'
  const stopped = !run && !check && item.status === 'needs_you' ? ended : null

  // The button that had the focus is gone.
  useEffect(() => {
    if (sent || cancelled) {
      heading.current?.focus()
    }
  }, [cancelled, sent])

  if (!run && !check && !stopped) {
    return null
  }

  return (
    <section
      aria-labelledby="athena-ticket-run"
      className="@container/run grid min-w-0 content-start gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-ticket-run"
    >
      <h2 className="text-section text-foreground outline-none" id="athena-ticket-run" ref={heading} tabIndex={-1}>
        {run ? TICKET_TEXT.thisRun : check ? TICKET_TEXT.check : TICKET_TEXT.nextRun}
      </h2>
      {run ? <RunRows run={run} values={runValues(run)} /> : null}
      {check ? (
        <>
          <p className="text-body text-(--ui-text-secondary)">{checkHint(ended)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Answers item={item} main />
          </div>
        </>
      ) : null}
      {stopped ? <StoppedRun item={item} key={stopped.token} onSent={setSent} run={stopped} /> : null}
      {/* Always there, so that what appears in it is read aloud. */}
      <div className={run ? 'flex flex-wrap items-center justify-between gap-3' : 'sr-only'}>
        <p className="min-w-0 text-body font-medium" data-testid="athena-ticket-sent" role="status">
          {run ? (
            <span className={isSent && run.token !== cancelled ? 'text-(--status-success)' : 'text-(--ui-text-secondary)'}>
              {isSent && run.token !== cancelled ? (
                <CheckCircle2 aria-hidden className="mr-1.5 inline size-4 align-text-bottom" />
              ) : null}
              {run.token === cancelled ? TICKET_TEXT.cancelled : runWords(item, run, isSent)}
            </span>
          ) : null}
        </p>
        {run && cancelled !== run.token && (run.state === 'submitted' || run.state === 'running') ? (
          <CancelJob onCancelled={() => setCancelled(run.token)} run={run} />
        ) : null}
      </div>
    </section>
  )
}

function Ticket({ item }: { item: WorkItem }) {
  const state = ticketState(item)
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => title.current?.focus(), [])

  // An answer takes its button away: the focus goes to the title, where the new state is.
  useEffect(() => {
    if (document.activeElement === document.body) {
      title.current?.focus()
    }
  }, [item.status])

  return (
    <>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="min-w-0 text-page-title break-words text-foreground outline-none" ref={title} tabIndex={-1}>
          {item.title}
        </h1>
        <span className="text-label" data-testid="athena-ticket-state" role="status">
          <JobStateMark look={state.look} text={state.text} />
        </span>
      </header>
      <div className="mt-6 grid items-start gap-x-12 gap-y-8 @min-[52rem]/ticket:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <Story item={item} />
        <Side item={item} />
      </div>
    </>
  )
}

function NoTicket({ work }: { work: ProjectWork }) {
  if (work.on && work.error) {
    return (
      <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
        <p role="alert">{TICKET_TEXT.failed(work.error)}</p>
        <Button onClick={work.reload} size="sm" type="button" variant="outline">
          {TICKET_TEXT.tryAgain}
        </Button>
      </div>
    )
  }

  // Nothing is said while the first answer is awaited.
  return work.on && !work.items ? null : <p className="text-body text-(--ui-text-secondary)">{TICKET_TEXT.gone}</p>
}

/** The page. `name`: the project's, for the way back. */
export function TicketPage({ itemId, name, projectId }: { itemId: string; name: string; projectId: string }) {
  const [, setParams] = useSearchParams()
  const work = useProjectWork(projectId)
  const item = work.items?.find(({ id }) => id === itemId)

  return (
    <div
      className="@container/ticket h-full overflow-y-auto [scrollbar-gutter:stable] *:mx-auto *:w-full *:max-w-320"
      data-testid="athena-ticket"
    >
      <div className="ps-8 pe-6 pt-[calc(var(--titlebar-height)+0.125rem)] pb-7">
        <Button
          aria-label={TICKET_TEXT.back(name)}
          className={`${LINK} mb-1.5 max-w-full`}
          onClick={() => setParams({ id: projectId }, { state: { ticket: itemId } satisfies LeftTicket })}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ChevronLeft aria-hidden />
          <span className="truncate">{name}</span>
        </Button>
        {item ? <Ticket item={item} key={item.id} /> : <NoTicket work={work} />}
      </div>
    </div>
  )
}
