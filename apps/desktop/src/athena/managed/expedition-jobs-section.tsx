/**
 * The first two sections of the Expedition page (F28 slice 35, design F), registered with
 * `registerExpeditionPageSection` (`installExpeditionJobsSections`, from boot.ts), with no edit to an upstream file:
 *
 * - **What ran** (order 10): the overview across the user's projects, the one main keeps a minute and shares with the
 *   agent's `expedition_jobs` (electron/athena/expedition-overview.ts): how many runs are running, failed and
 *   succeeded and how many jobs run on a schedule, then each job with its project, its latest run's state and when,
 *   its schedule in words, and a failed run's reason. What the overview left out is said. Refresh reads anew.
 * - **Jobs and runs** (order 20): one project's jobs (a project of the overview, the first by default) with their
 *   latest runs. Each run has "Output", a dialog with its state, why it failed, and the end of its output file for a
 *   run of a job Athena created (slice 46; the key taken out by main), or that there is no output Athena can read for
 *   any other run; and "Stop" on a run that has not ended, which asks once and has main stop it. Main refuses another
 *   user's run, and says so here. Under level `read` there is no Stop (main refuses it anyway).
 *
 * Each section reads when the page opens, once a minute while it is open and the window is visible, and on Refresh;
 * with no key main may send it asks nothing. What is read is kept in the section only, and a run's output in its
 * dialog only: none of it goes to the model.
 */

import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { relativeTime } from '@/lib/time'

import type { ExpeditionCallFailure } from '../../../electron/athena/expedition-call'
import type {
  ExpeditionRunFailure,
  ExpeditionRunState,
  ExpeditionWireJob,
  ExpeditionWireRun
} from '../../../electron/athena/expedition-jobs'
import type { ExpeditionOverviewJob } from '../../../electron/athena/expedition-overview'
import { expeditionScheduleWords } from '../../../electron/athena/expedition-submit-types'
import type { ExpeditionViewFailure } from '../../../electron/athena/expedition-view-types'
import { useAthenaLook } from '../look/look'

import { $expeditionPageOn, type ExpeditionPageSectionProps, registerExpeditionPageSection } from './expedition-page'
import {
  type ExpeditionViewJobsResult,
  type ExpeditionViewOutputResult,
  type ExpeditionViewOverviewResult,
  type ExpeditionViewRun,
  readExpeditionJobs,
  readExpeditionOutput,
  readExpeditionOverview,
  stopExpeditionRun,
  useExpeditionPageReads
} from './expedition-view'
import { type JobLook, JobStateMark, JobStateTag } from './job-state-mark'
import { JobsRefreshButton, JobTable, JobTableBody, JobTableRow } from './job-table'
import { jobTimeWords, secondsBetween } from './job-time'

/** The ids of the sections. */
export const EXPEDITION_OVERVIEW_ID = 'overview'
export const EXPEDITION_JOBS_ID = 'jobs'

