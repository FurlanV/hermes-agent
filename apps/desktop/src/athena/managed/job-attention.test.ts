// F37 slice 22: which jobs the left panel speaks of, when a failure counts as seen, and the one mark of a chat's row.
import { describe, expect, test } from 'vitest'

import { hpcFixtureJob } from './hpc-view-fixture'
import {
  type AttentionJob,
  chatRowMark,
  expeditionAttentionJobs,
  expeditionNote,
  hpcAttentionJobs,
  hpcNote,
  jobsByChat,
  NO_FAILURES,
  placeCounts,
  placeStatus,
  readFailures,
  seeFailures,
  SEEN_KEPT
} from './job-attention'

const ended = (id: string, state: string, chat: null | string = null) =>
  hpcFixtureJob(id, { chat, ended: '2026-12-23T10:00:00', phase: 'ended', state })

const failure = (key: string, patch: Partial<AttentionJob> = {}): AttentionJob => ({
  chat: null,
  key,
  place: 'hpc',
  state: 'failed',
  ...patch
})

describe('the jobs that count', () => {
  test('on the HPC: those that run, and those that ended in a failure', () => {
    const jobs = hpcAttentionJobs([
      hpcFixtureJob('1'),
      hpcFixtureJob('2', { phase: 'waiting', state: 'PENDING' }),
      ended('3', 'COMPLETED'),
      ended('4', 'CANCELLED'),
      ended('5', 'OUT_OF_MEMORY'),
      ended('6', 'TIMEOUT')
    ])

    expect(jobs.map(job => [job.key.split(':')[1], job.state])).toEqual([
      ['1', 'running'],
      ['5', 'failed'],
      ['6', 'failed']
    ])
  })

  test("on Expedition: the runs its page counts as running and failed, with the job's chat", () => {
    const run = (id: string, state: string) => ({ ended_at: null, id, started_at: null, state }) as never

    const jobs = expeditionAttentionJobs({
      jobs: [
        {
          chat: 'chat-1',
          id: 'job-1',
          project_id: 'project-1',
          runs: [run('a', 'scheduling'), run('b', 'running'), run('c', 'succeeded'), run('d', 'timed_out')]
        } as never,
        { id: 'job-2', project_id: 'project-1', runs: [run('e', 'failed'), run('f', 'stopped')] } as never,
        { id: 'job-3', project_id: 'project-1' } as never
      ]
    })

    expect(placeCounts('expedition', jobs, readFailures(NO_FAILURES, 'expedition', jobs))).toEqual({
      failed: 2,
      running: 2
    })
    expect(jobs.map(job => job.chat)).toEqual(['chat-1', 'chat-1', 'chat-1', null])
  })
})

describe('seen and unseen', () => {
  test('a failure is unseen until it is seen, and stays seen when the list is read again', () => {
    const jobs = hpcAttentionJobs([ended('1', 'FAILED')])
    const unseen = readFailures(NO_FAILURES, 'hpc', jobs)

    expect(unseen.unseen).toHaveLength(1)
    expect(readFailures(unseen, 'hpc', jobs)).toBe(unseen)

    const seen = seeFailures(unseen, job => job.place === 'hpc')

    expect(seen.unseen).toEqual([])
    expect(readFailures(seen, 'hpc', jobs)).toBe(seen)
    expect(seeFailures(seen, () => true)).toBe(seen)
  })

  test('a requeued job that fails again is another failure', () => {
    const seen = seeFailures(readFailures(NO_FAILURES, 'hpc', hpcAttentionJobs([ended('1', 'FAILED')])), () => true)
    const again = hpcAttentionJobs([{ ...ended('1', 'FAILED'), ended: '2026-12-23T12:00:00' }])

    expect(readFailures(seen, 'hpc', again).unseen).toHaveLength(1)
  })

  test("one place's list leaves the other's failures alone, and drops its own that are gone from it", () => {
    const kept = { seen: [], unseen: [failure('a'), failure('b', { place: 'expedition' })] }

    expect(readFailures(kept, 'hpc', []).unseen.map(job => job.key)).toEqual(['b'])
  })

  test('the seen keys do not grow without end', () => {
    const kept = { seen: Array.from({ length: SEEN_KEPT }, (_, i) => `old-${i}`), unseen: [failure('new')] }
    const { seen } = seeFailures(kept, () => true)

    expect(seen).toHaveLength(SEEN_KEPT)
    expect(seen[0]).toBe('new')
  })
})

