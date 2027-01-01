/** F39 slice 22: what is said of a job in the project's folder that was not started from here. Pure. */

import { dayWords } from '../folders/overview-text'
import { slurmJobWord } from '../managed/job-state-mark'
import { slurmSeconds } from '../managed/job-time'

import { limitWords, memoryWords, plural } from './words'
import type { ForeignJob } from './work-types'

export const FOREIGN_TEXT = {
  array: 'Every task of the array is cancelled.',
  cancel: 'Cancel it',
  cancelling: 'Its job is being cancelled. The ticket is done when Slurm says that the job has ended.',
  confirm: {
    running: 'It runs now. What it wrote so far stays on the HPC, and the time it took is spent.',
    waiting: 'It has not started yet.'
  },
  ended: (end: string) => `Slurm says that the job has ended: ${end}.`,
  firstSeen: 'First seen',
  found:
    'Athena found this job in the project’s folder when it looked at your jobs on the HPC, and has no record of starting it.',
  hint: 'If it is yours, Athena leaves it alone and does not ask about it again. If it is not, Athena starts no job in this project without asking you from then on.',
  job: 'Job',
  mine: 'I started it',
  notMine: 'I did not start it',
  over: 'The job had already ended, so there was nothing to cancel.',
  state: 'State',
  submitted: 'Submitted',
  theJob: 'The job',
  thenAsks: 'From then on, Athena starts no job in this project without asking you.',
  title: (job: string) => `Cancel job ${job}?`
} as const

const FOLDER_UNSEEN = /\p{C}/gu

/** A folder's name can hold anything, also what turns the text around it: that shows as a mark. */
export const folderWords = (folder: string): string => folder.replace(FOLDER_UNSEEN, '\uFFFD')

const UNITS: Readonly<Record<string, number>> = { G: 1024, K: 1 / 1024, M: 1, T: 1024 * 1024 }

/** Slurm's "16G" as "16 GB"; its own word where it is no size, and nothing for none. */
function sizeOfMemory(memory: null | string): string {
  const [, size, unit = 'M'] = /^(\d+(?:\.\d+)?)([KMGT])?$/.exec(memory ?? '') ?? []

  return size === undefined ? (memory ?? '') : Number(size) > 0 ? memoryWords(Math.ceil(Number(size) * UNITS[unit]!)) : ''
}

/** "4 CPUs, 16 GB, up to 6 hours"; for an array "12 tasks, each 4 CPUs, 16 GB, up to 6 hours". */
export function sizeWords({ cpus, memory, tasks, time_limit }: ForeignJob): string {
  const seconds = slurmSeconds(time_limit ?? '')

  const each = [
    /^\d+$/.test(cpus ?? '') ? plural(Number(cpus), 'CPU') : '',
    sizeOfMemory(memory),
    seconds === null ? 'no time limit known' : `up to ${limitWords(seconds)}`
  ]
    .filter(Boolean)
    .join(', ')

  return tasks === null ? each : `${plural(tasks, 'task')}, each ${each}`
}

/** "yesterday at 17:10": when it was submitted, or else when Athena first saw it. */
function dayAndClock({ seen_at, submitted_at }: ForeignJob, now?: Date): string {
  const at = submitted_at ?? seen_at

  return `${dayWords(at, now)} at ${new Date(at * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

/** The time it has been there, as a row of the ticket: its name and the time. */
export const sinceRow = (job: ForeignJob, now?: Date): { label: string; time: string } => ({
  label: job.submitted_at === null ? FOREIGN_TEXT.firstSeen : FOREIGN_TEXT.submitted,
  time: dayAndClock(job, now)
})

const NOW: Readonly<Record<ForeignJob['state'], string>> = {
  ended: 'has ended',
  running: 'runs now',
  waiting: 'waits in the queue'
}

/** What a list says of the job, a sentence each: its name, its size, since when and where it is. */
export const foreignWords = (job: ForeignJob, now?: Date): readonly string[] => [
  `${job.name ? `${job.name}, job ${job.job_id},` : `Job ${job.job_id}`} ${NOW[job.state]}.`,
  `It ${job.state === 'ended' ? 'asked' : 'asks'} for ${sizeWords(job)}.`,
  `${job.submitted_at === null ? 'Athena first saw it' : 'It was submitted'} ${dayAndClock(job, now)}, in ${folderWords(job.folder)}`
]

/** How the job ended: "Finished", "Cancelled", "Out of memory". */
export const endedWords = ({ end_state }: Pick<ForeignJob, 'end_state'>): string =>
  end_state ? slurmJobWord(end_state) : 'Ended, result not known'