export const EXPEDITION_JOBS = {
  athena: 'Athena',
  athenaHint: 'Created by Athena',
  counts: (running: number, failed: number, succeeded: number, scheduled: number) =>
    `${running} running · ${failed} failed · ${succeeded} succeeded · ${scheduled} on a schedule`,
  empty: 'You have no jobs on the workbench.',
  failedNoReason: 'The workbench gave no reason.',
  job: 'Job',
  jobsEmpty: 'This project has no jobs.',
  jobsTitle: 'Jobs and runs',
  lastRun: 'Latest run',
  leftOut: (names: string) => `Not shown, to keep this short: ${names}.`,
  loading: 'Reading the workbench…',
  moreJobs: 'You have more jobs than are shown here.',
  noRuns: 'No run yet',
  notStarted: 'Start not known',
  notReady: 'Save your workbench key in Settings to see what ran.',
  output: 'Output',
  outputCut: 'Only the end of the output is shown.',
  outputEmpty: 'The output is empty.',
  outputNone: {
    no_output: 'This run has written no output yet.',
    no_wrapper: "This job's runtime is not one Athena can keep the output of, so there is no output to read.",
    not_athena:
      'Athena did not create this job, so there is no output Athena can read. The workbench keeps no log Athena can reach: its state and why it failed are all there is.'
  },
  outputReading: 'Reading the output…',
  outputTitle: (job: string) => `Output of ${job}`,
  overviewTitle: 'What ran',
  project: 'Project',
  readAgo: (when: string) => `Read ${when}.`,
  refresh: 'Refresh',
  run: 'Run',
  runsNotRead: (names: string) => `The runs of ${names} were not read.`,
  schedule: 'Schedule',
  started: (when: string) => `Started ${when}`,
  state: 'State',
  stop: 'Stop',
  stopConfirm: 'Stop run',
  stopDescription: 'The run stops on the workbench. Its job stays, and runs again on its schedule if it has one.',
  stopDone: 'Stopped',
  stopKeep: 'Keep it running',
  stopping: 'Stopping…',
  stopTitle: 'Stop this run?',
  truncated: 'Only the latest jobs and runs are shown.'
} as const

/** A run's state in words. */
export const EXPEDITION_RUN_STATE_WORDS: Readonly<Record<ExpeditionRunState, string>> = {
  failed: 'Failed',
  running: 'Running',
  scheduling: 'Scheduling',
  skipped: 'Skipped',
  starting: 'Starting',
  stopped: 'Stopped',
  stopping: 'Stopping',
  succeeded: 'Succeeded',
  timed_out: 'Timed out',
  unknown: 'Unknown'
}

/** A run's state as the mark both tables share (F36 slice 17); null: the word alone. */
export const RUN_LOOKS: Readonly<Record<ExpeditionRunState, JobLook | null>> = {
  failed: 'failed',
  running: 'running',
  scheduling: 'waiting',
  skipped: 'cancelled',
  starting: 'running',
  stopped: 'cancelled',
  stopping: 'running',
  succeeded: 'completed',
  timed_out: 'failed',
  unknown: null
}

/** The states of a run that has not ended: it can be stopped. */
const LIVE_STATES: readonly ExpeditionRunState[] = ['scheduling', 'starting', 'running']

/** The states of a run whose time still counts. */
const ONGOING_STATES: readonly ExpeditionRunState[] = ['running', 'starting', 'stopping']

/** Why main could not read or do it, in words. */
export const EXPEDITION_VIEW_FAILURES: Readonly<Record<ExpeditionViewFailure | 'no_answer', string>> = {
  bad_request: 'Athena could not do that. Try again.',
  key_refused: 'The workbench refused the saved key. Save a new key, or test this one, in Settings › Expedition.',
  no_answer: 'Athena could not read the workbench. Try again.',
  no_key: 'Save your workbench key in Settings › Expedition.',
  not_configured: 'Expedition is not set up in Athena.',
  not_found: 'The workbench does not have this any more. Refresh.',
  not_permitted: 'The workbench does not let you see or do this in that project.',
  unreachable: 'Athena could not reach the workbench. It is reached only from the hospital network or its VPN.',
  workbench_error: 'The workbench answered with an error. Try again.'
}

/** What a Stop answered, in words: null when the run was stopped. */
export function expeditionStopFailure(result: Awaited<ReturnType<typeof stopExpeditionRun>>): null | string {
  if (!result) {
    return EXPEDITION_VIEW_FAILURES.no_answer
  }

  switch (result.status) {
    case 'stopped':
      return null

    case 'already_ended':
      return 'This run has already ended.'

    case 'refused':
      return "This run is another user's. Athena stops only your own runs."

    case 'owner_unknown':
      return 'Athena could not tell whose run this is, so it did not stop it.'

    default:
      return EXPEDITION_VIEW_FAILURES[result.status] ?? EXPEDITION_VIEW_FAILURES.no_answer
  }
}

