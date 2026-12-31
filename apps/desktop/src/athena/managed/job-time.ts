/**
 * How long a job has run, or ran, in plain words (F37 slice 09): one set of words for the HPC page, the Expedition
 * page and the job card in a chat. Pure.
 *
 * - Running: "12 min, limit 2 h", or "12 min" when it has no limit or the limit is not known; with `soFar`, "12 min so
 *   far, limit 2 h". Never how much is left or done: the cluster knows a job's time limit, not how much of its work is
 *   done.
 * - Ended: "Took 41 min" when it finished, "Stopped after 47 min" when it failed or was cancelled, "Ran 5 min" when
 *   its state is a word Athena does not know.
 * - Waiting: Slurm's reason, or that it has not started.
 * - An array: main sends the time of one of its tasks, and the words say so.
 * - A time that is not known is left out, never guessed.
 */

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { type JobLook, slurmJobLook } from './job-state-mark'

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const JOB_TIME = {
  limit: (time: string) => `limit ${time}`,
  notStarted: 'Not started yet',
  oneTask: (time: string) => `One task: ${time}`,
  oneTaskRan: (time: string) => `One task ran ${time}`,
  ran: (time: string) => `Ran ${time}`,
  reason: (reason: string) => `Reason: ${reason}`,
  soFar: (time: string) => `${time} so far`,
  stopped: (time: string) => `Stopped after ${time}`,
  took: (time: string) => `Took ${time}`
} as const

/**
 * Slurm's time in seconds: `5:00`, `00:10:00`, `1-02:03:04`, `2-12`, `90` (minutes). Null for no time and for its
 * words (`UNLIMITED`, `NOT_SET`, `Partition_Limit`, `INVALID`, `Unknown`).
 */
export function slurmSeconds(text: string): null | number {
  const match = /^(?:(\d+)-)?(\d+)(?::(\d+))?(?::(\d+))?(?:\.\d+)?$/.exec(text.trim())

  if (!match) {
    return null
  }

  const [, days, ...parts] = match
  const [first = 0, second = 0, third = 0] = parts.map(part => (part === undefined ? undefined : Number(part)))
  const threeParts = parts[2] !== undefined

  // After days the first part is hours. Without days, two parts are minutes and seconds, and one is minutes.
  return days !== undefined || threeParts
    ? Number(days ?? 0) * DAY + first * HOUR + second * MINUTE + third
    : first * MINUTE + second
}

/** A moment of today as its time ("08:15"), an earlier one with its day; the text itself when it is no time. */
export function clockWords(at: string): string {
  const time = new Date(at)
  const today = time.toDateString() === new Date().toDateString()

  return Number.isNaN(time.getTime())
    ? at
    : time.toLocaleString(undefined, {
        ...(today ? {} : { day: 'numeric', month: 'short' }),
        hour: '2-digit',
        minute: '2-digit'
      })
}

/** A length of time in its two largest units, rounded down: "40 s", "12 min", "2 h 5 min", "1 day 2 h", "3 days". */
export function timeWords(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))

  const two = (large: string, small: number, unit: string) => (small > 0 ? `${large} ${small} ${unit}` : large)

  if (total < MINUTE) {
    return `${total} s`
  }

  if (total < HOUR) {
    return `${Math.floor(total / MINUTE)} min`
  }

  if (total < DAY) {
    return two(`${Math.floor(total / HOUR)} h`, Math.floor((total % HOUR) / MINUTE), 'min')
  }

  const days = Math.floor(total / DAY)

  return two(`${days} ${days === 1 ? 'day' : 'days'}`, Math.floor((total % DAY) / HOUR), 'h')
}

export interface JobTime {
  /** The times are those of one task of an array. */
  array?: boolean
  /** How long it has run, or ran, in seconds; null when it is not known. */
  elapsed: null | number
  /** Its time limit in seconds; null for none, and for one that is not known. */
  limit?: null | number
  /** The look of its state (job-state-mark.tsx); null for a word Athena does not know. */
  look: JobLook | null
  phase: HpcViewJob['phase']
  /** Why it waits, as Slurm writes it. */
  reason?: string
  /** Say that the time still runs, where no column says it. */
  soFar?: boolean
}

/** The words for a job's time; '' when nothing is known. */
export function jobTimeWords({ array, elapsed, limit = null, look, phase, reason, soFar }: JobTime): string {
  if (phase === 'waiting') {
    return reason ? JOB_TIME.reason(reason) : JOB_TIME.notStarted
  }

  if (phase === 'running') {
    const words = [
      elapsed === null ? '' : soFar ? JOB_TIME.soFar(timeWords(elapsed)) : timeWords(elapsed),
      limit === null ? '' : JOB_TIME.limit(timeWords(limit))
    ]
      .filter(Boolean)
      .join(', ')

    return array && words ? JOB_TIME.oneTask(words) : words.replace(/^limit/, 'Limit')
  }

  if (elapsed === null) {
    return ''
  }

  const time = timeWords(elapsed)

  return array
    ? JOB_TIME.oneTaskRan(time)
    : look === 'completed'
      ? JOB_TIME.took(time)
      : look === 'failed' || look === 'cancelled'
        ? JOB_TIME.stopped(time)
        : JOB_TIME.ran(time)
}

/** The words for the time of a job on the HPC. */
export const hpcJobTime = (
  job: Pick<HpcViewJob, 'array' | 'elapsed' | 'phase' | 'reason' | 'state' | 'timeLimit'>
): string =>
  jobTimeWords({
    array: job.array,
    elapsed: slurmSeconds(job.elapsed),
    limit: slurmSeconds(job.timeLimit),
    look: slurmJobLook(job.state),
    phase: job.phase,
    reason: job.reason
  })

/** The seconds from one time to another (`null`: to now), as ISO text; null when they are not known. */
export function secondsBetween(start: null | string, end: null | string, now = Date.now()): null | number {
  const from = start ? Date.parse(start) : Number.NaN
  const to = end ? Date.parse(end) : now

  return Number.isFinite(from) && Number.isFinite(to) && to >= from ? (to - from) / 1000 : null
}
