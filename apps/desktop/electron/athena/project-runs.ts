// Athena's Project section (F39 slices 01 and 02): the runs of the projects' work. Main keeps the record of every job Athena
// submitted and submits, cancels and reads the log of a job for a ticket of a project.
//
// - **The record** is `$HERMES_HOME/athena/project-runs.json`, `{ "v": 1, "runs": [ProjectRun, …] }`, the newest first:
//   readable by the user only, written whole, flushed to disk and renamed into place. Only main writes it. The plugin
//   `athena_projects` reads it and makes the tickets; main makes none.
//   - Every job is in it, a chat's and a ticket's, and in `hpc-jobs.json`, whose format does not change. A job of that
//     file the record does not have (an older Athena submitted it, or the row was off) is taken over when the row is on
//     at the start, or goes on.
//   - An ended run is dropped after 90 days; one that is not over never is.
//   - **Written before it is sent** (slice 02). A run is `intended`, on disk, before anything of it reaches the cluster; a
//     run that cannot be written is not sent. One step checks that no run of the same work is not over and writes it
//     (`begin`): two windows, two chats, or a ticket and a chat at once get one job.
// - **After a crash, or an answer that never came** (slice 02), main asks the cluster (project-run-lost.ts, `look`): at
//   the start, each time the connection is up, and again some minutes later while a run is not settled. The answer is
//   the job, or that nothing was submitted, or that nobody can know: the run is `unknown`, and stays in its ticket's way
//   until the user says what became of it (`settle`). Main never decides that. While access is paused, or with no
//   connection, nothing is asked and the run stays as it is.
// - **The state** follows from what the watch of Athena's jobs reads anyway (hpc-job-watch.ts, `onRead`): no read of its
//   own. How long a job ran and the most memory it held are in the same lines of the accounting.
// - **Submit on a ticket.** The window names the ticket, the run to repeat and the values the user saw. The script and
//   the folder are that run's: a window cannot name a path. The user's press is the approval, so no dialog opens;
//   everything else is as for the agent's `hpc_submit` (hpc-jobs.ts `submitTicket`), and is refused as there: while
//   access is paused or the cluster is not connected, a script outside the session's folders or in a denied one, a
//   `#SBATCH` line the values do not cover, what `sbatch` refuses. No model is part of it, so F26 has nothing to check.
//   - A ticket has no chat, so its session is the one the user last accepted for the script's folder
//     (hpc-saved-sessions.ts). With none the answer is `no_folder`.
//   - A ticket has one run at a time: a second Submit, also of another window, is answered `already_running`, or
//     `checking` while it is not known whether the one before was submitted. A chat's job of the ticket's script counts
//     when it was submitted after the job that the ticket repeats had ended.
// - **A chat's `hpc_submit`** is refused `already_running` for a script that a ticket runs now. A job of the chat's own
//   whose answer was lost, and that was found later, is told the same way, once: the agent asks again because it never
//   heard of it.
// - **Cancel and log** are the HPC page's (hpc-view-job.ts), for the job of a run named by its token.
// - **The channels** (`athena:projects:*`) are row F39's: not registered while it is off, and each call asks the row
//   again and must come from the main frame of one of the app's own windows. What reaches the cluster needs row F19 too.
// - With the row off nothing is written. No path, value or title is logged: a job's id and the word of the answer only.

import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { type HpcAgentSessions, hpcWindowChannel } from './hpc-agent-session'
import { type HpcSessionValues, hpcWriteFolders } from './hpc-agent-session-types'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, HPC_CLUSTER_FEATURE, insideFolder } from './hpc-cluster-types'
import { hpcResolve } from './hpc-files'
import { hpcJobTime } from './hpc-job-types'
import {
  HPC_WIRE_JOB_FIELDS,
  type HpcJobs,
  type HpcKeptJob,
  type HpcRunRecord,
  type HpcRunStart,
  type HpcSubmitResult,
  type HpcSubmittedJob,
  type HpcTicketRun,
  keepHpcJob,
  readHpcKeptJobs,
  updateHpcKeptJobs
} from './hpc-jobs'
import {
  HPC_JOB_ID,
  type HpcAccountedJob,
  hpcJobOwner,
  hpcJobPlaces,
  type HpcJobsRead,
  hpcMemoryBytes
} from './hpc-queue'
import { hpcChatKey, hpcShellKey } from './hpc-run'
import { readHpcSavedSessions } from './hpc-saved-sessions'
import { statusOf } from './hpc-status'
import { hpcViewJobCancel, type HpcViewJobOptions, hpcViewJobOutput } from './hpc-view-job'
import { onMainPoliciesChanged } from './main-policy'
import { policyRefusalMessage } from './policy-seams'
import { findLostRuns, type LostRunsAsk, runCandidates, type RunFinding } from './project-run-lost'
import {
  PROJECT_RUN_CHANNELS,
  type ProjectRun,
  type ProjectRunCancelResult,
  type ProjectRunCandidatesResult,
  type ProjectRunLogResult,
  type ProjectRunNotConnected,
  type ProjectRunSettle,
  type ProjectRunSettleResult,
  type ProjectRunState,
  type ProjectRunSubmit,
  type ProjectRunSubmitResult,
  type ProjectRunUsage,
  type ProjectRunView,
  PROJECTS_FEATURE
} from './project-run-types'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_RUNS_FILE = 'project-runs.json'

/** An ended run is dropped after this many days. */
export const PROJECT_RUNS_DAYS = 90

