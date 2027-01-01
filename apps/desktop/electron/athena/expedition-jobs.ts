// Athena Expedition (F28 slice 28, design E): the `jobs` operation of the Expedition socket, which is what the agent's
// `expedition_jobs` tool does with a project: list the project's jobs and their latest runs, one job and its runs, or
// one run with its failure reason and, for a job Athena created, the end of its output. The twin of the HPC's `jobs`
// (hpc-job-list.ts), over the workbench's job calls instead of Slurm.
//
// - **Level `read`, no session**, as `hpc_jobs` needs none: it reads, in a project the user can see (the workbench
//   refuses the others: `not_permitted`, `not_found`). The request names the project (`project_id`); with none it is
//   the overview across the user's projects (slice 29, expedition-overview.ts), which names no job or run.
// - **Only the fields it names.** Of a job: its id, its name, its script, its schedule (the cron text and its time
//   zone), the job it runs after, and its environment variables **by name only**: the workbench's `environment` field
//   is a JSON object as a string, which main parses and of which it passes on the keys, never a value (they often hold
//   credentials, and what the agent reads goes to the model). Of a run: its id, its state, its start and its end.
//   Nothing else the workbench answers is passed on: not who owns it, who is mailed, what it runs as, its sizes.
// - **The state** is the specification's `EngineStatus`, in a word of its own (`EXPEDITION_RUN_STATES`:
//   `ENGINE_TIMEDOUT` is `timed_out`); an unknown one is `unknown`.
// - **Why a run failed.** The job calls give no reason; `GET /api/v2/workloads/executions` does (`failure_reason`).
//   For each failed run in the answer, main reads the executions, the newest end first, at most two pages, and finds
//   the run's by its id in the execution's CRN. A reason main knows (out of memory, the quota, a runtime not found) is
//   answered with a plain sentence (`EXPEDITION_FAILURE_SENTENCES`); any other with the workbench's own words, on one
//   line, cut, with the key taken out. A run that timed out says so with no call.
// - **Athena's jobs are marked** (`athena: true`) by the ids main keeps in `expedition-jobs.json`
//   (expedition-kept-jobs.ts): a job has no tag or label on the workbench.
// - **A run's output.** The API has no call for a run's log. Asked about one run, a job Athena created has its output
//   read through `options.output` (slice 46 keeps it in a file under `.athena/runs/` and reads its last
//   `EXPEDITION_RUN_OUTPUT_BYTES`, with the key taken out); until then, and for any run of a job Athena did not create,
//   the answer says there is no output to read (`output: {status: 'none', why}`).
// - Every text it passes on goes through the scrubber (`Expedition.scrubber`), the HPC's, over the saved key.
// - Caps: at most `EXPEDITION_JOBS_MAX_JOBS` jobs, the latest `EXPEDITION_JOBS_LIST_RUNS` runs of the first
//   `EXPEDITION_JOBS_WITH_RUNS` of them, `EXPEDITION_JOBS_JOB_RUNS` runs of one job; `truncated` says there were more.

