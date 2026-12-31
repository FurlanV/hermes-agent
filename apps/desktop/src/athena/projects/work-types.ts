/**
 * F39 slice 01: a project's tickets as the plugin `athena_projects` answers them. The plugin owns them: they are only shown here.
 * Main's record of the runs is in electron/athena/project-run-types.ts.
 */

import {
  checkHpcJobValues,
  type HpcJobField,
  type HpcJobTexts,
  type HpcJobValues
} from '../../../electron/athena/hpc-job-types'
import type { ProjectRunState, ProjectRunSubmitResult, ProjectRunValues } from '../../../electron/athena/project-run-types'

/** The name of each value of a job in a run (`ProjectRunValues`). */
const WIRE: Readonly<Record<HpcJobField, string>> = {
  account: 'account',
  array: 'array',
  arrayParallel: 'array_parallel',
  cpusPerTask: 'cpus_per_task',
  gpus: 'gpus',
  memory: 'memory',
  partition: 'partition',
  scratch: 'scratch',
  tasks: 'tasks',
  time: 'time'
}

export const wireName = (field: HpcJobField): string => WIRE[field]

/** The values as the job dialog's rules read them. */
export const jobTexts = (job: ProjectRunValues): HpcJobTexts =>
  Object.fromEntries(Object.entries(WIRE).map(([field, name]) => [field, job[name] ?? null]))

/** What the job asks for; null when it is not a job these rules know. */
export function jobValues(job: ProjectRunValues): HpcJobValues | null {
  const checked = checkHpcJobValues(jobTexts(job))

  return 'values' in checked ? checked.values : null
}

/** One job of a ticket: the plugin's copy of main's record. */
export interface WorkRun {
  asked_for: ProjectRunValues
  /** Slurm's word for how it ended. */
  end_state: null | string
  ended_at: null | number
  job_id: null | string
  place: string
  previous: null | string
  slice_id: null | string
  state: ProjectRunState
  submitted_at: null | number
  token: string
}

export interface WorkAsk {
  id: string
  kind: 'check' | 'decide' | 'fix' | 'foreign_job' | 'review'
  minutes: null | number
  options: readonly { id: string; label: string }[]
  question: string
  state: string
}

export interface WorkFix {
  id: string
  text: string
  title: string
  values: ProjectRunValues
}

/** The groups of the Backlog tab. The plugin says which one a ticket is in: blocked is never stored. */
export type BacklogGroup = 'blocked' | 'decided_against' | 'done' | 'later' | 'ready'

/** Something a ticket still waits for: another ticket, or something outside in words. */
export interface WorkWait {
  /** The link's, for "it is not in the way any more". */
  id: string
  item_id: null | string
  ref: null | string
  text: string
}

export interface WorkItem {
  /** The question that is open. */
  ask: null | WorkAsk
  /** The chat whose job made the ticket, while it is there. */
  chat: null | string
  checks: readonly { done: boolean; id: string; text: string }[]
  /** The answer the user chose, of a question to decide. */
  decided: null | string
  due_at: null | number
  /** The ticket's file in the project's folder, such as "backlog/P3-dashboard.md". */
  file: null | string
  fixes: readonly WorkFix[]
  /** What was written on the ticket. The text of its file comes with `item.get`. */
  goal: null | string
  /** Null for one that is not in the backlog, such as a suggestion. */
  group: 'in_work' | BacklogGroup | null
  happened: { raw: null | string; words: string } | null
  id: string
  kind: 'suggestion' | 'ticket'
  minutes: null | number
  /** Where it came from: a `job`, the backlog folder (`import`) or the `user`. */
  origin: string
  project_id: string
  /** Why it is decided against, or for later. */
  reason: null | string
  /** The user's own ID of it, such as "P3". */
  ref: null | string
  /** Goes up with each change. A change names the one it saw. */
  rev: number
  /** Newest first. */
  runs: readonly WorkRun[]
  status: string
  title: string
  /** The last time that nothing was in its way any more. */
  unblocked: { at: number; why: string } | null
  /** The tickets that wait for this one. */
  unblocks: readonly { item_id: string; ref: null | string; title: string }[]
  /** Only what it still waits for. */
  waits_for: readonly WorkWait[]
}

/** Main did not answer at all: whether it did anything is not known. */
export interface NoAnswer {
  status: 'no_answer'
}

export type Submitted = Extract<ProjectRunSubmitResult, { status: 'submitted' }>
export type SubmitRefusal = Exclude<ProjectRunSubmitResult, Submitted> | NoAnswer

export const isActiveRun = (run: WorkRun): boolean => run.state !== 'ended' && run.state !== 'not_submitted'

/** Whether the HPC took the job is not known (yet): there is no Submit meanwhile. */
export const isUnsettledRun = (run: null | WorkRun): boolean => run?.state === 'intended' || run?.state === 'unknown'

/** The job that is not over; null when there is none. */
export const activeRun = (item: WorkItem): null | WorkRun => item.runs.find(isActiveRun) ?? null

/** The last job that ended: the one "What happened" is about and a fix repeats. */
export const endedRun = (item: WorkItem): null | WorkRun => item.runs.find(run => run.state === 'ended') ?? null