export interface ProjectRunTimings {
  /** How long after a look the next one comes, while the user has to say what became of a run. */
  againMs: number
  /** A receipt without an id that is newer than this may still get one. */
  freshMs: number
  /** The same while the cluster may still say it: twice as long after each look that did not, up to `againMs`. */
  soonMs: number
  /** How long each step on the login node may take. */
  stepMs: number
}

export const PROJECT_RUN_TIMINGS: ProjectRunTimings = Object.freeze({
  againMs: 10 * 60_000,
  freshMs: 2 * 60_000,
  soonMs: 15_000,
  stepMs: 30_000
})

const VERSION = 1

/** How long the step that looks for the script's folder may take. */
const RESOLVE_MS = 20_000

/** How long a chat's new job waits for the word on an earlier one whose answer was lost. */
const REPEATED_MS = 10_000

/** The most folders of saved sessions that are resolved to find a script's: they share one command line. */
const MAX_RESOLVED_FOLDERS = 64

/** The longest id of a project or a ticket taken from a window. */
const MAX_ID_LENGTH = 128

const TOKEN = /^[0-9a-f]{16}$/

const STATES: ReadonlySet<string> = new Set<ProjectRunState>([
  'ended',
  'intended',
  'not_submitted',
  'running',
  'submitted',
  'unknown'
])

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

/** Resolves when `work` is done, or after `ms`: the work goes on. */
async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined

  await Promise.race([
    work,
    new Promise(resolve => {
      timer = setTimeout(resolve, ms)
    })
  ])
  clearTimeout(timer)
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const newToken = (): string => randomBytes(8).toString('hex')

/** Whether a run is not over: its ticket has no other meanwhile, and it is never dropped. */
export const projectRunActive = (run: Pick<ProjectRun, 'state'>): boolean =>
  run.state !== 'ended' && run.state !== 'not_submitted'

/** Whether main does not know what became of a run. */
const unsettled = (run: Pick<ProjectRun, 'state'>): boolean => run.state === 'intended' || run.state === 'unknown'

// ── The record ──────────────────────────────────────────────────────────────

/** The runs, the newest first. Empty when there is no file, or none this build can read. */
export function readProjectRuns(athenaDir: string): ProjectRun[] {
  try {
    const data = JSON.parse(readFileSync(path.join(athenaDir, PROJECT_RUNS_FILE), 'utf8')) as {
      runs?: unknown
      v?: unknown
    }

    if (data.v !== VERSION || !Array.isArray(data.runs)) {
      return []
    }

    return data.runs.filter((run): run is ProjectRun => {
      const given = (run ?? {}) as Partial<ProjectRun>

      return (
        typeof given.token === 'string' &&
        TOKEN.test(given.token) &&
        typeof given.script === 'string' &&
        STATES.has(String(given.state)) &&
        Boolean(given.values) &&
        typeof given.values === 'object'
      )
    })
  } catch {
    return []
  }
}

function writeProjectRuns(athenaDir: string, runs: readonly ProjectRun[]): void {
  const file = path.join(athenaDir, PROJECT_RUNS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })

  const handle = openSync(tmp, 'w', 0o600)

  try {
    writeFileSync(handle, `${JSON.stringify({ v: VERSION, runs }, null, 2)}\n`)
    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)
  syncFolder(athenaDir)
}

