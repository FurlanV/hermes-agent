/** F39 slice 05: what the Compute tab says, and its rows. Pure. */

import type { ExpeditionLevel } from '../../../electron/athena/expedition-config'
import type { HpcJobValues } from '../../../electron/athena/hpc-job-types'
import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'
import type { ProjectAction, ProjectAnswer, ProjectLevel } from '../../../electron/athena/project-rule-types'
import type { ProjectJob } from '../folders/project-running'
import { hpcJobKey } from '../managed/job-output-seen'
import { type JobLook, slurmJobLook, slurmJobWord } from '../managed/job-state-mark'
import { slurmSeconds, timeWords } from '../managed/job-time'

import { endLook, jobKeyOf, jobPlace, ownEnd, ticketJobs, worstOnExpedition } from './expedition-job'
import { endedWords } from './foreign-words'
import { PLACE_WORDS, placeStatus, type Reach } from './location-words'
import type { Place } from './locations'
import { limitWords, unsettledWords } from './words'
import { activeRun, asksWhose, endedRun, isUnsettledRun, jobValues, proposedRun, type WorkItem, type WorkRun } from './work-types'

export const COMPUTE_TEXT = {
  adminLimit: (level: string) => `Your administrator set the highest level to “${level}”, for every project.`,
  byHand: (job: string) => `Started by hand, job ${job}`,
  chatJob: 'From a chat',
  columns: ['Ticket', 'Runs on', 'State', 'Worst case', 'Next'],
  connectMore: 'Connect more',
  data: 'Data this project uses',
  dataFailed: (why: string) => `What is connected here could not be read: ${why}`,
  dataNone: 'Nothing connected yet',
  dataNoneHint: 'A folder or a repository you connect here is told to each chat of this project.',
  hospital:
    'The last rule is set by the hospital and can’t be changed here. It is kept by the models your administrator allows and by the hospital’s network, not by this setting.',
  jobs: 'Jobs',
  jobsFailed: (why: string) => `The jobs could not be read: ${why}`,
  jobsNone: 'No jobs yet',
  jobsNoneHint: 'A job that a chat or a ticket of this project starts shows here, with what comes next.',
  kept: 'The app itself holds the rules for jobs, and asks before a write to Expedition and before a job is cancelled. The question before a job script comes from a check, which can miss one.',
  levelBack: (job: string, day: string) =>
    `Athena asks before each job here since ${day}: job ${job} was not started from here, and not by you.`,
  levelFailed: 'Athena could not show how far it may go here. The rules still hold.',
  levels: 'How far Athena may go',
  may: 'What Athena may do here',
  more: (count: number) => `Show ${count} more`,
  noLimit: 'No limit known',
  notFromHere: (job: string) => `Not started from here, job ${job}`,
  notSaved: 'That could not be saved, so nothing changed. Try again.',
  notYet: 'not yet',
  notYetHint: 'It is not switched on here. Athena asks before each job.',
  stop: 'Athena cannot stop everything. A script on the HPC, or a hidden command on this computer, can still start a job. Check your jobs on the HPC page.',
  submitYourself: '“Never” is about Athena. You can start a job yourself, with Submit on its ticket.',
  tryAgain: 'Try again'
} as const

export const LEVEL_WORDS: Readonly<Record<ProjectLevel, string>> = {
  asks: 'Prepares, then asks',
  small: 'Runs small jobs',
  suggests: 'Only suggests'
}

/** As it follows "Athena". */
export const levelSentence = (level: ProjectLevel): string =>
  LEVEL_WORDS[level].charAt(0).toLowerCase() + LEVEL_WORDS[level].slice(1)

export const ACTION_WORDS: Readonly<Record<ProjectAction, string>> = {
  cancel: 'Cancel jobs',
  expedition: 'Write to Expedition',
  large_job: 'Start larger or GPU jobs',
  move: 'Move tickets when a job starts or ends',
  outside: 'Send hospital data outside',
  read: 'Read connected data',
  script: 'Write plans and job scripts',
  small_job: 'Start jobs up to 2 hours, no GPU'
}

const ANSWER_WORDS: Readonly<Record<ProjectAnswer, string>> = {
  asks: 'Asks you',
  never: 'Never',
  own: 'On its own'
}

/**
 * The answer beside a rule. No level holds hospital data back, so that row says the rule and promises nothing. A small job
 * goes without the form, and only by the user's Start (slice 17).
 */
export const answerWords = (action: ProjectAction, answer: ProjectAnswer): string =>
  action === 'outside' ? 'Not allowed' : action === 'small_job' && answer === 'own' ? 'When you press Start' : ANSWER_WORDS[answer]

// ── the line beside "Jobs" ────────────────────────────────────────────────────

