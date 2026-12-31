/** F39 slice 01: what the ticket page and "Needs you" say. Pure. */

import { hpcJobTotals, type HpcJobValues } from '../../../electron/athena/hpc-job-types'
import type { ProjectRunCancelResult, ProjectRunNotConnected } from '../../../electron/athena/project-run-types'
import { type JobLook, slurmJobLook, slurmJobWord } from '../managed/job-state-mark'
import { timeWords } from '../managed/job-time'

import { activeRun, type NoAnswer, type SubmitRefusal, type WorkItem, type WorkRun } from './work-types'

export const TICKET_TEXT = {
  account: 'Slurm account',
  asksFor: 'Asks for',
  back: (project: string) => `Back to ${project}`,
  cancelConfirm: 'Cancel job',
  cancelJob: 'Cancel job',
  cancelled: 'Cancelled. The ticket moves when Slurm says that the job has ended.',
  cancelTitle: (job: null | string) => (job ? `Cancel job ${job}?` : 'Cancel this job?'),
  changed: 'This ticket changed meanwhile. It is up to date now: look again, then answer.',
  check: 'Check the result',
  checkHint: 'The job ended without an error. Look at its output before you call it done.',
  checkUnknown: 'Slurm no longer knows how this job ended. Look at its output before you call it done.',
  connect: 'Connect',
  connecting: 'Connecting…',
  cpus: 'CPUs per task',
  doneWhen: 'Done when',
  failed: (message: string) => `That did not work: ${message}`,
  folder: 'Runs from',
  fullLog: 'Full log',
  goal: 'Goal',
  gone: 'This ticket is not here any more.',
  happened: 'What happened',
  logTitle: (job: null | string) => (job ? `Log of job ${job}` : 'Log of the job'),
  memory: 'Memory per node',
  memoryHint: 'Such as 16G or 500M.',
  nextRun: 'Next run',
  noFix: 'No fix that Athena knows',
  noFixHint: 'In the job’s chat you can ask why it stopped, and for a new job.',
  notKnown: 'Not known',
  openChat: 'Open the chat',
  openHpc: 'Open the HPC page',
  partition: 'Slurm partition',
  queued: 'The job waits in the queue.',
  reads: 'Reads',
  readsHint: 'It can read every file your account can.',
  runningNow: 'The job is running.',
  runsOn: 'Runs on',
  runsOnAs: (user: null | string) => (user ? `HPC, as ${user}` : 'HPC'),
  script: 'Job script',
  submit: 'Submit to HPC',
  submitted: 'Submitted. The ticket moved to Working.',
  submittedOnly: 'Submitted.',
  submitting: 'Submitting…',
  then: 'When the job ends, the ticket moves back to Needs you. If it fails again, Athena stops and asks.',
  thisRun: 'This run',
  time: 'Time limit',
  timeHint: 'Such as 8:00:00, for 8 hours.',
  tryAgain: 'Try again',
  unsettled: 'Athena does not know yet whether the HPC took this job. Look at the HPC page before you submit it again.',
  ways: (count: number) => (count === 1 ? 'One way to fix it' : `${count === 2 ? 'Two' : count} ways to fix it`),
  worst: 'Worst case',
  writes: 'Writes',
  writesHint: 'It can write wherever your account can.'
} as const

export const NEEDS_YOU_TEXT = {
  check: 'Check the result',
  label: (action: string, title: string) => `${action}: ${title}`,
  minutes: (count: number) => `${count} min`,
  see: 'See what happened',
  title: 'Needs you',
  total: (minutes: number) =>
    minutes < 60
      ? `About ${minutes} min`
      : `About ${Math.floor(minutes / 60)} h${minutes % 60 > 0 ? ` ${minutes % 60} min` : ''}`
} as const

