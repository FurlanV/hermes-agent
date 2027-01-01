// Athena HPC cluster (F19 slice 31, "a second look"): main notices when a job Athena submitted ends, and the chat
// that submitted it is told, so the agent need not poll.
//
// - **The pace.** While the app runs, at most once per `paceMs` (2 minutes), and only while row F19 is on, cluster
//   access is not paused, the connection is already up and a kept job has not ended: one step on main's own channel
//   reads the user's queue and the accounting of those jobs (hpc-queue.ts). However many chats there are, it is one
//   read. The watch never signs in by itself: with no connection it waits for the next tick.
//   With a project's folder on the HPC (F39 slice 22) it is made also when no kept job runs, and says where each job is.
// - **Ended.** A kept job whose id is no longer in the queue has ended. Its state is the accounting's: one word for
//   a job, the count of its tasks by state for an array. A job the accounting does not know after a second look is
//   kept as ended with no state, so it is not looked for again and again. Jobs older than `HPC_WATCH_DAYS` are not
//   looked for, except those of a run that is not over (`active`, F39 slice 02): a ticket waits for how it ended.
// - **Told.** The end is kept in `hpc-jobs.json` (hpc-jobs.ts), with whether it was told. **Only for a job whose
//   session had "Let the agent go on when a job ends" ticked** (the session dialog; off by default, kept with the job
//   as `notify` when it was submitted; a turn nobody asked for costs tokens and is captured), main asks the primary
//   Athena window to put a notice into the chat that submitted it (`deliver`, hpc-job-notice.ts), which starts a turn
//   there. The window says whether the chat took it; one that did not is offered again at the pace, for a day. An
//   end that was never told (the app was closed, the box was not ticked, the chat could not take it) is in the next
//   `hpc_jobs` answer, in any chat (`takeUntold`), and then counts as told.
// - Each end also shows a notification of the system's, with the job's id and state: the user sees it in any app.
// - Nothing here cancels or changes a job. A job that ends while the app is closed is found at the first tick after
//   the next start (open question 6: no notice while the app is closed).

import type { Client } from 'ssh2'

import type { HpcJobNoticeDeliver } from './hpc-job-notice'
import { type HpcJobEnd, type HpcKeptJob, readHpcKeptJobs, updateHpcKeptJobs } from './hpc-jobs'
import { HPC_QUEUE_MAX_IDS, type HpcAccountedJob, type HpcJobsRead, hpcTaskCount, readHpcJobs } from './hpc-queue'

export const HPC_WATCH_PACE_MS = 120_000

/** Jobs submitted longer ago are not looked for. */
export const HPC_WATCH_DAYS = 14

/** How long an end not yet told is offered again to the chat. */
const OFFER_FOR_MS = 24 * 3600_000

const READ_TIMEOUT_MS = 30_000

/** The most notices sent in one round. */
const MAX_NOTICES = 20

/**
 * The notice put into the chat: a message of the user's turn, so it says it is not from the user. The job's id,
 * state, exit code and output file only: no command output.
 */
export function hpcJobNoticeText(job: Pick<HpcKeptJob, 'ended' | 'id' | 'output'>): string {
  const state = job.ended?.state || 'its state is not known'
  const exit = /^\d+:\d+$/.test(job.ended?.exitCode ?? '') ? `, exit code ${job.ended!.exitCode}` : ''
  const output = job.output?.startsWith('/') ? `Its output is in ${job.output}. ` : ''

  return (
    `[Athena notice, not from the user] Slurm job ${job.id} that you submitted from this chat with hpc_submit has ` +
    `ended: ${state}${exit}. ${output}Tell the user how it ended. If it did not complete, read the end of its ` +
    `output with hpc_files to say why. Compare what it used with what it asked for (hpc_jobs with job_id ${job.id}) ` +
    'before you size a job like it.'
  )
}

export interface HpcJobWatchOptions {
  /** The ids of the jobs of runs that are not over (project-runs.ts): looked for however old they are. */
  active?: () => ReadonlySet<string>
  /**
   * What the same read is asked for beside the kept jobs, and told (F39 slice 22, project-foreign-jobs.ts): where each
   * job runs, and how these jobs ended. It is told also when the accounting did not answer. Null: nothing, and the read
   * is made only for the kept jobs.
   */
  foreign?: { asks: () => null | { folders: string[]; jobIds: string[] }; seen: (read: HpcJobsRead) => void }
  athenaDir: string
  cluster: { readonly client: Client | null; readonly paused: boolean }
  /** Whether row F19 is on. */
  enabled: () => boolean
  log?: (line: string) => void
  /** Put a notice into a chat (hpc-job-notice.ts); without it no chat is told, only `hpc_jobs`. */
  deliver?: HpcJobNoticeDeliver
  /** A notification of the system's, for each end. */
  notify?: (job: { jobId: string; state: string }) => void
  now?: () => number
  /**
   * Told what each read of the queue and the accounting said, once the ends in it are kept: the record of the
   * projects' runs follows from it (F39, project-runs.ts), with no read of its own.
   */
  onRead?: (read: HpcJobsRead) => void
  paceMs?: number
  readTimeoutMs?: number
}

/** An array's tasks as one state: `COMPLETED`, or `3 COMPLETED, 1 FAILED`. */
export function hpcEndState(lines: readonly HpcAccountedJob[]): { exitCode: string; state: string } {
  if (lines.length === 1) {
    return { exitCode: lines[0]!.exitCode, state: lines[0]!.state }
  }

  const counts = new Map<string, number>()

  for (const line of lines) {
    // Of a list that Slurm cut, one task at least.
    counts.set(line.state, (counts.get(line.state) ?? 0) + (hpcTaskCount(line.id) ?? 1))
  }

  const states = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const worst = lines.find(line => line.exitCode !== '0:0')?.exitCode ?? lines[0]?.exitCode ?? ''

  return {
    exitCode: worst,
    state: states.length === 1 ? states[0]![0] : states.map(([state, n]) => `${n} ${state}`).join(', ')
  }
}