/** The rename too is on disk before a run is sent. */
function syncFolder(folder: string): void {
  try {
    const handle = openSync(folder, 'r')

    try {
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
  } catch {
    // Windows opens no folder; there the rename is the file system's to keep.
  }
}

// ── What Slurm's lines say of a run ─────────────────────────────────────────

/** How long a job ran, in seconds; null when the text is no time. */
const seconds = (text: string): null | number => {
  if (/^[0:-]+$/.test(text)) {
    return 0
  }

  const time = hpcJobTime(text)

  return typeof time === 'number' ? time : null
}

const largest = (values: readonly (null | number)[]): null | number => {
  const known = values.filter(value => value !== null)

  return known.length > 0 ? Math.max(...known) : null
}

/** What a job used, from its lines of the accounting: its longest task, and the most memory one task held. */
export function projectRunUsage(lines: readonly HpcAccountedJob[]): null | ProjectRunUsage {
  const memory = largest(lines.map(line => hpcMemoryBytes(line.maxMemory) || null))

  const usage = {
    elapsedSeconds: largest(lines.map(line => seconds(line.elapsed))),
    maxRssMb: memory === null ? null : Math.max(1, Math.round(memory / 1024 ** 2))
  }

  return usage.elapsedSeconds === null && usage.maxRssMb === null ? null : usage
}

/** A run as its kept job says it ended. */
const endedRun = (run: ProjectRun, job: HpcKeptJob, lines: readonly HpcAccountedJob[]): ProjectRun => ({
  ...run,
  end: { at: job.ended!.at, exitCode: job.ended!.exitCode, state: job.ended!.state },
  state: 'ended',
  usage: projectRunUsage(lines)
})

/** The run of a job, a chat's unless a ticket is named. */
function runOf(job: HpcKeptJob, more: Partial<ProjectRun> = {}): ProjectRun {
  return {
    asked: job.asked,
    end: null,
    folder: null,
    intendedAt: job.submittedAt,
    item: null,
    jobId: job.id,
    origin: 'chat',
    output: job.output ?? null,
    place: 'hpc',
    previous: null,
    project: null,
    script: job.script,
    scriptSha256: null,
    session: job.session ?? null,
    slice: null,
    state: 'submitted',
    submittedAt: job.submittedAt,
    token: newToken(),
    usage: null,
    values: job.values,
    ...more
  }
}

// ── What a window asks ──────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]+$/.test(value) && value.length <= MAX_ID_LENGTH

/** A window's Submit, or null for anything else: another field (a script, a folder) is no request. */
function submitOf(input: unknown): null | ProjectRunSubmit {
  if (!isRecord(input) || Object.keys(input).some(name => !['item', 'previous', 'project', 'values'].includes(name))) {
    return null
  }

  const { item, previous, project, values } = input

  return isId(item) &&
    isId(project) &&
    typeof previous === 'string' &&
    TOKEN.test(previous) &&
    isRecord(values) &&
    Object.keys(values).every(name => HPC_WIRE_JOB_FIELDS.includes(name))
    ? { item, previous, project, values: values as ProjectRunSubmit['values'] }
    : null
}

/** The token of a request that is `{ token }` and nothing else. */
const tokenOf = (input: unknown): null | string =>
  isRecord(input) && Object.keys(input).length === 1 && typeof input.token === 'string' && TOKEN.test(input.token)
    ? input.token
    : null

/** The user's word on a run that is `unknown`: one of the two answers and nothing else. */
function settleOf(input: unknown): null | ProjectRunSettle {
  if (!isRecord(input) || Object.keys(input).length !== 2 || typeof input.token !== 'string' || !TOKEN.test(input.token)) {
    return null
  }

  if (input.notSubmitted === true) {
    return { notSubmitted: true, token: input.token }
  }

  return typeof input.jobId === 'string' && HPC_JOB_ID.test(input.jobId)
    ? { jobId: input.jobId.split('_')[0]!, token: input.token }
    : null
}

const notConnected = (reason: ProjectRunNotConnected['reason']): ProjectRunNotConnected => ({
  reason,
  status: 'not_connected'
})

/** The answer of a ticket's submission, as the window is told it. */
function submitAnswer(result: HpcSubmitResult, token: string): ProjectRunSubmitResult {
  switch (result.status) {
    case 'submitted':
      return { jobId: result.job_id, status: 'submitted', token }

    case 'already_running':
      return { jobId: result.job_id, since: result.since, status: 'already_running' }

    case 'checking':
      return { since: result.since, status: 'checking' }

    case 'connection_lost':

    case 'host_key_mismatch':

    case 'host_key_unknown':

    case 'not_configured':

    case 'not_signed_in':

    case 'unreachable':
      return notConnected(result.status)

    case 'invalid':

    case 'not_recorded':

    case 'refused_by_cluster':

    case 'script_refused':

    case 'session_setup_failed':

    case 'start_folder_missing':

    case 'submit_failed':
      return result

    case 'busy':

    case 'scratch_unavailable':

    case 'submit_unknown':

    case 'too_many':
      return { status: result.status }

    case 'session_required':
      // The HPC settings were deleted, or the user name changed, while it was submitted.
      return { status: 'no_folder' }

    default:
      // `failed_to_start`, and the answers of a dialog and of a workflow run, which a ticket never gets.
      return { status: 'failed_to_start' }
  }
}

// ── The runs ────────────────────────────────────────────────────────────────

export interface ProjectRunsOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cluster: Pick<HpcCluster, 'client' | 'paused' | 'scrubber' | 'signInQuietly'>
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths: () => readonly string[]
  jobs: Pick<HpcJobs, 'submitTicket' | 'ticketValues'>
  log: (line: string) => void
  now?: () => number
  /** Whether row F39 is on. */
  on: () => boolean
  /** Told after each change of the record. */
  onChange?: () => void
  /** Told when the user's act changed the queue: what main keeps of it is out of date. */
  onQueueChanged?: (how: 'cancelled' | 'submitted') => void
  sessions: Pick<HpcAgentSessions, 'closeForTicket' | 'openForTicket'>
  timings?: Partial<ProjectRunTimings>
}

export class ProjectRuns implements HpcRunRecord {
  private readonly now: () => number
  private readonly timings: ProjectRunTimings
  /** The Submits on a ticket that are being checked: their run is in the record once they are sent. */
  private readonly sending = new Set<HpcTicketRun>()
  /** The runs whose submission is not answered yet: nobody looks for them. */
  private readonly underWay = new Set<string>()
  /** The runs of chats that were found after the chat was told that they may be lost. */
  private readonly foundLater = new Set<string>()
  /** The look that is under way; the next one starts after it. */
  private looking: Promise<unknown> = Promise.resolve()
  /** The next look by the clock. */
  private lookAgain: { at: number; timer: ReturnType<typeof setTimeout> } | null = null
  /** How many looks by the clock there were since the cluster last said what became of every run. */
  private notSaid = 0

  constructor(private readonly options: ProjectRunsOptions) {
    this.now = options.now ?? Date.now
    this.timings = { ...PROJECT_RUN_TIMINGS, ...options.timings }
  }

  /** Whether row F39 is on. */
  on(): boolean {
    return this.options.on()
  }

  /** Nothing is looked for any more: the app quits. */
  stop(): void {
    clearTimeout(this.lookAgain?.timer)
  }

  /** Every run, as the windows are told them: without the chat's id. */
  list(): ProjectRunView[] {
    return readProjectRuns(this.options.athenaDir).map(({ notify: _notify, session: _session, ...run }) => run)
  }