const plural = (count: number, one: string): string => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`

/** "128 GB", "1.5 GB", "500 MB". */
export const memoryWords = (mb: number): string =>
  mb < 1024 ? `${mb} MB` : `${Number((mb / 1024).toFixed(1)).toLocaleString('en-US')} GB`

/** "8 hours"; a time that is not whole hours is "1 h 30 min". */
const limitWords = (seconds: number): string =>
  seconds % 3600 === 0 && seconds < 86_400 ? plural(seconds / 3600, 'hour') : timeWords(seconds)

/** "128 GB, 16 CPUs, no GPU"; for an array "11 tasks, each 32 GB, 4 CPUs, no GPU". */
export function asksForWords(values: HpcJobValues): string {
  const { arrayTasks } = hpcJobTotals(values)

  const each = [
    memoryWords(values.memoryMb),
    plural(values.tasks * values.cpusPerTask, 'CPU'),
    values.gpus > 0 ? plural(values.gpus, 'GPU') : 'no GPU',
    ...(values.scratchMb === undefined ? [] : [`${memoryWords(values.scratchMb)} of local scratch`])
  ].join(', ')

  return values.array === null ? each : `${plural(arrayTasks, 'task')}, each ${each}`
}

/** "8 hours, 128 CPU hours"; for an array "3 hours each, 84 CPU hours". */
export const worstCaseWords = (values: HpcJobValues): string =>
  `${limitWords(values.timeSeconds)}${values.array === null ? '' : ' each'}, ${plural(hpcJobTotals(values).cpuHours, 'CPU hour')}`

const STATUS: Readonly<Record<string, string>> = {
  backlog: 'Backlog',
  decided_against: 'Decided against',
  done: 'Done',
  dropped: 'Dropped',
  later: 'Later',
  merged: 'Merged',
  needs_you: 'Needs you',
  plan_review: 'Plan to review',
  planning: 'Planning',
  ready: 'Ready',
  suggested: 'Suggested',
  todo: 'To do',
  working: 'Working'
}

/** The state beside the title: its words, and the job mark that goes with them. */
export function ticketState(item: WorkItem): { look: JobLook | null; text: string } {
  const run = activeRun(item)
  const text = STATUS[item.status] ?? item.status

  switch (item.status) {
    case 'done':
      return { look: 'completed', text }

    case 'needs_you':
      return { look: 'waiting', text }

    case 'working':
      return {
        look: 'running',
        text: run?.state === 'running' ? `${text}, running on HPC` : run?.state === 'submitted' ? `${text}, queued on HPC` : text
      }

    default:
      return { look: null, text }
  }
}

/** What the user can do about a refusal, beside changing the numbers. */
export type RefusalAction = 'chat' | 'connect' | 'hpc'

export interface RefusalWords {
  action?: RefusalAction
  text: string
}

const WRONG_SERVER: RefusalWords = {
  text: 'The HPC could not prove that it is the right server, so Athena sent nothing. Tell your administrator.'
}

const OFFLINE: Readonly<Record<ProjectRunNotConnected['reason'], RefusalWords>> = {
  connection_lost: {
    action: 'connect',
    text: 'The connection to the HPC was lost, so nothing was submitted. Connect, then submit again.'
  },
  host_key_mismatch: WRONG_SERVER,
  host_key_unknown: WRONG_SERVER,
  not_configured: {
    action: 'hpc',
    text: 'The HPC is not set up yet, so nothing was submitted. Set it up on the HPC page.'
  },
  not_signed_in: {
    action: 'connect',
    text: 'The HPC is not connected, so nothing was submitted. Connect, then submit again.'
  },
  unreachable: {
    action: 'connect',
    text: 'The HPC did not answer, so nothing was submitted. Check that you are on the hospital’s network, then connect.'
  }
}

const SCRIPT = {
  denied_path: 'The job script is in a folder that your lab’s administrator keeps Athena out of.',
  not_a_file: 'The job script is not there any more.',
  outside_write_folders: 'The job script is not in a folder that you let Athena write in.',
  unreadable: 'Athena could not read the job script.',
  unresolvable: 'The job script is not there any more.'
} as const

const CHECK_FIRST: RefusalWords = {
  action: 'hpc',
  text: 'Athena does not know whether the HPC took the job. Look for it on the HPC page before you submit again.'
}

function clock(at: string): string {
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

const withoutStop = (text: string): string => text.trim().replace(/[.\s]+$/, '')

/** Why main did not submit, and what to do about it. `folder`: where the job runs, when it is known. */
export function submitRefusal(refusal: SubmitRefusal, folder: null | string = null): RefusalWords {
  switch (refusal.status) {
    case 'already_running':
      return {
        text: `Already running since ${clock(refusal.since)}${refusal.jobId ? `, as job ${refusal.jobId}` : ''}. Nothing more was submitted.`
      }

    case 'invalid':
      return { text: 'The HPC does not take these numbers. Nothing was submitted. Change them, then submit again.' }

    case 'no_folder':
      return {
        action: 'chat',
        text: `You have not let Athena work in ${folder ? `the folder ${folder}` : 'a folder that has this job'}, so nothing was submitted. Allow it in the job’s chat, then submit again.`
      }

    case 'not_connected':
      return OFFLINE[refusal.reason] ?? OFFLINE.not_signed_in

    case 'paused':
      return {
        action: 'hpc',
        text: 'You paused Athena’s access to the HPC, so nothing was submitted. Resume it on the HPC page, then submit again.'
      }

    case 'refused_by_cluster':
    case 'submit_failed': {
      const said = withoutStop(refusal.message)

      return { text: `Slurm did not take the job${said ? `: ${said}` : ''}. Change the numbers, then submit again.` }
    }

    case 'scratch_unavailable':
      return {
        action: 'chat',
        text: 'This job asks for local scratch, which Athena cannot ask for now. Nothing was submitted. Ask for the job again in its chat.'
      }

    case 'script_refused':
      return {
        action: 'chat',
        text:
          refusal.problem === 'sbatch_lines'
            ? `The job script asks for things on its own #SBATCH lines that Athena cannot check${refusal.options?.length ? `: ${refusal.options.join(', ')}` : ''}. Nothing was submitted. Ask for a changed script in the chat.`
            : `${SCRIPT[refusal.problem]} Nothing was submitted. Ask for the job again in its chat.`
      }

    case 'session_refused':
      return {
        action: 'chat',
        text: 'What you allowed for this job is not allowed any more, so nothing was submitted. Allow it again in the job’s chat, then submit again.'
      }

    case 'session_setup_failed':
      return {
        action: 'chat',
        text: 'The setup commands for this job failed, so nothing was submitted. Ask Athena in the job’s chat to correct them.'
      }

    case 'start_folder_missing':
      return {
        action: 'chat',
        text: `The folder ${refusal.working_directory} is not on the HPC any more. Nothing was submitted. Ask for the job again in its chat.`
      }

    case 'unknown_run':
      return {
        action: 'chat',
        text: 'Athena no longer has the record of the job that this one repeats. Ask for the job again in its chat.'
      }

    case 'bad_request':

    case 'busy':

    case 'failed_to_start':

    case 'too_many':
      return { text: 'Athena could not submit the job just now. Nothing was submitted. Try again in a minute.' }

    default:
      return CHECK_FIRST
  }
}

