/**
 * A ticket's page (F39 slice 01), at `/folder?id=<project>&item=<ticket>`: its text (story.tsx), what happened to its
 * job, what it is connected to (connected.tsx), and beside it the next run or the question to decide (decide.tsx).
 * `&tab=<tab>` is the tab it was opened from, where the way back leads; `&from=inbox` leads back to the Inbox (slice 20).
 * With `&plan=…` it is the page of the ticket's plan (plan.tsx, slice 09).
 *
 * The plugin decides what state a ticket is in and which fixes there are; main submits, cancels and reads the log. Only
 * what Slurm said is told as a fact.
 *
 * The part at the right follows the ticket: a job that is not over has Cancel job; a result that waits for the user has
 * Done; a stopped job has its fixes (next-run.tsx), or its chat when code knows none. A page that opens has the focus on
 * the title, and what the user did is said aloud.
 *
 * While nobody has confirmed whether the last run was submitted (slice 02), the page says so and has no Submit
 * (unsettled.tsx). The run that is sent from this page is not such a run: its form stays until main answered, and the
 * ticket cannot be closed meanwhile. A script that is not the one that ran is told, and submitted by a second press.
 *
 * With row F39c on (slice 11) a stopped job has "Edit script": Athena writes a changed one in the ticket's chat and offers
 * it, and it stands beside the fixes with the lines that changed. A slice of a plan goes on from the plan's page.
 */

import { useStore } from '@nanostores/react'
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { LogView } from '@/components/ui/log-view'
import { CheckCircle2, ChevronLeft } from '@/lib/icons'

import type { HpcViewJobOutputFailure } from '../../../electron/athena/hpc-view-types'
import type { ProjectRunValues } from '../../../electron/athena/project-run-types'
import { $expedition, type ExpeditionState } from '../managed/expedition'
import { $hpcConnection, type HpcConnection } from '../managed/hpc-connection'
import { HPC_JOB_OUTPUT_FAILURES, HPC_JOBS, HpcJobOutputDialog, type JobOutputAnswer, openHpcJobChat } from '../managed/hpc-jobs-section'
import { JobStateMark } from '../managed/job-state-mark'

import { FIRST_TAB, INBOX_PAGE_ROUTE, isFromInbox, pageParams, PLAN_PARAM } from './address'
import { type TicketText, useTicketText } from './backlog-store'
import { ConnectedTo } from './connected'
import { Decide } from './decide'
import { EXPEDITION_TEXT, jobPlace, logProblem } from './expedition-job'
import { FileNews } from './file-news'
import { ForeignJobPart } from './foreign-job'
import { FOREIGN_TEXT } from './foreign-words'
import { $planningOn, $projectInboxOn } from './gate'
import { useProjectLevel } from './level'
import type { LeftTicket } from './needs-you'
import { NextRunForm, RunRows, runValues, usableFixes } from './next-run'
import { PlanPage } from './plan'
import { hasPlanPart, PlanPart } from './plan-part'
import { Refusal } from './refusal'
import { afterRefusal, OFFER, offerFix, ScriptPart, submitLabel, useShownScript } from './slice-submit'
import { asksOfPlan, SLICE_TEXT } from './slice-words'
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
import { Decided, DoneWhen, Goal, NotUsed, Part, YouSaid } from './story'
import { useProjectTab } from './tabs'
import { talkThrough } from './talk'
import { TicketActions } from './ticket-actions'
import { LastAnswer } from './undo-answer'
import { cannotAsk, cannotAskExpedition, LateJob, UnsettledRun } from './unsettled'
import { cancelRefusal, checkHint, INBOX_TEXT, submitRefusal, TICKET_TEXT, ticketState } from './words'
import { activeRun, endedRun, isUnsettledRun, proposedRun, type SubmitRefusal, type WorkItem, type WorkRun } from './work-types'

const LINK = '-ml-2 text-label text-primary hover:text-primary'

/** Main's answer as the output dialog of the HPC page reads it. */
async function readLog({ place, token }: WorkRun): Promise<JobOutputAnswer> {
  const answer = await readRunLog(token)

  if ('text' in answer) {
    return { at: Date.now(), ok: true, size: answer.text.length, text: answer.text, truncated: answer.truncated }
  }

  if (jobPlace({ place }) === 'expedition') {
    return { failure: 'failed', ok: false, words: logProblem(answer) }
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
          job={{ id: run.job_id ?? '', name: script?.split('/').pop() ?? '', state: jobPlace(run) === 'hpc' ? (run.end_state ?? undefined) : undefined }}
          onClose={() => setOpen(false)}
          read={() => readLog(run)}
          title={TICKET_TEXT.logTitle(run.job_id)}
        />
      ) : null}
    </div>
  )
}