  /**
   * Take over the kept jobs the record does not have, and the ends it missed while the row was off. Only jobs the
   * record would keep: one that ended, or was submitted and never heard of again, more than 90 days ago is left out.
   * A job of a run that is not over and that `hpc-jobs.json` has dropped is kept there again: the watch reads that file.
   */
  takeOver(): void {
    if (!this.options.on()) {
      return
    }

    const jobs = readHpcKeptJobs(this.options.athenaDir)
    const since = this.now() - PROJECT_RUNS_DAYS * 86_400_000

    this.update(runs => {
      const kept = new Map(jobs.map(job => [job.id, job]))
      const known = new Set(runs.map(run => run.jobId))

      const missing = jobs
        .filter(job => !known.has(job.id) && Date.parse(job.ended?.at ?? job.submittedAt) >= since)
        .map(job => (job.ended ? endedRun(runOf(job), job, []) : runOf(job)))

      return [
        ...missing,
        ...runs.map(run => {
          const job = run.jobId === null ? undefined : kept.get(run.jobId)

          return projectRunActive(run) && job?.ended ? endedRun(run, job, []) : run
        })
      ].sort((a, b) => b.intendedAt.localeCompare(a.intendedAt))
    })

    const kept = new Set(jobs.map(job => job.id))

    for (const run of readProjectRuns(this.options.athenaDir)) {
      if (projectRunActive(run) && run.jobId !== null && !kept.has(run.jobId)) {
        this.keep(run, run.jobId)
      }
    }
  }

  // ── A submission, as hpc-jobs.ts makes it (`HpcRunRecord`) ───────────────

  /** A ticket's Submit began with the row on: its job is recorded also when the row went off meanwhile. */
  keeps(ticket: HpcTicketRun | null): boolean {
    return ticket !== null || this.options.on()
  }

  begin(start: HpcRunStart): HpcSubmitResult | { token: string } {
    const { script, session, ticket } = start
    const token = ticket?.token ?? newToken()
    let refused: HpcSubmitResult | null = null

    try {
      // The check and the write are one step: nothing is awaited between them, and only main writes the file.
      this.change(runs => {
        const active = ticket ? this.ofTicket(runs, ticket) : this.ofScript(runs, script)

        if (active) {
          refused = this.busyWith(active)

          return runs
        }

        const run: ProjectRun = {
          asked: start.asked,
          end: null,
          folder: start.folder,
          intendedAt: ticket?.intendedAt ?? new Date(this.now()).toISOString(),
          item: ticket?.item ?? null,
          jobId: null,
          notify: start.notify,
          origin: ticket ? 'ticket' : 'chat',
          output: null,
          place: 'hpc',
          previous: ticket?.previous ?? null,
          project: ticket?.project ?? null,
          script,
          scriptSha256: start.scriptSha256,
          session,
          slice: null,
          state: 'intended',
          submittedAt: null,
          token,
          usage: null,
          values: start.values
        }

        this.underWay.add(token)

        return [run, ...runs]
      })
    } catch (error) {
      this.underWay.delete(token)
      this.options.log(`[athena] project runs: a run could not be written down: ${messageOf(error)}`)

      return { message: messageOf(error), status: 'not_recorded', where: 'computer' }
    }

    return refused ?? { token }
  }

  over(token: string): void {
    if (this.underWay.delete(token) && readProjectRuns(this.options.athenaDir).some(run => run.token === token && unsettled(run))) {
      this.lookSoon(this.timings.soonMs)
    }
  }

  notSubmitted(token: string): boolean {
    return this.update(runs => runs.map(run => (run.token === token ? { ...run, state: 'not_submitted' } : run)))
  }

  /** A job was submitted, from a chat or for a ticket. */
  submitted({ folder, job, scriptSha256, token }: HpcSubmittedJob): void {
    if (token !== null) {
      this.accept(token, job, folder)
    } else if (this.options.on()) {
      // The row went on while the job was on its way.
      this.update(runs => [
        runOf(job, { folder, scriptSha256 }),
        ...runs
      ])
    }
  }

  async lost(token: string, ms: number): Promise<'not_submitted' | 'unknown' | { jobId: string }> {
    this.underWay.delete(token)

    // The connection may have gone with the answer: signed in again with what main holds, as for a tool of the agent's.
    await within(
      this.options.cluster.signInQuietly().then(failure => (failure ? undefined : this.look())),
      ms
    )

    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (run?.jobId) {
      // Told now, so not once more.
      this.foundLater.delete(token)

      return { jobId: run.jobId }
    }

    return run?.state === 'not_submitted' ? 'not_submitted' : 'unknown'
  }

  async repeated({ script, session }: { script: string; session: null | string }): Promise<HpcSubmitResult | null> {
    if (!this.options.on()) {
      return null
    }

    const own = (run: ProjectRun) => run.origin === 'chat' && run.session === session && run.script === script

    // The chat's last answer for this script was "not known": the cluster may say by now.
    if (readProjectRuns(this.options.athenaDir).some(run => own(run) && unsettled(run) && !this.underWay.has(run.token))) {
      await within(this.look(), REPEATED_MS)
    }

    const runs = readProjectRuns(this.options.athenaDir)
    const active = this.ofScript(runs, script) ?? runs.find(run => own(run) && projectRunActive(run) && this.foundLater.has(run.token))

    if (!active) {
      return null
    }

    this.foundLater.delete(active.token)

    return this.busyWith(active)
  }

  unsettled(): string[] {
    return readProjectRuns(this.options.athenaDir).filter(unsettled).map(run => run.token)
  }

  /** The jobs of the runs that are not over. */
  activeJobs(): ReadonlySet<string> {
    const active = this.options.on() ? readProjectRuns(this.options.athenaDir).filter(projectRunActive) : []

    return new Set(active.map(run => run.jobId).filter(id => id !== null))
  }

