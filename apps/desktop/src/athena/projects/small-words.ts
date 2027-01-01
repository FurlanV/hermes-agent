/** F39 slice 17: what the window says of the jobs Athena starts without asking. Pure. */

import type { SmallJobLimits, SmallJobNotice, SmallJobsLeft, SmallJobsResult, SmallJobWhy } from '../../../electron/athena/project-small-job-types'
import { timeWords } from '../managed/job-time'

import { memoryWords, plural } from './words'

/** About as many lines of a script as its box shows at a time (script-shown.tsx). */
const SEEN_LINES = 14

export const SMALL_TEXT = {
  /** Of the jobs in the list that go. */
  cancelAll: (count: number) => (count === 2 ? 'Cancel both jobs' : `Cancel all ${count} jobs`),
  cancelAllConfirm: 'Cancel them',
  cancelAllKeep: 'Keep them',
  cancelAllTitle: (count: number) => (count === 2 ? 'Cancel both jobs?' : `Cancel all ${count} jobs?`),
  cancelFailed: (job: null | string) => (job ? `Job ${job} was not cancelled` : 'The job was not cancelled'),
  cancelled: (job: null | string) => (job ? `Job ${job} is being cancelled` : 'The job is being cancelled'),
  cancelOf: (title: string) => `Cancel the job of ${title}`,
  failed: 'Athena could not show what ran without asking.',
  none: 'No job ran without asking yet.',
  notAsked: 'Not asked: Athena started this job by itself, within the limits for small jobs.',
  open: 'Open the ticket',
  ran: 'Started without asking',
  sending: 'Athena submits its job…',
  startTitle: (position: number) => `Slice ${position} starts without another question`,
  /** What a small job does not get. */
  setup:
    'The job starts in a clean environment, in the project’s folder: nothing of a chat’s shell and no environment setup of the session. When the session has a setup, or the script needs one, Athena asks.',
  /** What the limits do not hold. It stands wherever the user lets a job go. */
  uncovered:
    'Athena checks the job, not what its script does. A script can start other jobs itself, and the programs and files it reads can change after you saw it.',
  when: 'Such a job starts only when you press Start on the page of an approved plan, with the script you see there. Each press is for one job. A chat always asks before a job. Since you opened the app you must have accepted an HPC session in a chat of this project.'
} as const

/** Why the damage or the clock stops all of them. `counting` has a time where there is one: `stoppedWords`. */
export const SMALL_STOPPED = {
  clock: 'The clock of this computer was set back, so Athena cannot count what ran today and asks before each job. Choose “Runs small jobs” again to go on.',
  counting: 'Athena’s list of these jobs was lost, so it cannot say how many ran. For 24 hours after that it asks before each job.',
  record: 'Athena’s list of these jobs is missing or was changed, so it asks before each job. Choose “Runs small jobs” again: 24 hours after that Athena starts them again.'
} as const

/** Why none starts now, and until when. */
export const stoppedWords = ({ from, stopped }: Pick<Extract<SmallJobsResult, { status: 'ok' }>, 'from' | 'stopped'>): string =>
  stopped
    ? `${SMALL_STOPPED[stopped]}${from ? ` That is until ${new Date(from).toLocaleString(undefined, { day: 'numeric', hour: '2-digit', minute: '2-digit', month: 'short' })}.` : ''}`
    : ''

/** "The script has 4,002 lines." With more than the box can show, that it goes on. */
export function linesWords(text: string): string {
  const count = text.replace(/\n$/, '').split('\n').length

  return `The script has ${count === 1 ? '1 line' : `${count.toLocaleString('en')} lines`}.${count > SEEN_LINES ? ' Scroll in it to read it to its end.' : ''}`
}

/** Why Athena asks for this one. It follows nothing: each is a sentence of its own. */
export const SMALL_WHY: Readonly<Record<SmallJobWhy, string>> = {
  at_once: 'Athena asks first: as many small jobs as may run at a time wait or run already.',
  clock: 'Athena asks first: the clock of this computer was set back, so it cannot count what ran today.',
  cluster: 'Athena asks first: the HPC did not confirm that the job gets just what it asks for.',
  counting: 'Athena asks first: its list of the jobs that ran without asking was lost, so for a day it cannot count them.',
  level: 'Athena asks first: this project does not let it start jobs by itself now.',
  lines: 'Athena asks first: the script has lines for Slurm, or letters you cannot see, that Athena does not take without you.',
  not_allowed: 'Athena asks first: a small job starts only right after you press Start with its script on the page.',
  partition: 'Athena asks first: the job does not name the partition and the account you accepted for the HPC session.',
  per_day: 'Athena asks first: as many small jobs as may start in 24 hours have started.',
  record: 'Athena asks first: its list of the jobs that ran without asking is missing, was changed or cannot be written.',
  script: 'Athena asks first: the script on the HPC is not the one you saw when you started the slice.',
  session:
    'Athena asks first: since you opened the app you did not accept an HPC session for this project that says that small jobs start without asking. Accept one in a chat of the project.',
  setup: 'Athena asks first: the HPC session has an environment setup, or the script needs one, and a small job starts without it.',
  size: 'Athena asks first: the job is larger than a small job may be.',
  submits: 'Athena asks first: the script names a program that can start more jobs.'
}

/** "2 hours", "1 h 30 min" */
const minutesWords = (minutes: number): string =>
  minutes % 60 === 0 ? plural(minutes / 60, 'hour') : timeWords(minutes * 60)

/** "At most 2 hours, 16 CPUs, 64 GB and no GPU. 2 at a time and 20 in 24 hours, …" The count is the Profile's. */
export const limitsWords = ({ atOnce, cpus, memoryMb, minutes, perDay }: SmallJobLimits): string =>
  `At most ${minutesWords(minutes)}, ${plural(cpus, 'CPU')}, ${memoryWords(memoryMb)} and no GPU. ${atOnce} at a time and ${perDay} in 24 hours, in all your projects of this Profile together.`

/** "2 more can start now, 19 more today." */
export const leftWords = ({ now, today }: SmallJobsLeft): string =>
  today < 1
    ? 'No more can start today without asking.'
    : `${now < 1 ? 'None' : Math.min(now, today)} more can start now, ${today} more in these 24 hours.`

/** "Job 4210 in Visits. 1 more can start now, …" */
export const noticeWords = ({ jobId, left, project }: SmallJobNotice): string =>
  `${jobId ? `Job ${jobId}` : 'A job the HPC has not confirmed yet'}${project.name ? ` in ${project.name}` : ''}. ${leftWords(left)}`
