/**
 * What a job's card in its chat says (F37 slice 20): one job, or an array as "24 jobs: 20 finished, 3 running,
 * 1 failed". Pure: the state comes from job-records.ts, the words for a time from job-time.ts, and a state that was
 * not read is not made up.
 */

import { DAY, fmtClock, fmtDayTime } from '@/lib/time'

import type { ExpeditionRunState } from '../../../electron/athena/expedition-jobs'
import type { HpcViewTask } from '../../../electron/athena/hpc-view-types'

import { EXPEDITION_RUN_STATE_WORDS, RUN_LOOKS } from './expedition-jobs-section'
import type { JobCall } from './job-calls'
import type { JobCounts, JobRecord } from './job-records'
import { type JobLook, slurmJobLook, slurmJobWord } from './job-state-mark'
import { type JobTime, jobTimeWords, slurmSeconds, timeWords } from './job-time'

export const JOB_CARD = {
  ask: 'Ask Athena to fix it',
  cancel: 'Cancel',
  fullOutput: 'Full output',
  hideJobs: 'Hide the jobs',
  lastLine: 'Last line of its output',
  lastRead: (when: string) => `Last read ${when}`,
  more: (count: number) => `and ${count} more`,
  notConnected: { expedition: 'Expedition is not connected', hpc: 'HPC is not connected' },
  notRead: (count: number) => `${count} not read`,
  output: 'Output',
  place: { expedition: 'Expedition', hpc: 'HPC' },
  readAgain: 'Read again',
  showJobs: 'Show the jobs',
  stop: 'Stop',
  submitted: 'Submitted'
} as const

/** The order of an array's words. */
const COUNTED: readonly (keyof JobCounts)[] = ['completed', 'running', 'waiting', 'failed', 'cancelled', 'other']

const COUNT_WORDS: Readonly<Record<keyof JobCounts, string>> = {
  cancelled: 'cancelled',
  completed: 'finished',
  failed: 'failed',
  other: 'in another state',
  running: 'running',
  waiting: 'waiting'
}

/** The state of an array: what still happens to it first, then how it ended. */
const ARRAY_LOOKS: readonly JobLook[] = ['running', 'waiting', 'failed', 'cancelled', 'completed']

const LOOK_WORDS: Readonly<Record<JobLook, string>> = {
  cancelled: 'Cancelled',
  completed: 'Finished',
  failed: 'Failed',
  running: 'Running',
  waiting: 'Waiting'
}

/** "2 FAILED, 3 COMPLETED", as main keeps the end of an array, by state; `tasks` when all ended alike. */
function countsOfState(state: string, tasks: number): JobCounts {
  const counts: JobCounts = {}

  for (const part of state.split(', ')) {
    const [, count, word = ''] = /^(\d+) (.+)$/.exec(part) ?? [null, tasks, part]
    const look = slurmJobLook(word) ?? 'other'

    counts[look] = (counts[look] ?? 0) + Number(count)
  }

  return counts
}

export const sumOf = (counts: JobCounts): number => Object.values(counts).reduce((sum, count) => sum + count, 0)

/** "24 jobs: 20 finished, 3 running, 1 failed". What Slurm did not list is said, not guessed. */
export function jobCountWords(counts: JobCounts, tasks: number): string {
  const read = sumOf(counts)
  const total = Math.max(tasks, read)

  const words = [
    ...COUNTED.filter(look => counts[look]).map(look => `${counts[look]} ${COUNT_WORDS[look]}`),
    ...(read > 0 && total > read ? [JOB_CARD.notRead(total - read)] : [])
  ]

  return `${total} ${total === 1 ? 'job' : 'jobs'}${words.length > 0 ? `: ${words.join(', ')}` : ''}`
}

/** Why Slurm says a job failed. Slurm keeps the state and the exit code; the error's own text is in the output. */
export function hpcFailureWords(
  { exitCode, state }: { exitCode?: string; state: string },
  { limit, memory }: { limit?: null | number; memory?: string } = {}
): string {
  const [code, signal] = (exitCode ?? '').split(':').map(Number)

  switch (state) {
    case 'OUT_OF_MEMORY':
      return memory ? `It needed more memory than the ${memory} it asked for.` : 'It ran out of memory.'

    case 'TIMEOUT':
      return limit ? `It reached its time limit of ${timeWords(limit)}.` : 'It reached its time limit.'

    case 'BOOT_FAIL':

    case 'NODE_FAIL':

    case 'RECONFIG_FAIL':
      return 'The cluster node it ran on failed.'

    case 'PREEMPTED':
      return 'The cluster stopped it to run another job.'

    case 'DEADLINE':
      return 'It passed its deadline.'

    default:
      return signal
        ? `It was stopped by signal ${signal}${signal === 9 ? ' (killed)' : ''}.`
        : code
          ? `It ended with exit code ${code}.`
          : 'Slurm gave no exit code.'
  }
}

/** "10:42" for a time of today, else "3 Dec, 10:42". */
export const readWhen = (at: number, now = Date.now()): string =>
  now - at < DAY && new Date(at).getDate() === new Date(now).getDate() ? fmtClock.format(at) : fmtDayTime.format(at)

