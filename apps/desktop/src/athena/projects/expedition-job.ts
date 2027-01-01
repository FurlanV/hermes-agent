/**
 * F39 slice 18: what the ticket, the plan and the Compute tab say of a job on Expedition. Pure.
 *
 * Its values have the workbench's names: `cpu`, `memory` in GB, `gpu` and `timeout` in minutes, null for none. A job there
 * has no worst case but its timeout. The other words are those of a job on the HPC (words.ts).
 */

import type { ExpeditionCallFailure } from '../../../electron/athena/expedition-call'
import type { ProjectRunLogResult, ProjectRunValues } from '../../../electron/athena/project-run-types'
import type { SliceMost } from '../../../electron/athena/project-slice-types'
import type { ProjectJob } from '../folders/project-running'
import { hpcJobKey } from '../managed/job-output-seen'
import { type JobLook, slurmJobLook, slurmJobWord } from '../managed/job-state-mark'

import type { WorkItem, WorkRun } from './work-types'

export type JobPlaceName = 'expedition' | 'hpc'

export const EXPEDITION_TEXT = {
  arguments: 'Arguments',
  cancelled: 'Cancelled. The ticket moves when Expedition says that the job has ended.',
  checking: 'Athena asks Expedition whether it took this job. Submit is off until it knows.',
  checkingKey: 'Expedition needs a key that works. Then Athena checks whether this job was submitted. Submit is off until then.',
  checkingPaused:
    'You paused Athena’s access to Expedition. Once you resume it, Athena checks whether this job was submitted. Submit is off until then.',
  confirm: 'Athena shows you the whole job before it starts. You can still change its size there.',
  noLimit: 'No time limit',
  goOn: 'Go on without it',
  goOnHint: 'Athena looks for it once more first. Then this ticket takes a new job.',
  readsHint: 'It can read every file of its project on Expedition.',
  project: 'Project',
  readOnly: 'Your role may only read on Expedition, so this job cannot be submitted or cancelled here.',
  script: 'Script',
  settings: 'Open Expedition settings',
  submit: 'Submit to Expedition',
  unknownWhy: 'Expedition does not let Athena see whether it has this job. Look there yourself. Submit is off until you say to go on.',
  writesHint: 'It can write every file of its project on Expedition.'
} as const

/** Where the user looks for a job Athena cannot see, and what it means when it is there. `token`: the end of its name. */
export const lookYourself = (token: string, project: string | undefined): string =>
  `Look${project ? ` in the project ${project}` : ''} on Expedition for a job whose name ends in “(athena ${token})”. Athena did not start it, so if it is there it does nothing, and you can delete it.`

export const jobPlace = ({ place }: Pick<WorkRun, 'place'>): JobPlaceName => (place === 'expedition' ? 'expedition' : 'hpc')

/** As it follows "on". */
export const PLACE_NAMES: Readonly<Record<JobPlaceName, string>> = { expedition: 'Expedition', hpc: 'HPC' }

/** Who says that a job ended. */
export const PLACE_SAYS: Readonly<Record<JobPlaceName, string>> = { expedition: 'Expedition', hpc: 'Slurm' }

