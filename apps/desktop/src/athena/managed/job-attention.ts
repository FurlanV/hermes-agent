/**
 * Which HPC and Expedition jobs the left panel speaks of, and what it says (F37 slice 22). Pure: the stores and what
 * reads them are in job-attention-store.ts, the rows in job-attention-rows.tsx.
 *
 * - The jobs are those of the page's own list: `HpcJobsView.jobs`, and the runs of Expedition's overview, by the same
 *   states its line of counts uses. So a count here is the page's.
 * - A failure counts until the user has seen it: they opened its chat, or the page. Which ones were seen is kept by the
 *   failure's key, and the ones that were not are kept whole, so a restart does not lose a mark before the first read.
 * - A chat's row shows one mark (`chatRowMark`): waiting for the user, failed, working, job running, unread.
 */

import type { ExpeditionRunState } from '../../../electron/athena/expedition-jobs'
import type { ExpeditionViewOverviewResult } from '../../../electron/athena/expedition-view-types'
import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { slurmJobLook } from './job-state-mark'

export type JobPlace = 'expedition' | 'hpc'

/** A job (HPC) or a run (Expedition) that runs or failed. */
export interface AttentionJob {
  /** Hermes's id of the chat that started it; null when none did, or it is not known. */
  chat: null | string
  /** Names this run of it: a job that is requeued and fails again is another failure. */
  key: string
  place: JobPlace
  state: 'failed' | 'running'
}

/** What is kept on this computer. */
export interface JobFailures {
  /** The keys of the failures the user has seen, newest first. */
  seen: readonly string[]
  /** The failures the user has not seen. */
  unseen: readonly AttentionJob[]
}

export const NO_FAILURES: JobFailures = { seen: [], unseen: [] }

/** The most keys kept: far more than the lists hold at once. */
export const SEEN_KEPT = 500

/** The HPC jobs that run, and those that ended in a failure. */
export function hpcAttentionJobs(jobs: readonly HpcViewJob[]): AttentionJob[] {
  return jobs.flatMap(job => {
    const state =
      job.phase === 'running' ? 'running' : job.phase === 'ended' && slurmJobLook(job.state) === 'failed' ? 'failed' : null

    return state ? [{ chat: job.chat, key: `hpc:${job.id}:${job.ended}`, place: 'hpc' as const, state }] : []
  })
}

type Overview = Extract<ExpeditionViewOverviewResult, { status: 'overview' }>

/** The states behind the "running" and "failed" of the overview's summary (electron/athena/expedition-overview.ts). */
const EXPEDITION_STATES: Partial<Record<ExpeditionRunState, AttentionJob['state']>> = {
  failed: 'failed',
  running: 'running',
  scheduling: 'running',
  starting: 'running',
  timed_out: 'failed'
}

/** The Expedition runs that run or failed, of every job the page lists. */
export function expeditionAttentionJobs(overview: Pick<Overview, 'jobs'> | null): AttentionJob[] {
  return (overview?.jobs ?? []).flatMap(job =>
    (job.runs ?? []).flatMap(run => {
      const state = EXPEDITION_STATES[run.state]

      return state
        ? [
            {
              chat: job.chat ?? null,
              key: `expedition:${job.project_id}:${job.id}:${run.id}`,
              place: 'expedition' as const,
              state
            }
          ]
        : []
    })
  )
}

/** The failures after a place's list was read: its new ones are unseen, and one the list no longer has is forgotten. */
export function readFailures(kept: JobFailures, place: JobPlace, jobs: readonly AttentionJob[]): JobFailures {
  const unseen = [
    ...kept.unseen.filter(job => job.place !== place),
    ...jobs.filter(job => job.place === place && job.state === 'failed' && !kept.seen.includes(job.key))
  ]

  return JSON.stringify(unseen) === JSON.stringify(kept.unseen) ? kept : { ...kept, unseen }
}

/** The failures after the user saw those `saw` names. The same object when there was none. */
export function seeFailures(kept: JobFailures, saw: (job: AttentionJob) => boolean): JobFailures {
  const now = kept.unseen.filter(saw)

  return now.length === 0
    ? kept
    : {
        seen: [...now.map(job => job.key), ...kept.seen].slice(0, SEEN_KEPT),
        unseen: kept.unseen.filter(job => !now.includes(job))
      }
}

/** How many jobs of a place run, and how many of its failures were not seen. */
export const placeCounts = (
  place: JobPlace,
  jobs: readonly AttentionJob[],
  failures: JobFailures
): { failed: number; running: number } => ({
  failed: failures.unseen.filter(job => job.place === place).length,
  running: jobs.filter(job => job.place === place && job.state === 'running').length
})

// ── The rows of the left panel ──────────────────────────────────────────────

/** What is at the right of a page's row. */
export interface PlaceStatus {
  text: string
  tone: 'danger' | 'quiet'
}

/** "1 failed" in place of "1 running"; null when nothing runs and no failure waits, and before setup. */
export function placeStatus({
  failed,
  ready,
  running
}: {
  failed: number
  /** The page is set up. */
  ready: boolean
  running: number
}): null | PlaceStatus {
  if (!ready) {
    return null
  }

  if (failed > 0) {
    return { text: `${failed} failed`, tone: 'danger' }
  }

  return running > 0 ? { text: `${running} running`, tone: 'quiet' } : null
}

/** What a chat's jobs come to: a failure not seen, or where its running jobs run. */
export interface ChatJobs {
  failed: JobPlace | null
  running: readonly JobPlace[]
}

/** The chats with a job to speak of, under every id a surface may hold for the chat (`aliases`). */
export function jobsByChat(
  jobs: readonly AttentionJob[],
  failures: JobFailures,
  aliases: (chat: string) => readonly string[]
): Record<string, ChatJobs> {
  const chats: Record<string, ChatJobs> = {}

  for (const job of [...failures.unseen, ...jobs.filter(({ state }) => state === 'running')]) {
    for (const id of job.chat ? aliases(job.chat) : []) {
      const had = chats[id] ?? { failed: null, running: [] }

      chats[id] =
        job.state === 'failed'
          ? { ...had, failed: had.failed ?? job.place }
          : { ...had, running: had.running.includes(job.place) ? had.running : [...had.running, job.place] }
    }
  }

  return chats
}

export type ChatRowMark = 'failed' | 'job-running' | 'unread' | 'waiting' | 'working'

/**
 * The one mark of a chat's row, from the state its dot has (`SessionDotState`) and its jobs. Null: nothing to say, and
 * the row is as Hermes draws it.
 */
export function chatRowMark(dot: string, jobs: ChatJobs | undefined): ChatRowMark | null {
  if (dot === 'needs-input') {
    return 'waiting'
  }

  if (jobs?.failed) {
    return 'failed'
  }

  if (dot === 'working' || dot === 'stalled' || dot === 'background') {
    return 'working'
  }

  if (jobs?.running.length) {
    return 'job-running'
  }

  return dot === 'unread' ? 'unread' : null
}
