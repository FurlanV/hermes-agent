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

import type { AskedBefore, SentFile } from './plan-store'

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
  /** Slurm's word for how it ended, or Expedition's (slice 18). */
  end_state: null | string
  ended_at: null | number
  job_id: null | string
  place: string
  previous: null | string
  slice_id: null | string
  state: ProjectRunState
  submitted_at: null | number
  token: string
  /** False: the user took back the answer that started it, so what it made is not used. */
  used: boolean
}

/** The last thing the user did that moved a ticket, as it can be taken back (`event.undo`). */
export interface WorkUndo {
  answer: null | string
  /** The question it closed. */
  ask: null | string
  /** Its job is being cancelled: it is undone when Slurm says that the job has ended. */
  asked: boolean
  at: number
  event_id: number
  from: string
  /** Where the job is that it started. */
  job: 'ended' | 'running' | 'waiting' | null
  kind: string
  /** The answer in the user's words. */
  label: null | string
  /** Why it cannot be undone, in words. */
  refused: null | string
  run: null | string
  to: string
}

export interface WorkAsk {
  id: string
  /** `start`: whether to start a job Athena proposed. `move`: whether the ticket moves now that its job ended. */
  kind: 'check' | 'decide' | 'fix' | 'foreign_job' | 'move' | 'review' | 'slice' | 'start'
  minutes: null | number
  /** `slice`: the question is of this slice of the plan (slice 11), and is answered on the plan's page. */
  options: readonly { id: string; label: string; position?: number; slice?: string }[]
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

/** Words the user typed in a chat, which a ticket or a suggestion is about. */
export interface WorkQuote {
  /** What the left panel calls the chat; empty for one without a name. */
  chat: null | string
  /** The chat was deleted, and the words with it. */
  gone: boolean
  id: string
  quote: string
  /** The chat, by the id it has now. */
  session_id: null | string
}

/** What the user settled in the ticket's chat, as the card there shows it (slice 16). */
export interface WorkDecision {
  /** The option's id. */
  answer: string
  /** The question. An undo opens the same one again. */
  ask: string
  at: number
  /** What it did to the project's brief: a line `added`, one that was `there`, no room (`full`), or no brief (`off`). */
  brief: 'added' | 'full' | 'off' | 'there'
  /** What the left panel calls the chat; empty for one without a name. */
  chat: null | string
  /** What an undo names. */
  event_id: number
  /** The answer, as the ticket has it. */
  label: string
  /** The message with the user's words, for `overview.source`. */
  message: string
  session_id: string
  /** The tickets that could go on because of it. */
  unblocked: readonly { item_id: string; ref: null | string; title: string }[]
  undone: boolean
}

/** Another ticket of the project, for a line about it. */
export interface WorkOther {
  item_id: string
  ref: null | string
  status: string
  title: string
}

/** A job in the project's folder on the HPC that was not started from here (slice 22), as main's look at the queue saw it. */
export interface ForeignJob {
  /** `cancelled`: Slurm took the user's cancel. `over`: the job had ended when they asked for it. */
  cancel: 'cancelled' | 'over' | null
  /** The three as Slurm writes them, of one task for an array. */
  cpus: null | string
  /** Slurm's word for how it ended. */
  end_state: null | string
  folder: string
  job_id: string
  memory: null | string
  name: string
  partition: null | string
  place: string
  seen_at: number
  state: 'ended' | 'running' | 'waiting'
  submitted_at: null | number
  /** How many tasks an array has; null for a job that is no array. */
  tasks: null | number
  time_limit: null | string
  token: string
}

/** What a ticket's row says of its plan. The plan itself is read on its page (plan-store.ts). */
export interface WorkPlan {
  author: 'athena' | 'user' | null
  /** Why the last try gave no plan, which files had been sent and to which model; null once there is another. */
  failed: null | {
    asked_before?: readonly AskedBefore[]
    model: null | string
    sent: readonly SentFile[]
    why: string
    words: string
  }
  /** The version that counts now; null when there is none. */
  id: null | string
  /** One is being written: it waits for its turn, or these files were read so far. */
  now: null | { files: readonly string[]; step: 'reading' | 'waiting' }
  slices: readonly { id?: string; position: number; shows: string; status: string; title: string }[]
  status: 'approved' | 'in_review' | 'rejected' | null
  version: null | number
}

/** A job script Athena wrote in a chat and offers for a Submit (slice 11): a path, and why. Main reads what is in it. */
export interface WorkOffer {
  chat: { name: null | string; session_id: string } | null
  created_at: number
  id: string
  /** The run whose script it changes. */
  previous: null | string
  reason: string
  script: string
  slice_id: null | string
}

/** Where a job runs that main has no run of: one that Athena proposes (slice 05). */
export interface ProposedJob {
  folder: null | string
  /** Default: the HPC. */
  place?: string
  /** On Expedition: the project it runs in (slice 18). */
  project_name?: null | string
  script: string
  token: string
}

export interface WorkItem {
  /** The question that is open. */
  ask: null | WorkAsk
  /** The chat whose job made the ticket, while it is there. */
  chat: null | string
  checks: readonly { done: boolean; id: string; text: string }[]
  created_at: null | number
  /** The answer the user chose, of a question to decide. */
  decided: null | string
  /** The last decision made in a chat, undone or not; null when there is none, or its chat is gone. */
  decision: null | WorkDecision
  /** Who does it: `user`, `athena` or `both`. */
  doer: string
  done_at: null | number
  due_at: null | number
  /** When Athena drops a suggestion nobody answered. */
  expires_at: null | number
  /** The ticket's file in the project's folder, such as "backlog/P3-dashboard.md". */
  file: null | string
  fixes: readonly WorkFix[]
  /** The job the ticket asks, or asked, about. */
  foreign_job: ForeignJob | null
  /** What was written on the ticket. The text of its file comes with `item.get`. */
  goal: null | string
  /** Null for one that is not in the backlog, such as a suggestion. */
  group: 'in_work' | BacklogGroup | null
  happened: { raw: null | string; words: string } | null
  id: string
  kind: 'suggestion' | 'ticket'
  /** The ticket that got its words. */
  merged_into: null | WorkOther
  minutes: null | number
  offer: null | WorkOffer
  /** Where it came from: a `job`, a `chat`, the backlog folder (`import`) or the `user`. */
  origin: string
  /** The ticket a suggestion says the same as. */
  overlaps: null | WorkOther
  /**
   * Its label: the places (`hpc`, `expedition`) whose data its words, its title too, or its plan may hold. Only a chat that
   * main marked for them may be given these. Absent, as from an older plugin: not known, so none may.
   */
  places?: readonly string[]
  /** Its plan (slice 09); null when nobody asked for one. */
  plan: null | WorkPlan
  project_id: string
  /** The job Athena would start here and may not (slice 05), while the ticket asks about it. Its values are the fix's. */
  proposal: null | ProposedJob
  quotes: readonly WorkQuote[]
  /** Why it is decided against, or for later. */
  reason: null | string
  /** The user's own ID of it, such as "P3". */
  ref: null | string
  /** Goes up with each change. A change names the one it saw. */
  rev: number
  /** Newest first. */
  runs: readonly WorkRun[]
  status: string
  /** The chat in which the ticket is talked through, while it is there. */
  talk: { name: null | string; session_id: string } | null
  title: string
  /** The last time that nothing was in its way any more. */
  unblocked: { at: number; why: string } | null
  /** The tickets that wait for this one. */
  unblocks: readonly { item_id: string; ref: null | string; title: string }[]
  /** Null when a job or Athena moved it last. */
  undo: null | WorkUndo
  /** Only what it still waits for. */
  waits_for: readonly WorkWait[]
}

/** Why a row is in the list: what waits for it, when it is due, from how many chats it is, how long it has waited. */
export type DayReason =
  | { at: number; what: 'due' }
  | { count: number; what: 'chats' | 'unblocks' }
  | { days: number; what: 'waited' }

/** One thing that only the user can do, at its place in the plugin's order. */
export interface DayRow {
  /** The user answered it on this visit. It keeps its place. */
  answered: boolean
  /** How many things it stands for, where it is more than one ticket. */
  count: null | number
  /** The first of the times (`ProjectDay.times`) it is in; null when it takes longer than all of them. */
  fits: null | number
  id: string
  item_id: null | string
  kind: string
  minutes: number
  /** The strongest first; never empty. */
  why: readonly DayReason[]
}

/** What a project's Overview starts with. */
export interface ProjectDay {
  /** What changed since the user was there; null while the visit is not known. */
  news: null | readonly string[]
  rows: readonly DayRow[]
  /** The times to choose from, in minutes, the shortest first. */
  times: readonly number[]
}

/** One of the last moves of a project's tickets (slice 14), as the foot of the board tells it. */
export interface WorkMove {
  actor: 'athena' | 'job' | 'user'
  at: number
  /** How many tickets one accepted proposal moved. */
  count: number
  from: null | string
  id: number
  item_id: string
  /** Of an undo: where the ticket's last job is. An undo changes no job. */
  job: 'ended' | 'running' | 'stopped' | null
  /** The proposal it came from. */
  proposal: null | string
  title: string
  to: string
  /** Null when it was undone, and when it cannot be. */
  undo: null | WorkUndo
  /** `came`: a job made the ticket. `ordered`: another place in its column. */
  what: 'came' | 'moved' | 'ordered' | 'undone'
  why: null | string
}

/** What Athena would move. Nothing moves before the user accepts it. */
export interface WorkProposal {
  at: number
  id: string
  /** Of an order: the tickets as they would follow each other. */
  items: readonly { item_id: string; why: string }[]
  item_id: null | string
  kind: 'first' | 'move' | 'order'
  reason: string
  /** Where the tickets are now. */
  status: string
  to: null | string
}

/** What the board has beside the tickets. */
export interface ProjectBoard {
  /** Newest first. */
  moves: readonly WorkMove[]
  proposal: null | WorkProposal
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

/** The slice the ticket's question is about (slice 11): it is answered on the plan's page, beside what the slice made. */
export const askedSlice = ({ ask }: WorkItem): null | number =>
  ask?.options.find(({ slice }) => slice !== undefined)?.position ?? null

/** Whether the ticket waits for the user to say whose its job is. */
export const asksWhose = (item: WorkItem): boolean => item.ask?.kind === 'foreign_job'

/** The user cancelled the job, and Slurm has yet to say that it ended. */
export const isBeingCancelled = ({ foreign_job: job, status }: WorkItem): boolean =>
  job?.cancel === 'cancelled' && job.state !== 'ended' && status === 'working'

/** The last job that ended: the one "What happened" is about and a fix repeats. One whose start was undone is not. */
export const endedRun = (item: WorkItem): null | WorkRun =>
  item.runs.find(run => run.state === 'ended' && run.used) ?? null

/** The job Athena proposes (slice 05), as the run its Submit starts from; null when the ticket asks no such thing. */
export const proposedRun = (item: WorkItem): null | WorkRun =>
  item.proposal && {
    asked_for: item.fixes[0]?.values ?? {},
    end_state: null,
    ended_at: null,
    job_id: null,
    place: item.proposal.place ?? 'hpc',
    previous: null,
    slice_id: null,
    state: 'not_submitted',
    submitted_at: null,
    token: item.proposal.token,
    used: true
  }