const some = (count: number, one: string): string => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`

export interface ExpeditionSize {
  arguments: string
  cpu: number
  gpu: number
  /** In GB. */
  memory: number
  /** In minutes; null for none. */
  timeout: null | number
}

/** What the job asks for; null when it is no job of Expedition's. */
export function expeditionSize(values: ProjectRunValues): ExpeditionSize | null {
  const [cpu, gpu, memory] = [Number(values.cpu ?? 0), Number(values.gpu ?? 0), Number(values.memory ?? 0)]
  const timeout = Number(values.timeout ?? 0)

  return cpu > 0 && memory > 0 && gpu >= 0
    ? { arguments: String(values.arguments ?? ''), cpu, gpu, memory, timeout: timeout > 0 ? timeout : null }
    : null
}

const gpuWords = (gpu: number): string => (gpu > 0 ? some(gpu, 'GPU') : 'no GPU')

/** "8 GB, 2 CPUs, no GPU" */
export const sizeWords = ({ cpu, gpu, memory }: ExpeditionSize): string => `${memory} GB, ${some(cpu, 'CPU')}, ${gpuWords(gpu)}`

/** "10 minutes", "2 hours" */
export const minutesWords = (minutes: number): string =>
  minutes % 60 === 0 ? some(minutes / 60, 'hour') : some(minutes, 'minute')

export const timeoutWords = (size: ExpeditionSize | null): string =>
  size?.timeout ? minutesWords(size.timeout) : EXPEDITION_TEXT.noLimit

/** In the table of the project's jobs: "10 minutes, no GPU". */
export const worstOnExpedition = (values: ProjectRunValues): string => {
  const size = expeditionSize(values)

  return size ? `${timeoutWords(size)}${size.gpu > 0 ? ` on ${gpuWords(size.gpu)}` : ', no GPU'}` : EXPEDITION_TEXT.noLimit
}

/** "At most 30 minutes, as the plan says." */
export const mostOnExpedition = ({ minutes }: SliceMost): null | string =>
  minutes > 0 ? `At most ${minutesWords(minutes)}, as the plan says.` : null

// ── how it ended ──────────────────────────────────────────────────────────────

/** The ends that are no word of Slurm's. */
const ENDS: Readonly<Record<string, { look: JobLook; words: string }>> = {
  NOT_STARTED: { look: 'failed', words: 'Did not start' },
  NO_RUNTIME: { look: 'failed', words: 'Stopped, its runtime is not there' },
  QUOTA: { look: 'failed', words: 'Stopped, over your quota' },
  SKIPPED: { look: 'cancelled', words: 'Skipped' }
}

export const endLook = (state: string): JobLook | null => ENDS[state]?.look ?? slurmJobLook(state)

/** An end that only Expedition has, in words; null for one that Slurm has too. */
export const ownEnd = (state: string): null | string => ENDS[state]?.words ?? null

export const endWord = (state: string): string => ownEnd(state) ?? slurmJobWord(state)

// ── what went wrong ───────────────────────────────────────────────────────────

/** What the user can do about it, as words.ts has it. */
export interface ExpeditionProblem {
  action?: 'expedition'
  text: string
}

const FAILURES: Readonly<Record<ExpeditionCallFailure, ExpeditionProblem>> = {
  key_refused: {
    action: 'expedition',
    text: 'Expedition refused your key. It may have expired. Save another one in Settings, then try again.'
  },
  no_key: { action: 'expedition', text: 'Expedition is not set up yet: it needs your key. Save it in Settings, then try again.' },
  not_configured: { text: 'Your administrator has not named a workbench Athena can use.' },
  not_found: { text: 'The project of this job is not on Expedition any more, or you may not open it.' },
  not_permitted: { text: 'Your account on Expedition may not write in the project of this job.' },
  unreachable: { text: 'Expedition did not answer. Check that you are on the hospital’s network, then try again.' },
  workbench_error: { text: 'Expedition had a problem. Try again later.' }
}

/** Why Expedition was no help. `done`: what was not done because of it. */
export function expeditionProblem(failure: ExpeditionCallFailure, done: string): ExpeditionProblem {
  const { text, ...more } = FAILURES[failure] ?? FAILURES.workbench_error

  return { ...more, text: `${done} ${text}` }
}

const LOGS = {
  file_missing: 'The output is not there. A job that has not started, or was started without Athena, has none.',
  not_found: 'This job is not on Expedition any more, and its output cannot be found.',
  not_kept: 'Athena cannot show this job’s output: its runtime does not keep it. Look at the job on Expedition.'
} as const

/** Why the output of a job on Expedition is not shown. */
export function logProblem(answer: Exclude<ProjectRunLogResult, { status: 'ok' }> | { status: 'no_answer' }): string {
  return answer.status === 'expedition'
    ? expeditionProblem(answer.failure, 'The output could not be read.').text
    : Object.hasOwn(LOGS, answer.status)
      ? LOGS[answer.status as keyof typeof LOGS]
      : 'Athena could not read the output. Try again.'
}

// ── the same job in another list ──────────────────────────────────────────────

/** A job of the lists of the HPC and Expedition pages (project-running.tsx), whichever of its runs it is. */
export const jobKeyOf = ({ key, place }: Pick<ProjectJob, 'key' | 'place'>): string =>
  place === 'expedition' ? key.slice(0, key.lastIndexOf('/')).replace(/^.*\//, 'expedition/') : key

/** The jobs that tickets have, as `jobKeyOf` names them. */
export const ticketJobs = (items: readonly WorkItem[]): ReadonlySet<string> =>
  new Set(
    items.flatMap(({ runs }) =>
      runs.flatMap(run => (run.job_id ? [run.place === 'expedition' ? `expedition/${run.job_id}` : hpcJobKey(run.job_id)] : []))
    )
  )
