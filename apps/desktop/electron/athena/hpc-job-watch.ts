// Athena HPC cluster (F19 slice 31, "a second look"): main notices when a job Athena submitted ends, and the chat
// that submitted it is told, so the agent need not poll.
//
// - **The pace.** While the app runs, at most once per `paceMs` (2 minutes), and only while row F19 is on, cluster
//   access is not paused, the connection is already up and a kept job has not ended: one step on main's own channel
//   reads the user's queue and the accounting of those jobs (hpc-queue.ts). However many chats there are, it is one
//   read. The watch never signs in by itself: with no connection it waits for the next tick.
// - **Ended.** A kept job whose id is no longer in the queue has ended. Its state is the accounting's: one word for
//   a job, the count of its tasks by state for an array. A job the accounting does not know after a second look is
//   kept as ended with no state, so it is not looked for again and again. Jobs older than `HPC_WATCH_DAYS` are not
//   looked for.
// - **Told.** The end is kept in `hpc-jobs.json` (hpc-jobs.ts), with whether it was told. It is offered to the
//   `athena_hpc` plugin over the socket (`job_events`, a request that waits for the next end): the plugin puts a
//   notice into the chat in hermes (`inject_message`), which starts a turn there, and says which notices it put.
//   **Only for a job whose session had "Let the agent go on when a job ends" ticked** (the session dialog; off by
//   default, kept with the job as `notify` when it was submitted): a turn nobody asked for costs tokens and is
//   captured. A chat hermes does not have loaded cannot take one; that notice is offered again at the pace, for a
//   day. An end that was never told (the app was closed, the chat was never opened) is in the next `hpc_jobs` answer, in any
//   chat (`takeUntold`), and then counts as told.
// - Each end also shows a notification of the system's, with the job's id and state: the user sees it in any app.
// - Nothing here cancels or changes a job. A job that ends while the app is closed is found at the first tick after
//   the next start (open question 6: no notice while the app is closed).

import type { Client } from 'ssh2'

import { type HpcJobEnd, type HpcKeptJob, readHpcKeptJobs, updateHpcKeptJobs } from './hpc-jobs'
import { type HpcAccountedJob, type HpcJobsRead, readHpcJobs } from './hpc-queue'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'

export const HPC_WATCH_PACE_MS = 120_000

/** Jobs submitted longer ago are not looked for. */
export const HPC_WATCH_DAYS = 14

/** How long an end not yet told is offered again to the chat. */
const OFFER_FOR_MS = 24 * 3600_000

/** How long a `job_events` request waits for an end before it answers with none. */
const EVENTS_WAIT_MS = 50_000

const READ_TIMEOUT_MS = 30_000

/** The most events one answer carries. */
const MAX_EVENTS = 20

/** An end, as the plugin is told it. */
export interface HpcJobEvent {
  /** Hermes's id of the chat that submitted the job. */
  chat: string
  exit_code: string
  job_id: string
  /** Where the job wrote its output, as Slurm said at submission; null when it did not. */
  output: null | string
  script: string
  state: string
}

export interface HpcJobWatchOptions {
  athenaDir: string
  cluster: { readonly client: Client | null; readonly paused: boolean }
  /** Whether row F19 is on. */
  enabled: () => boolean
  log?: (line: string) => void
  /** A notification of the system's, for each end. */
  notify?: (job: { jobId: string; state: string }) => void
  now?: () => number
  paceMs?: number
  readTimeoutMs?: number
  eventsWaitMs?: number
}

/** An array's tasks as one state: `COMPLETED`, or `3 COMPLETED, 1 FAILED`. */
export function hpcEndState(lines: readonly HpcAccountedJob[]): { exitCode: string; state: string } {
  if (lines.length === 1) {
    return { exitCode: lines[0]!.exitCode, state: lines[0]!.state }
  }

  const counts = new Map<string, number>()

  for (const line of lines) {
    counts.set(line.state, (counts.get(line.state) ?? 0) + 1)
  }

  const states = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const worst = lines.find(line => line.exitCode !== '0:0')?.exitCode ?? lines[0]?.exitCode ?? ''

  return {
    exitCode: worst,
    state: states.length === 1 ? states[0]![0] : states.map(([state, n]) => `${n} ${state}`).join(', ')
  }
}