export interface JobCardFailure {
  /** The task it is about, as Slurm lists it, for its output; null for the job itself. */
  task: null | string
  why: string
}

export interface JobCardWords {
  failure: JobCardFailure | null
  look: JobLook | null
  /** "HPC · job 4103 · 12 min so far, limit 2 h". */
  meta: string
  name: string
  /** null: nothing was read of it yet. */
  phase: JobRecord['phase'] | null
  /** The word on the tag. */
  state: string
  /** The list an array opens to. */
  tasks: readonly HpcViewTask[]
}

/** "7" of `1234_7`, "6-9" of `1234_[6-9%2]`. */
export const taskNumber = (id: string): string => id.replace(/^\d+_/, '').replace(/^\[|\]$|%\d+\]?$/g, '')

export const taskTime = (task: HpcViewTask): string => {
  const look = slurmJobLook(task.state)
  const elapsed = slurmSeconds(task.elapsed)

  return look === 'waiting' || elapsed === null
    ? ''
    : jobTimeWords({ elapsed, look, phase: look === 'running' ? 'running' : 'ended' })
}

/** The time inside the card's second line. With the look: "12 min so far, limit 2 h", "stopped after 47 min". */
const cardTime = (time: JobTime, look: boolean): string => {
  const words = jobTimeWords({ ...time, soFar: look })

  return look ? words.charAt(0).toLowerCase() + words.slice(1) : words
}

/** The card's words for a job, from what was last read of it. `athenaLook`: row F37 is on. */
export function jobCardWords(call: JobCall, record: JobRecord | undefined, athenaLook: boolean): JobCardWords {
  const place = [JOB_CARD.place[call.where], ...(call.where === 'hpc' ? [`job ${call.id}`] : [])]
  const name = record?.name || call.name
  const said = (...words: string[]) => [...place, ...words].filter(Boolean).join(' · ')

  if (!record) {
    return {
      failure: null,
      look: null,
      meta: said(call.tasks === null ? '' : jobCountWords({}, call.tasks)),
      name,
      phase: null,
      state: JOB_CARD.submitted,
      tasks: []
    }
  }

  const { phase } = record

  if (call.where === 'expedition') {
    const look = RUN_LOOKS[record.state as ExpeditionRunState] ?? null

    return {
      failure: look === 'failed' ? { task: null, why: record.failure ?? '' } : null,
      look,
      meta: said(cardTime({ elapsed: record.elapsed, limit: call.limit, look, phase }, athenaLook)),
      name,
      phase,
      state: look ? LOOK_WORDS[look] : (EXPEDITION_RUN_STATE_WORDS[record.state as ExpeditionRunState] ?? record.state),
      tasks: []
    }
  }

  if (call.tasks !== null || record.tasks) {
    const counts = record.counts ?? countsOfState(record.state, call.tasks ?? 1)
    const tasks = record.tasks ?? []
    const total = Math.max(call.tasks ?? 0, sumOf(counts))
    const look = ARRAY_LOOKS.find(one => counts[one]) ?? null
    const failed = counts.failed ? (tasks.find(task => slurmJobLook(task.state) === 'failed') ?? null) : null
    // What was not read may be anything: only a task that runs, waits or failed is sure then.
    const sure = look !== 'completed' && look !== 'cancelled' ? true : sumOf(counts) >= total

    return {
      failure: counts.failed
        ? {
            task: failed?.id ?? null,
            why: failed
              ? `Job ${taskNumber(failed.id)}: ${hpcFailureWords(failed, { limit: record.limit ?? call.limit, memory: call.memory })}`
              : ''
          }
        : null,
      look: sure ? look : null,
      meta: said(jobCountWords(counts, total)),
      name,
      phase,
      state: sure && look ? LOOK_WORDS[look] : phase === 'ended' ? 'Ended' : slurmJobWord(record.state),
      tasks
    }
  }

  const look = slurmJobLook(record.state)

  return {
    failure:
      look === 'failed'
        ? { task: null, why: hpcFailureWords(record, { limit: record.limit ?? call.limit, memory: call.memory }) }
        : null,
    look,
    meta: said(
      cardTime(
        {
          elapsed: record.elapsed,
          limit: record.limit ?? call.limit,
          look,
          phase,
          reason: record.reason
        },
        athenaLook
      )
    ),
    name,
    phase,
    state: record.state ? slurmJobWord(record.state) : 'Ended',
    tasks: []
  }
}

/** The message "Ask Athena to fix it" writes in the box. The user reads it, and sends it or not. */
export function fixMessage(call: JobCall, words: JobCardWords, lastLine: string | undefined): string {
  const job =
    call.where === 'hpc'
      ? `HPC job ${words.failure?.task ?? call.id} (${words.name})`
      : `The Expedition job ${words.name} (${call.id})`

  return [
    `${job} failed.${words.failure?.why ? ` ${words.failure.why}` : ''}`,
    ...(lastLine ? [`${JOB_CARD.lastLine}: ${lastLine}`] : []),
    'Find out why, and fix it.'
  ].join('\n')
}
