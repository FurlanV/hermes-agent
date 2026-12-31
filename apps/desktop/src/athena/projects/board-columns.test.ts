// F39 slice 14: which ticket is in which column, done this week at the turn of a week, and what a move means.
import { describe, expect, test } from 'vitest'

import { afterOf, type ColumnId, COLUMNS, columnsOf, meaningOf, openTo, placeOf, weekStart } from './board-columns'
import { boardTickets, onBoard, running } from './board-fixture'
import { asksToMove, lastRun, noFix, notFromHere, outOfMemory, proposed, question, toCheck } from './work-fixture'
import type { WorkItem } from './work-types'

const ids = (columns: Readonly<Record<ColumnId, readonly WorkItem[]>>) =>
  Object.fromEntries(COLUMNS.map(column => [column, columns[column].map(({ id }) => id)]))

const at = (...date: [number, number, number, number, number]) => Math.floor(new Date(...date).getTime() / 1000)

describe('the columns', () => {
  test('have the tickets of their status in the plugin’s order, and none of the backlog', () => {
    const items = [...boardTickets(), onBoard('w_x', 'In the backlog', { group: 'ready', status: 'backlog' })]

    expect(ids(columnsOf(items, 'all', new Date()))).toEqual({
      done: ['w_map'],
      needs_you: ['w_question', 'w_memory'],
      todo: ['w_poster', 'w_names', 'w_plot'],
      working: ['w_working']
    })
  })

  test('“Mine” and “Athena’s” both have what you and Athena do', () => {
    const now = new Date()

    expect(ids(columnsOf(boardTickets(), 'mine', now)).todo).toEqual(['w_poster', 'w_names'])
    expect(ids(columnsOf(boardTickets(), 'athena', now)).todo).toEqual(['w_poster', 'w_plot'])
  })

  test('done this week turns on Monday at midnight, the newest first', () => {
    const done = (id: string, done_at: number, created_at = 1) => onBoard(id, id, { created_at, done_at, status: 'done' })

    const items = [
      done('sunday', at(2027, 0, 3, 23, 59)),
      done('monday', at(2027, 0, 4, 0, 0)),
      done('tuesday', at(2027, 0, 5, 9, 0)),
      // It was done when it came in from the backlog folder.
      done('imported', at(2027, 0, 5, 9, 0), at(2027, 0, 5, 9, 0))
    ]

    expect(weekStart(new Date(2027, 0, 10, 23, 59))).toEqual(new Date(2027, 0, 4))
    expect(ids(columnsOf(items, 'all', new Date(2027, 0, 3, 23, 59))).done).toEqual(['tuesday', 'monday', 'sunday'])
    expect(ids(columnsOf(items, 'all', new Date(2027, 0, 4, 0, 0))).done).toEqual(['tuesday', 'monday'])
    expect(ids(columnsOf(items, 'all', new Date(2027, 0, 11, 0, 0))).done).toEqual([])
  })

  test('show each move that is on its way, in the order they were made', () => {
    const columns = columnsOf(boardTickets(), 'all', new Date(), [
      { after: null, id: 'w_plot', to: 'todo' },
      { after: 'w_plot', id: 'w_names', to: 'todo' },
      { after: 'w_working', id: 'w_poster', to: 'working' },
      { id: 'w_question', to: 'done' }
    ])

    expect(ids(columns)).toEqual({
      done: ['w_question', 'w_map'],
      needs_you: ['w_memory'],
      todo: ['w_plot', 'w_names'],
      working: ['w_working', 'w_poster']
    })
  })

  test('a place is told by the ticket above it', () => {
    const columns = columnsOf(boardTickets(), 'all', new Date())

    expect(placeOf(columns, 'w_names')).toEqual({ at: 1, column: 'todo' })
    expect(placeOf(columns, 'w_old')).toBeNull()
    expect(afterOf(columns, 'w_names', { at: 0, column: 'todo' })).toBeNull()
    expect(afterOf(columns, 'w_names', { at: 1, column: 'todo' })).toBe('w_poster')
    expect(afterOf(columns, 'w_names', { at: 2, column: 'todo' })).toBe('w_plot')
    expect(afterOf(columns, 'w_names', { at: 0, column: 'done' })).toBeUndefined()
  })
})

describe('what a move means', () => {
  const todo = onBoard('w_1', 'One')

  test.each([
    ['a plain ticket to Working', todo, 'working', 'goes'],
    ['within its own column', running(), 'working', 'goes'],
    ['one that waits for something', onBoard('w_2', 'Two', { waits_for: [{ id: 'l', item_id: null, ref: null, text: 'a key' }] }), 'working', 'blocked'],
    ['one whose job stopped, with a fix', outOfMemory(), 'working', 'reruns'],
    ['one whose job stopped, with none', noFix(), 'working', 'reruns'],
    ['one put back with its fix', outOfMemory({ ask: null, status: 'todo' }), 'working', 'reruns'],
    ['a question', question(), 'working', 'asks'],
    ['a job Athena would start', proposed(), 'working', 'asks'],
    ['one that asks whether it moves, to Done', asksToMove(), 'done', 'goes'],
    ['a result to check', toCheck(), 'working', 'asks'],
    ['a stopped job to To do', outOfMemory(), 'todo', 'goes'],
    ['a running job to To do', running(), 'todo', 'runs'],
    ['a running job to Done', running(), 'done', 'job_not_over'],
    ['a running job to Later', running(), 'later', 'job_not_over'],
    ['one in To do whose job runs, back to Working', running({ status: 'todo' }), 'working', 'goes'],
    ['a job nobody has confirmed', lastRun('unknown'), 'todo', 'job_not_known'],
    ['one that asks whose its job is, to Done', notFromHere(), 'done', 'asks'],
    ['one that asks whose its job is, to To do', notFromHere(), 'todo', 'asks'],
    ['anything to Needs you', todo, 'needs_you', 'not_by_hand']
  ])('%s', (_name, item, to, meaning) => {
    expect(meaningOf(item, to)).toBe(meaning)
  })

  test('only the columns it can be put in are open', () => {
    expect(openTo(todo)).toEqual(['todo', 'working', 'done'])
    expect(openTo(outOfMemory())).toEqual(['todo', 'working', 'needs_you', 'done'])
    expect(openTo(running())).toEqual(['todo', 'working'])
    expect(openTo(lastRun('unknown'))).toEqual(['needs_you'])
  })
})
