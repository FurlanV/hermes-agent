/** F39 slice 06: what a project's Overview says: what changed, what only the user can do, and what goes on meanwhile. Pure. */

import type { ProjectRunValues } from '../../../electron/athena/project-run-types'
import { dayWords } from '../folders/overview-text'
import { timeWords } from '../managed/job-time'

import { named } from './backlog-words'
import { expeditionSize, jobPlace, type JobPlaceName, PLACE_NAMES, PLACE_SAYS, sizeWords, timeoutWords } from './expedition-job'
import { asksForWords, limitWords, memoryWords, NEEDS_YOU_TEXT, worstCaseWords } from './words'
import { type DayReason, endedRun, jobValues, type WorkFix, type WorkItem, type WorkRun, type WorkUndo } from './work-types'

export const DAY_TEXT = {
  allDone: 'All of it is done for now.',
  brief: 'Project brief',
  briefEdit: 'Edit the project brief',
  check: 'Check the result',
  failed: (message: string) => `What there is to do could not be read: ${message}`,
  goAhead: 'Waits for your go-ahead.',
  howLong: 'How long do you have?',
  meanwhile: 'Athena, meanwhile',
  newChat: 'New chat',
  noFits: (time: string, minutes: number) =>
    `Nothing fits in ${time}. The shortest takes ${NEEDS_YOU_TEXT.total(minutes).toLowerCase()}.`,
  nothing: 'Nothing waits for you.',
  nothingHint: 'A question, a stopped job or a result to check shows here. In a chat you can start something new.',
  nothingRuns: 'Nothing runs or waits now.',
  open: 'Open the ticket',
  planning: 'Writing the plan. You review it before anything is built.',
  see: 'See what happened',
  sending: 'Submitting…',
  /** After a button's words: the script is another one than the last run's, and main said so. */
  withChanged: ', with the changed script',
  started: 'Decided: start the job',
  takeLonger: (count: number) => (count === 1 ? 'One more takes longer.' : `${count} more take longer.`),
  tryAgain: 'Try again',
  you: 'You'
} as const

export const UNDO_TEXT = {
  asked: 'Its job is being cancelled. The question opens again once the job has ended.',
  cancelledOnly: (why: string) => `The job is cancelled, but your answer could not be undone: ${why}`,
  confirm: { ended: 'Undo', running: 'Undo and cancel the job', waiting: 'Undo and cancel the job' },
  keep: 'Keep my answer',
  notUsed: (job: null | string) =>
    `${job ? `Job ${job}` : 'A job'} is not used: you took back the answer that started it. What it wrote is still there.`,
  notUsedTitle: 'Not used',
  title: { ended: 'Undo after the job has ended?', running: 'Undo and cancel the job?', waiting: 'Undo and cancel the job?' },
  undo: 'Undo',
  undoOf: (title: string) => `Undo: ${title}`,
  undone: 'Undone'
} as const

const clock = (date: Date): string => date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** "Since you left yesterday at 17:10" */
export const sinceWords = (seconds: number, now = new Date()): string =>
  `Since you left ${dayWords(seconds, now)} at ${clock(new Date(seconds * 1000))}`

/** "22:30", "tomorrow at 06:30", "Jan 4 at 06:30": a time to come. */
export function untilWords(at: number, now = new Date()): string {
  const date = new Date(at)
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

  return date.toDateString() === now.toDateString()
    ? clock(date)
    : date.toDateString() === tomorrow.toDateString()
      ? `tomorrow at ${clock(date)}`
      : `${date.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })} at ${clock(date)}`
}

/** What is said when nothing changed: also what still runs, so that a quiet night is not a stopped one. */
export function quietWords(running: readonly string[]): string {
  const still = running.length > 1 ? `${running.length} jobs still run` : `${running[0]} still runs`

  return running.length > 0 ? `Nothing changed. ${still}.` : 'Nothing changed.'
}

