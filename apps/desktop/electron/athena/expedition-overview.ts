// Athena Expedition (F28 slice 29, design E): the overview, what ran, what failed and what is scheduled across the
// user's projects, for the user who follows work. It is what `expedition_jobs` answers with no project, and what the
// Expedition page (slice 35) shows: both read it from the one `ExpeditionOverview` main holds, so they share a read.
//
// - **One call for the jobs.** `GET /api/v2/jobs` (the closed list's `listAllJobs`) lists every job the user can see,
//   each with its project. Main reads one page of `EXPEDITION_OVERVIEW_PAGE` jobs; it does not walk the projects.
// - **Within a cap.** Of those, it shows at most `EXPEDITION_OVERVIEW_MAX_JOBS`, taken in turn from each project (the
//   projects whose jobs changed last first, each project's latest job first), so one busy project does not hide the
//   others. The latest `EXPEDITION_OVERVIEW_RUNS` runs are read for the first `EXPEDITION_OVERVIEW_WITH_RUNS` of
//   them, five calls at a time, then the failure reasons as `jobs` reads them (the executions, at most two pages).
//   At most 1 + 20 + 2 calls.
// - **What was cut is said.** `left_out` names the projects of the page none of whose jobs is shown; `runs_not_read`
//   the projects shown none of whose jobs had its runs read; `more_jobs` that the workbench has more jobs than the
//   page held (their projects are not known); `truncated` that any of these is so.
// - **Kept for a short time.** An answer is kept `EXPEDITION_OVERVIEW_KEEP_MS` (a minute): a second read within it
//   sends nothing to the workbench, and reads that come while one is under way share it. The answer says when it was
//   read and how old it is (`read_at`, `age_seconds`). A failure is not kept. Removing the key forgets it, and so
//   does saving one, a first or a new one (slice 31), so an answer read with the old key is not served for the new
//   (`installAthenaExpeditionOverview`). Which jobs are Athena's is read anew each time (expedition-kept-jobs.ts), so
//   a job submitted meanwhile is marked.
// - Only the fields `jobs` names are passed on (expedition-jobs.ts `ExpeditionWireJob`), with the job's project id
//   and name; environment variables by name only; every text through the scrubber.

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import {
  expeditionJobReader,
  type ExpeditionWireJob,
  type ExpeditionWireRun,
  inBatches,
  type JobsExpedition
} from './expedition-jobs'
import { expeditionJobIsAthenas, readExpeditionKeptJobs } from './expedition-kept-jobs'

/** How long an overview is kept: a read within it sends nothing. */
export const EXPEDITION_OVERVIEW_KEEP_MS = 60_000

/** The jobs read in the one call (one page of `GET /api/v2/jobs`). */
export const EXPEDITION_OVERVIEW_PAGE = 200

/** The most jobs one overview shows. */
export const EXPEDITION_OVERVIEW_MAX_JOBS = 50

/** How many of the shown jobs (the first, in turn across the projects) carry their latest runs, and how many each. */
export const EXPEDITION_OVERVIEW_WITH_RUNS = 20
export const EXPEDITION_OVERVIEW_RUNS = 3

/** One job of the overview: a job as `jobs` tells it, with its project. */
export interface ExpeditionOverviewJob extends ExpeditionWireJob {
  project_id: string
  project_name: string
}

/** A project of the overview: its id, its name and how many of its jobs the page held. */
export interface ExpeditionOverviewProject {
  id: string
  jobs: number
  name: string
}

/** The counts of the runs read and of the scheduled jobs shown. */
export interface ExpeditionOverviewSummary {
  /** Runs that failed or timed out. */
  failed: number
  /** Runs scheduling, starting or running. */
  running: number
  /** Shown jobs that run on a schedule. */
  scheduled: number
  succeeded: number
}