/** "HPC connected as jdoe. Expedition connected, read only." A place this role does not have is not named. */
export function connectionWords(reach: Reach, user: null | string, expedition: ExpeditionLevel): string {
  const told = (place: Place, more: string) => {
    const status = placeStatus({ place, state: 'ok' }, reach)

    return `${PLACE_WORDS[place]} ${status.text.toLowerCase()}${status.look === 'good' ? more : ''}.`
  }

  return [
    ...(reach.hpc === 'off' ? [] : [told('hpc', user ? ` as ${user}` : '')]),
    ...(reach.expedition && reach.expedition.baseUrl !== null
      ? [told('expedition', expedition === 'read' ? ', read only' : '')]
      : [])
  ].join(' ')
}

// ── the jobs ──────────────────────────────────────────────────────────────────

export interface JobRow {
  key: string
  /** What a click on the name opens. */
  link: { chat: string } | { hpc: true } | { item: string }
  look: JobLook | null
  next: string
  /** Under the name: how the job came here, when no ticket has it. */
  note: null | string
  place: string
  state: string
  title: string
  worst: string
}

/** "6 hours, no GPU", "12 hours on 1 GPU"; for an array "3 hours each, no GPU". */
export function worstRowWords(values: HpcJobValues | null): string {
  if (!values) {
    return COMPUTE_TEXT.noLimit
  }

  const time = `${limitWords(values.timeSeconds)}${values.array === null ? '' : ' each'}`

  return values.gpus > 0 ? `${time} on ${values.gpus} ${values.gpus === 1 ? 'GPU' : 'GPUs'}` : `${time}, no GPU`
}

