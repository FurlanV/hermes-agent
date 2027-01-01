/** F39 slice 01: what the ticket page and "Needs you" say. Pure. */

import { hpcJobTotals, type HpcJobValues } from '../../../electron/athena/hpc-job-types'
import type {
  ProjectRunCancelResult,
  ProjectRunCandidate,
  ProjectRunLate,
  ProjectRunNotConnected,
  ProjectRunSettleResult
} from '../../../electron/athena/project-run-types'
import { type JobLook, slurmJobLook, slurmJobWord } from '../managed/job-state-mark'
import { clockWords, slurmSeconds, timeWords } from '../managed/job-time'

import { endWord, EXPEDITION_TEXT, expeditionProblem, jobPlace, type JobPlaceName, PLACE_NAMES } from './expedition-job'
import { overWords, scriptWords } from './slice-words'
import { SMALL_WHY } from './small-words'
import { activeRun, isBeingCancelled, isUnsettledRun, type NoAnswer, type SubmitRefusal, type WorkItem, type WorkRun } from './work-types'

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
  checking: 'Checking whether this was submitted',
  checkingOffline:
    'The HPC is not connected. Once it is, Athena checks whether this job was submitted. Submit is off until then.',
  checkingPaused:
    'You paused Athena’s access to the HPC. Once you resume it, Athena checks whether this job was submitted. Submit is off until then.',
  checkingWhy: 'Athena asks the HPC whether it took this job. Submit is off until it knows.',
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
  isThisJob: 'It is this job',
  job: (id: string) => `Job ${id}`,
  lastNotSubmitted: 'The last run was not submitted. You can submit it again.',
  logTitle: (job: null | string) => (job ? `Log of job ${job}` : 'Log of the job'),
  lookingForJobs: 'Looking for your jobs…',
  moveTicket: 'Move the ticket',
  memory: 'Memory per node',
  memoryHint: 'Such as 16G or 500M.',
  nextRun: 'Next run',
  noFix: 'No fix that Athena knows',
  noFixHint: 'In the job’s chat you can ask why it stopped, and for a new job.',
  noJobList: 'Athena could not read your jobs on the HPC.',
  noJobs: 'None of your jobs on the HPC could be this one.',
  notKnown: 'Not known',
  otherUnknown:
    'Another run of this job was sent, from a chat or another ticket, and the HPC does not say whether it took it. Look at your jobs, then tell Athena. Nothing more was submitted.',
  openChat: 'Open the chat',
  openHpc: 'Open the HPC page',
  partition: 'Slurm partition',
  proposed: 'Proposed job',
  proposedHint:
    'Athena would start this job. When it asked, this project was set to “Only suggests”, so nothing was submitted. You can submit it here.',
  proposedLegend: 'What Athena proposes',
  queued: 'The job waits in the queue.',
  reads: 'Reads',
  readsHint: 'It can read every file your account can.',
  runningNow: 'The job is running.',
  runsOn: 'Runs on',
  runsOnAs: (user: null | string) => (user ? `HPC, as ${user}` : 'HPC'),
  script: 'Job script',
  submit: 'Submit to HPC',
  submitChanged: 'Submit the changed script',
  submitted: 'Submitted. The ticket moved to Working.',
  submittedOnly: 'Submitted.',
  submitting: 'Submitting…',
  then: 'When the job ends, the ticket moves back to Needs you. If it fails again, Athena stops and asks.',
  thenAsks: 'When the job ends, Athena asks you whether to move the ticket.',
  thisRun: 'This run',
  time: 'Time limit',
  timeHint: 'Such as 8:00:00, for 8 hours.',
  tryAgain: 'Try again',
  unknown: 'Not known whether this was submitted',
  unknownOffline: 'The HPC is not connected. Connect, so that Athena can look for this job. Submit is off until then.',
  unknownWhy: 'The HPC does not say whether it took this job. Look at your jobs, then tell Athena. Submit is off until you do.',
  wasNotSubmitted: 'It was not submitted',
  wasNotSubmittedHint: 'If the HPC did take it, another Submit runs the same job a second time.',
  ways: (count: number) => (count === 1 ? 'One way to fix it' : `${count === 2 ? 'Two' : count} ways to fix it`),
  whichJob: 'Is it one of these jobs?',
  worst: 'Worst case',
  writes: 'Writes',
  writesHint: 'It can write wherever your account can.'
} as const