/** What the overview answers. */
export type ExpeditionOverviewResult =
  | {
      /** How old the answer is, in seconds: 0 when it was read for this request. */
      age_seconds: number
      jobs: ExpeditionOverviewJob[]
      /** Projects of the page none of whose jobs is shown. */
      left_out: ExpeditionOverviewProject[]
      /** Whether the workbench has more jobs than the page held: their projects are not known. */
      more_jobs: boolean
      /** The projects shown, in the order their jobs are. */
      projects: ExpeditionOverviewProject[]
      /** When it was read from the workbench (ISO). */
      read_at: string
      /** Projects shown none of whose jobs had its runs read. */
      runs_not_read: ExpeditionOverviewProject[]
      status: 'overview'
      summary: ExpeditionOverviewSummary
      /** Whether anything was cut: `left_out`, `runs_not_read`, `more_jobs`, or jobs of a shown project. */
      truncated: boolean
    }
  | { status: ExpeditionCallFailure }

type Kept = Extract<ExpeditionOverviewResult, { status: 'overview' }> & { at: number }

const ID = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && EXPEDITION_PARAMETERS.project_id(value)

const text = (value: unknown): null | string => (typeof value === 'string' && value !== '' ? value : null)

export interface ExpeditionOverviewOptions {
  /** `$HERMES_HOME/athena`: where the ids of Athena's jobs are kept. */
  athenaDir: string
  /** Tests only: how long an answer is kept. */
  keepMs?: number
  /** Tests only: the clock. */
  now?: () => number
}

/** The overview across the user's projects, kept for a short time and shared by the agent and the window. */
export class ExpeditionOverview {
  private kept: Kept | null = null
  private reading: Promise<ExpeditionOverviewResult> | null = null
  private generation = 0
  private readonly now: () => number
  private readonly keepMs: number

  constructor(
    private readonly expedition: JobsExpedition,
    private readonly options: ExpeditionOverviewOptions
  ) {
    this.now = options.now ?? Date.now
    this.keepMs = options.keepMs ?? EXPEDITION_OVERVIEW_KEEP_MS
  }

  /**
   * The overview: the one kept, when it is younger than the keep time (nothing is sent), the one being read, or a
   * new read. Never throws for what the workbench does: a failure is the answer, and is not kept.
   */
  read(): Promise<ExpeditionOverviewResult> {
    if (this.kept && this.now() - this.kept.at < this.keepMs) {
      return Promise.resolve(this.answer(this.kept))
    }

    if (!this.reading) {
      const generation = this.generation

      this.reading = this.fetch()
        .then(result => {
          if (result.status !== 'overview') {
            return result
          }

          if (generation === this.generation) {
            this.kept = { ...result, at: Date.parse(result.read_at) }
          }

          return this.answer({ ...result, at: Date.parse(result.read_at) })
        })
        .finally(() => {
          this.reading = null
        })
    }

    return this.reading
  }

  /** Forget what is kept (the key was removed): the next read asks the workbench. */
  forget(): void {
    this.kept = null
    this.generation += 1
  }

  /** A kept answer as it is told now: its age, and Athena's jobs marked from the ids kept now. */
  private answer(kept: Kept): ExpeditionOverviewResult {
    const { at, ...result } = kept
    const athenas = readExpeditionKeptJobs(this.options.athenaDir)

    return {
      ...result,
      age_seconds: Math.max(0, Math.floor((this.now() - at) / 1000)),
      jobs: result.jobs.map(job => ({ ...job, athena: expeditionJobIsAthenas(athenas, job.project_id, job.id) }))
    }
  }

