/** F39 slice 14: what the board, the proposals and the last moves say. Pure. */

import type { HpcJobsView } from '../managed/hpc-jobs-view'

import { named, waitsForWords } from './backlog-words'
import { type ColumnId, type Columns, type Place, placeOf } from './board-columns'
import { queuedWords, runningWords, UNDO_TEXT } from './day-words'
import { FOREIGN_TEXT } from './foreign-words'
import { jobClock } from './job-clock'
import { usableFixes } from './next-run'
import { sliceNow } from './slice-words'
import { statusName, unsettledWords } from './words'
import { activeRun, asksWhose, isBeingCancelled, isUnsettledRun, type WorkItem, type WorkMove, type WorkProposal } from './work-types'

export const COLUMN_NAMES: Readonly<Record<ColumnId, string>> = {
  done: 'Done this week',
  needs_you: 'Needs you',
  todo: 'To do',
  working: 'Working'
}

export const WHOSE = [
  { id: 'all', label: 'Everything' },
  { id: 'mine', label: 'Mine' },
  { id: 'athena', label: 'Athena’s' }
] as const

export const BOARD_TEXT = {
  addFromBacklog: 'Add from backlog',
  addToBoard: 'Add to board',
  addToBoardOf: (title: string) => `Add to board: ${title}`,
  added: (title: string) => `“${title}” is in To do, on the board.`,
  earlier: 'Earlier moves',
  empty: 'Nothing is on the board',
  emptyHint: 'Take the tickets you want to work on from the backlog.',
  failed: (message: string) => `The board could not be read: ${message}`,
  gripHint: 'Press Space to pick this ticket up. Move it with the arrow keys, put it down with Space, or leave it with Escape.',
  gripOf: (title: string) => `Move “${title}”`,
  lastMove: 'Last move:',
  menuOf: (title: string) => `More for “${title}”`,
  moveTo: 'Move to…',
  none: {
    done: 'Nothing done yet.',
    needs_you: 'Nothing waits for you.',
    todo: 'Nothing to do.',
    working: 'Nothing is in work.'
  },
  notMoved: (title: string, why: string) => `“${title}” is where it was. ${why}`,
  noMoves: 'Nothing has moved yet.',
  show: 'Show tickets',
  start: 'Start',
  tryAgain: 'Try again',
  wouldStart: 'Athena would start this job'
} as const satisfies Record<string, unknown>

/** Places of the menu beside the columns. */
export const PLACE_TEXT = {
  backlog: 'Back to the backlog',
  down: 'Down',
  later: 'Later',
  top: 'First',
  up: 'Up'
} as const

// ── A ticket ────────────────────────────────────────────────────────────────

const PLACES: Readonly<Record<string, string>> = { expedition: 'Expedition', hpc: 'HPC' }
const DOERS: Readonly<Record<string, string>> = { athena: 'Athena', user: 'You' }

/** "You and Athena, on HPC" */
export function whoWords({ doer, foreign_job, runs }: WorkItem): string {
  const place = PLACES[runs[0]?.place ?? foreign_job?.place ?? '']

  return `${DOERS[doer] ?? 'You and Athena'}${place ? `, on ${place}` : ''}`
}

/** What there is to do with a ticket that waits for the user; its page has the answers. */
export function actionOf(item: WorkItem): string {
  switch (item.ask?.kind) {
    case 'check':

    case 'review':
      return 'Review'

    case 'decide':

    case 'foreign_job':

    case 'start':
      return 'Decide'

    case 'slice':
      return item.ask.options.some(({ id }) => id === 'passed') ? 'Review' : 'Decide'

    case 'fix':
      return usableFixes(item.fixes).length > 0 && !activeRun(item) ? 'Choose a fix' : 'Open'

    default:
      return 'Open'
  }
}

const shortDay = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })

const doneOn = (seconds: number): string =>
  `Done on ${new Date(seconds * 1000).toLocaleDateString('en-US', { weekday: 'long' })}`

const sentences = (...all: readonly (null | string | undefined)[]): null | string =>
  all
    .filter((one): one is string => Boolean(one))
    .map(one => (/[.?!”]$/.test(one) ? one : `${one}.`))
    .join(' ') || null

