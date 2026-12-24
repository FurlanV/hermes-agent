/**
 * What Athena last knew of the jobs it submitted (F37 slice 20), for their cards in the chats: the job's state and
 * when it was read, kept on this computer, so a card says the same after the app was closed and while the HPC is not
 * connected. A state is only ever copied from an answer; none is worked out from the time that passed.
 *
 * It asks nothing by itself. It listens to what is read already: the list of jobs (hpc-jobs-view.ts), the overview of
 * the workbench and a run the user asked about (expedition-view.ts). It keeps no output and no error text.
 */

import { atom } from 'nanostores'

import { Codecs, persistentAtom } from '@/lib/persisted'

import type { ExpeditionRunState, ExpeditionWireRun } from '../../../electron/athena/expedition-jobs'
import type { HpcViewJob, HpcViewJobEnd, HpcViewTask } from '../../../electron/athena/hpc-view-types'

import { expeditionFailureWords } from './expedition-jobs-section'
import { $expeditionOverview, $expeditionRunRead, type ExpeditionViewRun } from './expedition-view'
import { $hpcJobsView, type HpcJobsView } from './hpc-jobs-view'
import { $jobCardsOn } from './job-cards-row'
import { expeditionRunKey, hpcJobKey, rememberJobOutput } from './job-output-seen'
import { type JobLook, slurmJobLook } from './job-state-mark'
import { secondsBetween, slurmSeconds } from './job-time'

export type JobCounts = Partial<Record<'other' | JobLook, number>>

export interface JobRecord {
  /** When the state was read (ms). */
  at: number
  /** An array's tasks by state, as far as they were read. */
  counts?: JobCounts
  /** Seconds; null when it is not known. */
  elapsed: null | number
  exitCode?: string
  /** Why an Expedition run failed, in the workbench's words. */
  failure?: string
  /** The time limit in seconds; null for none and for one not known. */
  limit: null | number
  /** The job's own name; '' when it was not read. */
  name: string
  phase: HpcViewJob['phase']
  /** Why it waits, as Slurm writes it. */
  reason: string
  /** Slurm's word, or the run's state on the workbench. */
  state: string
  /** An array's tasks: the failed ones first, at most `JOB_TASKS_KEPT`. */
  tasks?: HpcViewTask[]
}

export const JOB_RECORDS_KEY = 'athena.desktop.jobs.records'

const RECORDS_KEPT = 200
export const JOB_TASKS_KEPT = 40

const isRecord = (value: unknown): value is JobRecord => {
  const record = value as JobRecord | null

  return (
    typeof record === 'object' &&
    record !== null &&
    typeof record.at === 'number' &&
    typeof record.state === 'string' &&
    typeof record.name === 'string' &&
    typeof record.reason === 'string' &&
    ['ended', 'running', 'waiting'].includes(record.phase)
  )
}

/** By the job's key (job-output-seen.ts). */
export const $jobRecords = persistentAtom<Readonly<Record<string, JobRecord>>>(
  JOB_RECORDS_KEY,
  {},
  Codecs.json(value =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, JobRecord] => isRecord(entry[1])))
      : {}
  )
)

/** Keep these, unless what is kept was read then or later; the oldest go when there are too many. */
function keep(read: readonly (readonly [string, JobRecord])[]): void {
  const now = $jobRecords.get()
  const newer = read.filter(([key, record]) => !(now[key] && now[key].at >= record.at))

  if (newer.length === 0) {
    return
  }

  const all = Object.entries({ ...now, ...Object.fromEntries(newer) })

  $jobRecords.set(
    Object.fromEntries(all.length > RECORDS_KEPT ? all.sort((a, b) => b[1].at - a[1].at).slice(0, RECORDS_KEPT) : all)
  )
}

const TASK_ORDER: readonly (JobLook | null)[] = ['failed', 'running', 'waiting', 'cancelled', null, 'completed']

function tasksOf(tasks: readonly HpcViewTask[]): Pick<JobRecord, 'counts' | 'tasks'> {
  const counts: JobCounts = {}

  for (const task of tasks) {
    const look = slurmJobLook(task.state) ?? 'other'

    counts[look] = (counts[look] ?? 0) + (task.count ?? 0)
  }

  return {
    counts,
    tasks: [...tasks]
      .sort((a, b) => TASK_ORDER.indexOf(slurmJobLook(a.state)) - TASK_ORDER.indexOf(slurmJobLook(b.state)))
      .slice(0, JOB_TASKS_KEPT)
  }
}