/** The name of a time to choose: "30 minutes", "2 hours", and "The day" for the longest. */
export const timeName = (times: readonly number[], at: number): string => {
  const minutes = times[at] ?? 0

  return at === times.length - 1 ? 'The day' : minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hours`
}

/** "about 5 min" */
export const aboutWords = (minutes: number): string => NEEDS_YOU_TEXT.total(minutes).toLowerCase()

const MOST_NAMED = 2

/** "the first and the second", "the first and 3 more" */
export function names(all: readonly string[]): string {
  const shown = all.length > MOST_NAMED ? [all[0]!, `${all.length - 1} more`] : all

  return shown.join(' and ')
}

const day = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })

function reason(why: DayReason, unblocks: WorkItem['unblocks'], now: Date): null | string {
  switch (why.what) {
    case 'due': {
      const late = why.at * 1000 < now.getTime()

      return late ? `It was due on ${day(why.at)}.` : `It is due on ${day(why.at)}.`
    }

    case 'chats':
      return `Collected from ${why.count === 1 ? 'one chat' : `${why.count} chats`}.`

    case 'unblocks':
      return `${unblocks.length > 0 ? names(unblocks.map(named)) : why.count === 1 ? 'Another ticket' : `${why.count} tickets`} ${
        why.count === 1 ? 'waits' : 'wait'
      } for it.`

    case 'waited':
      return why.days === 0 ? 'It is new.' : `It has waited ${why.days === 1 ? 'a day' : `${why.days} days`}.`

    default:
      return null
  }
}

/** Why a row is where it is, the strongest reason first. */
export const whyWords = (why: readonly DayReason[], unblocks: WorkItem['unblocks'] = [], now = new Date()): string =>
  why
    .map(one => reason(one, unblocks, now))
    .filter(Boolean)
    .join(' ')

const changed = (values: ProjectRunValues, last: ProjectRunValues, name: string) =>
  String(values[name] ?? '') !== String(last[name] ?? '')

/** "Rerun with 128 GB", "Rerun with 16 hours"; "Run it again" when nothing of these is another. */
export function rerunLabel({ asked_for, previous }: { asked_for: ProjectRunValues; previous: null | WorkRun }): string {
  const values = jobValues(asked_for)
  const last = previous?.asked_for ?? asked_for
  const size = values ? null : expeditionSize(asked_for)

  const now = values
    ? [
        changed(asked_for, last, 'memory') ? memoryWords(values.memoryMb) : '',
        changed(asked_for, last, 'time') ? limitWords(values.timeSeconds) : '',
        changed(asked_for, last, 'cpus_per_task') ? `${values.cpusPerTask} CPUs per task` : ''
      ].filter(Boolean)
    : size
      ? [
          changed(asked_for, last, 'memory') ? `${size.memory} GB` : '',
          changed(asked_for, last, 'timeout') ? timeoutWords(size).toLowerCase() : ''
        ].filter(Boolean)
      : []

  return now.length > 0 ? `Rerun with ${now.join(' and ')}` : 'Run it again'
}

export const fixLabel = (item: WorkItem, fix: WorkFix): string =>
  rerunLabel({ asked_for: fix.values, previous: endedRun(item) })

/** What a rerun may take at the most. With several to choose from, each is named. */
export function rerunWords(item: WorkItem, fixes: readonly WorkFix[]): string {
  return fixes
    .map(fix => {
      const values = jobValues(fix.values)
      const size = expeditionSize(fix.values)
      const most = values ? `${asksForWords(values)}, for ${worstCaseWords(values)}` : size ? `${sizeWords(size)}, ${timeoutWords(size).toLowerCase()}` : ''

      return `${fixes.length > 1 ? fixLabel(item, fix) : 'Worst case for the rerun'}: ${most}.`
    })
    .join(' ')
}

/** A button's label, inside a sentence. */
export const asSaid = (label: string): string => `${label.charAt(0).toLowerCase()}${label.slice(1)}`

/** What the user did with a suggestion (slice 08), a plan (slice 09) or a slice of it (slice 11). */
const SORTED: Readonly<Record<string, string>> = {
  kept: 'You kept what Athena suggested',
  plan_approved: 'You approved the plan',
  plan_rejected: 'You rejected the plan',
  slice_ended: 'You stopped at this slice',
  slice_failed: 'You said that the slice does not work',
  slice_passed: 'You said that the slice looks right'
}

const MOVED: Readonly<Record<string, string>> = {
  backlog: 'Moved to Ready to start',
  decided_against: 'Decided against it',
  done: 'Marked as done',
  later: 'Moved to Later',
  todo: 'Moved to To do',
  working: 'Moved to Working'
}

/** What the user did, in the line that has Undo. */
export function decidedWords(item: WorkItem, undo: WorkUndo): string {
  const run = undo.run ? item.runs.find(({ token }) => token === undo.run) : undefined

  if (run && undo.job) {
    const previous = item.runs.find(({ token }) => token === run.previous) ?? null

    // A job with none before it is one Athena proposed (slice 05).
    return previous ? `Decided: ${asSaid(rerunLabel({ asked_for: run.asked_for, previous }))}` : DAY_TEXT.started
  }

  return undo.label ? `Decided: ${undo.label}` : (SORTED[undo.kind] ?? MOVED[undo.to] ?? 'Changed by you')
}

/** What an undo does about the job that the answer started. */
export function undoWords(
  job: 'ended' | 'running' | 'waiting',
  id: null | string,
  ran: null | number,
  place: JobPlaceName = 'hpc'
): string {
  const name = id ? `Job ${id}` : 'The job'
  const on = place === 'hpc' ? 'the HPC' : PLACE_NAMES[place]
  const says = PLACE_SAYS[place]

  switch (job) {
    case 'ended':
      return `${name} has ended, so there is nothing to cancel. The question opens again, and what the job made is marked as not used. Its files stay on ${on}, and the time it took is spent.`

    case 'running':
      return `${name} ${ran === null ? 'runs now' : `has run for ${timeWords(ran)}`}. Athena cancels it. What it wrote so far stays on ${on}, and the time it took is spent. The question opens again when ${says} says that the job has ended.`

    case 'waiting':
      return `${name} waits in the queue and has not started. Athena cancels it. The question opens again when ${says} says that the job has ended.`
  }
}

/** "Running on HPC for 2 h. It ends by 22:30 at the latest." What is not known is left out. */
export function runningWords(ran: null | number, endsBy: null | number, now = new Date(), place: JobPlaceName = 'hpc'): string {
  const words = `Running on ${PLACE_NAMES[place]}${ran === null ? '' : ` for ${timeWords(ran)}`}.`

  return endsBy === null ? words : `${words} It ends by ${untilWords(endsBy, now)} at the latest.`
}

/** "Queued on HPC with 128 GB." */
export function queuedWords(run: WorkRun): string {
  const place = jobPlace(run)
  const mb = place === 'hpc' ? jobValues(run.asked_for)?.memoryMb : (expeditionSize(run.asked_for)?.memory ?? 0) * 1024

  return `Queued on ${PLACE_NAMES[place]}${mb ? ` with ${memoryWords(mb)}` : ''}.`
}