/** "today", "yesterday", "12 Dec". */
function dayWords(seconds: null | number, now: number): string {
  if (seconds === null) {
    return ''
  }

  const day = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
  const at = new Date(seconds * 1000)
  const ago = Math.round((day(new Date(now)) - day(at)) / 86_400_000)

  return ago === 0
    ? ' today'
    : ago === 1
      ? ' yesterday'
      : ` ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
}

/** "Running, 1 h 5 min of 6 h": the time used of the time asked for. An array's times are one task's, so none is said. */
function runningWords(live: HpcViewJob | undefined, values: HpcJobValues | null): string {
  const elapsed = live && !live.array ? slurmSeconds(live.elapsed) : null

  return elapsed === null || !values || values.array !== null
    ? 'Running'
    : `Running, ${timeWords(elapsed)} of ${timeWords(values.timeSeconds)}`
}

function endWords(run: WorkRun, now: number): string {
  const state = run.end_state ?? ''
  const look = endLook(state)
  const own = ownEnd(state)

  if (own) {
    return own
  }

  if (state === '') {
    return 'Ended, result not known'
  }

  if (state.includes(', ') || look === null || look === 'cancelled') {
    return slurmJobWord(state)
  }

  return look === 'completed'
    ? `Finished${dayWords(run.ended_at, now)}`
    : state === 'FAILED'
      ? 'Stopped, with an error'
      : `Stopped, ${slurmJobWord(state).toLowerCase()}`
}

/** The state of a run, as a row says it. */
export function stateOf(run: WorkRun | null, live: HpcViewJob | undefined, now: number): Pick<JobRow, 'look' | 'state'> {
  if (!run) {
    return { look: null, state: 'Planned' }
  }

  if (isUnsettledRun(run)) {
    return { look: 'waiting', state: unsettledWords(run) }
  }

  switch (run.state) {
    case 'ended':
      return { look: endLook(run.end_state ?? ''), state: endWords(run, now) }

    case 'running':
      return { look: 'running', state: runningWords(live, jobValues(run.asked_for)) }

    case 'submitted':
      return { look: 'waiting', state: 'Waiting in the queue' }

    default:
      return { look: null, state: 'Not submitted' }
  }
}

const QUESTIONS: Readonly<Record<string, string>> = {
  check: 'You check the result',
  decide: 'You decide',
  move: 'You say whether it moves',
  slice: 'You answer on its plan',
  start: 'You start it, or close it'
}

function nextOf(item: WorkItem, run: WorkRun | null, level: ProjectLevel): string {
  if (isUnsettledRun(run)) {
    return run?.state === 'unknown' ? 'You say whether it was submitted' : jobPlace(run!) === 'expedition' ? 'Athena asks Expedition' : 'Athena asks the HPC'
  }

  if (run && run.state !== 'ended' && run.state !== 'not_submitted') {
    return level === 'suggests' ? 'It ends, and Athena asks to move it' : 'It ends, and you look at it'
  }

  if (item.ask) {
    return item.ask.kind === 'fix'
      ? item.fixes.length > 0
        ? 'You choose a fix'
        : 'You decide what now'
      : (QUESTIONS[item.ask.kind] ?? 'You answer')
  }

  return item.status === 'done' ? 'Nothing more' : 'You go on with the ticket'
}

/** The jobs of the project's tickets: the last one of each, or the one Athena proposes. */
function ticketRows(items: readonly WorkItem[], live: ReadonlyMap<string, HpcViewJob>, level: ProjectLevel, now: number) {
  return items.flatMap((item): JobRow[] => {
    const run = activeRun(item) ?? endedRun(item) ?? item.runs[0] ?? null
    const planned = item.proposal && !activeRun(item) ? proposedRun(item) : null
    // The one the row is about.
    const shown = planned ?? run

    if (!shown) {
      return []
    }

    const place = jobPlace(shown)

    return [
      {
        ...stateOf(planned ? null : run, place === 'hpc' ? live.get(run?.job_id ?? '') : undefined, now),
        key: item.id,
        link: { item: item.id },
        next: nextOf(item, run, level),
        note: null,
        place: PLACE_WORDS[place],
        title: item.title,
        worst: place === 'expedition' ? worstOnExpedition(shown.asked_for) : worstRowWords(jobValues(shown.asked_for))
      }
    ]
  })
}

const limitOf = (job: HpcViewJob | undefined): string => {
  const seconds = job ? slurmSeconds(job.timeLimit) : null

  return seconds === null ? COMPUTE_TEXT.noLimit : limitWords(seconds)
}

const chatRow = (job: ProjectJob, live: HpcViewJob | undefined): JobRow => ({
  key: job.key,
  link: { chat: job.chat },
  look: job.waiting ? 'waiting' : 'running',
  next: 'It is a ticket if it fails',
  note: COMPUTE_TEXT.chatJob,
  place: PLACE_WORDS[job.place],
  state: job.waiting ? 'Waiting in the queue' : `Running${/^\d/.test(job.time) ? `, ${job.time}` : ''}`,
  title: job.name,
  worst: limitOf(live)
})

const handRow = (job: HpcViewJob): JobRow => ({
  key: `hand:${job.id}`,
  link: { hpc: true },
  look: slurmJobLook(job.state),
  next: 'Athena leaves it alone',
  note: COMPUTE_TEXT.byHand(job.id),
  place: PLACE_WORDS.hpc,
  state: job.phase === 'waiting' ? 'Waiting in the queue' : 'Running',
  title: job.name || job.id,
  worst: limitOf(job)
})

const FOREIGN_LOOKS = { running: 'running', waiting: 'waiting' } as const
const FOREIGN_STATES = { running: 'Running', waiting: 'Waiting in the queue' } as const

/** The jobs nobody has said whose they are (slice 22), and those the user cancelled. */
const foreignRows = (items: readonly WorkItem[]): JobRow[] =>
  items.flatMap((item): JobRow[] => {
    const job = item.foreign_job

    if (!job || !(asksWhose(item) || job.cancel === 'cancelled')) {
      return []
    }

    const seconds = slurmSeconds(job.time_limit ?? '')

    return [
      {
        key: item.id,
        link: { item: item.id },
        look: job.state === 'ended' ? slurmJobLook(job.end_state ?? '') : FOREIGN_LOOKS[job.state],
        next: asksWhose(item) ? 'You say what it is' : job.state === 'ended' ? 'Nothing more' : 'Slurm ends it, as you asked',
        note: COMPUTE_TEXT.notFromHere(job.job_id),
        place: PLACE_WORDS.hpc,
        state: job.state === 'ended' ? endedWords(job) : FOREIGN_STATES[job.state],
        title: item.title,
        worst: seconds === null ? COMPUTE_TEXT.noLimit : `${limitWords(seconds)}${job.tasks === null ? '' : ' each'}`
      }
    ]
  })

const ORDER: Readonly<Record<string, number>> = { running: 0, waiting: 1 }

/**
 * Every job of the project, those that are not over first, then what is planned or needs the user, then what is done.
 * `inFolders`: the jobs in the project's folders on the HPC, whoever started them.
 */
export function jobRows(facts: {
  chatJobs: readonly ProjectJob[]
  hpcJobs: readonly HpcViewJob[]
  inFolders: readonly string[]
  items: readonly WorkItem[]
  level: ProjectLevel
  now?: number
}): JobRow[] {
  const live = new Map(facts.hpcJobs.map(job => [job.id, job]))
  const onTickets = ticketJobs(facts.items)
  const fromChats = facts.chatJobs.filter(job => !onTickets.has(jobKeyOf(job)))
  const foreign = foreignRows(facts.items)
  const asked = facts.items.filter(({ id }) => foreign.some(({ key }) => key === id))

  const known = new Set([
    ...onTickets,
    ...fromChats.map(({ key }) => key),
    ...asked.map(item => hpcJobKey(item.foreign_job!.job_id))
  ])

  const byHand = facts.hpcJobs.filter(
    job => facts.inFolders.includes(job.id) && !job.athena && job.phase !== 'ended' && !known.has(hpcJobKey(job.id))
  )

  const done = new Set(facts.items.filter(({ status }) => status === 'done').map(({ id }) => id))
  const place = (row: JobRow) => ORDER[row.look ?? ''] ?? (done.has(row.key) ? 3 : 2)

  return [
    ...ticketRows(facts.items, live, facts.level, facts.now ?? Date.now()),
    ...foreign,
    ...fromChats.map(job => chatRow(job, facts.hpcJobs.find(({ id }) => hpcJobKey(id) === job.key))),
    ...byHand.map(handRow)
  ].sort((a, b) => place(a) - place(b))
}