/** The line under a ticket's title: what goes on, what it waits for, or what is known of it. */
export function noteOf(item: WorkItem, view: HpcJobsView, now: Date): null | string {
  const run = activeRun(item)

  if (item.undo?.asked) {
    return UNDO_TEXT.asked
  }

  if (isUnsettledRun(run)) {
    return sentences(unsettledWords(run))
  }

  if (run) {
    const { endsBy, ran } = jobClock(run, view, now.getTime())

    return run.state === 'running' ? runningWords(ran, endsBy, now) : queuedWords(run)
  }

  if (item.status === 'done') {
    return sentences(item.decided ? `Decided: ${item.decided}` : null, item.done_at === null ? null : doneOn(item.done_at))
  }

  if (item.waits_for.length > 0) {
    return waitsForWords(item)
  }

  if (isBeingCancelled(item)) {
    return FOREIGN_TEXT.cancelling
  }

  if (item.ask?.kind === 'decide' && item.ask.question !== item.title) {
    return item.ask.question
  }

  const plan = sliceNow(item)

  if (plan) {
    return plan.words
  }

  if (asksWhose(item) || item.ask?.kind === 'slice') {
    return sentences(item.ask?.question)
  }

  return sentences(
    item.happened?.words,
    item.ask?.kind === 'start' ? BOARD_TEXT.wouldStart : usableFixes(item.fixes).length > 0 ? 'A fix is ready to run' : null,
    item.due_at === null ? null : `Due on ${shortDay(item.due_at)}`
  )
}

/** How much of the time that a job asked for is used, from 0 to 1. It says nothing about how much is done. */
export function timeUsed(item: WorkItem, view: HpcJobsView, now: number): null | number {
  const run = activeRun(item)
  const { endsBy, ran } = run ? jobClock(run, view, now) : { endsBy: null, ran: null }

  return ran === null || endsBy === null ? null : Math.min(1, ran / (ran + Math.max(0, endsBy - now) / 1000))
}

export const timeUsedLabel = (title: string): string => `Time used of what “${title}” asked for`

// ── Where a ticket is, said aloud ───────────────────────────────────────────

const placeWords = (columns: Columns, id: string, { at, column }: Place): string => {
  const others = columns[column].filter(item => item.id !== id).length

  return column === 'done' ? COLUMN_NAMES.done : `${COLUMN_NAMES[column]}, ${at + 1} of ${others + 1}`
}

export const SAID = {
  moved: ({ title }: WorkItem, to: string) => `“${title}” is in ${statusName(to)}.`,
  over: placeWords,
  pickedUp: (columns: Columns, { id, title }: WorkItem, place: Place) =>
    `Picked up “${title}”. ${placeWords(columns, id, place)}. The arrow keys move it, Space puts it down, Escape leaves it where it was.`,
  put: (columns: Columns, { id, title }: WorkItem) => {
    const place = placeOf(columns, id)

    return place ? `“${title}” is in ${placeWords(columns, id, place)}.` : ''
  },
  stays: ({ status, title }: WorkItem) => `“${title}” stays in ${statusName(status)}.`
} as const

// ── What a move asks first ──────────────────────────────────────────────────

export const MOVE_ASKS = {
  asks: {
    confirm: 'Open the ticket',
    text: 'It waits for your answer. Give it on the ticket, and the work goes on.',
    title: (title: string) => `“${title}” waits for you`
  },
  blocked: {
    confirm: 'Move to Working',
    text: (item: WorkItem) => `${waitsForWords(item)}. You can work on it all the same.`,
    title: (title: string) => `Start “${title}” now?`
  },
  leave: 'Leave it there',
  myself: 'I work on it myself',
  opened: 'Opened',
  reruns: {
    confirm: 'Open the ticket',
    text: 'Its job stopped. On the ticket you see what a new run asks for, and submit it. Nothing is submitted from the board.',
    title: (title: string) => `Start “${title}” again?`
  },
  runs: {
    cancel: 'Cancel the job',
    cancelledOnly: (why: string) => `The job is cancelled, but the ticket was not moved: ${why}`,
    let: 'Let it run',
    text: (job: string, state: string) =>
      `${job} ${state}. If you let it run, the ticket says so in To do, and comes to Needs you when the job ends. If you cancel it, what it wrote so far stays, and the time it took is spent.`,
    title: (title: string) => `“${title}” has a job that is not over`
  },
  stay: 'Leave it in Working'
} as const