  private async fetch(): Promise<ExpeditionOverviewResult> {
    const startedAt = this.now()
    const reader = expeditionJobReader(this.expedition)

    const answer = await expeditionOpCall(this.expedition, 'listAllJobs', {
      query: { page_size: EXPEDITION_OVERVIEW_PAGE }
    })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    if (!isRecord(answer.body) || (answer.body.jobs !== undefined && !Array.isArray(answer.body.jobs))) {
      return { status: 'workbench_error' }
    }

    // Each job with its project, the latest change first.
    const scrub = (value: string): string => this.expedition.scrubber().text(value)
    const read: { job: ExpeditionOverviewJob; updated: string }[] = []

    for (const body of ((answer.body.jobs ?? []) as unknown[]).slice(0, EXPEDITION_OVERVIEW_PAGE)) {
      const project = isRecord(body) && isRecord(body.project) ? body.project : null
      const projectId = project ? text(project.public_identifier) : null

      if (!isRecord(body) || !ID(projectId)) {
        continue
      }

      const job = reader.wireJob(body, projectId, [])

      if (job) {
        read.push({
          job: { ...job, project_id: projectId, project_name: scrub(text(project?.name) ?? projectId) },
          updated: text(body.updated_at) ?? text(body.created_at) ?? ''
        })
      }
    }

    read.sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))

    // The projects, in the order of their latest job; each project's jobs, latest first.
    const groups = new Map<string, ExpeditionOverviewJob[]>()

    for (const { job } of read) {
      groups.set(job.project_id, [...(groups.get(job.project_id) ?? []), job])
    }

    // In turn: each project's first job, then each one's second, … up to the cap.
    const shown: ExpeditionOverviewJob[] = []

    for (let round = 0; shown.length < EXPEDITION_OVERVIEW_MAX_JOBS; round += 1) {
      const next = [...groups.values()].map(jobs => jobs[round]).filter(job => job !== undefined)

      if (next.length === 0) {
        break
      }

      shown.push(...next.slice(0, EXPEDITION_OVERVIEW_MAX_JOBS - shown.length))
    }

    // The latest runs of the first jobs shown; a job whose runs could not be read is shown without them.
    const withRuns = shown.slice(0, EXPEDITION_OVERVIEW_WITH_RUNS)

    const runs = await inBatches(withRuns, job => reader.runsOf(job.project_id, job.id, EXPEDITION_OVERVIEW_RUNS))

    runs.forEach((found, index) => {
      if (!('failure' in found)) {
        withRuns[index]!.runs = found.runs
      }
    })

    const allRuns: ExpeditionWireRun[] = shown.flatMap(job => job.runs ?? [])

    await reader.explain(allRuns)

    const projectOf = (id: string): ExpeditionOverviewProject => {
      const jobs = groups.get(id)!

      return { id, jobs: jobs.length, name: jobs[0]!.project_name }
    }

    const shownIds = new Set(shown.map(job => job.project_id))
    const projects = [...groups.keys()].filter(id => shownIds.has(id)).map(projectOf)
    const leftOut = [...groups.keys()].filter(id => !shownIds.has(id)).map(projectOf)

    const runsNotRead = projects.filter(project =>
      shown.every(job => job.project_id !== project.id || job.runs === undefined)
    )

    // Shown grouped by project, in the projects' order, each project's latest job first.
    const order = new Map(projects.map((project, index) => [project.id, index]))

    const jobs = shown
      .map((job, index) => ({ index, job }))
      .sort((a, b) => order.get(a.job.project_id)! - order.get(b.job.project_id)! || a.index - b.index)
      .map(({ job }) => job)

    const count = (states: readonly string[]) => allRuns.filter(run => states.includes(run.state)).length
    const given = (answer.body.jobs ?? []) as unknown[]
    const moreJobs = Boolean(text(answer.body.next_page_token)) || given.length > EXPEDITION_OVERVIEW_PAGE

    return {
      age_seconds: 0,
      jobs,
      left_out: leftOut,
      more_jobs: moreJobs,
      projects,
      read_at: new Date(startedAt).toISOString(),
      runs_not_read: runsNotRead,
      status: 'overview',
      summary: {
        failed: count(['failed', 'timed_out']),
        running: count(['scheduling', 'starting', 'running']),
        scheduled: jobs.filter(job => job.schedule !== null).length,
        succeeded: count(['succeeded'])
      },
      truncated: moreJobs || shown.length < read.length || leftOut.length > 0 || runsNotRead.length > 0
    }
  }
}

export interface InstallExpeditionOverviewOptions {
  athenaDir: string
  expedition: JobsExpedition & Pick<Expedition, 'onRemoved' | 'onSaved'>
}

/**
 * The overview main holds (slice 29), shared by the socket's `jobs` with no project and the Expedition page (slice
 * 35). Removing the key forgets what it kept, and so does saving one (slice 31): an answer read with the old key is
 * not served for the new.
 */
export function installAthenaExpeditionOverview(options: InstallExpeditionOverviewOptions): ExpeditionOverview {
  const overview = new ExpeditionOverview(options.expedition, { athenaDir: options.athenaDir })

  options.expedition.onRemoved(() => overview.forget())
  options.expedition.onSaved(() => overview.forget())

  return overview
}
