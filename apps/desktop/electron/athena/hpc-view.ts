// Athena HPC see and steer (F20): what the windows are shown of the cluster, and the channels they ask it on
// (`athena:hpc:view:*`). It reads from the pieces that exist and owns no connection.
//
// - **The channels.** Row F19's wildcard registers them (policy-seams.ts). Each call must come from the main frame
//   of one of the app's own windows, in the Athena build, with rows F19 and F20 on (`hpcViewChannel`).
// - **The user's jobs (slice 06, `athena:hpc:view:jobs`).** The signed-in user's queue and the jobs that ended in
//   the last 7 days, read on main's own channel as `hpc_jobs` reads them (hpc-queue.ts, hpc-job-list.ts): never the
//   agent's shell, and never another user's jobs. The request names no user and no path. One row per job or array.
//   A job Athena submitted is marked (an id in `hpc-jobs.json`, or the Athena tag while it is queued) and carries
//   the id of the chat that submitted it, when this computer knows it.
//   - It is the user's own act in the window: it works while the agent's cluster access is paused. Main signs in
//     with what it holds and never asks from here; not signed in, the answer says so.
//   - What was read is kept for 30 s, so the page, the status item and the chip share one read; `refresh: true`
//     reads again. The kept read belongs to one connection: a new sign-in reads again. The marks are worked out for
//     each answer, so a job Athena just submitted is marked at once.
//   - Reading changes nothing: no job's end is marked as told to a chat (that is `hpc_jobs`'s, hpc-job-watch.ts).
//   - Text from the cluster passes the password scrubber. No job's name or path is logged.
// - **One job's output, and cancelling it (slice 07, hpc-view-job.ts).** `athena:hpc:view:job-output` and
//   `athena:hpc:view:job-cancel`, each for a job id and nothing else. After a cancel the kept read is dropped.
// - **The agent's sessions (slice 08, hpc-view-sessions.ts).** `athena:hpc:view:sessions` answers the chats that
//   hold a session and what each is running, and `athena:hpc:view:changed` sends the same list to every window after
//   each change, only while rows F19 and F20 are on. `athena:hpc:view:interrupt`, `:end` and `:edit` are the user's
//   acts on one chat's session, each for `{ chat }` and nothing else.

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { type HpcAgentSessions, hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { hpcDeniedPaths } from './hpc-cluster-config'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import { hpcFactsOn } from './hpc-facts'
import { athenaQueued } from './hpc-job-list'
import { hpcJobArray } from './hpc-job-types'
import { hpcEndState, NOT_ENDED } from './hpc-job-watch'
import { type HpcKeptJob, readHpcKeptJobs } from './hpc-jobs'
import { type HpcAccountedJob, type HpcJobsRead, type HpcQueuedJob, readHpcJobs } from './hpc-queue'
import type { HpcShell } from './hpc-shell'
import { hpcViewJobCancel, hpcViewJobOutput } from './hpc-view-job'
import { HpcViewSessions } from './hpc-view-sessions'
import {
  HPC_VIEW_CHANNELS,
  HPC_VIEW_FEATURE,
  HPC_VIEW_JOBS_DAYS,
  HPC_VIEW_JOBS_KEPT_MS,
  type HpcViewJob,
  type HpcViewJobEnd,
  type HpcViewJobsResult,
  type HpcViewTask,
  sortHpcViewJobs
} from './hpc-view-types'
import { HPC_WAIT_SENTENCES, hpcWaitKind } from './hpc-wait-reasons'
import { policyRefusalMessage } from './policy-seams'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>
type Config = () => null | Pick<AthenaClientConfig, 'snapshot'>

const READ_TIMEOUT_MS = 30_000

/**
 * A handler for one of F20's channels: F19's checks (the Athena build, row F19 on, the main frame of one of the
 * app's own windows; `hpcWindowChannel`), and row F20 on.
 */
export function hpcViewChannel(
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>,
  live: () => readonly Window[]
) {
  const guarded = hpcWindowChannel(clientConfig, live)

  return <T>(channel: string, run: (payload: unknown) => T) =>
    guarded(channel, payload => {
      const current = clientConfig()?.snapshot() ?? null

      if (!current || !featureStates(current.config).flag(HPC_VIEW_FEATURE)) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    })
}

/** Whether F20's view is on: the Athena build with rows F19 and F20 on. What main sends unasked waits on it. */
export function hpcViewOn(clientConfig: Config): boolean {
  const current = clientConfig()?.snapshot() ?? null

  if (!current || current.variant === 'stock') {
    return false
  }

  const rows = featureStates(current.config)

  return rows.flag(HPC_CLUSTER_FEATURE) && rows.flag(HPC_VIEW_FEATURE)
}

// ── The user's jobs ─────────────────────────────────────────────────────────

/** `(Priority)` as `Priority`. */
const waitReason = (reason: string): string => reason.replace(/^\((.*)\)$/, '$1')

/** The tasks' states as one: the state they share, or their count by state. */
function sharedState(states: readonly string[]): string {
  const counts = new Map<string, number>()

  for (const state of states) {
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }

  return counts.size === 1
    ? states[0]!
    : [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([state, n]) => `${n} ${state}`)
        .join(', ')
}

function byJob<T extends { jobId: string }>(lines: readonly T[]): Map<string, T[]> {
  const jobs = new Map<string, T[]>()

  for (const line of lines) {
    jobs.set(line.jobId, [...(jobs.get(line.jobId) ?? []), line])
  }

  return jobs
}

/** An exit code worth telling: not success, and one Slurm wrote. */
const failedExit = (exitCode: string): { exitCode?: string } =>
  /^\d+:\d+$/.test(exitCode) && exitCode !== '0:0' ? { exitCode } : {}

/** How many tasks a line of the queue is: `1234_[6-9%2]` is four. Null: Slurm cut the list (`1234_[1,3,...]`). */
function queuedTasks(id: string): null | number {
  const list = /_\[([^\]]*)\]?$/.exec(id)?.[1]

  if (list === undefined) {
    return 1
  }

  const tasks = hpcJobArray(list.replace(/%\d+$/, ''))

  return tasks && typeof tasks === 'object' ? tasks.tasks : null
}