export const jobWords = (item: WorkItem): string => {
  const run = activeRun(item)

  return MOVE_ASKS.runs.text(run?.job_id ? `Job ${run.job_id}` : 'Its job', run?.state === 'running' ? 'runs now' : 'waits in the queue')
}

/** Why a ticket cannot go to a column. */
export const NOT_MOVED: Readonly<Record<'job_not_known' | 'job_not_over' | 'not_by_hand', string>> = {
  job_not_known: 'Athena still checks whether its job was submitted. Move it once that is known.',
  job_not_over: 'Its job is not over. Cancel it on the ticket first, or wait for its end.',
  not_by_hand: 'Athena puts a ticket under Needs you when something waits for you.'
}

// ── What Athena proposes ────────────────────────────────────────────────────

export const PROPOSAL_TEXT = {
  gone: 'a ticket that is not here any more',
  leave: 'Leave it',
  rank: 'Ask Athena to rank these',
  rankFailed: 'The chat could not be opened. Try again.',
  /** The first message of a chat. It names no ticket: Athena reads them with its own tool, by the rules of the chat. */
  rankMessage:
    'Rank the tickets of this project that are ready to start: what should be done first, and why. Read them with project_tickets. Leave out those that wait for something. Then propose the order with project_propose, with a short reason for each ticket. Do not start any of them.',
  undone: 'The order is as it was.',
  up: 'Move it up'
} as const

const PROPOSED: Readonly<Record<WorkProposal['kind'], { accept: string; title: (title: string, to: string) => string }>> = {
  first: { accept: PROPOSAL_TEXT.up, title: title => `Put “${title}” first?` },
  move: { accept: 'Move it', title: (title, to) => `Move “${title}” to ${to}?` },
  order: { accept: 'Use this order', title: () => 'Put these in this order?' }
}

export const proposalWords = ({ kind, to }: WorkProposal, item: undefined | WorkItem) => ({
  accept: PROPOSED[kind].accept,
  title: PROPOSED[kind].title(item ? named(item) : PROPOSAL_TEXT.gone, statusName(to ?? ''))
})

// ── The last moves ──────────────────────────────────────────────────────────

const clock = (date: Date): string => date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** "Just now", "Today, 14:12", "Yesterday, 09:10", "Dec 29, 09:10" */
export function whenWords(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)

  if (Math.abs(now.getTime() - date.getTime()) < 60_000) {
    return 'Just now'
  }

  return `${
    date.toDateString() === now.toDateString()
      ? 'Today'
      : date.toDateString() === yesterday.toDateString()
        ? 'Yesterday'
        : shortDay(seconds)
  }, ${clock(date)}`
}

const JOB_NOW: Readonly<Record<NonNullable<WorkMove['job']>, string>> = {
  ended: 'Its job has ended.',
  running: 'Its job still runs.',
  stopped: 'Its job is still stopped.'
}

const orderedWords = ({ count, proposal, title, to }: WorkMove): string =>
  count > 1
    ? `you took over Athena’s order in ${statusName(to)}.`
    : `${proposal ? 'as Athena proposed, ' : ''}you moved “${title}” to another place in ${statusName(to)}.`

const undoneWords = ({ count, from, job, title, to }: WorkMove): string =>
  count > 1
    ? `the order in ${statusName(to)} is as it was.`
    : from === to
      ? `“${title}” is back at its place in ${statusName(to)}.`
      : [`“${title}” is back in ${statusName(to)}.`, job && to === 'working' ? JOB_NOW[job] : ''].filter(Boolean).join(' ')

/** What moved, in a sentence that can follow "Last move:". A move by a job is Athena's: it follows the job. */
export function moveWords(move: WorkMove): string {
  const { actor, title, to, what, why } = move
  const byUser = actor === 'user'

  switch (what) {
    case 'came':
      return `Athena put “${title}” in ${statusName(to)}${why ? `, because ${why}` : ''}.`

    case 'ordered':
      return orderedWords(move)

    case 'undone':
      return undoneWords(move)

    default:
      return byUser
        ? `you sent “${title}” to ${statusName(to)}${why ? `: ${why}` : ''}.`
        : `Athena sent “${title}” to ${statusName(to)}${why ? `, because ${why}` : ''}.`
  }
}

/** The sentence by itself, in the list of the moves before. */
export const asSentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`