/** Why a run failed, in words. */
export function expeditionFailureWords(failure: ExpeditionRunFailure | undefined): string {
  if (!failure) {
    return ''
  }

  return failure.kind === 'none'
    ? EXPEDITION_JOBS.failedNoReason
    : failure.kind === 'other'
      ? failure.reason
      : failure.sentence
}

/** When, in words: "3 minutes ago"; '' for no time. */
const when = (iso: null | string): string => {
  const at = iso ? Date.parse(iso) : Number.NaN

  return Number.isFinite(at) ? relativeTime(at) : ''
}

/** A job's schedule in words, or how it repeats; '' for none. */
const scheduleOf = (job: Pick<ExpeditionWireJob, 'schedule'>): string =>
  job.schedule
    ? `${expeditionScheduleWords(job.schedule.cron)}${job.schedule.timezone ? `, ${job.schedule.timezone} time` : ''}`
    : ''

/** A failure of a read, in words. */
const failureOf = (result: { status: string } | null): string =>
  result
    ? (EXPEDITION_VIEW_FAILURES[result.status as ExpeditionCallFailure] ?? EXPEDITION_VIEW_FAILURES.no_answer)
    : EXPEDITION_VIEW_FAILURES.no_answer

function Failure({ testId, text }: { testId: string; text: string }) {
  return (
    <p className="text-label text-destructive" data-testid={testId} role="alert">
      {text}
    </p>
  )
}

function NotReady() {
  return (
    <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-expedition-jobs-not-ready">
      {EXPEDITION_JOBS.notReady}
    </p>
  )
}

function RunState({ run }: { run: Pick<ExpeditionWireRun, 'state'> | undefined }) {
  return (
    <span data-expedition-run-state={run?.state ?? 'none'}>
      {run ? (
        <JobStateMark look={RUN_LOOKS[run.state]} text={EXPEDITION_RUN_STATE_WORDS[run.state]} />
      ) : (
        EXPEDITION_JOBS.noRuns
      )}
    </span>
  )
}

/** A run's state on the tag, in the new look (F37 slice 09). */
function RunTag({ run }: { run: Pick<ExpeditionWireRun, 'state'> | undefined }) {
  return (
    <span data-expedition-run-state={run?.state ?? 'none'}>
      {run ? (
        <JobStateTag look={RUN_LOOKS[run.state]} text={EXPEDITION_RUN_STATE_WORDS[run.state]} />
      ) : (
        <span className="text-(--ui-text-tertiary)">{EXPEDITION_JOBS.noRuns}</span>
      )}
    </span>
  )
}

/** How long a run has run, or ran, in the words of the HPC page. The workbench tells no limit. */
const runTime = (run: ExpeditionWireRun): string => {
  const phase = run.state === 'scheduling' ? 'waiting' : ONGOING_STATES.includes(run.state) ? 'running' : 'ended'

  return jobTimeWords({
    // An ended run with no end: how long it ran is not known.
    elapsed: phase === 'ended' && !run.ended_at ? null : secondsBetween(run.started_at, run.ended_at),
    look: RUN_LOOKS[run.state],
    phase
  })
}

// ── What ran ────────────────────────────────────────────────────────────────

type Overview = Extract<ExpeditionViewOverviewResult, { status: 'overview' }>

/** Read the overview; the answers to an earlier question than the last are dropped. */
function useOverview(ready: boolean): {
  failure: null | string
  overview: null | Overview
  read: (refresh?: boolean) => void
  reading: boolean
} {
  const [overview, setOverview] = useState<null | Overview>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const [reading, setReading] = useState(false)
  const asked = useRef(0)

  const read = (refresh = false) => {
    const mine = (asked.current += 1)

    setReading(true)
    void readExpeditionOverview(refresh).then(result => {
      if (mine !== asked.current) {
        return
      }

      setReading(false)

      if (result?.status === 'overview') {
        setOverview(result)
        setFailure(null)
      } else {
        setFailure(failureOf(result))
      }
    })
  }

  useExpeditionPageReads(() => read(), ready)

  // With no key main may send, nothing read before is shown.
  return ready ? { failure, overview, read, reading } : { failure: null, overview: null, read, reading: false }
}

