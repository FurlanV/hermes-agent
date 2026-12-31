/**
 * F39 slice 14: which ticket is in which column of the board, in which place, and what a move means. Pure.
 *
 * The plugin decides what a ticket is and whether it may move (moves.py). This says what the window asks first: to
 * Working is a start, and a ticket whose job is not over follows its job.
 */

import { usableFixes } from './next-run'
import { activeRun, asksWhose, isUnsettledRun, type WorkItem } from './work-types'

export type ColumnId = 'done' | 'needs_you' | 'todo' | 'working'

export const COLUMNS: readonly ColumnId[] = ['todo', 'working', 'needs_you', 'done']

export type Whose = 'all' | 'athena' | 'mine'

/** Monday at midnight, by the clock of this computer. */
export const weekStart = (now: Date): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))

/** Done since Monday. A ticket that was done when it came in from the backlog folder is no work of this week. */
const isDoneThisWeek = ({ created_at, done_at, status }: WorkItem, now: Date): boolean =>
  status === 'done' && done_at !== null && done_at !== created_at && done_at * 1000 >= weekStart(now).getTime()

export const columnOf = (item: WorkItem, now: Date): ColumnId | null =>
  item.kind !== 'ticket'
    ? null
    : item.status === 'done'
      ? isDoneThisWeek(item, now)
        ? 'done'
        : null
      : (COLUMNS.find(column => column === item.status) ?? null)

/** One that both do is the user's and Athena's. */
const isOf = ({ doer }: WorkItem, whose: Whose): boolean =>
  whose === 'all' || doer === 'both' || (doer === 'user') === (whose === 'mine')

/** A move that is on its way to the plugin. `after`: as the plugin takes it. */
export interface Moving {
  after?: null | string
  id: string
  to: ColumnId
}

export type Columns = Readonly<Record<ColumnId, readonly WorkItem[]>>

/** The tickets of each column in their order, as they will be once each of `moving` is done. */
export function columnsOf(items: readonly WorkItem[], whose: Whose, now: Date, moving: readonly Moving[] = []): Columns {
  const columns: Record<ColumnId, WorkItem[]> = { done: [], needs_you: [], todo: [], working: [] }

  for (const item of items) {
    const column = columnOf(item, now)

    if (column) {
      columns[column].push(item)
    }
  }

  // The order of the others is the user's; here it is the time.
  columns.done.sort((one, other) => other.done_at! - one.done_at!)

  for (const { after, id, to } of moving) {
    const item = items.find(one => one.id === id)

    if (item) {
      COLUMNS.forEach(column => (columns[column] = columns[column].filter(one => one.id !== id)))
      const at = after ? columns[to].findIndex(one => one.id === after) + 1 : after === null || to === 'done' ? 0 : columns[to].length

      columns[to].splice(at, 0, item)
    }
  }

  COLUMNS.forEach(column => (columns[column] = columns[column].filter(item => isOf(item, whose))))

  return columns
}

/** Where a ticket would be put: before the one that is at `at` now, not counting the ticket itself. */
export interface Place {
  at: number
  column: ColumnId
}

/** The place as the plugin takes it. Nothing for Done, which is in the order of the time. */
export function afterOf(columns: Columns, id: string, { at, column }: Place): null | string | undefined {
  return column === 'done' ? undefined : (columns[column].filter(item => item.id !== id)[at - 1]?.id ?? null)
}

export function placeOf(columns: Columns, id: string): null | Place {
  const column = COLUMNS.find(one => columns[one].some(item => item.id === id))

  return column ? { at: columns[column].findIndex(item => item.id === id), column } : null
}

/**
 * What has to be settled before a ticket goes to a column.
 *
 * - `goes`: nothing. It moves, and can be undone.
 * - `asks`: to Working, while it waits for an answer: the ticket is opened, where the answer is. One that asks whose its
 *   job is (slice 22) goes nowhere before that.
 * - `reruns`: to Working, with a job that stopped: a Submit starts it, on the ticket.
 * - `blocked`: to Working, while it waits for something else.
 * - `runs`: out of Working, while its job is not over.
 * - `not_by_hand`, `job_not_over`, `job_not_known`: it does not move, and is told why.
 */
export type Meaning =
  | 'asks'
  | 'blocked'
  | 'goes'
  | 'job_not_known'
  | 'job_not_over'
  | 'not_by_hand'
  | 'reruns'
  | 'runs'

const ofStart = (item: WorkItem): Meaning =>
  item.waits_for.length > 0
    ? 'blocked'
    : // A job Athena would start (slice 05) has not run yet: it is no rerun.
      item.ask?.kind !== 'start' && (usableFixes(item.fixes).length > 0 || item.ask?.kind === 'fix')
      ? 'reruns'
      : item.ask
        ? 'asks'
        : 'goes'

export function meaningOf(item: WorkItem, to: string): Meaning {
  const run = activeRun(item)

  if (item.status === to) {
    return 'goes'
  }

  if (to === 'needs_you') {
    return 'not_by_hand'
  }

  if (asksWhose(item)) {
    return 'asks'
  }

  if (isUnsettledRun(run)) {
    return 'job_not_known'
  }

  if (run) {
    return to === 'todo' ? 'runs' : to === 'working' ? 'goes' : 'job_not_over'
  }

  return to === 'working' ? ofStart(item) : 'goes'
}

/** The columns a ticket can be put in, its own among them. */
export const openTo = (item: WorkItem): readonly ColumnId[] =>
  COLUMNS.filter(column => !['job_not_known', 'job_not_over', 'not_by_hand'].includes(meaningOf(item, column)))
