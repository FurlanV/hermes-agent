/** F39 slice 06: how long a ticket's job has run and when it ends at the latest, by the list of the HPC page. Pure. */

import type { HpcJobsView } from '../managed/hpc-jobs-view'
import { slurmSeconds } from '../managed/job-time'

import type { WorkRun } from './work-types'

export interface JobClock {
  /** When its time limit ends it, in ms; null when that is not known. */
  endsBy: null | number
  /** In seconds. */
  ran: null | number
}

/** An array's times are those of one of its tasks, so they are not told. */
export function jobClock(run: Pick<WorkRun, 'job_id'>, { at, failure, jobs }: HpcJobsView, now = Date.now()): JobClock {
  const job = at !== null && failure === null ? jobs.find(({ id }) => id === run.job_id) : undefined
  const elapsed = job && !job.array && job.phase === 'running' ? slurmSeconds(job.elapsed) : null

  if (!job || at === null || elapsed === null) {
    return { endsBy: null, ran: null }
  }

  const limit = slurmSeconds(job.timeLimit)

  return { endsBy: limit === null ? null : at + (limit - elapsed) * 1000, ran: elapsed + Math.max(0, now - at) / 1000 }
}