function OverviewRow({ job }: { job: ExpeditionOverviewJob }) {
  const latest = job.runs?.[0]
  const reason = latest ? expeditionFailureWords(latest.failure) : ''

  return (
    <tr className="border-t border-(--ui-stroke-tertiary)" data-testid={`athena-expedition-overview-job-${job.id}`}>
      <td className={CELL}>{job.project_name}</td>
      <td className={CELL}>
        <span className="text-foreground">{job.name}</span>
        {job.athena ? (
          <span className="ml-1.5 text-(--ui-text-tertiary)" title={EXPEDITION_JOBS.athenaHint}>
            {EXPEDITION_JOBS.athena}
          </span>
        ) : null}
        {reason ? <p className="text-(--ui-text-secondary)">{reason}</p> : null}
      </td>
      <td className={CELL}>
        <RunState run={latest} />
        {latest ? (
          <span className="ml-1.5 text-(--ui-text-tertiary)">{when(latest.ended_at ?? latest.started_at)}</span>
        ) : null}
      </td>
      <td className={CELL}>{scheduleOf(job)}</td>
    </tr>
  )
}

/** A job of the overview in the new look (F37 slice 09): its latest run's state and time, and why it failed. */
function OverviewTableRow({ job }: { job: ExpeditionOverviewJob }) {
  const latest = job.runs?.[0]
  const schedule = scheduleOf(job)

  return (
    <JobTableRow
      data-testid={`athena-expedition-overview-job-${job.id}`}
      extra={schedule.charAt(0).toUpperCase() + schedule.slice(1)}
      name={job.name}
      nameTitle={job.name}
      note={latest ? expeditionFailureWords(latest.failure) : ''}
      number={
        <>
          {job.project_name}
          {job.athena ? <span title={EXPEDITION_JOBS.athenaHint}> · {EXPEDITION_JOBS.athena}</span> : null}
        </>
      }
      state={<RunTag run={latest} />}
      time={latest ? runTime(latest) : ''}
      when={when(latest?.ended_at ?? null)}
    />
  )
}

const CELL = 'px-2 py-1.5 align-top'
const HEAD = 'px-2 py-1.5 text-left font-normal text-(--ui-text-tertiary)'