/**
 * An array's tasks for the job's card in its chat (F37 slice 20): the queue's lines, and the accounting's for the tasks
 * that ended. The accounting also lists the tasks that still run, which the queue's lines already are.
 */
function viewTasks(
  queued: readonly HpcQueuedJob[],
  accounted: readonly HpcAccountedJob[],
  clean: (text: string) => string
): HpcViewTask[] {
  const listed = new Set(queued.map(line => line.id))

  return [
    ...queued.map(line => ({
      count: queuedTasks(line.id),
      elapsed: clean(line.elapsed),
      id: line.id,
      state: clean(line.state)
    })),
    ...accounted
      .filter(line => !listed.has(line.id) && line.id !== line.jobId && !NOT_ENDED.has(line.state))
      .map(line => ({
        count: 1,
        elapsed: clean(line.elapsed),
        id: line.id,
        state: clean(line.state),
        ...failedExit(line.exitCode)
      }))
  ]
}

/** The ends main kept of the jobs Athena submitted that the list no longer has: older than its days. */
export function hpcViewJobEnds(kept: readonly HpcKeptJob[], listed: ReadonlySet<string>): HpcViewJobEnd[] {
  return kept.flatMap(job =>
    job.ended && !listed.has(job.id) && Number.isFinite(Date.parse(job.ended.at))
      ? [{ at: Date.parse(job.ended.at), id: job.id, state: job.ended.state, ...failedExit(job.ended.exitCode) }]
      : []
  )
}

/**
 * The rows of the list, from one read: one per job or array, the queue's first, then the accounting's jobs that
 * are no longer queued. `kept` is the jobs Athena submitted on this computer, each with its chat's id.
 */
export function hpcViewJobRows(
  read: Pick<HpcJobsRead, 'accounting' | 'queue'>,
  kept: ReadonlyMap<string, null | string>,
  clean: (text: string) => string = text => text,
  facts = false
): HpcViewJob[] {
  const ids = new Set(kept.keys())
  const queued = byJob<HpcQueuedJob>(read.queue ?? [])
  const ended = byJob<HpcAccountedJob>(read.accounting ?? [])
  const rows: HpcViewJob[] = []

  for (const [id, lines] of queued) {
    // What the row shows is a task that runs, when one does.
    const lead = lines.find(line => line.state !== 'PENDING') ?? lines[0]!
    const waiting = lines.every(line => line.state === 'PENDING')
    // F23 slice 08: a sentence beside Slurm's reason, with row F23 on and a reason on the list.
    const kind = facts && waiting ? hpcWaitKind(lead.reason) : null
    const array = lines.length > 1 || lines.some(line => line.id !== id)

    rows.push({
      account: clean(lead.account ?? ''),
      array,
      athena: lines.some(line => athenaQueued(line, ids)),
      chat: kept.get(id) ?? null,
      elapsed: clean(lead.elapsed),
      ended: '',
      id,
      name: clean(lead.name),
      nodes: clean(lead.nodes ?? ''),
      partition: clean(lead.partition),
      phase: waiting ? 'waiting' : 'running',
      reason: waiting ? clean(waitReason(lead.reason)) : '',
      ...(kind ? { reasonKind: kind, reasonSentence: HPC_WAIT_SENTENCES[kind] } : {}),
      state: clean(sharedState(lines.map(line => line.state))),
      ...(array ? { tasks: viewTasks(lines, ended.get(id) ?? [], clean) } : {}),
      timeLimit: clean(lead.timeLimit)
    })
  }

  for (const [id, lines] of ended) {
    // The accounting also lists what is still queued: those are in the queue's rows.
    if (queued.has(id)) {
      continue
    }

    const lead = lines[0]!
    const array = lines.length > 1 || lines.some(line => line.id !== id)
    const ends = lines.map(line => line.end).filter(end => /^\d{4}-\d\d-\d\d/.test(end))

    rows.push({
      account: clean(lead.account ?? ''),
      array,
      athena: ids.has(id),
      chat: kept.get(id) ?? null,
      elapsed: clean(lead.elapsed),
      ended: ends.sort().at(-1) ?? '',
      ...(array ? { tasks: viewTasks([], lines, clean) } : failedExit(lead.exitCode)),
      id,
      name: clean(lead.name),
      nodes: clean(lead.nodes ?? ''),
      partition: clean(lead.partition),
      phase: 'ended',
      reason: '',
      state: clean(hpcEndState(lines).state),
      timeLimit: clean(lead.timeLimit)
    })
  }

  return sortHpcViewJobs(rows)
}