  /** The run that is in the way of a ticket's: the ticket's own, or one of the job it would repeat. */
  private ofTicket(
    runs: readonly ProjectRun[],
    { item, previous: token }: Pick<HpcTicketRun, 'item' | 'previous'>
  ): ProjectRun | undefined {
    const previous = runs.find(run => run.token === token)

    return runs.find(
      run =>
        projectRunActive(run) &&
        (run.item === item ||
          run.token === token ||
          run.previous === token ||
          // A chat submitted the same script again since the job stopped.
          (run.item === null &&
            run.script === previous?.script &&
            previous.end !== null &&
            Date.parse(run.intendedAt) > Date.parse(previous.end.at)))
    )
  }

  /** The run that is in the way of a chat's job: a ticket's, of the same script. */
  private ofScript(runs: readonly ProjectRun[], script: string): ProjectRun | undefined {
    return runs.find(run => projectRunActive(run) && run.item !== null && run.script === script)
  }

  private busyWith(run: ProjectRun): Extract<HpcSubmitResult, { status: 'already_running' | 'checking' }> {
    return {
      job_id: run.jobId,
      since: run.submittedAt ?? run.intendedAt,
      status: unsettled(run) && !this.underWay.has(run.token) ? 'checking' : 'already_running'
    }
  }

  // ── What became of a run ──────────────────────────────────────────────────

  /**
   * Ask the cluster about the runs main does not know the outcome of, except those whose submission is under way. Does
   * nothing with no connection, or while access is paused. Never rejects.
   */
  async look(): Promise<void> {
    const { client, paused } = this.options.cluster

    if (client && !paused && this.options.on()) {
      await this.lookFor(client, run => !this.underWay.has(run.token))
    }
  }

  /**
   * Ask the cluster about these runs, and keep what it says. One look at a time; answers what was found, by the runs'
   * tokens. Never rejects.
   */
  private lookFor(client: Client, which: (run: ProjectRun) => boolean): Promise<ReadonlyMap<string, RunFinding>> {
    const mine = this.looking.then(async () => {
      const runs = readProjectRuns(this.options.athenaDir).filter(run => unsettled(run) && which(run))

      if (runs.length === 0) {
        return new Map<string, RunFinding>()
      }

      const found = await findLostRuns(client, runs, this.ask())

      for (const [token, finding] of found) {
        await this.settled(client, token, finding)
      }

      const left = [...found.values()]

      if (left.includes('unsure')) {
        this.lookSoon(Math.min(this.timings.againMs, this.timings.soonMs * 2 ** this.notSaid))
      } else {
        this.notSaid = 0

        if (left.includes('unknown')) {
          this.lookSoon(this.timings.againMs)
        }
      }

      return found
    })

    const safe = mine.catch(error => {
      this.options.log(`[athena] project runs: look failed: ${messageOf(error)}`)

      return new Map<string, RunFinding>()
    })

    this.looking = safe

    return safe
  }

  private ask(): LostRunsAsk {
    return { freshMs: this.timings.freshMs, now: this.now(), timeoutMs: this.timings.stepMs }
  }

  /** The next look comes `ms` from now, or before that when one was to come sooner: it is for every run. */
  private lookSoon(ms: number): void {
    // Not the time of day, which a clock that is set right changes.
    const at = performance.now() + ms

    if (this.lookAgain && this.lookAgain.at <= at) {
      return
    }

    clearTimeout(this.lookAgain?.timer)

    const timer = setTimeout(() => {
      this.lookAgain = null
      this.notSaid += 1
      void this.look()
    }, ms)

    timer.unref?.()
    this.lookAgain = { at, timer }
  }

  /** What a look found of one run. */
  private async settled(client: Client, token: string, finding: RunFinding): Promise<void> {
    if (finding === 'unsure') {
      return
    }

    if (typeof finding === 'string') {
      this.options.log(`[athena] project runs: a run was looked for: ${finding}`)
      this.update(runs =>
        runs.map(run => (run.token === token && unsettled(run) && run.state !== finding ? { ...run, state: finding } : run))
      )

      return
    }

    await this.found(client, token, finding.jobId)
  }

  /** The job of a run whose answer was lost: it is kept as if the answer had come. Whether it is in the record. */
  private async found(client: Client, token: string, jobId: string): Promise<boolean> {
    const { cluster } = this.options
    const { folder, output } = await hpcJobPlaces(client, jobId, this.timings.stepMs)
    const clean = (place: null | string) => (place === null ? null : cluster.scrubber().text(place))
    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (!run || !unsettled(run)) {
      return run?.jobId === jobId
    }

    this.options.log(`[athena] project runs: a run whose answer was lost is job ${jobId}`)

    const job = this.keep({ ...run, output: clean(output) }, jobId)

    if (!this.accept(token, job, clean(folder) ?? run.folder)) {
      return false
    }

    if (run.origin === 'chat') {
      this.foundLater.add(token)
    }

    this.options.onQueueChanged?.('submitted')

    return true
  }

  /** Keep the job of a run in `hpc-jobs.json`, unless it is there. */
  private keep(run: ProjectRun, id: string): HpcKeptJob {
    const { athenaDir, log } = this.options
    const known = readHpcKeptJobs(athenaDir).find(job => job.id === id)

    const job: HpcKeptJob = known ?? {
      asked: run.asked,
      chat: run.item === null ? hpcChatKey(athenaDir, run.session) : hpcShellKey('ticket', run.item),
      id,
      notify: run.notify ?? false,
      output: run.output,
      script: run.script,
      session: run.session,
      submittedAt: run.submittedAt ?? run.intendedAt,
      values: run.values
    }

    if (!known) {
      try {
        keepHpcJob(athenaDir, job)
      } catch (error) {
        log(`[athena] project runs: job ${id} not kept: ${messageOf(error)}`)
      }
    }

    return job
  }