/** The overview section. */
export function ExpeditionOverviewSection({ ready }: ExpeditionPageSectionProps) {
  const { failure, overview, read, reading } = useOverview(ready)
  const look = useAthenaLook()

  if (!ready) {
    return <NotReady />
  }

  const names = (projects: readonly { name: string }[]) => projects.map(project => project.name).join(', ')

  return (
    <div className="grid gap-2" data-testid="athena-expedition-overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-(--ui-text-secondary)" data-testid="athena-expedition-overview-counts" role="status">
          {overview
            ? EXPEDITION_JOBS.counts(
                overview.summary.running,
                overview.summary.failed,
                overview.summary.succeeded,
                overview.summary.scheduled
              )
            : null}
        </p>
        <span className="flex items-center gap-2" data-slot="athena-section-tools">
          {overview ? (
            <span className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.readAgo(when(overview.read_at))}</span>
          ) : null}
          <JobsRefreshButton
            disabled={reading}
            label={EXPEDITION_JOBS.refresh}
            onClick={() => read(true)}
            testId="athena-expedition-overview-refresh"
          />
        </span>
      </div>
      {failure ? <Failure testId="athena-expedition-overview-failure" text={failure} /> : null}
      {overview && overview.jobs.length > 0 && look ? (
        <JobTable extra={EXPEDITION_JOBS.schedule}>
          <JobTableBody>
            {overview.jobs.map(job => (
              <OverviewTableRow job={job} key={`${job.project_id}/${job.id}`} />
            ))}
          </JobTableBody>
        </JobTable>
      ) : overview && overview.jobs.length > 0 ? (
        <table className="w-full rounded-lg border border-(--ui-stroke-tertiary) text-label">
          <thead>
            <tr>
              <th className={HEAD}>{EXPEDITION_JOBS.project}</th>
              <th className={HEAD}>{EXPEDITION_JOBS.job}</th>
              <th className={HEAD}>{EXPEDITION_JOBS.lastRun}</th>
              <th className={HEAD}>{EXPEDITION_JOBS.schedule}</th>
            </tr>
          </thead>
          <tbody>
            {overview.jobs.map(job => (
              <OverviewRow job={job} key={`${job.project_id}/${job.id}`} />
            ))}
          </tbody>
        </table>
      ) : overview ? (
        <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-expedition-overview-empty">
          {EXPEDITION_JOBS.empty}
        </p>
      ) : reading ? (
        <p className="text-body was-14px text-(--ui-text-tertiary)">{EXPEDITION_JOBS.loading}</p>
      ) : null}
      {overview?.left_out.length ? (
        <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.leftOut(names(overview.left_out))}</p>
      ) : null}
      {overview?.runs_not_read.length ? (
        <p className="text-label text-(--ui-text-tertiary)">
          {EXPEDITION_JOBS.runsNotRead(names(overview.runs_not_read))}
        </p>
      ) : null}
      {overview?.more_jobs ? <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.moreJobs}</p> : null}
    </div>
  )
}

// ── Jobs and runs ───────────────────────────────────────────────────────────

/**
 * One run's output, in a dialog. Main reads it when the dialog opens and at each Refresh; the text is kept here only,
 * and goes when the dialog closes.
 */
export function ExpeditionRunOutputDialog({
  jobName,
  onClose,
  run
}: {
  jobName: string
  onClose: () => void
  run: ExpeditionViewRun
}) {
  const [result, setResult] = useState<ExpeditionViewOutputResult | null>(null)
  const [answered, setAnswered] = useState(false)
  const [reading, setReading] = useState(false)
  const scroll = useRef<HTMLPreElement>(null)
  const asked = useRef(0)

  const read = async () => {
    const mine = (asked.current += 1)

    setReading(true)

    const answer = await readExpeditionOutput(run)

    if (mine === asked.current) {
      setResult(answer)
      setAnswered(true)
      setReading(false)
    }
  }

  useEffect(() => {
    void read()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read when the dialog opens; Refresh reads again
  }, [run.runId])

  // The end is what the user came for.
  useEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
    }
  }, [result])

  const shown = result?.status === 'run' ? result : null
  const output = shown?.output

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-3" data-testid="athena-expedition-run-output">
        <DialogHeader>
          <DialogTitle>{EXPEDITION_JOBS.outputTitle(jobName)}</DialogTitle>
          <DialogDescription>{run.runId}</DialogDescription>
        </DialogHeader>
        {shown ? (
          <>
            <p className="text-body was-14px text-foreground" data-testid="athena-expedition-run-output-state">
              <RunState run={shown.run} />
              {shown.run.failure ? (
                <span className="ml-1.5 text-(--ui-text-secondary)">{expeditionFailureWords(shown.run.failure)}</span>
              ) : null}
            </p>
            {output?.status === 'read' ? (
              <>
                {output.truncated ? (
                  <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.outputCut}</p>
                ) : null}
                {output.content === '' ? (
                  <p className="text-body was-14px text-(--ui-text-secondary)">{EXPEDITION_JOBS.outputEmpty}</p>
                ) : (
                  <pre
                    className="min-h-24 flex-1 overflow-auto rounded-lg border border-(--ui-stroke-tertiary) p-3 font-mono text-label whitespace-pre-wrap break-all text-foreground"
                    data-testid="athena-expedition-run-output-text"
                    ref={scroll}
                    tabIndex={0}
                  >
                    {output.content}
                  </pre>
                )}
              </>
            ) : output ? (
              <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-expedition-run-output-none">
                {EXPEDITION_JOBS.outputNone[output.why]}
              </p>
            ) : null}
          </>
        ) : answered ? (
          <Failure testId="athena-expedition-run-output-failure" text={failureOf(result)} />
        ) : (
          <p className="text-body was-14px text-(--ui-text-tertiary)">{EXPEDITION_JOBS.outputReading}</p>
        )}
        <div className="flex justify-end">
          <Button
            data-testid="athena-expedition-run-output-refresh"
            disabled={reading}
            onClick={() => void read()}
            size="sm"
            variant="outline"
          >
            {EXPEDITION_JOBS.refresh}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Have main stop the run; a refusal is thrown in words, for the dialog to show. */