export interface HpcViewJobsOptions {
  athenaDir: string
  /** Whether row F23 is on (hpc-facts.ts), asked for each answer: a waiting job's reason then gets its sentence. */
  facts?: () => boolean
  now?: () => number
  readTimeoutMs?: number
}

type ViewCluster = Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>

/** The user's jobs as the windows are shown them, with the read kept for 30 s. */
export class HpcViewJobs {
  private kept: { at: number; client: Client; read: HpcJobsRead } | null = null
  private reading: { client: Client; done: Promise<HpcJobsRead | HpcViewJobsResult> } | null = null

  constructor(
    private readonly cluster: ViewCluster,
    private readonly options: HpcViewJobsOptions
  ) {}

  /** Forget the kept read: the next list is read from the cluster (after a cancel, slice 07). */
  forget(): void {
    this.kept = null
  }

  /** The list, for `{ refresh? }` and nothing else: a request cannot name a user, a job or a path. */
  async list(input?: unknown): Promise<HpcViewJobsResult> {
    const request = input ?? {}

    if (
      typeof request !== 'object' ||
      Array.isArray(request) ||
      Object.keys(request).some(name => name !== 'refresh') ||
      !['boolean', 'undefined'].includes(typeof (request as { refresh?: unknown }).refresh)
    ) {
      return { failure: 'bad_request', ok: false }
    }

    const failure = await this.cluster.signInQuietly()
    const client = this.cluster.client

    if (failure === 'not_configured') {
      return { failure: 'not_configured', ok: false }
    }

    if (failure || !client) {
      this.kept = null

      return { failure: 'not_signed_in', ok: false }
    }

    const now = (this.options.now ?? Date.now)()
    const fresh = (request as { refresh?: boolean }).refresh === true
    const kept = this.kept

    if (!fresh && kept && kept.client === client && now - kept.at < HPC_VIEW_JOBS_KEPT_MS && now >= kept.at) {
      return this.answer(kept.read, kept.at)
    }

    // Requests that arrive together share one read.
    if (!this.reading || this.reading.client !== client) {
      const reading = { client, done: this.read(client) }

      this.reading = reading
      void reading.done.finally(() => {
        if (this.reading === reading) {
          this.reading = null
        }
      })
    }

    const read = await this.reading.done

    return 'ok' in read ? read : this.answer(read, this.kept?.read === read ? this.kept.at : now)
  }

  private async read(client: Client): Promise<HpcJobsRead | HpcViewJobsResult> {
    const read = await readHpcJobs(client, {
      accounting: { days: HPC_VIEW_JOBS_DAYS },
      detail: true,
      timeoutMs: this.options.readTimeoutMs ?? READ_TIMEOUT_MS
    })

    if (typeof read === 'string') {
      return { failure: 'failed', ok: false }
    }

    if (read.queue === null && read.accounting === null) {
      return { failure: 'slurm_unavailable', ok: false }
    }

    this.kept = { at: (this.options.now ?? Date.now)(), client, read }

    return read
  }