/** States a job is still in, in the accounting: it has not ended, whatever the queue said. */
const NOT_ENDED = new Set(['PENDING', 'RUNNING', 'REQUEUED', 'RESIZING', 'SUSPENDED', 'COMPLETING'])

export class HpcJobWatch {
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking: Promise<void> | null = null
  /** Jobs not in the queue that the accounting did not know yet: seen once. */
  private readonly missed = new Set<string>()
  /** When each end was last offered to the plugin. */
  private readonly offered = new Map<string, number>()
  /** The `job_events` requests waiting for an end. */
  private readonly waiting = new Set<() => void>()

  constructor(private readonly options: HpcJobWatchOptions) {
    this.now = options.now ?? Date.now
  }

  start(): void {
    this.timer ??= setInterval(() => void this.tick(), this.options.paceMs ?? HPC_WATCH_PACE_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }

    this.wake()
  }

  /** One look, unless one is under way. Never rejects. */
  tick(): Promise<void> {
    this.ticking ??= this.look()
      .catch(error =>
        this.options.log?.(`[athena] hpc jobs: look failed: ${error instanceof Error ? error.message : String(error)}`)
      )
      .finally(() => {
        this.ticking = null
      })

    return this.ticking
  }

  /** The kept jobs not known to have ended, submitted in the last `HPC_WATCH_DAYS` days. */
  private running(): HpcKeptJob[] {
    const since = this.now() - HPC_WATCH_DAYS * 86_400_000

    return readHpcKeptJobs(this.options.athenaDir).filter(job => !job.ended && Date.parse(job.submittedAt) >= since)
  }

  private async look(): Promise<void> {
    const { client, paused } = this.options.cluster

    if (!this.options.enabled() || paused || !client) {
      return
    }

    const running = this.running()

    if (running.length === 0) {
      return
    }

    const read = await readHpcJobs(client, {
      accounting: { jobIds: running.map(job => job.id) },
      timeoutMs: this.options.readTimeoutMs ?? READ_TIMEOUT_MS
    })

    if (typeof read !== 'string') {
      this.settle(read, true)
    }
  }

  /**
   * What a read of the queue says of the kept jobs: those no longer in it have ended. `strict`: the accounting was
   * asked about every running kept job, so one it does not know is counted as a miss. Answers the jobs that ended.
   */
  settle(read: HpcJobsRead, strict: boolean): HpcKeptJob[] {
    if (read.queue === null || read.accounting === null) {
      return []
    }

    const queued = new Set(read.queue.map(job => job.jobId))
    const ended: HpcKeptJob[] = []
    const at = new Date(this.now()).toISOString()

    updateHpcKeptJobs(this.options.athenaDir, jobs => {
      const since = this.now() - HPC_WATCH_DAYS * 86_400_000

      const next = jobs.map(job => {
        if (job.ended || queued.has(job.id) || Date.parse(job.submittedAt) < since) {
          return job
        }

        const lines = read.accounting!.filter(line => line.jobId === job.id)

        if (lines.some(line => NOT_ENDED.has(line.state))) {
          return job
        }

        if (lines.length === 0) {
          if (!strict) {
            return job
          }

          // The accounting may lag the queue: a second look first.
          if (!this.missed.has(job.id)) {
            this.missed.add(job.id)

            return job
          }
        }

        this.missed.delete(job.id)
        const end: HpcJobEnd = { at, ...(lines.length > 0 ? hpcEndState(lines) : { exitCode: '', state: '' }) }
        const done = { ...job, ended: end, told: false }

        ended.push(done)

        return done
      })

      return ended.length > 0 ? next : null
    })

    for (const job of ended) {
      this.options.log?.(`[athena] hpc jobs: ${job.id} ended`)
      this.options.notify?.({ jobId: job.id, state: job.ended!.state })
    }

    if (ended.length > 0) {
      this.wake()
    }

    return ended
  }

