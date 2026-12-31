// Athena's Project section (F39 slice 01): the runs of the projects' work. Main keeps the record of every job Athena
// submitted and submits, cancels and reads the log of a job for a ticket of a project.
//
// - **The record** is `$HERMES_HOME/athena/project-runs.json`, `{ "v": 1, "runs": [ProjectRun, …] }`, the newest first:
//   readable by the user only, written whole, flushed to disk and renamed into place. Only main writes it. The plugin
//   `athena_projects` reads it and makes the tickets; main makes none.
//   - Every job is in it, a chat's and a ticket's, and in `hpc-jobs.json`, whose format does not change. A job of that
//     file the record does not have (an older Athena submitted it, or the row was off) is taken over when the row is on
//     at the start, or goes on.
//   - An ended run is dropped after 90 days; one that is not over never is.
// - **The state** follows from what the watch of Athena's jobs reads anyway (hpc-job-watch.ts, `onRead`): no read of its
//   own. How long a job ran and the most memory it held are in the same lines of the accounting.
// - **Submit on a ticket.** The window names the ticket, the run to repeat and the values the user saw. The script and
//   the folder are that run's: a window cannot name a path. The user's press is the approval, so no dialog opens;
//   everything else is as for the agent's `hpc_submit` (hpc-jobs.ts `submitTicket`), and is refused as there: while
//   access is paused or the cluster is not connected, a script outside the session's folders or in a denied one, a
//   `#SBATCH` line the values do not cover, what `sbatch` refuses. No model is part of it, so F26 has nothing to check.
//   - A ticket has no chat, so its session is the one the user last accepted for the script's folder
//     (hpc-saved-sessions.ts). With none the answer is `no_folder`.
//   - A ticket has one run at a time: a second Submit, also of another window, is answered `already_running`.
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
  type HpcSubmitResult,
  type HpcSubmittedJob,
  type HpcTicketRun,
  readHpcKeptJobs,
  updateHpcKeptJobs
} from './hpc-jobs'
import { type HpcAccountedJob, type HpcJobsRead, hpcMemoryBytes } from './hpc-queue'
import { hpcShellKey } from './hpc-run'
import { readHpcSavedSessions } from './hpc-saved-sessions'
import { statusOf } from './hpc-status'
import { hpcViewJobCancel, type HpcViewJobOptions, hpcViewJobOutput } from './hpc-view-job'
import { onMainPoliciesChanged } from './main-policy'
import { policyRefusalMessage } from './policy-seams'
import {
  PROJECT_RUN_CHANNELS,
  type ProjectRun,
  type ProjectRunCancelResult,
  type ProjectRunLogResult,
  type ProjectRunNotConnected,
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

const VERSION = 1

/** How long the step that looks for the script's folder may take. */
const RESOLVE_MS = 20_000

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

const newToken = (): string => randomBytes(8).toString('hex')

/** Whether a run is not over: its ticket has no other meanwhile, and it is never dropped. */
export const projectRunActive = (run: Pick<ProjectRun, 'state'>): boolean =>
  run.state !== 'ended' && run.state !== 'not_submitted'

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

const notConnected = (reason: ProjectRunNotConnected['reason']): ProjectRunNotConnected => ({
  reason,
  status: 'not_connected'
})

/** The answer of a ticket's submission, as the window is told it. */
function submitAnswer(result: HpcSubmitResult, token: string): ProjectRunSubmitResult {
  switch (result.status) {
    case 'submitted':
      return { jobId: result.job_id, status: 'submitted', token }

    case 'connection_lost':

    case 'host_key_mismatch':

    case 'host_key_unknown':

    case 'not_configured':

    case 'not_signed_in':

    case 'unreachable':
      return notConnected(result.status)

    case 'invalid':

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
}

export class ProjectRuns {
  private readonly now: () => number
  /** The submissions under way: their run is in the record only once the job has an id. */
  private readonly sending = new Set<HpcTicketRun>()

  constructor(private readonly options: ProjectRunsOptions) {
    this.now = options.now ?? Date.now
  }

  /** Every run, as the windows are told them: without the chat's id. */
  list(): ProjectRunView[] {
    return readProjectRuns(this.options.athenaDir).map(({ session: _session, ...run }) => run)
  }

  /**
   * Take over the kept jobs the record does not have, and the ends it missed while the row was off. Only jobs the
   * record would keep: one that ended, or was submitted and never heard of again, more than 90 days ago is left out.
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
  }

  /** A job was submitted, from a chat or for a ticket: it is in the record from now on. */
  submitted({ folder, job, scriptSha256, ticket }: HpcSubmittedJob): void {
    // A ticket's Submit began with the row on: its job is recorded also when the row went off meanwhile.
    if (!ticket && !this.options.on()) {
      return
    }

    this.update(runs => [
      runOf(job, { folder, scriptSha256, ...(ticket ? { ...ticket, origin: 'ticket' as const } : {}) }),
      ...runs
    ])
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

    // One run at a time. The check and the note that one is under way are one step: nothing is awaited between them.
    const active = runs.find(
      run =>
        projectRunActive(run) &&
        (run.item === item || run.token === previous.token || run.previous === previous.token)
    )

    if (active) {
      return { jobId: active.jobId, since: active.submittedAt ?? active.intendedAt, status: 'already_running' }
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

    const failure = await cluster.signInQuietly()
    const client = cluster.client

    if (failure || !client) {
      return notConnected(failure === 'not_configured' ? failure : statusOf(failure ?? 'unreachable'))
    }

    // Asked again after the sign-in: the switch may have been turned meanwhile.
    if (cluster.paused) {
      return { status: 'paused' }
    }

    const session = await this.sessionFor(client, previous)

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
   * Change the record: `change` answers the runs to keep. It is written, and the windows are told, only when that
   * changed something. Never throws: what is known of a job is in `hpc-jobs.json` too.
   */
  private update(change: (runs: ProjectRun[]) => ProjectRun[]): void {
    const since = this.now() - PROJECT_RUNS_DAYS * 86_400_000

    try {
      const runs = readProjectRuns(this.options.athenaDir)

      const next = change(runs).filter(
        run => projectRunActive(run) || Date.parse(run.end?.at ?? run.intendedAt) >= since
      )

      if (next.length === runs.length && next.every((run, at) => run === runs[at])) {
        return
      }

      writeProjectRuns(this.options.athenaDir, next)
    } catch (error) {
      this.options.log(
        `[athena] project runs: not kept: ${error instanceof Error ? error.message : String(error)}`
      )

      return
    }

    this.options.onChange?.()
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

  // At the start, and when the row goes on.
  runs.takeOver()

  return Object.assign(runs, { close: onMainPoliciesChanged(() => runs.takeOver()) })
}
