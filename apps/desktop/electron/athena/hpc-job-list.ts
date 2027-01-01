// Athena HPC cluster (F19 slices 29 and 30): the user's jobs, listed and cancelled.
//
// For the agent, over the local socket:
// - `jobs` (`hpc_jobs`): the signed-in user's jobs in the queue and in the accounting of the last days (or one job
//   by its id), each marked when Athena submitted it, and the ends of Athena's jobs never told to a chat (slice 31,
//   hpc-job-watch.ts). It takes no user: it cannot list another user's jobs (hpc-queue.ts). With row F23 on, a waiting
//   job whose reason is on hpc-wait-reasons.ts's list carries a plain sentence too (`reason_sentence`, F23 slice 08).
// - `cancel` (`hpc_cancel`): one job by its id. Main checks on the cluster that the job is the user's, and refuses
//   another user's job (recorded as a policy decision, as the deny list's refusals are). Any job of the user's is
//   cancelled: whether the user was asked first is the plugin's hook's to decide, with `cancel_ask`.
// - `cancel_ask`: whether a job id is one Athena submitted, from the ids main keeps (hpc-jobs.ts), without the
//   cluster. The plugin's `pre_tool_call` hook asks it: a job Athena submitted is cancelled with no card, any other
//   job of the user's shows a hermes approval card first. As for the other cards (slice 24), main never learns
//   whether a card was shown; the card guards against a mistake, and main's own rule is the user's jobs only.
//
// For the user, in Settings › HPC cluster (slice 30): "Cancel all Athena jobs" (`athena:hpc:jobs`). It counts the
// jobs of the user's queue that Athena submitted (an id main kept, or the Athena tag as the job's comment, which a
// job submitted from Athena on another computer carries) and cancels those, and no other, in every chat. It works
// without the agent and while the agent's access is paused: it is the user's own act. Jobs a workflow run submitted
// itself carry no tag and are not covered.
//
// No job's name, path or output is logged.

import type { HpcCluster } from './hpc-cluster'
import { type HpcAthenaJobsResult } from './hpc-cluster-types'
import type { HpcJobWatch } from './hpc-job-watch'
import { type HpcKeptJob, readHpcKeptJobs } from './hpc-jobs'
import {
  cancelHpcJob,
  cancelHpcJobs,
  HPC_JOB_ID,
  HPC_QUEUE_MAX_JOBS,
  type HpcAccountedJob,
  type HpcQueuedJob,
  readHpcJobs
} from './hpc-queue'
import type { HpcRefusalRecorder } from './hpc-refusal-record'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'
import { hpcWaitSentence } from './hpc-wait-reasons'
import type { ProjectStops } from './project-stops'

/** The days of accounting `hpc_jobs` reads when not told. */
export const HPC_JOBS_DEFAULT_DAYS = 2
export const HPC_JOBS_MAX_DAYS = 30

const READ_TIMEOUT_MS = 30_000
const CANCEL_TIMEOUT_MS = 30_000
const MAX_CHAT_LENGTH = 256

/**
 * The Athena tag's start: a job's comment that begins so was submitted by Athena (hpc-jobs.ts `hpcJobTag`), with a run's
 * token or, before F39 slice 02 and with row F39 off, without. */
const TAG = 'athena:'

type Cluster = Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>

/** Whether the cluster is signed in, and its connection; or the word for why not. */
async function signedIn(
  cluster: Cluster
): Promise<{ client: NonNullable<HpcCluster['client']> } | { status: Exclude<HpcStatusWord, 'connected'> }> {
  const failure = await cluster.signInQuietly()

  if (failure === 'not_configured') {
    return { status: 'not_configured' }
  }

  const client = cluster.client

  return failure || !client ? { status: statusOf(failure ?? 'unreachable') } : { client }
}

/** The ids of the jobs Athena submitted on this computer. */
export const keptIds = (athenaDir: string): Set<string> => new Set(readHpcKeptJobs(athenaDir).map(job => job.id))

/** Whether a job in the queue is one Athena submitted: an id kept here, or the Athena tag. */
export const athenaQueued = (job: Pick<HpcQueuedJob, 'comment' | 'jobId'>, kept: ReadonlySet<string>): boolean =>
  kept.has(job.jobId) || job.comment.startsWith(TAG)

export interface HpcJobListOptions {
  athenaDir: string
  /** The ends not told yet (slice 31); none when there is no watch. */
  watch?: Pick<HpcJobWatch, 'settle' | 'takeUntold'>
  readTimeoutMs?: number
  /**
   * Whether row F23 is on (hpc-facts.ts), asked for each request. A waiting job whose reason is on the list then
   * carries `reason_sentence` (hpc-wait-reasons.ts) beside Slurm's `reason`. With it off the answer is as before.
   */
  facts?: () => boolean
}