  /** The run has its job. One main took over for the same job (`takeOver`) goes: this one says more. */
  private accept(token: string, job: HpcKeptJob, folder: null | string): boolean {
    return this.update(runs =>
      runs
        .filter(run => run.token === token || run.jobId !== job.id)
        .map(run =>
          run.token === token
            ? { ...run, folder, jobId: job.id, output: job.output ?? null, state: 'submitted', submittedAt: job.submittedAt }
            : run
        )
    )
  }

  /** The jobs one of which may be a run that nobody can settle but the user. */
  async candidates(input: unknown): Promise<ProjectRunCandidatesResult> {
    const token = tokenOf(input)

    if (token === null) {
      return { status: 'bad_request' }
    }

    const run = this.unknownRun(token)

    if ('status' in run) {
      return run
    }

    const client = await this.connection()

    if ('status' in client) {
      return client
    }

    const jobs = await runCandidates(client.client, run, this.knownJobs(), this.options.cluster.scrubber(), this.ask())

    return jobs === null ? { status: 'slurm_unavailable' } : { jobs, status: 'ok' }
  }

  /** The user says what became of a run that is `unknown`. Main looks once more first: the job may be there by now. */
  async settle(input: unknown): Promise<ProjectRunSettleResult> {
    const answer = settleOf(input)

    if (!answer) {
      return { status: 'bad_request' }
    }

    const { token } = answer
    const run = this.unknownRun(token)

    if ('status' in run) {
      return run
    }

    const connection = await this.connection()

    if ('status' in connection) {
      return connection
    }

    const { client } = connection
    const finding = (await this.lookFor(client, known => known.token === token)).get(token)
    const now = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    if (now?.jobId) {
      return { jobId: now.jobId, status: 'submitted' }
    }

    if (now?.state !== 'unknown') {
      return { status: now?.state === 'not_submitted' ? 'not_submitted' : 'not_unknown' }
    }

    if ('jobId' in answer) {
      return this.isJob(client, token, answer.jobId)
    }

    // The user's word counts once the queue has been read and does not have the job.
    if (finding !== 'unknown') {
      return { status: 'slurm_unavailable' }
    }

    return { status: this.notSubmitted(token) ? 'not_submitted' : 'failed' }
  }

  /** The user says that a run is this job: one of theirs, and no other run's. */
  private async isJob(client: Client, token: string, jobId: string): Promise<ProjectRunSettleResult> {
    if (this.knownJobs().has(jobId)) {
      return { status: 'known_job' }
    }

    const owner = await hpcJobOwner(client, jobId, this.timings.stepMs)

    if (typeof owner === 'string') {
      return notConnected('connection_lost')
    }

    if (owner.owner !== 'user') {
      return { status: owner.owner }
    }

    return (await this.found(client, token, jobId)) ? { jobId, status: 'submitted' } : { status: 'failed' }
  }

  /** The jobs that have a run, or that Athena submitted. */
  private knownJobs(): ReadonlySet<string> {
    const { athenaDir } = this.options

    return new Set([
      ...readHpcKeptJobs(athenaDir).map(job => job.id),
      ...readProjectRuns(athenaDir).flatMap(run => run.jobId ?? [])
    ])
  }

  private unknownRun(token: string): ProjectRun | { status: 'not_unknown' | 'unknown_run' } {
    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    return !run ? { status: 'unknown_run' } : run.state === 'unknown' ? run : { status: 'not_unknown' }
  }

  /** The connection, signed in with what main holds; or why there is none. */
  private async connection(): Promise<ProjectRunNotConnected | { client: Client }> {
    const failure = await this.options.cluster.signInQuietly()
    const { client } = this.options.cluster

    return failure || !client
      ? notConnected(failure === 'not_configured' ? failure : statusOf(failure ?? 'unreachable'))
      : { client }
  }

  /** What a read of the queue and the accounting says of the runs (hpc-job-watch.ts): the kept jobs have their ends. */
  seen(read: HpcJobsRead): void {
    if (!this.options.on()) {
      return
    }

    const jobs = new Map(readHpcKeptJobs(this.options.athenaDir).map(job => [job.id, job]))
    const told = new Set<string>()

    this.update(runs =>
      runs.map(run => {
        if (run.jobId === null || !projectRunActive(run)) {
          return run
        }

        const job = jobs.get(run.jobId)

        if (job?.ended) {
          if (run.origin === 'ticket') {
            told.add(run.jobId)
          }

          return endedRun(run, job, read.accounting?.filter(line => line.jobId === run.jobId) ?? [])
        }

        const queued = read.queue?.filter(line => line.jobId === run.jobId) ?? []
        const state = queued.some(line => line.state !== 'PENDING') ? 'running' : 'submitted'

        return queued.length === 0 || run.state === state ? run : { ...run, state }
      })
    )

    if (told.size > 0) {
      // The ticket tells how its job ended: no chat's agent is told of a job that is not its own.
      updateHpcKeptJobs(this.options.athenaDir, kept => kept.map(job => (told.has(job.id) ? { ...job, told: true } : job)))
    }
  }