describe("a page's row", () => {
  test.each([
    ['nothing before setup', { failed: 2, ready: false, running: 1 }, null],
    ['nothing when nothing runs', { failed: 0, ready: true, running: 0 }, null],
    ['the running count', { failed: 0, ready: true, running: 3 }, { text: '3 running', tone: 'quiet' }],
    ['a failure in place of it', { failed: 1, ready: true, running: 3 }, { text: '1 failed', tone: 'danger' }]
  ] as const)('%s', (_name, counts, expected) => {
    expect(placeStatus(counts)).toEqual(expected)
  })
})

describe("the connection's note on a page's row", () => {
  const counts = { failed: 0, ready: true, running: 0 }

  test.each([
    ['not_connected', 'Not connected'],
    ['lost', 'Not connected'],
    ['paused', 'Agent paused'],
    ['connecting', undefined],
    ['connected', undefined]
  ] as const)('HPC %s: %s', (state, text) => {
    expect(hpcNote(state)?.text).toBe(text)
  })

  test.each([
    ['refused', false, 'Key refused'],
    ['unreachable', true, 'Not connected'],
    ['connected', true, 'Agent paused'],
    ['connected', false, undefined],
    ['checking', false, undefined]
  ] as const)('Expedition %s, paused %s: %s', (state, paused, text) => {
    expect(expeditionNote(state, paused)?.text).toBe(text)
  })

  test('comes after a failure, before the running count and a warning, and never before setup', () => {
    const note = hpcNote('paused')

    expect(placeStatus({ ...counts, failed: 1, note, running: 2 })?.text).toBe('1 failed')
    expect(placeStatus({ ...counts, note, running: 2, warning: 'Key expires' })?.text).toBe('Agent paused')
    expect(placeStatus({ ...counts, running: 2, warning: 'Key expires' })?.text).toBe('2 running')
    expect(placeStatus({ ...counts, warning: 'Key expires' })).toEqual({ text: 'Key expires', tone: 'warning' })
    expect(placeStatus({ ...counts, note, ready: false, warning: 'Key expires' })).toBeNull()
  })
})

describe("a chat's row", () => {
  const failed = { failed: 'hpc', running: ['expedition'] } as const
  const running = { failed: null, running: ['hpc'] } as const

  test.each([
    ['needs-input', failed, 'waiting'],
    ['working', failed, 'failed'],
    ['working', running, 'working'],
    ['stalled', running, 'working'],
    ['background', running, 'working'],
    ['unread', running, 'job-running'],
    ['idle', running, 'job-running'],
    ['unread', undefined, 'unread'],
    ['idle', undefined, null],
    ['draft', undefined, null]
  ] as const)('%s with %o shows %s', (dot, jobs, mark) => {
    expect(chatRowMark(dot, jobs)).toBe(mark)
  })

  test('its jobs are found under every id of the chat, a seen failure is not', () => {
    const jobs: AttentionJob[] = [
      { chat: 'tip', key: '1', place: 'expedition', state: 'running' },
      { chat: 'tip', key: '2', place: 'expedition', state: 'running' },
      { chat: 'tip', key: '3', place: 'hpc', state: 'running' },
      failure('4', { chat: 'other' }),
      { chat: null, key: '5', place: 'hpc', state: 'running' }
    ]

    const chats = jobsByChat(jobs, { seen: ['4'], unseen: [] }, chat => (chat === 'tip' ? ['tip', 'root'] : [chat]))

    expect(chats).toEqual({
      root: { failed: null, running: ['expedition', 'hpc'] },
      tip: { failed: null, running: ['expedition', 'hpc'] }
    })
    expect(jobsByChat(jobs, { seen: [], unseen: [jobs[3]!] }, chat => [chat]).other).toEqual({
      failed: 'hpc',
      running: []
    })
  })
})
