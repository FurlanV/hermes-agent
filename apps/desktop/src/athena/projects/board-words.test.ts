// F39 slice 14: what a ticket on the board says, and what is told of a move.
import { describe, expect, test } from 'vitest'

import { $hpcJobsView, type HpcJobsView } from '../managed/hpc-jobs-view'

import { moveOf, onBoard, running } from './board-fixture'
import { actionOf, jobWords, moveWords, noteOf, timeUsed, whenWords, whoWords } from './board-words'
import { asksToMove, noFix, outOfMemory, proposed, question, toCheck } from './work-fixture'

/** Nothing was read of the queue yet. */
const UNREAD = $hpcJobsView.get()

const NOW = new Date(2027, 0, 6, 14, 0)
const seconds = (...date: [number, number, number, number, number]) => new Date(...date).getTime() / 1000

/** The list of the HPC page has the job of `running()`: a quarter of its time is used. */
const listed = () => {
  const item = running()

  const job = { array: null, elapsed: '01:00:00', id: item.runs[0]!.job_id, phase: 'running', timeLimit: '04:00:00' }

  return { ...UNREAD, at: NOW.getTime(), failure: null, jobs: [job] } as unknown as HpcJobsView
}

describe('a ticket', () => {
  test('says how long its job runs, and how much of the time it asked for is used', () => {
    expect(noteOf(running(), listed(), NOW)).toMatch(/^Running on HPC for 1 (h|hour)/)
    expect(timeUsed(running(), listed(), NOW.getTime())).toBeCloseTo(0.25)
  })

  test('says no time that is not known', () => {
    expect(noteOf(running(), UNREAD, NOW)).toBe('Running on HPC.')
    expect(timeUsed(running(), UNREAD, NOW.getTime())).toBeNull()
  })

  test('says what it waits for, when it is due, and when it was done', () => {
    const of = (over: object) => noteOf(onBoard('w_1', 'Print the poster', over), UNREAD, NOW)

    expect(of({})).toBeNull()
    expect(of({ waits_for: [{ id: 'l_1', item_id: null, ref: null, text: 'the table' }] })).toBe('Waits for the table')
    expect(of({ due_at: seconds(2027, 1, 2, 12, 0) })).toBe('Due on Feb 2.')
    expect(of({ done_at: seconds(2027, 0, 5, 12, 0), status: 'done' })).toBe('Done on Tuesday.')
    expect(of({ decided: 'Take the short one.', done_at: seconds(2027, 0, 5, 12, 0), status: 'done' })).toBe(
      'Decided: Take the short one. Done on Tuesday.'
    )
  })

  test('names one thing to do for what it asks', () => {
    expect([question(), outOfMemory(), noFix(), toCheck()].map(actionOf)).toEqual(['Decide', 'Choose a fix', 'Open', 'Review'])
  })

  test('says of a job Athena only suggests that nothing stopped', () => {
    expect(actionOf(proposed())).toBe('Decide')
    expect(noteOf(proposed(), UNREAD, NOW)).toBe('Athena would start this job.')
    expect(noteOf(asksToMove(), UNREAD, NOW)).toMatch(/^Reached its time limit/)
  })

  test('says who does it, and where', () => {
    expect(whoWords(running())).toBe('You and Athena, on HPC')
    expect(whoWords(onBoard('w_1', 'Print the poster', { doer: 'athena' }))).toBe('Athena')
  })

  test('tells what the job of a ticket does before the user decides about it', () => {
    expect(jobWords(running())).toContain('Job 4104 runs now.')
    expect(jobWords({ ...running(), runs: [{ ...running().runs[0]!, state: 'submitted' }] })).toContain('waits in the queue')
  })
})

describe('a move', () => {
  test('says who made it and why', () => {
    expect(moveWords(moveOf({ to: 'later', why: 'the printer is broken' }))).toBe(
      'you sent “Print the poster” to Later: the printer is broken.'
    )
    expect(moveWords(moveOf({ actor: 'job', to: 'needs_you', why: 'its job ran out of time' }))).toBe(
      'Athena sent “Print the poster” to Needs you, because its job ran out of time.'
    )
    expect(moveWords(moveOf({ actor: 'job', to: 'needs_you', what: 'came', why: null }))).toBe(
      'Athena put “Print the poster” in Needs you.'
    )
    expect(moveWords(moveOf({ to: 'todo', what: 'ordered' }))).toBe('you moved “Print the poster” to another place in To do.')
  })

  test('that is undone says what is so again, and what the job does', () => {
    const undone = (over: object) => moveWords(moveOf({ from: 'needs_you', what: 'undone', ...over }))

    expect(undone({ job: 'stopped' })).toBe('“Print the poster” is back in Working. Its job is still stopped.')
    expect(undone({ job: 'running' })).toBe('“Print the poster” is back in Working. Its job still runs.')
    expect(undone({ job: 'stopped', to: 'todo' })).toBe('“Print the poster” is back in To do.')
    expect(undone({ from: 'todo', to: 'todo' })).toBe('“Print the poster” is back at its place in To do.')
    expect(undone({ count: 3, from: 'backlog', to: 'todo' })).toBe('the order in To do is as it was.')
  })

  test('says when', () => {
    const when = (...date: Parameters<typeof seconds>) => whenWords(seconds(...date), NOW)

    expect(when(2027, 0, 6, 14, 0)).toBe('Just now')
    expect(when(2027, 0, 6, 9, 10)).toMatch(/^Today, /)
    expect(when(2027, 0, 5, 23, 59)).toMatch(/^Yesterday, /)
    expect(when(2027, 0, 4, 9, 10)).toMatch(/^Jan 4, /)
  })
})