  /** The user pressed Submit on a ticket: repeat a run of it with the values they saw. */
  async submit(input: unknown): Promise<ProjectRunSubmitResult> {
    const request = submitOf(input)

    if (!request) {
      return { status: 'bad_request' }
    }

    const { item, project } = request
    const runs = readProjectRuns(this.options.athenaDir)
    const previous = runs.find(run => run.token === request.previous)

    // A chat's job names no ticket yet; another ticket's run is not this one's to repeat.
    if (!previous || (previous.item ?? item) !== item || (previous.project ?? project) !== project) {
      return { status: 'unknown_run' }
    }

    // One run at a time: asked here, so that nothing is checked on the cluster for a second one, and again as the run is
    // written down (`begin`).
    const active = this.ofTicket(runs, { item, previous: previous.token })

    if (active) {
      return submitAnswer(this.busyWith(active), active.token)
    }

    const sending = [...this.sending].find(run => run.item === item || run.previous === previous.token)

    if (sending) {
      return { jobId: null, since: sending.intendedAt, status: 'already_running' }
    }

    const run: HpcTicketRun = {
      intendedAt: new Date(this.now()).toISOString(),
      item,
      previous: previous.token,
      project,
      token: newToken()
    }

    this.sending.add(run)

    try {
      const answer = await this.send(run, previous, request.values)

      this.options.log(`[athena] project runs: a ticket's Submit: ${answer.status}`)

      if (answer.status === 'submitted') {
        this.options.onQueueChanged?.('submitted')
      }

      return answer
    } finally {
      this.sending.delete(run)
    }
  }

  /** Cancel the job of a run. The run stays active until Slurm says how it ended. */
  async cancel(input: unknown): Promise<ProjectRunCancelResult> {
    const run = this.runNamed(input)

    if ('status' in run) {
      return run
    }

    if (run.end) {
      return { state: run.end.state, status: 'already_ended' }
    }

    const answer = await hpcViewJobCancel(this.options.cluster, { id: run.jobId }, {
      ...this.jobOptions(),
      after: () => this.options.onQueueChanged?.('cancelled'),
      from: 'a ticket'
    })

    if (!('failure' in answer)) {
      return { status: 'cancelled' }
    }

    if (answer.failure === 'already_ended') {
      return { state: answer.state, status: 'already_ended' }
    }

    switch (answer.failure) {
      case 'not_configured':

      case 'not_signed_in':
        return notConnected(answer.failure)

      case 'failed':
        return { ...(answer.message === undefined ? {} : { message: answer.message }), status: 'failed' }

      default:
        return { status: answer.failure }
    }
  }

  /** The end of the output file of a run's job. */
  async logOf(input: unknown): Promise<ProjectRunLogResult> {
    const run = this.runNamed(input)

    if ('status' in run) {
      return run
    }

    const answer = await hpcViewJobOutput(this.options.cluster, { id: run.jobId }, {
      ...this.jobOptions(),
      output: run.output
    })

    if (!('failure' in answer)) {
      return { status: 'ok', text: answer.text, truncated: answer.truncated }
    }

    return answer.failure === 'not_configured' || answer.failure === 'not_signed_in'
      ? notConnected(answer.failure)
      : { status: answer.failure }
  }

  private jobOptions(): HpcViewJobOptions {
    const { athenaDir, deniedPaths, log } = this.options

    return { athenaDir, deniedPaths, log, now: this.now }
  }

  /** The run a request names, when it has a job. */
  private runNamed(
    input: unknown
  ): { jobId: string } & Pick<ProjectRun, 'end' | 'output'> | { status: 'bad_request' | 'unknown_run' } {
    const token = tokenOf(input)

    if (token === null) {
      return { status: 'bad_request' }
    }

    const run = readProjectRuns(this.options.athenaDir).find(known => known.token === token)

    return run?.jobId ? { end: run.end, jobId: run.jobId, output: run.output } : { status: 'unknown_run' }
  }

  /** Submit a run that passed the checks of the record. */
  private async send(
    run: HpcTicketRun,
    previous: ProjectRun,
    given: ProjectRunSubmit['values']
  ): Promise<ProjectRunSubmitResult> {
    const { cluster, jobs, sessions } = this.options
    const { script } = previous
    const values = jobs.ticketValues({ ...previous.values, ...given })

    if (!values) {
      return { status: 'bad_request' }
    }

    if ('refused' in values) {
      return submitAnswer(values.refused, run.token)
    }

    if (deniedFolderOf(script, this.options.deniedPaths())) {
      return { problem: 'denied_path', script, status: 'script_refused' }
    }

    if (cluster.paused) {
      return { status: 'paused' }
    }

    const connection = await this.connection()

    if ('status' in connection) {
      return connection
    }

    // Asked again after the sign-in: the switch may have been turned meanwhile.
    if (cluster.paused) {
      return { status: 'paused' }
    }

    const session = await this.sessionFor(connection.client, previous)

    if (session === 'connection_lost') {
      return notConnected(session)
    }

    if (!session) {
      return { status: 'no_folder' }
    }

    // The ticket's own shell on the cluster, started afresh for each Submit.
    const key = hpcShellKey('ticket', run.item)
    const problems = sessions.openForTicket(key, session, previous.folder ?? session.workingDirectory)

    if (problems) {
      return { problems, status: 'session_refused' }
    }

    try {
      return submitAnswer(await jobs.submitTicket({ key, run, script, values: values.values }), run.token)
    } finally {
      sessions.closeForTicket(key)
    }
  }