const hpcRecord = (job: HpcViewJob, at: number): JobRecord => ({
  at,
  elapsed: slurmSeconds(job.elapsed),
  ...(job.exitCode ? { exitCode: job.exitCode } : {}),
  limit: slurmSeconds(job.timeLimit),
  name: job.name,
  phase: job.phase,
  reason: job.reason,
  state: job.state,
  ...(job.tasks ? tasksOf(job.tasks) : {})
})

/** A job too old for the list: how main saw it end, with what was known of it before. */
function endRecord(end: HpcViewJobEnd, before: JobRecord | undefined): JobRecord {
  const { tasks: _tasks, counts: _counts, ...rest } = before ?? { limit: null, name: '' }

  return {
    ...rest,
    at: end.at,
    elapsed: null,
    ...(end.exitCode ? { exitCode: end.exitCode } : {}),
    phase: 'ended',
    reason: '',
    state: end.state
  }
}

function takeHpc(view: HpcJobsView): void {
  if (view.at === null || view.failure) {
    return
  }

  const before = $jobRecords.get()

  keep([
    ...view.jobs.filter(job => job.athena).map(job => [hpcJobKey(job.id), hpcRecord(job, view.at!)] as const),
    ...(view.ended ?? []).flatMap(end => {
      const key = hpcJobKey(end.id)

      // What was read while the job was in the list says more than its end alone.
      return before[key]?.phase === 'ended' ? [] : [[key, endRecord(end, before[key])] as const]
    })
  ])
}

const RUN_PHASES: Partial<Record<ExpeditionRunState, HpcViewJob['phase']>> = {
  failed: 'ended',
  scheduling: 'waiting',
  skipped: 'ended',
  stopped: 'ended',
  succeeded: 'ended',
  timed_out: 'ended'
}

/** Whether a run waits, runs or ended. */
export const expeditionRunPhase = (run: Pick<ExpeditionWireRun, 'ended_at' | 'state'>): HpcViewJob['phase'] =>
  RUN_PHASES[run.state] ?? (run.ended_at ? 'ended' : 'running')

function takeRun(name: string, id: ExpeditionViewRun, run: ExpeditionWireRun, at: number) {
  const failure = expeditionFailureWords(run.failure)

  return [
    expeditionRunKey(id),
    {
      at,
      elapsed: secondsBetween(run.started_at, run.ended_at, at),
      ...(failure ? { failure } : {}),
      limit: null,
      name,
      phase: expeditionRunPhase(run),
      reason: '',
      state: run.state
    } satisfies JobRecord
  ] as const
}

/** How long a run's state counts as current: the workbench is read less often than the queue. */
export const RUN_CURRENT_MS = 5 * 60_000

/**
 * Whether a kept state is the current one: the job is in the list that was just read. Not so while the HPC is not
 * connected, when the last read failed, and for a job too old for the list; the card then says when it was read.
 */
export function jobIsCurrent(
  key: string,
  record: JobRecord | undefined,
  hpc: { readable: boolean; view: HpcJobsView },
  now = Date.now()
): boolean {
  if (!record) {
    return false
  }

  return key.startsWith('hpc:')
    ? hpc.readable && hpc.view.failure === null && hpc.view.at === record.at
    : now - record.at < RUN_CURRENT_MS
}

/** Set when a run's state stops being current, so what shows it is drawn again. */
export const $jobsClock = atom(0)

/** Follow what is read, while the row is on. Called once at boot; returns the removal. */
export function installJobRecords(): () => void {
  let off: (() => void)[] = []
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const runsRead = () => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      $jobsClock.set(Date.now())
    }, RUN_CURRENT_MS)

    timers.add(timer)
  }

  const stop = () => {
    off.forEach(end => end())
    off = []
    timers.forEach(clearTimeout)
    timers.clear()
  }

  const offRow = $jobCardsOn.subscribe(on => {
    stop()

    if (!on) {
      return
    }

    off = [
      $hpcJobsView.subscribe(takeHpc),
      $expeditionOverview.subscribe(overview => {
        const at = overview ? Date.parse(overview.read_at) : Number.NaN

        if (!overview || !Number.isFinite(at)) {
          return
        }

        keep(
          overview.jobs
            .filter(job => job.athena)
            .flatMap(job =>
              (job.runs ?? []).map(run =>
                takeRun(job.name, { jobId: job.id, projectId: job.project_id, runId: run.id }, run, at)
              )
            )
        )
        runsRead()
      }),
      $expeditionRunRead.listen(read => {
        if (!read) {
          return
        }

        keep([takeRun(read.result.job.name, read.run, read.result.run, Date.now())])
        runsRead()

        if (read.result.output.status === 'read') {
          rememberJobOutput(expeditionRunKey(read.run), read.result.output.content)
        }
      })
    ]
  })

  return () => {
    offRow()
    stop()
  }
}
