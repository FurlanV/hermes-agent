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

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { hpcDeniedPaths } from './hpc-cluster-config'
import { athenaQueued } from './hpc-job-list'
import { hpcEndState } from './hpc-job-watch'
import { readHpcKeptJobs } from './hpc-jobs'
import { type HpcAccountedJob, type HpcJobsRead, type HpcQueuedJob, readHpcJobs } from './hpc-queue'
import { hpcViewJobCancel, hpcViewJobOutput } from './hpc-view-job'
import {
  HPC_VIEW_CHANNELS,
  HPC_VIEW_FEATURE,
  HPC_VIEW_JOBS_DAYS,
  HPC_VIEW_JOBS_KEPT_MS,
  type HpcViewJob,
  type HpcViewJobsResult,
  sortHpcViewJobs
} from './hpc-view-types'
import { policyRefusalMessage } from './policy-seams'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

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

/**
 * The rows of the list, from one read: one per job or array, the queue's first, then the accounting's jobs that
 * are no longer queued. `kept` is the jobs Athena submitted on this computer, each with its chat's id.
 */
export function hpcViewJobRows(
  read: Pick<HpcJobsRead, 'accounting' | 'queue'>,
  kept: ReadonlyMap<string, null | string>,
  clean: (text: string) => string = text => text
): HpcViewJob[] {
  const ids = new Set(kept.keys())
  const queued = byJob<HpcQueuedJob>(read.queue ?? [])
  const rows: HpcViewJob[] = []

  for (const [id, lines] of queued) {
    // What the row shows is a task that runs, when one does.
    const lead = lines.find(line => line.state !== 'PENDING') ?? lines[0]!
    const waiting = lines.every(line => line.state === 'PENDING')

    rows.push({
      account: clean(lead.account ?? ''),
      array: lines.length > 1 || lines.some(line => line.id !== id),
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
      state: clean(sharedState(lines.map(line => line.state))),
      timeLimit: clean(lead.timeLimit)
    })
  }

  // The accounting also lists what is still queued: those are in the queue's rows.
  const accounted = byJob<HpcAccountedJob>((read.accounting ?? []).filter(line => !queued.has(line.jobId)))

  for (const [id, lines] of accounted) {
    const lead = lines[0]!
    const ends = lines.map(line => line.end).filter(end => /^\d{4}-\d\d-\d\d/.test(end))

    rows.push({
      account: clean(lead.account ?? ''),
      array: lines.length > 1 || lines.some(line => line.id !== id),
      athena: ids.has(id),
      chat: kept.get(id) ?? null,
      elapsed: clean(lead.elapsed),
      ended: ends.sort().at(-1) ?? '',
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
    const kept = new Map(readHpcKeptJobs(this.options.athenaDir).map(job => [job.id, job.session || null]))

    return {
      accountingRead: read.accounting !== null,
      at,
      jobs: hpcViewJobRows(read, kept, value => text.text(value)),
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
}

export interface HpcView {
  jobs: HpcViewJobs
}

/** Register F20's channels. Answers what later pieces of the view build on. */
export function installAthenaHpcView(options: InstallHpcViewOptions): HpcView {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const guarded = hpcViewChannel(options.clientConfig, live)

  const jobs = new HpcViewJobs(options.cluster, {
    athenaDir: options.athenaDir,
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

  return { jobs }
}