  private answer(read: HpcJobsRead, at: number): HpcViewJobsResult {
    const text = this.cluster.scrubber()
    // Read each time, so a job Athena submitted since the read is marked.
    const athenas = readHpcKeptJobs(this.options.athenaDir)
    const kept = new Map(athenas.map(job => [job.id, job.session || null]))
    const jobs = hpcViewJobRows(read, kept, value => text.text(value), this.options.facts?.() ?? false)
    const ended = hpcViewJobEnds(athenas, new Set(jobs.map(job => job.id)))

    return {
      accountingRead: read.accounting !== null,
      at,
      ...(ended.length > 0 ? { ended } : {}),
      jobs,
      ok: true,
      queueRead: read.queue !== null
    }
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallHpcViewOptions {
  /** The app's windows: a request is taken only from the main frame of one of them. */
  allWindows: () => readonly Window[]
  athenaDir: string
  /** The running client-config source: its snapshot says whether rows F19 and F20 are on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  cluster: ViewCluster
  ipcMain: Pick<IpcMain, 'handle'>
  log?: (line: string) => void
  now?: () => number
  readTimeoutMs?: number
  /**
   * The agent's sessions and its shell (slice 08): with both, the channels of the sessions' list and of the user's
   * acts on a session are registered too.
   */
  sessions?: HpcAgentSessions
  shell?: HpcShell
}

export interface HpcView {
  jobs: HpcViewJobs
  /** Null when the view was installed without the agent's sessions and shell. */
  sessions: HpcViewSessions | null
}

/** Register F20's channels. Answers what later pieces of the view build on. */
export function installAthenaHpcView(options: InstallHpcViewOptions): HpcView {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const guarded = hpcViewChannel(options.clientConfig, live)

  const jobs = new HpcViewJobs(options.cluster, {
    athenaDir: options.athenaDir,
    facts: () => hpcFactsOn(options.clientConfig()?.snapshot() ?? null),
    now: options.now,
    readTimeoutMs: options.readTimeoutMs
  })

  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.jobs,
    // The user's own act: it is not the agent's, so the pause switch does not stop it.
    guarded(HPC_VIEW_CHANNELS.jobs, payload => jobs.list(payload))
  )

  // One job's output and its cancel (slice 07). The user's own acts too: neither is stopped by the pause.
  const job = {
    athenaDir: options.athenaDir,
    // The folders the signed client config keeps Athena out of, read for every request.
    deniedPaths: () => hpcDeniedPaths(options.clientConfig()?.snapshot() ?? null),
    log: options.log,
    now: options.now,
    stepTimeoutMs: options.readTimeoutMs
  }

  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.jobOutput,
    guarded(HPC_VIEW_CHANNELS.jobOutput, payload => hpcViewJobOutput(options.cluster, payload, job))
  )
  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.jobCancel,
    guarded(HPC_VIEW_CHANNELS.jobCancel, payload =>
      // The list main keeps still has the job as queued: the next one is read from the cluster.
      hpcViewJobCancel(options.cluster, payload, { ...job, after: () => jobs.forget() })
    )
  )

  return { jobs, sessions: installSessions(options, live, guarded) }
}

/** The channels of the agent's sessions (slice 08), and the list sent to the windows after each change. */
function installSessions(
  options: InstallHpcViewOptions,
  live: () => readonly Window[],
  guarded: ReturnType<typeof hpcViewChannel>
): HpcViewSessions | null {
  if (!options.sessions || !options.shell) {
    return null
  }

  const sessions = new HpcViewSessions({
    athenaDir: options.athenaDir,
    cluster: options.cluster,
    nodeTimeoutMs: options.readTimeoutMs,
    sessions: options.sessions,
    shell: options.shell
  })

  // One list at a time, in the order of the changes: a later list never arrives before an earlier one.
  let sending: Promise<void> = Promise.resolve()

  sessions.onChange(() => {
    sending = sending
      .then(async () => {
        // Asked for each list: with a row off, or in a stock build, the windows are sent nothing.
        if (!hpcViewOn(options.clientConfig)) {
          return
        }

        const list = await sessions.list()

        for (const win of live()) {
          win.webContents.send(HPC_VIEW_CHANNELS.changed, list)
        }
      })
      .catch(() => {})
  })

  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.sessions,
    guarded(HPC_VIEW_CHANNELS.sessions, () => sessions.list())
  )
  // The user's own acts in the window: no card, and the pause of the agent's access does not stop them.
  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.interrupt,
    guarded(HPC_VIEW_CHANNELS.interrupt, payload => sessions.interrupt(payload))
  )
  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.end,
    guarded(HPC_VIEW_CHANNELS.end, payload => sessions.end(payload))
  )
  options.ipcMain.handle(
    HPC_VIEW_CHANNELS.edit,
    guarded(HPC_VIEW_CHANNELS.edit, payload => sessions.edit(payload))
  )

  return sessions
}