  /**
   * The session the user last accepted whose folders hold the run's script: the one of the folder the run was in, else
   * the one whose working directory is the closest above the script. Null when there is none.
   */
  private async sessionFor(
    client: Client,
    { folder, script }: Pick<ProjectRun, 'folder' | 'script'>
  ): Promise<'connection_lost' | HpcSessionValues | null> {
    // A session saved before sessions had folders names none the user accepted.
    const saved = readHpcSavedSessions(this.options.athenaDir)
      .filter(session => session.foldersAccepted)
      .map(session => session.values)

    const closeness = (values: HpcSessionValues): number =>
      values.workingDirectory === folder
        ? Infinity
        : insideFolder(script, values.workingDirectory)
          ? values.workingDirectory.length
          : 0

    // The newest first, as they are saved, where they are as close.
    const ranked = [...saved].sort((a, b) => (closeness(b) > closeness(a) ? 1 : closeness(b) < closeness(a) ? -1 : 0))
    const holding = ranked.find(values => hpcWriteFolders(values).some(entry => insideFolder(script, entry)))

    if (holding || saved.length === 0) {
      return holding ?? null
    }

    // The script is kept by the path the cluster resolved; a session's folder may be a link to where it is.
    const folders = ranked
      .flatMap(values => hpcWriteFolders(values).map(entry => ({ entry, values })))
      .slice(0, MAX_RESOLVED_FOLDERS)

    const where = { workingDirectory: '/', write: folders.map(({ entry }) => entry) }
    const resolved = await hpcResolve(client, 'follow', script, where, RESOLVE_MS)

    if ('failure' in resolved) {
      return 'connection_lost'
    }

    return folders.find((_, at) => resolved.placed[at] && insideFolder(script, resolved.placed[at]))?.values ?? null
  }

  /**
   * Change the record: `next` answers the runs to keep. It is written, and the windows are told, only when that changed
   * something. Throws when it cannot be read or written: then it is as it was.
   */
  private change(next: (runs: ProjectRun[]) => ProjectRun[]): void {
    const { athenaDir } = this.options
    const since = this.now() - PROJECT_RUNS_DAYS * 86_400_000

    try {
      // A file that is there and cannot be read is not written over: it may hold runs that are not over.
      closeSync(openSync(path.join(athenaDir, PROJECT_RUNS_FILE), 'r'))
    } catch (error) {
      if (!isMissing(error)) {
        throw error
      }
    }

    const runs = readProjectRuns(athenaDir)

    const kept = next(runs).filter(
      run => projectRunActive(run) || Date.parse(run.end?.at ?? run.intendedAt) >= since
    )

    if (kept.length === runs.length && kept.every((run, at) => run === runs[at])) {
      return
    }

    writeProjectRuns(athenaDir, kept)
    this.options.onChange?.()
  }

  /**
   * As `change`, for what is known of a job already. Never throws: that is in `hpc-jobs.json` too, or the cluster says it
   * again. Answers whether the record has it.
   */
  private update(next: (runs: ProjectRun[]) => ProjectRun[]): boolean {
    try {
      this.change(next)

      return true
    } catch (error) {
      this.options.log(`[athena] project runs: not kept: ${messageOf(error)}`)

      return false
    }
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallProjectRunsOptions extends Omit<ProjectRunsOptions, 'on' | 'onChange'> {
  allWindows: () => readonly Window[]
  /** The running client-config source: its snapshot says whether rows F39 and F19 are on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
}

/** Register the channels of the projects' runs, and take over the jobs of before. */
export function installAthenaProjectRuns(options: InstallProjectRunsOptions): ProjectRuns & { close: () => void } {
  const { allWindows, clientConfig, ipcMain, ...rest } = options
  const live = () => allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const row = (feature: string): boolean => {
    const current = clientConfig()?.snapshot() ?? null

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(feature))
  }

  const runs = new ProjectRuns({
    ...rest,
    on: () => row(PROJECTS_FEATURE),
    onChange: () => {
      for (const win of live()) {
        // No runs: the window asks again.
        win.webContents.send(PROJECT_RUN_CHANNELS.changed, null)
      }
    }
  })

  const guarded = hpcWindowChannel(clientConfig, live, PROJECTS_FEATURE)

  /** A channel that reaches the cluster: with row F19 on too. */
  const clustered = <T>(channel: string, run: (payload: unknown) => T) =>
    guarded(channel, payload => {
      if (!row(HPC_CLUSTER_FEATURE)) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    })

  ipcMain.handle(
    PROJECT_RUN_CHANNELS.runs,
    guarded(PROJECT_RUN_CHANNELS.runs, () => runs.list())
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.submit,
    clustered(PROJECT_RUN_CHANNELS.submit, payload => runs.submit(payload))
  )
  // The user's own acts, as on the HPC page: the pause of the agent's access does not stop them.
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.cancel,
    clustered(PROJECT_RUN_CHANNELS.cancel, payload => runs.cancel(payload))
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.log,
    clustered(PROJECT_RUN_CHANNELS.log, payload => runs.logOf(payload))
  )

  // A run nobody can settle but the user: their own act too.
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.candidates,
    clustered(PROJECT_RUN_CHANNELS.candidates, payload => runs.candidates(payload))
  )
  ipcMain.handle(
    PROJECT_RUN_CHANNELS.settle,
    clustered(PROJECT_RUN_CHANNELS.settle, payload => runs.settle(payload))
  )

  const start = () => {
    runs.takeOver()

    if (row(HPC_CLUSTER_FEATURE)) {
      void runs.look()
    }
  }

  // At the start, and when the row goes on.
  start()

  const unsubscribe = onMainPoliciesChanged(start)

  return Object.assign(runs, {
    close: () => {
      unsubscribe()
      runs.stop()
    }
  })
}