async function stopOrSay(run: ExpeditionViewRun): Promise<void> {
  const failure = expeditionStopFailure(await stopExpeditionRun(run))

  if (failure) {
    throw new Error(failure)
  }
}

interface Shown {
  jobName: string
  run: ExpeditionViewRun
}

/** "Output", and "Stop" on a run that has not ended. */
function RunActions({
  canStop,
  named,
  onOutput,
  onStop,
  state
}: {
  canStop: boolean
  named: Shown
  onOutput: (shown: Shown) => void
  onStop: (shown: Shown) => void
  state: ExpeditionRunState
}) {
  return (
    <span className="flex shrink-0 items-center justify-end gap-1.5">
      <Button onClick={() => onOutput(named)} size="sm" variant="outline">
        {EXPEDITION_JOBS.output}
      </Button>
      {canStop && LIVE_STATES.includes(state) ? (
        <Button data-testid="athena-expedition-run-stop" onClick={() => onStop(named)} size="sm" variant="outline">
          {EXPEDITION_JOBS.stop}
        </Button>
      ) : null}
    </span>
  )
}

/** One job and its latest runs in the new look (F37 slice 09): the runs in the table both pages share. */
function JobRuns({
  canStop,
  job,
  onOutput,
  onStop,
  projectId
}: {
  canStop: boolean
  job: ExpeditionWireJob
  onOutput: (shown: Shown) => void
  onStop: (shown: Shown) => void
  projectId: string
}) {
  const runs = job.runs ?? []

  return (
    <div className="grid min-w-0 gap-1" data-testid={`athena-expedition-job-${job.id}`}>
      <h3 className="text-body font-semibold text-foreground">{job.name}</h3>
      <p className="text-label text-(--ui-text-tertiary)">
        <span className="font-mono break-all">{job.script}</span>
        {job.schedule ? ` · ${scheduleOf(job)}` : null}
        {job.athena ? <span title={EXPEDITION_JOBS.athenaHint}> · {EXPEDITION_JOBS.athena}</span> : null}
      </p>
      {runs.length > 0 ? (
        <JobTable first={EXPEDITION_JOBS.run}>
          <JobTableBody>
            {runs.map(run => (
              <JobTableRow
                actions={
                  <RunActions
                    canStop={canStop}
                    named={{ jobName: job.name, run: { jobId: job.id, projectId, runId: run.id } }}
                    onOutput={onOutput}
                    onStop={onStop}
                    state={run.state}
                  />
                }
                data-testid={`athena-expedition-run-${run.id}`}
                key={run.id}
                name={when(run.started_at) ? EXPEDITION_JOBS.started(when(run.started_at)) : EXPEDITION_JOBS.notStarted}
                note={expeditionFailureWords(run.failure)}
                number={run.id}
                state={<RunTag run={run} />}
                time={runTime(run)}
              />
            ))}
          </JobTableBody>
        </JobTable>
      ) : (
        <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.noRuns}</p>
      )}
    </div>
  )
}