/** The workbench's own words for how a job ended, where Athena has none (slice 18). Main keeps them for the user only. */
function Reason({ run }: { run: WorkRun }) {
  const reason = useStore($projectRuns).get(run.token)?.end?.reason

  return reason ? <p className="text-body break-words text-(--ui-text-secondary)">{`Expedition says: ${reason}`}</p> : null
}

/** What the ticket is about, what happened, and what it is connected to. */
function Story({ item, items, text }: { item: WorkItem; items: readonly WorkItem[]; text: null | TicketText }) {
  const run = endedRun(item)

  return (
    <div className="grid min-w-0 content-start gap-6">
      <Decided item={item} />
      <Goal item={item} text={text} />
      <YouSaid item={item} />
      <DoneWhen item={item} />
      {item.foreign_job ? (
        <Part title={TICKET_TEXT.happened}>
          <p className="text-body text-pretty break-words text-(--ui-text-secondary)">{FOREIGN_TEXT.found}</p>
        </Part>
      ) : null}
      {item.happened ? (
        <Part title={TICKET_TEXT.happened}>
          <p className="text-body break-words text-(--ui-text-secondary)">{item.happened.words}</p>
          {run ? <Reason run={run} /> : null}
          {item.happened.raw ? <LogView className="max-h-40">{item.happened.raw}</LogView> : null}
          {run ? <FullLog run={run} /> : null}
        </Part>
      ) : null}
      <NotUsed item={item} />
      <ConnectedTo item={item} items={items} text={text} />
    </div>
  )
}

/** A job that was submitted on this page, as main took it. */
interface SentRun {
  jobId: string
  token: string
  values: ProjectRunValues
}

type AlreadyRunning = Extract<SubmitRefusal, { status: 'already_running' }>

function StoppedRun({
  item,
  onAlready,
  onRefusal,
  onSending,
  onSent,
  refusal,
  run,
  sending
}: {
  item: WorkItem
  /** Another run is not over: the page shows that one. */
  onAlready: (refusal: AlreadyRunning) => void
  onRefusal: Dispatch<SetStateAction<null | SubmitRefusal>>
  /** Until main answered, and the page has the ticket as it is then. */
  onSending: (sending: boolean) => void
  onSent: (run: SentRun) => void
  /** What main said of the last Submit. */
  refusal: null | SubmitRefusal
  run: WorkRun
  sending: boolean
}) {
  const { state } = useStore($hpcConnection)
  const planning = useStore($planningOn)
  const offer = planning && item.offer?.previous === run.token ? item.offer : null
  const fixes = [...usableFixes(item.fixes), ...(offer ? [offerFix(offer, run)] : [])]
  /** Which of them is chosen. */
  const [chosen, setChosen] = useState<null | string>(null)
  const offered = offer !== null && (chosen ?? fixes[0]!.id) === OFFER
  const ask = { item: item.id, previous: run.token, project: item.project_id, ...(offered ? { offer: offer.id } : {}) }
  const look = useShownScript(offered ? ask : null)
  const asksToMove = useProjectLevel(item.project_id).view?.level === 'suggests'

  // Once connected there is nothing left to do about "not connected" but to submit.
  useEffect(() => {
    if (state === 'connected') {
      onRefusal(last => (last && submitRefusal(last).action === 'connect' ? null : last))
    }
  }, [onRefusal, state])

  // It is about this form.
  useEffect(() => () => onRefusal(null), [onRefusal])

  const submit = async (values: ProjectRunValues) => {
    // The script the user was told of, or shown; main tells again when it is another one by then.
    const seen = { ...(look.shown ? { scriptSha256: look.shown.sha256 } : {}), ...afterRefusal(refusal) }

    onRefusal(null)
    onSending(true)

    const result = await submitRun({ ...ask, ...seen, values })

    if (result.status === 'submitted') {
      onSent({ jobId: result.jobId, token: result.token, values })
    } else {
      onRefusal(result)
    }

    if (result.status === 'already_running') {
      onAlready(result)
    }

    // Refused too: "already running" means that the page is behind.
    await refreshWork(item.project_id).catch(() => undefined)
    onSending(false)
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
          <EditScript item={item} run={run} />
          <Answers item={item} />
        </div>
      </>
    )
  }

  return (
    <NextRunForm
      about={id => (id === OFFER ? <ScriptPart look={look} /> : null)}
      fixes={fixes}
      job={item.proposal ?? (look.shown ? { folder: null, script: look.shown.script, token: '' } : undefined)}
      legend={item.proposal ? TICKET_TEXT.proposedLegend : undefined}
      onChange={() => onRefusal(null)}
      onChoose={setChosen}
      onSubmit={submit}
      refusal={refusal ? <Refusal item={item} onSettled={() => onRefusal(null)} refusal={refusal} run={run} /> : null}
      refused={refusal?.status === 'invalid' ? refusal.problems : null}
      run={run}
      submitLabel={submitLabel(refusal, jobPlace(run))}
      then={asksToMove ? TICKET_TEXT.thenAsks : TICKET_TEXT.then}
    >
      <EditScript item={item} run={run} />
      {/* Its job may be starting: a ticket that is closed would not hear of it. */}
      <Answers disabled={sending} item={item} />
    </NextRunForm>
  )
}