/** The `jobs` operation: `{ chat?, days?, job_id? }`. */
export function hpcJobsOp(cluster: Cluster, options: HpcJobListOptions): HpcSocketOp {
  return {
    deadlineMs: (options.readTimeoutMs ?? READ_TIMEOUT_MS) + 30_000,
    run: async args => {
      const { chat = null, days = HPC_JOBS_DEFAULT_DAYS, job_id: jobId = null } = args

      if (
        Object.keys(args).some(name => !['chat', 'days', 'job_id'].includes(name)) ||
        !(chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) ||
        !(Number.isSafeInteger(days) && (days as number) >= 1 && (days as number) <= HPC_JOBS_MAX_DAYS) ||
        !(jobId === null || (typeof jobId === 'string' && HPC_JOB_ID.test(jobId)))
      ) {
        throw new HpcSocketError('bad_request')
      }

      const signed = await signedIn(cluster)

      if ('status' in signed) {
        return signed
      }

      const read = await readHpcJobs(signed.client, {
        accounting: jobId === null ? { days: days as number } : { jobIds: [(jobId as string).split('_')[0]!] },
        timeoutMs: options.readTimeoutMs ?? READ_TIMEOUT_MS
      })

      if (read === 'unreachable') {
        return { status: 'unreachable' }
      }

      if (read === 'failed' || (read.queue === null && read.accounting === null)) {
        return { status: 'slurm_unavailable' }
      }

      // What this read says of Athena's jobs that ended (slice 31). Not strict: the accounting was asked about
      // these days, not about every kept job.
      options.watch?.settle(read, false)

      const kept = keptIds(options.athenaDir)
      const text = cluster.scrubber()
      const clean = (value: string) => text.text(value)
      const only = (id: string) => jobId === null || id === jobId || id.split('_')[0] === jobId
      const facts = options.facts?.() ?? false
      const sentence = (job: HpcQueuedJob) => (facts && job.state === 'PENDING' ? hpcWaitSentence(job.reason) : null)

      const queue = (read.queue ?? [])
        .filter(job => only(job.id) || only(job.jobId))
        .slice(0, HPC_QUEUE_MAX_JOBS)
        .map(job => {
          const said = sentence(job)

          return {
            athena: athenaQueued(job, kept),
            cpus: job.cpus,
            elapsed: job.elapsed,
            id: job.id,
            job_id: job.jobId,
            memory: job.memory,
            name: clean(job.name),
            partition: job.partition,
            reason: clean(job.reason),
            ...(said ? { reason_sentence: said } : {}),
            state: job.state,
            time_limit: job.timeLimit
          }
        })

      // The accounting also lists what is still queued: those are in the queue's list.
      const queued = new Set((read.queue ?? []).map(job => job.jobId))

      const recent = (read.accounting ?? [])
        .filter((job: HpcAccountedJob) => only(job.id) && (jobId !== null || !queued.has(job.jobId)))
        .slice(0, HPC_QUEUE_MAX_JOBS)
        .map(job => ({
          athena: kept.has(job.jobId),
          cpu_time: job.cpuTime,
          cpus: job.cpus,
          elapsed: job.elapsed,
          end: job.end,
          exit_code: job.exitCode,
          id: job.id,
          job_id: job.jobId,
          max_memory: job.maxMemory,
          memory: job.memory,
          name: clean(job.name),
          partition: job.partition,
          start: job.start,
          state: job.state,
          time_limit: job.timeLimit
        }))

      const ended = (options.watch?.takeUntold() ?? []).map((job: HpcKeptJob) => ({
        exit_code: job.ended!.exitCode,
        job_id: job.id,
        output: job.output ?? null,
        script: job.script,
        state: job.ended!.state
      }))

      return {
        accounting_read: read.accounting !== null,
        ended,
        queue,
        queue_read: read.queue !== null,
        recent,
        status: 'listed'
      }
    }
  }
}

export interface HpcCancelOptions {
  athenaDir: string
  onRefused?: HpcRefusalRecorder
  log?: (line: string) => void
  /** Whether the user is asked in the Athena window first (F39 slice 05, project-stops.ts). */
  stops?: Pick<ProjectStops, 'deadlineMs' | 'hpcJob' | 'needed' | 'refused'>
  timeoutMs?: number
}

