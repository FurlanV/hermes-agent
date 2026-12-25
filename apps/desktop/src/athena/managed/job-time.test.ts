// @vitest-environment node
// F37 slice 09: the words for a job's time, the same on both pages and on the job card.
import { describe, expect, test } from 'vitest'

import { hpcJobTime, jobTimeWords, secondsBetween, slurmSeconds, timeWords } from './job-time'

const job = (patch: Partial<Parameters<typeof hpcJobTime>[0]> = {}) => ({
  array: false,
  elapsed: '12:40',
  phase: 'running' as const,
  reason: '',
  state: 'RUNNING',
  timeLimit: '2:00:00',
  ...patch
})

describe("Slurm's times", () => {
  test.each<[string, null | number]>([
    ['0:00', 0],
    ['5:00', 300],
    ['00:10:00', 600],
    ['2:00:00', 7200],
    ['1-02:03:04', 93_784],
    ['2-12', 216_000],
    ['1-02:30', 95_400],
    ['90', 5400],
    ['00:41:12.503', 2472],
    ['UNLIMITED', null],
    ['NOT_SET', null],
    ['Partition_Limit', null],
    ['INVALID', null],
    ['Unknown', null],
    ['', null]
  ])('%s is %s seconds', (text, seconds) => {
    expect(slurmSeconds(text)).toBe(seconds)
  })
})

test.each<[number, string]>([
  [0, '0 s'],
  [59.9, '59 s'],
  [60, '1 min'],
  [3599, '59 min'],
  [3600, '1 h'],
  [7500, '2 h 5 min'],
  [86_400, '1 day'],
  [93_784, '1 day 2 h'],
  [259_200, '3 days']
])('%s seconds are "%s"', (seconds, words) => {
  expect(timeWords(seconds)).toBe(words)
})

describe('a job on the HPC', () => {
  test('running: how long it has run, and its limit', () => {
    expect(hpcJobTime(job())).toBe('12 min, limit 2 h')
    expect(hpcJobTime(job({ elapsed: '1-02:03:04', timeLimit: '7-00:00:00' }))).toBe('1 day 2 h, limit 7 days')
  })

  test('running, where no column says so: "so far"', () => {
    const running = { elapsed: 760, look: 'running', phase: 'running', soFar: true } as const

    expect(jobTimeWords({ ...running, limit: 7200 })).toBe('12 min so far, limit 2 h')
    expect(jobTimeWords(running)).toBe('12 min so far')
    expect(jobTimeWords({ ...running, elapsed: null, limit: 7200 })).toBe('Limit 2 h')
  })

  test.each(['UNLIMITED', '', 'NOT_SET'])('running with no limit (%s): only the time it has run', timeLimit => {
    expect(hpcJobTime(job({ timeLimit }))).toBe('12 min')
  })

  test('ended: finished, failed, cancelled, and a word Athena does not know', () => {
    const ended = (state: string, elapsed = '00:41:12') => hpcJobTime(job({ elapsed, phase: 'ended', state }))

    expect(ended('COMPLETED')).toBe('Took 41 min')
    expect(ended('FAILED', '00:47:00')).toBe('Stopped after 47 min')
    expect(ended('TIMEOUT', '1-02:03:04')).toBe('Stopped after 1 day 2 h')
    expect(ended('CANCELLED')).toBe('Stopped after 41 min')
    expect(ended('WARP')).toBe('Ran 41 min')
  })

  test('waiting: why, and never a time', () => {
    expect(hpcJobTime(job({ elapsed: '0:00', phase: 'waiting', reason: 'Priority', state: 'PENDING' }))).toBe('Reason: Priority')
    expect(hpcJobTime(job({ elapsed: '0:00', phase: 'waiting', state: 'PENDING' }))).toBe('Not started yet')
  })

  test('an array says that the time is one task`s', () => {
    expect(hpcJobTime(job({ array: true, state: '1 PENDING, 1 RUNNING' }))).toBe('One task: 12 min, limit 2 h')
    expect(hpcJobTime(job({ array: true, phase: 'ended', state: '3 COMPLETED, 1 FAILED' }))).toBe('One task ran 12 min')
  })

  test('a time that is not known is left out', () => {
    expect(hpcJobTime(job({ elapsed: '' }))).toBe('Limit 2 h')
    expect(hpcJobTime(job({ elapsed: 'INVALID', timeLimit: '' }))).toBe('')
    expect(hpcJobTime(job({ elapsed: '', phase: 'ended', state: 'FAILED' }))).toBe('')
  })
})

test('times that are given as a start and an end', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')

  expect(secondsBetween('2026-12-23T11:00:00Z', null, now)).toBe(3600)
  expect(secondsBetween('2026-12-23T11:00:00Z', '2026-12-23T11:30:00Z', now)).toBe(1800)
  expect(secondsBetween(null, null, now)).toBeNull()
  expect(secondsBetween('soon', null, now)).toBeNull()
  // A clock that is wrong: no time rather than a negative one.
  expect(secondsBetween('2026-12-23T13:00:00Z', null, now)).toBeNull()
  expect(jobTimeWords({ elapsed: 1800, look: 'completed', phase: 'ended' })).toBe('Took 30 min')
})