/** The chat in which Athena writes a changed script for the job that stopped. */
function EditScript({ item, run }: { item: WorkItem; run: WorkRun }) {
  // Its changed script would be a new file on the HPC.
  return useStore($planningOn) && !item.proposal && run.state === 'ended' && jobPlace(run) === 'hpc' ? (
    <Button
      onClick={() => void talkThrough(item, SLICE_TEXT.editDraft(item.title, item.happened?.words ?? null))}
      title={SLICE_TEXT.editScriptHint}
      type="button"
      variant="outline"
    >
      {SLICE_TEXT.editScript}
    </Button>
  ) : null
}

const failureWords = (error: unknown): string =>
  error instanceof WorkRefusal && error.code === 'stale'
    ? TICKET_TEXT.changed
    : TICKET_TEXT.failed(error instanceof Error ? error.message : String(error))

/** One of the user's answers, as a button. */
function Answer({
  children,
  disabled = false,
  main = false,
  onAnswer
}: {
  children: string
  disabled?: boolean
  main?: boolean
  onAnswer: () => Promise<void>
}) {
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
        disabled={busy || disabled}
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

/** The answers to the question of a ticket. Those that are a fix start with Submit. `main`: the id of the first choice. */
function Answers({ disabled, item, main }: { disabled?: boolean; item: WorkItem; main?: string }) {
  const { ask } = item
  const fixes = new Set(item.fixes.map(({ id }) => id))

  return ask?.options
    .filter(({ id }) => !fixes.has(id))
    .map(({ id, label }) => (
      <Answer disabled={disabled} key={id} main={id === main} onAnswer={() => answerAsk(item, ask.id, id)}>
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
          const refusal = cancelRefusal(await cancelRun(run.token), jobPlace(run))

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

/** Why there is no Submit while nobody has confirmed the run. */
function unsettledWhy(run: WorkRun, connection: HpcConnection, workbench: ExpeditionState | null): string {
  if (jobPlace(run) === 'expedition') {
    const why = cannotAskExpedition(workbench)

    return why === 'key'
      ? EXPEDITION_TEXT.checkingKey
      : why === 'paused'
        ? EXPEDITION_TEXT.checkingPaused
        : run.state === 'unknown'
          ? EXPEDITION_TEXT.unknownWhy
          : EXPEDITION_TEXT.checking
  }

  const blocked = cannotAsk(connection)

  return run.state === 'unknown'
    ? blocked === 'offline'
      ? TICKET_TEXT.unknownOffline
      : TICKET_TEXT.unknownWhy
    : blocked === 'offline'
      ? TICKET_TEXT.checkingOffline
      : blocked === 'paused'
        ? TICKET_TEXT.checkingPaused
        : TICKET_TEXT.checkingWhy
}

/** The words over a job that is not over. */
function runWords(item: WorkItem, run: WorkRun, sent: boolean): string {
  return sent
    ? item.status === 'working'
      ? TICKET_TEXT.submitted
      : TICKET_TEXT.submittedOnly
    : run.state === 'running'
      ? TICKET_TEXT.runningNow
      : TICKET_TEXT.queued
}

/** The part at the right. Null when the ticket asks for nothing and nothing runs. */
function Side({
  item,
  onSending,
  onSent,
  sending,
  sent
}: {
  item: WorkItem
  onSending: (sending: boolean) => void
  onSent: (run: SentRun) => void
  sending: boolean
  sent: null | SentRun
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  /** The job that was cancelled on this page: it is not over until Slurm says so. */
  const [cancelled, setCancelled] = useState<null | string>(null)
  const [refusal, setRefusal] = useState<null | SubmitRefusal>(null)
  /** The last Submit was refused for a run that is not over. */
  const [already, setAlready] = useState<AlreadyRunning | null>(null)
  const connection = useStore($hpcConnection)
  const workbench = useStore($expedition)
  const proposed = proposedRun(item)
  /** What the next run starts from. */
  const last = proposed ?? endedRun(item)
  const active = activeRun(item)

  // The plugin may be behind main: the job is submitted all the same, and Submit must not come back.
  const ahead: null | WorkRun =
    sent && last && !item.runs.some(({ token }) => token === sent.token)
      ? {
          ...last,
          asked_for: sent.values,
          job_id: sent.jobId,
          previous: last.token,
          state: 'submitted',
          token: sent.token
        }
      : null

  const run = active ?? ahead
  const isSent = run !== null && run.token === sent?.token
  const unsettled = isUnsettledRun(run)
  const check = !run && item.status === 'needs_you' && item.ask?.kind === 'check'
  const ofPlan = asksOfPlan(item) || Boolean(last?.slice_id && item.plan?.slices.some(({ id }) => id === last.slice_id))
  // The user put it back in work, or in To do: its job can still be run again.
  const again = item.fixes.length > 0 && (item.status === 'todo' || item.status === 'working')
  // A slice of a plan goes on from the plan, where it is started again first.
  const stopped = !run && !check && !ofPlan && (again || item.status === 'needs_you') ? last : null
  const move = !run && item.ask?.kind === 'move' ? item.ask : null

  // The button that had the focus is gone.
  useEffect(() => {
    if (sent || cancelled || already) {
      heading.current?.focus()
    }
  }, [already, cancelled, sent])

  const inTheWay = refusal?.status === 'checking'

  // So is the button of an answer that settled the run.
  useEffect(() => {
    if (document.activeElement === document.body) {
      heading.current?.focus()
    }
  }, [inTheWay, unsettled])

  if (!run && !check && !stopped && !move) {
    return null
  }

  const refusedFor = already && run && !unsettled && already.jobId === run.job_id ? already : null
  // The last thing that was tried: main found that nothing had been submitted.
  const notSubmitted = Boolean(stopped) && !sending && !refusal && item.runs[0]?.state === 'not_submitted'

  const words = run
    ? run.token === cancelled
      ? jobPlace(run) === 'expedition'
        ? EXPEDITION_TEXT.cancelled
        : TICKET_TEXT.cancelled
      : unsettled
        ? unsettledWhy(run, connection, workbench)
        : refusedFor
          ? submitRefusal(refusedFor, null, jobPlace(run)).text
          : runWords(item, run, isSent)
    : notSubmitted
      ? TICKET_TEXT.lastNotSubmitted
      : null

  return (
    <section
      aria-labelledby="athena-ticket-run"
      className="@container/run grid min-w-0 content-start gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-ticket-run"
    >
      <h2 className="text-section text-foreground outline-none" id="athena-ticket-run" ref={heading} tabIndex={-1}>
        {run
          ? TICKET_TEXT.thisRun
          : check
            ? TICKET_TEXT.check
            : move
              ? TICKET_TEXT.moveTicket
              : proposed
                ? TICKET_TEXT.proposed
                : TICKET_TEXT.nextRun}
      </h2>
      {run ? <RunRows run={run} values={runValues(run)} /> : null}
      {/* Always there, so that what appears in it is read aloud. */}
      <div className={words ? 'flex flex-wrap items-center justify-between gap-3' : 'sr-only'}>
        <p className="min-w-0 text-body font-medium" data-testid="athena-ticket-sent" role="status">
          {words ? (
            <span className={isSent && run.token !== cancelled ? 'text-(--status-success)' : 'text-(--ui-text-secondary)'}>
              {isSent && run.token !== cancelled ? (
                <CheckCircle2 aria-hidden className="mr-1.5 inline size-4 align-text-bottom" />
              ) : null}
              {words}
            </span>
          ) : null}
        </p>
        {run && cancelled !== run.token && (run.state === 'submitted' || run.state === 'running') ? (
          <CancelJob onCancelled={() => setCancelled(run.token)} run={run} />
        ) : null}
      </div>
      <LateJob item={item} />
      {check ? (
        <>
          <p className="text-body text-(--ui-text-secondary)">{checkHint(last)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Answers item={item} main="done" />
          </div>
        </>
      ) : null}
      {move ? (
        <>
          <p className="text-body text-(--ui-text-secondary)">{move.question}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Answers item={item} main="move" />
          </div>
        </>
      ) : null}
      {stopped && proposed ? (
        <p className="text-body text-pretty text-(--ui-text-secondary)">{TICKET_TEXT.proposedHint}</p>
      ) : null}
      {stopped ? (
        <StoppedRun
          item={item}
          key={stopped.token}
          onAlready={setAlready}
          onRefusal={setRefusal}
          onSending={onSending}
          onSent={onSent}
          refusal={refusal}
          run={stopped}
          sending={sending}
        />
      ) : null}
      {run && unsettled ? <UnsettledRun onSettled={() => refreshWork(item.project_id).catch(() => undefined)} run={run} /> : null}
    </section>
  )
}

/**
 * A run is written down before it is sent. The one this page sends is nothing to check: it is not there until main
 * answered, and then it is as main said.
 */
function withoutChecks(item: WorkItem, sending: boolean, sent: null | SentRun): WorkItem {
  const runs = item.runs.flatMap((run): WorkRun[] =>
    run.state !== 'intended'
      ? [run]
      : sending
        ? []
        : [run.token === sent?.token ? { ...run, job_id: sent.jobId, state: 'submitted' } : run]
  )

  return { ...item, runs }
}

function Ticket({ item: stored, items }: { item: WorkItem; items: readonly WorkItem[] }) {
  /** A Submit of this page is on its way. */
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<null | SentRun>(null)
  const item = withoutChecks(stored, sending, sent)
  const state = ticketState(item)
  const text = useTicketText(item)
  /** Why a move of the menu did not happen. */
  const [failure, setFailure] = useState<null | string>(null)
  const title = useRef<HTMLHeadingElement>(null)

  const planned = hasPlanPart(item, useStore($planningOn))

  const side =
    item.ask?.kind === 'decide' ? (
      <Decide ask={item.ask} item={item} key={item.ask.id} />
    ) : item.foreign_job && item.runs.length === 0 ? (
      <ForeignJobPart item={item} job={item.foreign_job} />
    ) : (
      <Side item={item} onSending={setSending} onSent={setSent} sending={sending} sent={sent} />
    )

  useEffect(() => title.current?.focus(), [])

  // An answer takes its button away: the focus goes to the title, where the new state is. The page stays where it is.
  useEffect(() => {
    if (document.activeElement === document.body) {
      title.current?.focus({ preventScroll: true })
    }
  }, [item.rev, text])

  return (
    <>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="min-w-0 text-page-title break-words text-foreground outline-none" ref={title} tabIndex={-1}>
          {item.title}
        </h1>
        <span className="text-label" data-testid="athena-ticket-state" role="status">
          <JobStateMark look={state.look} text={state.text} />
        </span>
        {item.ref ? <span className="text-label text-(--ui-text-tertiary)">{item.ref}</span> : null}
        <TicketActions item={item} onFailure={setFailure} text={text} />
      </header>
      {failure ? (
        <p className="mt-2 text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
      <LastAnswer item={item} />
      <FileNews item={item} text={text} />
      <div className="mt-6 grid items-start gap-x-12 gap-y-8 @min-[52rem]/ticket:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <Story item={item} items={items} text={text} />
        {/* The same element all the time: a Submit that is on its way stays when the part about the plan comes or goes. */}
        <div className={planned ? 'grid min-w-0 gap-6' : 'contents'}>
          {planned ? <PlanPart item={item} /> : null}
          {side}
        </div>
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
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const work = useProjectWork(projectId)
  const item = work.items?.find(({ id }) => id === itemId)
  // The page knows the tab it was opened from; without one, the way back is the project.
  const tab = useProjectTab(params.get('tab'))
  const inbox = useStore($projectInboxOn) && isFromInbox(params)
  const planning = useStore($planningOn)
  const plan = params.get(PLAN_PARAM)
  const from = inbox ? INBOX_TEXT.title : tab.id === FIRST_TAB ? name : tab.label

  const back = () => {
    const state: LeftTicket = { ticket: itemId }

    if (inbox) {
      void navigate(INBOX_PAGE_ROUTE, { state })
    } else {
      setParams(pageParams(projectId, tab.id), { state })
    }
  }

  return (
    <div
      className="@container/ticket h-full overflow-y-auto [scrollbar-gutter:stable] *:mx-auto *:w-full *:max-w-320"
      data-testid="athena-ticket"
    >
      <div className="ps-8 pe-6 pt-[calc(var(--titlebar-height)+0.125rem)] pb-7">
        <Button
          aria-label={TICKET_TEXT.back(from)}
          className={`${LINK} mb-1.5 max-w-full`}
          onClick={back}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ChevronLeft aria-hidden />
          <span className="truncate">{from}</span>
        </Button>
        {!item ? (
          <NoTicket work={work} />
        ) : plan && (planning || item.plan?.version) ? (
          <PlanPage item={item} key={`${item.id} ${plan}`} shows={plan} />
        ) : (
          <Ticket item={item} items={work.items ?? []} key={item.id} />
        )}
      </div>
    </div>
  )
}