const CANCEL_REFUSALS = {
  bad_request: 'Athena could not cancel the job. Try again.',
  no_answer: 'Athena did not get an answer. Look at the HPC page to see whether the job was cancelled.',
  not_connected: 'The HPC is not connected, so the job was not cancelled. Connect on the HPC page, then cancel again.',
  not_found: 'Slurm no longer knows this job.',
  other_user: 'This job is another user’s. Athena cancels only your own jobs.',
  slurm_unavailable: 'Slurm did not answer. Try again in a moment.',
  unknown_run: 'Athena no longer has the record of this job. Cancel it on the HPC page.'
} as const

/** Why main did not cancel the job; null when it did. */
export function cancelRefusal(refusal: NoAnswer | ProjectRunCancelResult): null | string {
  switch (refusal.status) {
    case 'already_ended':
      return `The job has already ended${refusal.state ? ` (${slurmJobWord(refusal.state)})` : ''}.`

    case 'failed':
      return refusal.message ? `Slurm did not cancel the job: ${refusal.message}` : CANCEL_REFUSALS.bad_request

    case 'cancelled':
      return null

    default:
      return CANCEL_REFUSALS[refusal.status]
  }
}

/** What the user should look at before "Done". Only a job that Slurm says ended well is said to have. */
export const checkHint = (run: null | WorkRun): string =>
  slurmJobLook(run?.end_state ?? '') === 'completed' ? TICKET_TEXT.checkHint : TICKET_TEXT.checkUnknown