import type { Expedition } from './expedition'
import type { ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { expeditionJobIsAthenas, type ExpeditionKeptJob, readExpeditionKeptJobs } from './expedition-kept-jobs'
import type { ExpeditionOverview } from './expedition-overview'
import { expeditionPlainName } from './expedition-run-name'
import type { HpcScrubber } from './hpc-scrub'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'

/** The most jobs one answer lists. */
export const EXPEDITION_JOBS_MAX_JOBS = 50

/** How many of the listed jobs (the first) carry their latest runs, and how many runs each. */
export const EXPEDITION_JOBS_WITH_RUNS = 20
export const EXPEDITION_JOBS_LIST_RUNS = 5

/** The most runs of one job one answer lists. */
export const EXPEDITION_JOBS_JOB_RUNS = 20

/** The end of a run's output that is read (slice 46): its last 16 KiB. */
export const EXPEDITION_RUN_OUTPUT_BYTES = 16 * 1024

/** The most environment variable names passed on for one job. */
const MAX_ENV_NAMES = 100

/** The longest of the workbench's own words for a failure that are passed on. */
const MAX_REASON_CHARS = 500

/** How many pages of executions are read to find failure reasons, and how many each. */
const EXECUTION_PAGES = 2
const EXECUTIONS_PER_PAGE = 100

/** How many calls of one answer run at once. */
const AT_ONCE = 5

/** How long a request may take: a few rounds of calls of 30 s at most. */
const DEADLINE_MS = 150_000

const MAX_CHAT_LENGTH = 256

/** The specification's `EngineStatus`, each in the word the agent is told. */
export const EXPEDITION_RUN_STATES = Object.freeze({
  ENGINE_FAILED: 'failed',
  ENGINE_RUNNING: 'running',
  ENGINE_SCHEDULING: 'scheduling',
  ENGINE_SKIPPED: 'skipped',
  ENGINE_STARTING: 'starting',
  ENGINE_STOPPED: 'stopped',
  ENGINE_STOPPING: 'stopping',
  ENGINE_SUCCEEDED: 'succeeded',
  ENGINE_TIMEDOUT: 'timed_out',
  ENGINE_UNKNOWN: 'unknown'
} as const)

export type ExpeditionRunState = (typeof EXPEDITION_RUN_STATES)[keyof typeof EXPEDITION_RUN_STATES]

/** The states a run does not leave. */
export const EXPEDITION_FINISHED_STATES: readonly ExpeditionRunState[] = [
  'failed',
  'skipped',
  'stopped',
  'succeeded',
  'timed_out'
]

/** A run's `EngineStatus` in the agent's word; `unknown` for anything else. */
export function expeditionRunState(status: unknown): ExpeditionRunState {
  return typeof status === 'string' && Object.hasOwn(EXPEDITION_RUN_STATES, status)
    ? EXPEDITION_RUN_STATES[status as keyof typeof EXPEDITION_RUN_STATES]
    : 'unknown'
}

/** The failure reasons main knows, each with its plain sentence. */
export type ExpeditionFailureKind = 'out_of_memory' | 'quota' | 'runtime_not_found' | 'timed_out'

export const EXPEDITION_FAILURE_SENTENCES: Readonly<Record<ExpeditionFailureKind, string>> = {
  out_of_memory:
    'The run ran out of memory: it needed more than the memory the job asks for, so the workbench stopped it.',
  quota: "The run could not get what it asked for: the user's quota on the workbench (CPU, memory or GPU) was used up.",
  runtime_not_found: "The run could not start: the workbench could not find the job's runtime.",
  timed_out: "The run went past the job's timeout, so the workbench stopped it."
}

/** What the workbench's own words say, when main knows the reason. Read in that order. */
const KNOWN_REASONS: readonly [ExpeditionFailureKind, RegExp][] = [
  ['out_of_memory', /oom ?kill|out of memory|out-of-memory|outofmemory|memory limit|exceeded (its |the )?memory/i],
  [
    'runtime_not_found',
    /(runtime|image)\b.*\bnot (be )?found|errimagepull|imagepullbackoff|no such image|manifest unknown/i
  ],
  ['quota', /quota|insufficient (cpu|memory|gpu|nvidia)|exceeded.*\blimit/i]
]

/** Why a run failed, as the agent is told it. */
export type ExpeditionRunFailure =
  | { kind: ExpeditionFailureKind; sentence: string }
  /** The workbench's own words, on one line, cut, with the key taken out. */
  | { kind: 'other'; reason: string }
  /** The workbench said no reason, or main did not find the run's execution. */
  | { kind: 'none' }

/** A failure reason the workbench wrote, as the agent is told it (the scrubbing is the caller's). */
export function expeditionFailureOf(reason: unknown): ExpeditionRunFailure {
  // eslint-disable-next-line no-control-regex -- control characters out: one line.
  const text = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : ''

  if (text === '') {
    return { kind: 'none' }
  }

  const known = KNOWN_REASONS.find(([, pattern]) => pattern.test(text))

  if (known) {
    return { kind: known[0], sentence: EXPEDITION_FAILURE_SENTENCES[known[0]] }
  }

  return { kind: 'other', reason: text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}…` : text }
}

/** The end of a run's output (slice 46), or why there is none to read. */
export type ExpeditionRunOutput =
  | { bytes: number; content: string; status: 'read'; truncated: boolean }
  /**
   * `not_athena`: the run is of a job Athena did not create, which writes no output file Athena can read;
   * `no_output`: a job Athena created, whose run has no output file (yet);
   * `no_wrapper` (slice 46): a job Athena created on a runtime its wrapper does not serve, which keeps no output.
   */
  | { status: 'none'; why: 'no_output' | 'no_wrapper' | 'not_athena' }

/**
 * The end of a run's output as the agent is told it (for slice 46's reader): the key taken out of all of it first, so
 * no cut can leave a part of it, then the last `maxBytes` bytes, starting on a whole character. `truncated` says the
 * output was longer.
 */
export function expeditionOutputTail(
  bytes: Buffer,
  scrubber: Pick<HpcScrubber, 'end' | 'push'>,
  maxBytes = EXPEDITION_RUN_OUTPUT_BYTES
): Extract<ExpeditionRunOutput, { status: 'read' }> {
  const clean = Buffer.concat([scrubber.push(bytes), scrubber.end()])
  let start = Math.max(0, clean.length - maxBytes)

  // Not inside a character: a UTF-8 continuation byte is 10xxxxxx.
  while (start < clean.length && start > 0 && (clean[start]! & 0xc0) === 0x80) {
    start += 1
  }

  const content = clean.subarray(start).toString('utf8')

  return { bytes: Buffer.byteLength(content), content, status: 'read', truncated: start > 0 }
}

/** One run, as the agent is told it. */
export interface ExpeditionWireRun {
  ended_at: null | string
  /** For a run that failed or timed out: why. */
  failure?: ExpeditionRunFailure
  id: string
  started_at: null | string
  state: ExpeditionRunState
}

/** One job, as the agent is told it. */
export interface ExpeditionWireJob {
  /** Whether Athena created it (its id is kept). */
  athena: boolean
  /** Its environment variables' names, never their values. */
  environment: string[]
  id: string
  name: string
  /** Its latest runs, newest first, when the answer carries them. */
  runs?: ExpeditionWireRun[]
  /** The job it runs after; null for none. */
  runs_after: null | string
  /** Its cron schedule and time zone; null for a job with no schedule. */
  schedule: null | { cron: string; timezone: null | string }
  /** The script it runs, its path in the project. */
  script: string
}

/** The `result` of a `jobs` request. */
export type ExpeditionJobsResult =
  | { jobs: ExpeditionWireJob[]; project_id: string; status: 'listed'; truncated: boolean }
  | { job: ExpeditionWireJob; project_id: string; status: 'job'; truncated: boolean }
  | { job: ExpeditionWireJob; output: ExpeditionRunOutput; project_id: string; run: ExpeditionWireRun; status: 'run' }
  | { status: ExpeditionCallFailure }

/** What the output reader of slice 46 is given: the run of a job Athena created, in its project. */
export interface ExpeditionRunOutputRequest {
  job: { id: string; script: string }
  kept: ExpeditionKeptJob
  projectId: string
  run: { id: string; state: ExpeditionRunState }
}

export interface ExpeditionJobsOptions {
  /** `$HERMES_HOME/athena`: where the ids of Athena's jobs are kept (expedition-kept-jobs.ts). */
  athenaDir: string
  /**
   * Slice 46: the end of the output file of a run of a job Athena created, with the key taken out; null when it has
   * none. Until slice 46 there is no reader, and such a run answers `no_output`.
   */
  output?: (request: ExpeditionRunOutputRequest) => Promise<ExpeditionRunOutput | null>
  /**
   * Slice 29: the overview across the user's projects, which a request with no project answers
   * (expedition-overview.ts). The window's page shares it, so both read the workbench once. Without it a request
   * with no project is a `bad_request`.
   */
  overview?: Pick<ExpeditionOverview, 'read'>
}

interface Request {
  jobId: null | string
  /** Null: no project, the overview (slice 29). */
  projectId: null | string
  runId: null | string
}

const ARGUMENTS: readonly string[] = ['chat', 'job_id', 'project_id', 'run_id']

const ID = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && EXPEDITION_PARAMETERS.job_id(value)

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(args: Record<string, unknown>): Request {
  const { chat, job_id: jobId, project_id: projectId, run_id: runId } = args
  const absent = (value: unknown) => value === undefined || value === null

  const usable =
    Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
    (absent(chat) || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    // Slice 29: no project is the overview, which names no job or run.
    (absent(projectId) ? absent(jobId) && absent(runId) : ID(projectId)) &&
    (absent(jobId) || ID(jobId)) &&
    (absent(runId) || (ID(runId) && !absent(jobId)))

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    jobId: absent(jobId) ? null : (jobId as string),
    projectId: absent(projectId) ? null : (projectId as string),
    runId: absent(runId) ? null : (runId as string)
  }
}

const text = (value: unknown): null | string => (typeof value === 'string' && value !== '' ? value : null)

/** The names of a job's environment variables, from the workbench's JSON text; never a value. */
export function expeditionEnvironmentNames(environment: unknown): string[] {
  let parsed: unknown = environment

  if (typeof environment === 'string') {
    try {
      parsed = JSON.parse(environment)
    } catch {
      return []
    }
  }

  if (!isRecord(parsed)) {
    return []
  }

  return Object.keys(parsed)
    .filter(name => /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(name))
    .sort()
    .slice(0, MAX_ENV_NAMES)
}

/** Run `work` over `items`, `AT_ONCE` at a time, in their order. */
export async function inBatches<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []

  for (let at = 0; at < items.length; at += AT_ONCE) {
    results.push(...(await Promise.all(items.slice(at, at + AT_ONCE).map(work))))
  }

  return results
}

export type JobsExpedition = Pick<Expedition, 'call' | 'scrubber'>

/** What reads jobs and runs for an answer: shared by `jobs` and the overview (slice 29, expedition-overview.ts). */
export interface ExpeditionJobReader {
  /** Give each failed or timed-out run its reason (the executions, at most two pages). */
  explain: (runs: readonly ExpeditionWireRun[]) => Promise<void>
  /** The runs of a job, newest first, at most `size`; or why not. */
  runsOf: (
    projectId: string,
    jobId: string,
    size: number
  ) => Promise<{ failure: ExpeditionCallFailure } | { more: boolean; runs: ExpeditionWireRun[] }>
  /** A job as the agent is told it; null when the workbench's is not one. */
  wireJob: (
    body: Record<string, unknown>,
    projectId: string,
    kept: readonly ExpeditionKeptJob[]
  ) => ExpeditionWireJob | null
  /** A run as the agent is told it; null when the workbench's is not one. */
  wireRun: (body: unknown) => ExpeditionWireRun | null
}

/** The reader of jobs and runs over `expedition`: only the fields named, every text scrubbed. */
export function expeditionJobReader(expedition: JobsExpedition): ExpeditionJobReader {
  const scrub = (value: string): string => expedition.scrubber().text(value)

  const wireJob = (body: Record<string, unknown>, projectId: string, kept: readonly ExpeditionKeptJob[]) => {
    const id = text(body.id)

    if (id === null || !ID(id)) {
      return null
    }

    const cron = text(body.schedule)
    const parent = text(body.parent_id)

    const job: ExpeditionWireJob = {
      athena: expeditionJobIsAthenas(kept, projectId, id),
      environment: expeditionEnvironmentNames(body.environment).map(scrub),
      id,
      // F39 slice 18: without the token of the run it was created for.
      name: scrub(expeditionPlainName(text(body.name) ?? '')),
      runs_after: parent && ID(parent) ? parent : null,
      schedule: cron ? { cron: scrub(cron), timezone: text(body.timezone) } : null,
      script: scrub(text(body.script) ?? '')
    }

    return job
  }

  const wireRun = (body: unknown): ExpeditionWireRun | null => {
    if (!isRecord(body)) {
      return null
    }

    const id = text(body.id)

    if (id === null || !ID(id)) {
      return null
    }

    return {
      ended_at: text(body.finished_at),
      id,
      started_at: text(body.running_at) ?? text(body.starting_at),
      state: expeditionRunState(body.status)
    }
  }

  /** The runs of a job, newest first, at most `size`; or why not. */
  const runsOf = async (
    projectId: string,
    jobId: string,
    size: number
  ): Promise<{ failure: ExpeditionCallFailure } | { more: boolean; runs: ExpeditionWireRun[] }> => {
    const answer = await expeditionOpCall(expedition, 'listJobRuns', {
      params: { job_id: jobId, project_id: projectId },
      query: { page_size: size, sort: '-created_at' }
    })

    if ('failure' in answer) {
      return answer
    }

    if (!isRecord(answer.body) || (answer.body.job_runs !== undefined && !Array.isArray(answer.body.job_runs))) {
      return { failure: 'workbench_error' }
    }

    const runs = ((answer.body.job_runs ?? []) as unknown[]).map(wireRun).filter(run => run !== null)

    return { more: Boolean(text(answer.body.next_page_token)), runs: runs.slice(0, size) }
  }

  /**
   * Give each failed or timed-out run its reason: a timeout says so; a failure is read from the executions, the newest
   * end first, at most `EXECUTION_PAGES` pages, the run found by its id in the execution's CRN.
   */
  const explain = async (runs: readonly ExpeditionWireRun[]): Promise<void> => {
    const failed = new Map<string, ExpeditionWireRun>()

    for (const run of runs) {
      if (run.state === 'timed_out') {
        run.failure = { kind: 'timed_out', sentence: EXPEDITION_FAILURE_SENTENCES.timed_out }
      } else if (run.state === 'failed') {
        run.failure = { kind: 'none' }
        failed.set(run.id, run)
      }
    }

    let token: null | string = null

    for (let page = 0; page < EXECUTION_PAGES && failed.size > 0; page += 1) {
      const answer = await expeditionOpCall(expedition, 'listWorkloadExecutions', {
        query: { page_size: EXECUTIONS_PER_PAGE, sort: '-end_time', ...(token ? { page_token: token } : {}) }
      })

      if ('failure' in answer || !isRecord(answer.body) || !Array.isArray(answer.body.executions)) {
        return
      }

      for (const execution of answer.body.executions as unknown[]) {
        const crn = isRecord(execution) ? text(execution.workload_execution_crn) : null
        const id = crn?.split(/[:/]/).find(part => failed.has(part))

        if (!id || !isRecord(execution)) {
          continue
        }

        const failure = expeditionFailureOf(execution.failure_reason)

        failed.get(id)!.failure = failure.kind === 'other' ? { kind: 'other', reason: scrub(failure.reason) } : failure
        failed.delete(id)
      }

      token = text(answer.body.next_page_token)

      if (!token) {
        return
      }
    }
  }

  return { explain, runsOf, wireJob, wireRun }
}

/** The `jobs` operation over `expedition`. */
export function expeditionJobsOp(
  expedition: JobsExpedition,
  options: ExpeditionJobsOptions
): HpcSocketOp & {
  run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
} {
  const { explain, runsOf, wireJob, wireRun } = expeditionJobReader(expedition)

  const list = async (projectId: string, kept: readonly ExpeditionKeptJob[]): Promise<ExpeditionJobsResult> => {
    const answer = await expeditionOpCall(expedition, 'listJobs', {
      params: { project_id: projectId },
      query: { page_size: EXPEDITION_JOBS_MAX_JOBS, sort: '-updated_at' }
    })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    if (!isRecord(answer.body) || (answer.body.jobs !== undefined && !Array.isArray(answer.body.jobs))) {
      return { status: 'workbench_error' }
    }

    const jobs = ((answer.body.jobs ?? []) as unknown[])
      .map(body => (isRecord(body) ? wireJob(body, projectId, kept) : null))
      .filter(job => job !== null)
      .slice(0, EXPEDITION_JOBS_MAX_JOBS)

    let truncated = Boolean(text(answer.body.next_page_token))

    // The latest runs of the first jobs; a job whose runs could not be read is listed without them.
    const read = await inBatches(jobs.slice(0, EXPEDITION_JOBS_WITH_RUNS), job =>
      runsOf(projectId, job.id, EXPEDITION_JOBS_LIST_RUNS)
    )

    read.forEach((runs, index) => {
      if (!('failure' in runs)) {
        jobs[index]!.runs = runs.runs
      }
    })

    truncated ||= jobs.length > EXPEDITION_JOBS_WITH_RUNS

    await explain(jobs.flatMap(job => job.runs ?? []))

    return { jobs, project_id: projectId, status: 'listed', truncated }
  }

  const getJob = async (
    projectId: string,
    jobId: string,
    kept: readonly ExpeditionKeptJob[]
  ): Promise<{ failure: ExpeditionCallFailure } | { job: ExpeditionWireJob }> => {
    const answer = await expeditionOpCall(expedition, 'getJob', { params: { job_id: jobId, project_id: projectId } })

    if ('failure' in answer) {
      return answer
    }

    const job = isRecord(answer.body) ? wireJob(answer.body, projectId, kept) : null

    return job ? { job } : { failure: 'workbench_error' }
  }

  const one = async (
    projectId: string,
    jobId: string,
    kept: readonly ExpeditionKeptJob[]
  ): Promise<ExpeditionJobsResult> => {
    const [found, runs] = await Promise.all([
      getJob(projectId, jobId, kept),
      runsOf(projectId, jobId, EXPEDITION_JOBS_JOB_RUNS)
    ])

    if ('failure' in found) {
      return { status: found.failure }
    }

    if ('failure' in runs) {
      return { status: runs.failure }
    }

    await explain(runs.runs)

    return { job: { ...found.job, runs: runs.runs }, project_id: projectId, status: 'job', truncated: runs.more }
  }

  const run = async (
    projectId: string,
    jobId: string,
    runId: string,
    kept: readonly ExpeditionKeptJob[]
  ): Promise<ExpeditionJobsResult> => {
    const [found, answer] = await Promise.all([
      getJob(projectId, jobId, kept),
      expeditionOpCall(expedition, 'getJobRun', { params: { job_id: jobId, project_id: projectId, run_id: runId } })
    ])

    if ('failure' in found) {
      return { status: found.failure }
    }

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const wire = wireRun(answer.body)

    if (!wire) {
      return { status: 'workbench_error' }
    }

    await explain([wire])

    const keptJob = kept.find(job => job.id === jobId && job.projectId === projectId)
    let output: ExpeditionRunOutput

    if (!keptJob) {
      output = { status: 'none', why: 'not_athena' }
    } else {
      // Slice 46's hook: the end of the output file of a run of Athena's job.
      const read = options.output
        ? await options.output({
            job: { id: jobId, script: found.job.script },
            kept: keptJob,
            projectId,
            run: { id: wire.id, state: wire.state }
          })
        : null

      output = read ?? { status: 'none', why: 'no_output' }
    }

    return { job: found.job, output, project_id: projectId, run: wire, status: 'run' }
  }

  return {
    deadlineMs: DEADLINE_MS,
    run: async args => {
      const request = readArgs(args)

      // Slice 29: no project, the overview across the user's projects, which the window shares.
      if (request.projectId === null) {
        if (!options.overview) {
          throw new HpcSocketError('bad_request')
        }

        return (await options.overview.read()) as Record<string, unknown>
      }

      const kept = readExpeditionKeptJobs(options.athenaDir)

      const result =
        request.runId !== null && request.jobId !== null
          ? await run(request.projectId, request.jobId, request.runId, kept)
          : request.jobId !== null
            ? await one(request.projectId, request.jobId, kept)
            : await list(request.projectId, kept)

      return result as Record<string, unknown>
    }
  }
}