  /** The ends never told, now counted as told: `hpc_jobs` reports them. */
  takeUntold(): HpcKeptJob[] {
    const untold: HpcKeptJob[] = []

    updateHpcKeptJobs(this.options.athenaDir, jobs => {
      const next = jobs.map(job => {
        if (!job.ended || job.told !== false) {
          return job
        }

        untold.push(job)

        return { ...job, told: true }
      })

      return untold.length > 0 ? next : null
    })

    return untold
  }

  /** Ends that are not told, of a known chat, recent, and not offered in the last pace. */
  private offers(): HpcJobEvent[] {
    const now = this.now()
    const pace = this.options.paceMs ?? HPC_WATCH_PACE_MS

    return readHpcKeptJobs(this.options.athenaDir)
      .filter(
        job =>
          job.ended &&
          job.told === false &&
          // Only where the user ticked the session's box: a turn nobody asked for costs tokens and is captured.
          job.notify === true &&
          typeof job.session === 'string' &&
          job.session !== '' &&
          now - Date.parse(job.ended.at) < OFFER_FOR_MS &&
          now - (this.offered.get(job.id) ?? -Infinity) >= pace
      )
      .slice(0, MAX_EVENTS)
      .map(job => ({
        chat: job.session!,
        exit_code: job.ended!.exitCode,
        job_id: job.id,
        output: job.output ?? null,
        script: job.script,
        state: job.ended!.state
      }))
  }

  /** The plugin put these notices into their chats: they are told. */
  private delivered(ids: readonly string[]): void {
    if (ids.length === 0) {
      return
    }

    updateHpcKeptJobs(this.options.athenaDir, jobs => {
      let changed = false

      const next = jobs.map(job => {
        if (job.ended && job.told === false && ids.includes(job.id)) {
          changed = true

          return { ...job, told: true }
        }

        return job
      })

      return changed ? next : null
    })
  }

  private wake(): void {
    for (const resolve of [...this.waiting]) {
      resolve()
    }
  }

  /**
   * The `job_events` operation: `{ delivered?: [job ids] }` → `{ events: HpcJobEvent[] }`. It first counts the
   * notices the plugin put into their chats as told, then answers the ends to tell, waiting up to `eventsWaitMs`
   * for one when there is none. An end offered and not delivered is offered again a pace later.
   */
  eventsOp(): HpcSocketOp {
    const waitMs = this.options.eventsWaitMs ?? EVENTS_WAIT_MS

    return {
      deadlineMs: waitMs + 10_000,
      run: async (args, { signal }) => {
        const { delivered = [] } = args

        if (
          Object.keys(args).some(name => name !== 'delivered') ||
          !Array.isArray(delivered) ||
          delivered.length > 100 ||
          !delivered.every(id => typeof id === 'string' && id.length <= 32)
        ) {
          throw new HpcSocketError('bad_request')
        }

        this.delivered(delivered as string[])

        let events = this.offers()

        if (events.length === 0) {
          await new Promise<void>(resolve => {
            const done = () => {
              clearTimeout(timer)
              this.waiting.delete(done)
              signal.removeEventListener('abort', done)
              resolve()
            }

            const timer = setTimeout(done, Math.min(waitMs, this.options.paceMs ?? HPC_WATCH_PACE_MS))

            this.waiting.add(done)
            signal.addEventListener('abort', done, { once: true })
          })

          events = signal.aborted ? [] : this.offers()
        }

        const now = this.now()

        for (const event of events) {
          this.offered.set(event.job_id, now)
        }

        return { events }
      }
    }
  }
}