function RunRow({
  canStop,
  job,
  onOutput,
  onStop,
  projectId,
  run
}: {
  canStop: boolean
  job: ExpeditionWireJob
  onOutput: (shown: Shown) => void
  onStop: (shown: Shown) => void
  projectId: string
  run: ExpeditionWireRun
}) {
  const named: Shown = { jobName: job.name, run: { jobId: job.id, projectId, runId: run.id } }

  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 py-1 text-label"
      data-testid={`athena-expedition-run-${run.id}`}
    >
      <span className="min-w-0">
        <RunState run={run} />
        <span className="ml-1.5 text-(--ui-text-tertiary)">{when(run.ended_at ?? run.started_at)}</span>
        {run.failure ? (
          <span className="ml-1.5 text-(--ui-text-secondary)">{expeditionFailureWords(run.failure)}</span>
        ) : null}
      </span>
      <RunActions canStop={canStop} named={named} onOutput={onOutput} onStop={onStop} state={run.state} />
    </li>
  )
}

type Listed = Extract<ExpeditionViewJobsResult, { status: 'listed' }>

/** The Jobs and runs section. */
export function ExpeditionJobsSection({ level, ready }: ExpeditionPageSectionProps) {
  const { overview } = useOverview(ready)
  const look = useAthenaLook()
  const [chosen, setChosen] = useState<null | string>(null)
  const [listed, setListed] = useState<Listed | null>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const [reading, setReading] = useState(false)
  const [output, setOutput] = useState<null | Shown>(null)
  const [stopping, setStopping] = useState<null | Shown>(null)
  const asked = useRef(0)

  const projects = overview ? [...overview.projects, ...overview.left_out] : []
  const projectId = chosen && projects.some(project => project.id === chosen) ? chosen : (projects[0]?.id ?? null)

  const read = () => {
    if (!projectId) {
      return
    }

    const mine = (asked.current += 1)

    setReading(true)
    void readExpeditionJobs(projectId).then(result => {
      if (mine !== asked.current) {
        return
      }

      setReading(false)

      if (result?.status === 'listed') {
        setListed(result)
        setFailure(null)
      } else {
        setListed(null)
        setFailure(failureOf(result))
      }
    })
  }

  // A new project is read at once (its list replaces the last one's), then once a minute with the page.
  useExpeditionPageReads(read, ready && projectId !== null, projectId ?? '')

  if (!ready) {
    return <NotReady />
  }

  const canStop = level === 'full'
  // The list of the project shown: another project's, still on its way out, is not shown.
  const shownList = listed && listed.project_id === projectId ? listed : null

  return (
    <div className="grid gap-2" data-testid="athena-expedition-jobs">
      <div className="flex flex-wrap items-center justify-between gap-3" data-slot="athena-section-tools">
        {projects.length > 0 ? (
          <label className="flex items-center gap-2 text-label text-(--ui-text-secondary)">
            {EXPEDITION_JOBS.project}
            <select
              className="rounded-md border border-(--ui-stroke-tertiary) bg-transparent px-2 py-1 text-label text-foreground"
              data-testid="athena-expedition-jobs-project"
              onChange={event => setChosen(event.target.value)}
              value={projectId ?? ''}
            >
              {projects.map(project => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span />
        )}
        <JobsRefreshButton
          disabled={reading || !projectId}
          label={EXPEDITION_JOBS.refresh}
          onClick={read}
          testId="athena-expedition-jobs-refresh"
        />
      </div>
      {failure ? <Failure testId="athena-expedition-jobs-failure" text={failure} /> : null}
      {overview && projects.length === 0 ? (
        <p className="text-body was-14px text-(--ui-text-secondary)">{EXPEDITION_JOBS.empty}</p>
      ) : shownList && shownList.jobs.length === 0 ? (
        <p className="text-body was-14px text-(--ui-text-secondary)">{EXPEDITION_JOBS.jobsEmpty}</p>
      ) : shownList && look ? (
        <div className="grid gap-5" data-testid="athena-expedition-jobs-list">
          {shownList.jobs.map(job => (
            <JobRuns
              canStop={canStop}
              job={job}
              key={job.id}
              onOutput={setOutput}
              onStop={setStopping}
              projectId={shownList.project_id}
            />
          ))}
        </div>
      ) : shownList ? (
        <ul className="rounded-lg border border-(--ui-stroke-tertiary)" data-testid="athena-expedition-jobs-list">
          {shownList.jobs.map(job => (
            <li
              className="border-t border-(--ui-stroke-tertiary) px-3 py-2 first:border-t-0"
              data-testid={`athena-expedition-job-${job.id}`}
              key={job.id}
            >
              <p className="text-body was-14px text-foreground">
                {job.name}
                {job.athena ? (
                  <span className="ml-1.5 text-label text-(--ui-text-tertiary)" title={EXPEDITION_JOBS.athenaHint}>
                    {EXPEDITION_JOBS.athena}
                  </span>
                ) : null}
              </p>
              <p className="font-mono text-label text-(--ui-text-secondary)">{job.script}</p>
              {job.schedule ? <p className="text-label text-(--ui-text-tertiary)">{scheduleOf(job)}</p> : null}
              {job.runs && job.runs.length > 0 ? (
                <ul>
                  {job.runs.map(run => (
                    <RunRow
                      canStop={canStop}
                      job={job}
                      key={run.id}
                      onOutput={setOutput}
                      onStop={setStopping}
                      projectId={shownList.project_id}
                      run={run}
                    />
                  ))}
                </ul>
              ) : (
                <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.noRuns}</p>
              )}
            </li>
          ))}
        </ul>
      ) : reading || !overview ? (
        <p className="text-body was-14px text-(--ui-text-tertiary)">{EXPEDITION_JOBS.loading}</p>
      ) : null}
      {shownList?.truncated ? <p className="text-label text-(--ui-text-tertiary)">{EXPEDITION_JOBS.truncated}</p> : null}
      {output ? (
        <ExpeditionRunOutputDialog jobName={output.jobName} onClose={() => setOutput(null)} run={output.run} />
      ) : null}
      <ConfirmDialog
        busyLabel={EXPEDITION_JOBS.stopping}
        cancelLabel={EXPEDITION_JOBS.stopKeep}
        confirmLabel={EXPEDITION_JOBS.stopConfirm}
        description={stopping ? `${stopping.jobName}\n${EXPEDITION_JOBS.stopDescription}` : ''}
        destructive
        doneLabel={EXPEDITION_JOBS.stopDone}
        onClose={() => setStopping(null)}
        onConfirm={() => (stopping ? stopOrSay(stopping.run) : Promise.resolve())}
        open={stopping !== null}
        title={EXPEDITION_JOBS.stopTitle}
      />
    </div>
  )
}

/**
 * Put the two sections on the Expedition page while row F28 is on; take them out when it goes off. Called once at
 * boot. Returns the removal.
 */
export function installExpeditionJobsSections(): () => void {
  let remove: (() => void) | null = null

  const off = $expeditionPageOn.subscribe(on => {
    if (on && !remove) {
      const removals = [
        registerExpeditionPageSection({
          id: EXPEDITION_OVERVIEW_ID,
          order: 10,
          Section: ExpeditionOverviewSection,
          title: EXPEDITION_JOBS.overviewTitle
        }),
        registerExpeditionPageSection({
          id: EXPEDITION_JOBS_ID,
          order: 20,
          Section: ExpeditionJobsSection,
          title: EXPEDITION_JOBS.jobsTitle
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