/** States a job is still in, in the accounting: it has not ended, whatever the queue said. */
export const NOT_ENDED = new Set(['PENDING', 'RUNNING', 'REQUEUED', 'RESIZING', 'SUSPENDED', 'COMPLETING'])

export class HpcJobWatch {
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking: Promise<void> | null = null
  /** Jobs not in the queue that the accounting did not know yet: seen once. */
  private readonly missed = new Set<string>()
  /** When each end was last offered to its chat. */
  private readonly offered = new Map<string, number>()
  private flushing: null | Promise<void> = null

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
  }

  /** One look, then the notices still owed; unless one is under way. Never rejects. */
  tick(): Promise<void> {
    this.ticking ??= this.look()
      .then(() => this.flush())
      .catch(error =>
        this.options.log?.(`[athena] hpc jobs: look failed: ${error instanceof Error ? error.message : String(error)}`)
      )
      .finally(() => {
        this.ticking = null
      })

    return this.ticking
  }

  /** Whether a job is looked for: one of the last `HPC_WATCH_DAYS` days, or of a run that is not over. */
  private watched(): (job: HpcKeptJob) => boolean {
    const since = this.now() - HPC_WATCH_DAYS * 86_400_000
    const active = this.options.active?.()

    return job => Date.parse(job.submittedAt) >= since || active?.has(job.id) === true
  }

  /** The kept jobs that are looked for and not known to have ended. */
  private running(): HpcKeptJob[] {
    const watched = this.watched()

    return readHpcKeptJobs(this.options.athenaDir).filter(job => !job.ended && watched(job))
  }

  private async look(): Promise<void> {
    const { client, paused } = this.options.cluster

    if (!this.options.enabled() || paused || !client) {
      return
    }

    const running = this.running()
    const foreign = this.options.foreign?.asks() ?? null

    if (running.length === 0 && !foreign) {
      return
    }

    const own = running.map(job => job.id)

    const read = await readHpcJobs(client, {
      accounting: { jobIds: [...own, ...(foreign?.jobIds ?? []).slice(0, Math.max(0, HPC_QUEUE_MAX_IDS - own.length))] },
      folders: foreign?.folders,
      timeoutMs: this.options.readTimeoutMs ?? READ_TIMEOUT_MS
    })

    if (typeof read !== 'string') {
      this.settle(read, true)

      if (foreign) {
        this.options.foreign!.seen(read)
      }
    }
  }

  /**
   * What a read of the queue says of the kept jobs: those no longer in it have ended. `strict`: the accounting was
   * asked about every running kept job, so one it does not know is counted as a miss. Otherwise it was asked about some
   * days, and may lack tasks of an array that ended before them: an array waits for the watch's own read. Answers the
   * jobs that ended.
   */
  settle(read: HpcJobsRead, strict: boolean): HpcKeptJob[] {
    if (read.queue === null || read.accounting === null) {
      return []
    }

    const queued = new Set(read.queue.map(job => job.jobId))
    const ended: HpcKeptJob[] = []
    const at = new Date(this.now()).toISOString()

    updateHpcKeptJobs(this.options.athenaDir, jobs => {
      const watched = this.watched()

      const next = jobs.map(job => {
        if (job.ended || queued.has(job.id) || !watched(job)) {
          return job
        }

        const lines = read.accounting!.filter(line => line.jobId === job.id)

        if (lines.some(line => NOT_ENDED.has(line.state)) || (!strict && lines.some(line => line.id !== line.jobId))) {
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

    this.options.onRead?.(read)

    for (const job of ended) {
      this.options.log?.(`[athena] hpc jobs: ${job.id} ended`)
      this.options.notify?.({ jobId: job.id, state: job.ended!.state })
    }

    if (ended.length > 0) {
      // At once, not a pace later.
      void this.flush()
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

  /** Ends that are not told, of a ticked session's chat, recent, and not offered in the last pace. */
  private owed(): HpcKeptJob[] {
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
      .slice(0, MAX_NOTICES)
  }

  /** A notice is told: its chat took it, or may have (the answer was lost: never sent twice). */
  private told(id: string): void {
    updateHpcKeptJobs(this.options.athenaDir, jobs => {
      let changed = false

      const next = jobs.map(job => {
        if (job.id === id && job.ended && job.told === false) {
          changed = true

          return { ...job, told: true }
        }

        return job
      })

      return changed ? next : null
    })
  }

  /** Send the notices owed, one at a time, unless a round is under way. Never rejects. */
  flush(): Promise<void> {
    const deliver = this.options.deliver

    if (!deliver || !this.options.enabled() || this.options.cluster.paused) {
      return Promise.resolve()
    }

    this.flushing ??= (async () => {
      for (const job of this.owed()) {
        this.offered.set(job.id, this.now())

        const outcome = await deliver({ chat: job.session!, text: hpcJobNoticeText(job) })

        if (outcome !== 'failed') {
          this.told(job.id)
        }

        this.options.log?.(`[athena] hpc jobs: notice for ${job.id}: ${outcome}`)
      }
    })()
      .catch(error =>
        this.options.log?.(
          `[athena] hpc jobs: notice failed: ${error instanceof Error ? error.message : String(error)}`
        )
      )
      .finally(() => {
        this.flushing = null
      })

    return this.flushing
  }
}