/** The `cancel` operation: `{ chat?, job_id }`. */
export function hpcCancelOp(cluster: Cluster, options: HpcCancelOptions): HpcSocketOp {
  const callMs = (options.timeoutMs ?? CANCEL_TIMEOUT_MS) + 30_000

  return {
    deadlineMs: () => options.stops?.deadlineMs(callMs) ?? callMs,
    run: async (args, { signal }) => {
      const { chat = null, job_id: jobId } = args

      if (
        Object.keys(args).some(name => name !== 'chat' && name !== 'job_id') ||
        !(chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) ||
        typeof jobId !== 'string' ||
        !HPC_JOB_ID.test(jobId)
      ) {
        throw new HpcSocketError('bad_request')
      }

      let signed = await signedIn(cluster)

      if ('status' in signed) {
        return signed
      }

      const asked = typeof chat === 'string' ? chat : null
      const from = options.stops?.hpcJob(jobId) ?? {}

      if (options.stops?.needed(asked, from)) {
        const refused = await options.stops.refused({ kind: 'cancel_job', subject: jobId }, from, asked, { callMs, signal })

        if (refused) {
          return { status: refused }
        }

        // The connection may be another one by now.
        signed = await signedIn(cluster)

        if ('status' in signed) {
          return signed
        }
      }

      const outcome = await cancelHpcJob(signed.client, jobId, options.timeoutMs ?? CANCEL_TIMEOUT_MS)

      if (outcome === 'unreachable') {
        return { status: 'unreachable' }
      }

      if (outcome === 'failed') {
        return { message: '', status: 'cancel_failed' }
      }

      const athena = keptIds(options.athenaDir).has(jobId.split('_')[0]!)

      switch (outcome.outcome) {
        case 'cancelled':
          options.log?.(`[athena] hpc jobs: cancelled ${jobId}${athena ? ' (Athena`s)' : ''}`)

          return { athena, job_id: jobId, status: 'cancelled' }

        case 'other_user':
          options.onRefused?.('hpc_cancel', { code: 'other_user', subject: 'job' })

          return { code: 'other_user', job_id: jobId, status: 'refused' }

        case 'ended':
          return { job_id: jobId, state: outcome.state, status: 'already_ended' }

        case 'not_found':
          return { job_id: jobId, status: 'not_found' }

        case 'slurm_unavailable':
          return { status: 'slurm_unavailable' }

        default:
          return { message: cluster.scrubber().text(outcome.message), status: 'cancel_failed' }
      }
    }
  }
}

/**
 * The `cancel_ask` operation: `{ job_id, chat? }` → `{ athena, desktop_asks? }`, from memory, at once. `desktop_asks`: main
 * asks the user itself, so the plugin's hook shows no card (F39 slice 05).
 */
export function hpcCancelAskOp(options: Pick<HpcCancelOptions, 'athenaDir' | 'stops'>): HpcSocketOp {
  return {
    deadlineMs: 5000,
    run: async args => {
      const { chat, job_id: jobId } = args

      if (
        Object.keys(args).some(name => name !== 'job_id' && name !== 'chat') ||
        typeof jobId !== 'string' ||
        !HPC_JOB_ID.test(jobId)
      ) {
        throw new HpcSocketError('bad_request')
      }

      const asks = options.stops?.needed(typeof chat === 'string' ? chat : null, options.stops.hpcJob(jobId))

      return { athena: keptIds(options.athenaDir).has(jobId.split('_')[0]!), ...(asks ? { desktop_asks: true } : {}) }
    }
  }
}

/**
 * "Cancel all Athena jobs" in the settings (slice 30): `{ action: 'count' }` answers how many of the user's queued
 * jobs Athena submitted; `{ action: 'cancel' }` cancels them, read again at that moment, and answers how many were
 * cancelled and how many are left.
 */
export async function hpcAthenaJobs(
  cluster: Cluster,
  input: unknown,
  options: { athenaDir: string; log?: (line: string) => void; timeoutMs?: number }
): Promise<HpcAthenaJobsResult> {
  const action = (input as { action?: unknown } | null | undefined)?.action

  if (action !== 'count' && action !== 'cancel') {
    return { failure: 'failed', ok: false }
  }

  const signed = await signedIn(cluster)

  if ('status' in signed) {
    return { failure: signed.status === 'not_configured' ? 'not_configured' : 'not_signed_in', ok: false }
  }

  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS

  const athenaIds = async (): Promise<null | string[]> => {
    const read = await readHpcJobs(signed.client, { timeoutMs })

    if (typeof read === 'string' || read.queue === null) {
      return null
    }

    const kept = keptIds(options.athenaDir)

    return [...new Set(read.queue.filter(job => athenaQueued(job, kept)).map(job => job.jobId))]
  }

  const ids = await athenaIds()

  if (ids === null) {
    return { failure: 'failed', ok: false }
  }

  if (action === 'count' || ids.length === 0) {
    return { cancelled: 0, count: ids.length, ok: true }
  }

  // What is left is counted in the answer.
  const done = await cancelHpcJobs(signed.client, ids.slice(0, HPC_QUEUE_MAX_JOBS), timeoutMs)

  if (typeof done === 'string') {
    return { failure: 'failed', ok: false }
  }

  options.log?.(`[athena] hpc jobs: cancelled ${done.cancelled.length} Athena jobs from the settings`)

  const left = await athenaIds()

  return { cancelled: done.cancelled.length, count: left?.length ?? done.failed.length, ok: true }
}