export const NEEDS_YOU_TEXT = {
  check: 'Check the result',
  decide: 'Decide',
  foreign_job: 'Answer',
  move: 'Answer',
  slice: 'Answer',
  start: 'Look at the job',
  label: (action: string, title: string) => `${action}: ${title}`,
  minutes: (count: number) => `${count} min`,
  see: 'See what happened',
  title: 'Needs you',
  total: (minutes: number) =>
    minutes < 60
      ? `About ${minutes} min`
      : `About ${Math.floor(minutes / 60)} h${minutes % 60 > 0 ? ` ${minutes % 60} min` : ''}`
} as const

/** The Inbox of all projects (slice 20). */
export const INBOX_TEXT = {
  count: (questions: number) => (questions === 1 ? '1 needs you' : `${questions} need you`),
  hint: 'What waits for you in every project, the most useful first.',
  nothingHint: 'A question, a stopped job or a result to check shows here, whichever project it is in.',
  openProject: (name: string) => `Open the project ${name}`,
  title: 'Inbox'
} as const

export const plural = (count: number, one: string): string => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`

/** "128 GB", "1.5 GB", "500 MB". */
export const memoryWords = (mb: number): string =>
  mb < 1024 ? `${mb} MB` : `${Number((mb / 1024).toFixed(1)).toLocaleString('en-US')} GB`

/** "8 hours"; a time that is not whole hours is "1 h 30 min". */
export const limitWords = (seconds: number): string =>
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
  backlog: 'Ready to start',
  decided_against: 'Decided against',
  done: 'Done',
  dropped: 'Dropped',
  later: 'Later',
  merged: 'Merged',
  needs_you: 'Needs you',
  plan_review: 'Plan to review',
  planning: 'Planning',
  ready: 'Ready to start',
  suggested: 'Suggested',
  todo: 'To do',
  working: 'Working'
}

/** What a status is called; one that this app does not know is its own word. */
export const statusName = (status: string): string => STATUS[status] ?? status

/** What is said of a run whose submission nobody has confirmed. */
export const unsettledWords = (run: null | WorkRun): string =>
  run?.state === 'unknown' ? TICKET_TEXT.unknown : TICKET_TEXT.checking

/** The state beside the title: its words, and the job mark that goes with them. */
export function ticketState(item: WorkItem): { look: JobLook | null; text: string } {
  const run = activeRun(item)
  // Blocked is no status: the plugin works it out from what the ticket waits for.
  const text = item.group === 'blocked' ? 'Blocked' : statusName(item.status)

  const place = run ? PLACE_NAMES[jobPlace(run)] : ''

  const withJob =
    run?.state === 'running' ? `${text}, running on ${place}` : run?.state === 'submitted' ? `${text}, queued on ${place}` : text

  if (isUnsettledRun(run)) {
    return { look: 'waiting', text: unsettledWords(run) }
  }

  if (!run && item.ask?.kind === 'move') {
    return { look: 'waiting', text: `${text}, the job ended` }
  }

  if (isBeingCancelled(item)) {
    return { look: 'running', text: `${text}, the job is being cancelled` }
  }

  switch (item.status) {
    case 'done':
      return { look: 'completed', text }

    case 'needs_you':
      return { look: 'waiting', text }

    case 'working':
      return { look: 'running', text: withJob }

    default:
      // In To do with a job the user let run (slice 14).
      return { look: null, text: withJob }
  }
}

/** What the user can do about a refusal, beside changing the numbers. */
export type RefusalAction = 'chat' | 'connect' | 'expedition' | 'hpc'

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
  changing: 'The job script kept changing while Athena submitted it.',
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

const withoutStop = (text: string): string => text.trim().replace(/[.\s]+$/, '')

const NOT_SENT = 'Nothing was submitted.'

/** What main said of a job on Expedition, where it is not what it says of one on the HPC; else null. */
function expeditionRefusal(refusal: SubmitRefusal): null | RefusalWords {
  switch (refusal.status) {
    case 'checking':

    case 'no_answer':

    case 'submit_unknown':
      return {
        text: 'Expedition did not say whether it took the job. Athena looks for it, and this ticket says what it found. Do not submit it again before that.'
      }

    case 'expedition':
      return expeditionProblem(refusal.failure, NOT_SENT)

    case 'expedition_level':
      return { text: EXPEDITION_TEXT.readOnly }

    case 'invalid':
      return { text: `Expedition does not take these values. ${NOT_SENT}` }

    case 'not_confirmed':
      return {
        text:
          refusal.why === 'no_window' || refusal.why === 'too_many_dialogs'
            ? `Athena could not show you the job. ${NOT_SENT} Close the other questions, then try again.`
            : `You did not press Submit in the dialog. ${NOT_SENT}`
      }

    case 'not_started':
      return expeditionProblem(refusal.failure, `Expedition has the job as ${refusal.jobId}, but did not start it. Nothing runs.`)

    case 'paused':
      return {
        action: 'expedition',
        text: `You paused Athena’s access to Expedition. ${NOT_SENT} Resume it in Settings, then submit again.`
      }

    case 'slice_script':
      return { text: scriptWords(refusal, 'expedition') }

    default:
      return null
  }
}

/**
 * Why main did not submit, and what to do about it. `folder`: where the job runs, when it is known. `place`: where it was
 * to run.
 */
export function submitRefusal(refusal: SubmitRefusal, folder: null | string = null, place: JobPlaceName = 'hpc'): RefusalWords {
  const own = place === 'expedition' ? expeditionRefusal(refusal) : null

  if (own) {
    return own
  }

  switch (refusal.status) {
    case 'asks':
      return { text: SMALL_WHY[refusal.why] }

    case 'already_running':
      return {
        text: `Already running since ${clockWords(refusal.since)}${refusal.jobId ? `, as job ${refusal.jobId}` : ''}. Nothing more was submitted.`
      }

    case 'checking':
      return { text: 'Athena still checks whether the last run was submitted. Nothing more was submitted.' }

    case 'invalid':
      return { text: 'The HPC does not take these numbers. Nothing was submitted. Change them, then submit again.' }

    case 'no_folder':
      return {
        action: 'chat',
        text: `You have not let Athena work in ${folder ? `the folder ${folder}` : 'a folder that has this job'}, so nothing was submitted. Allow it in the job’s chat, then submit again.`
      }

    case 'not_connected':
      return OFFLINE[refusal.reason] ?? OFFLINE.not_signed_in
    case 'not_recorded': {
      if (refusal.record) {
        // Main's words name the file, and what to do with it.
        return {
          ...(refusal.record === 'damaged' ? { action: 'hpc' } : {}),
          text: `Nothing was submitted. ${refusal.message}`
        }
      }

      const why = withoutStop(refusal.message)

      return {
        text:
          refusal.where === 'cluster'
            ? `Athena could not write in your home on the HPC${why ? `: ${why}` : ''}. Nothing was submitted. Make room there, then submit again.`
            : `Athena could not write this run down on this computer${why ? `: ${why}` : ''}. Nothing was submitted. Make room, then submit again.`
      }
    }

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

    case 'script_changed':
      return {
        text: `${refusal.script} changed since the last run. Nothing was submitted. Look at what changed in it, then submit it.`
      }

    case 'slice_script':
      return { text: scriptWords(refusal) }

    case 'slice_not_open':
      return {
        text: 'This slice is not waiting for a job any more: it runs, it was stopped, or the plan changed. Nothing was submitted.'
      }

    case 'over_plan':
      return { text: overWords(refusal.over, refusal.most) }

    case 'project_paused':
      return { text: 'You paused this project, so nothing was submitted. Let it go on, on its Overview, then submit again.' }

    case 'script_refused':
      return {
        action: 'chat',
        text:
          refusal.problem === 'sbatch_lines'
            ? `The job script asks for things on its own lines for Slurm that Athena cannot check${refusal.options?.length ? `: ${refusal.options.join(', ')}` : ''}. Nothing was submitted. Ask for a changed script in the chat.`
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

    case 'slurm_not_trusted':
      return {
        text: 'Athena did not find Slurm’s programs on the HPC in a place that only its administrators can change, so nothing was submitted. Ask the person who manages Athena to say in its settings where Slurm’s programs are, or which account they belong to.'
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

const EXPEDITION_CANCEL_REFUSALS = {
  bad_request: CANCEL_REFUSALS.bad_request,
  no_answer: 'Athena did not get an answer. Look at the Expedition page to see whether the job was cancelled.',
  not_found: 'This job has nothing to cancel on Expedition.',
  other_user: 'This job is another user’s. Athena cancels only your own jobs.',
  unknown_run: 'Athena no longer has the record of this job. Cancel it on the Expedition page.'
} as const

/** Why main did not cancel the job; null when it did. */
export function cancelRefusal(refusal: NoAnswer | ProjectRunCancelResult, place: JobPlaceName = 'hpc'): null | string {
  if (place === 'expedition' && Object.hasOwn(EXPEDITION_CANCEL_REFUSALS, refusal.status)) {
    return EXPEDITION_CANCEL_REFUSALS[refusal.status as keyof typeof EXPEDITION_CANCEL_REFUSALS]
  }

  switch (refusal.status) {
    case 'already_ended':
      return `The job has already ended${refusal.state ? ` (${endWord(refusal.state)})` : ''}.`

    case 'expedition':
      return expeditionProblem(refusal.failure, 'The job was not cancelled.').text

    case 'expedition_level':
      return EXPEDITION_TEXT.readOnly

    case 'failed':
      return refusal.message ? `Slurm did not cancel the job: ${refusal.message}` : CANCEL_REFUSALS.bad_request

    case 'cancelled':
      return null

    default:
      return CANCEL_REFUSALS[refusal.status]
  }
}

const SETTLE_REFUSALS = {
  bad_request: 'That did not work, and nothing changed. Try again.',
  failed: 'Athena could not write this down on this computer, and nothing changed. Make room, then answer again.',
  known_job: 'Athena knows this job as another run. Choose another job.',
  no_answer: 'Athena did not get an answer. Look at this ticket again in a moment.',
  not_connected: 'The HPC is not connected, so Athena could not look for the job. Connect, then answer again.',
  not_found: 'Slurm does not know this job. Choose another job.',
  other_user: 'This job is another user’s. Choose one of yours.',
  slurm_unavailable: 'Slurm did not answer, and nothing changed. Try again in a moment.',
  unknown_run: 'Athena no longer has the record of this run. Look for the job on the HPC page.'
} as const

/** Why the user's word for a run was not taken; null when the run is settled. */
export function settleRefusal(result: NoAnswer | ProjectRunSettleResult): null | string {
  switch (result.status) {
    case 'not_recorded': {
      const why = withoutStop(result.message)

      return `Athena could not write this down in your home on the HPC${why ? `: ${why}` : ''}. Nothing changed. Make room there, then answer again.`
    }

    case 'expedition':
      return expeditionProblem(result.failure, 'Athena could not look for the job, so nothing changed.').text

    case 'not_submitted':

    case 'not_unknown':

    case 'submitted':
      return null

    default:
      return SETTLE_REFUSALS[result.status]
  }
}

const LATE: Readonly<Record<ProjectRunLate['how'], string>> = {
  cancelled: 'Athena cancelled it.',
  ended: 'It has ended. Look at what it wrote before you submit again.',
  runs: 'Athena could not cancel it yet and tries again. You can cancel it on the HPC page.'
}

/** A try the user said was not submitted, for which the HPC had a job after that. */
export const lateWords = ({ how, jobId }: ProjectRunLate): string =>
  `The HPC took an earlier try of this job after all, as job ${jobId}. ${LATE[how]}`

/** "align.sh, running, 12 min" */
export function candidateWords({ elapsed, name, partition, state }: ProjectRunCandidate): string {
  const seconds = slurmSeconds(elapsed)

  return [name, slurmJobWord(state).toLowerCase(), seconds ? timeWords(seconds) : '', partition].filter(Boolean).join(', ')
}

/** What the user should look at before "Done". Only a job that Slurm says ended well is said to have. */
export const checkHint = (run: null | WorkRun): string =>
  slurmJobLook(run?.end_state ?? '') === 'completed' ? TICKET_TEXT.checkHint : TICKET_TEXT.checkUnknown
