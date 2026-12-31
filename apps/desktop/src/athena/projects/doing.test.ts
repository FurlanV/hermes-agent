// F39 slice 06: what is in "Athena, meanwhile", in which order, and how long a job has run by the list of the HPC page.
import { describe, expect, test } from 'vitest'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'
import type { ProjectJob } from '../folders/project-running'
import type { HpcJobsView } from '../managed/hpc-jobs-view'
import { hpcJobKey } from '../managed/job-output-seen'

import { doingNow } from './doing'
import { jobClock } from './job-clock'
import { lastRun, outOfMemory, question, ticket, working } from './work-fixture'
import type { WorkItem } from './work-types'

const NOW = 1_800_000_000_000

const listed = (over: Partial<HpcViewJob> = {}): HpcViewJob => ({
  account: 'lab',
  array: false,
  athena: true,
  chat: null,
  elapsed: '02:00:00',
  ended: '',
  id: '4104',
  name: 'count.sh',
  nodes: '1',
  partition: 'all',
  phase: 'running',
  reason: '',
  state: 'RUNNING',
  timeLimit: '08:00:00',
  ...over
})

const view = (jobs: HpcViewJob[], over: Partial<HpcJobsView> = {}): HpcJobsView => ({
  accountingRead: true,
  at: NOW,
  failure: null,
  jobs,
  loading: false,
  queueRead: true,
  ...over
})

const running = (over: Partial<WorkItem> = {}): WorkItem => {
  const item = working()

  return { ...item, runs: [{ ...item.runs[0]!, state: 'running' }, item.runs[1]!], ...over }
}

const chatJob = (over: Partial<ProjectJob> = {}): ProjectJob => ({
  chat: 'chat-9',
  key: hpcJobKey('5001'),
  name: 'sort.sh',
  place: 'hpc',
  time: '12 min so far',
  waiting: false,
  ...over
})

const doing = (items: WorkItem[], over: Partial<Parameters<typeof doingNow>[0]> = {}) =>
  doingNow({ items, jobs: [], now: NOW, since: null, view: view([]), ...over })

describe('how long a job has run', () => {
  const run = { job_id: '4104' }

  test('is counted on from when the list was read, and its time limit says when it ends at the latest', () => {
    expect(jobClock(run, view([listed()], { at: NOW - 600_000 }), NOW)).toEqual({
      endsBy: NOW - 600_000 + 6 * 3_600_000,
      ran: 7200 + 600
    })
    expect(jobClock(run, view([listed({ timeLimit: 'UNLIMITED' })]), NOW)).toEqual({ endsBy: null, ran: 7200 })
  })

  test('is not known without the list, before it runs, or for an array', () => {
    const unknown = { endsBy: null, ran: null }

    expect(jobClock(run, view([]), NOW)).toEqual(unknown)
    expect(jobClock(run, view([listed()], { failure: 'failed' }), NOW)).toEqual(unknown)
    expect(jobClock(run, view([listed({ phase: 'waiting' })]), NOW)).toEqual(unknown)
    expect(jobClock(run, view([listed({ array: true })]), NOW)).toEqual(unknown)
  })
})

describe('the list', () => {
  test('has what runs first, then what waits, and what waits for the user last', () => {
    const items = [
      outOfMemory(),
      { ...working(), id: 'w_queued', title: 'queued.sh' },
      { ...lastRun('unknown'), id: 'w_unknown', title: 'unknown.sh' },
      running(),
      ticket({ group: 'in_work', id: 'w_plan', status: 'planning', title: 'A plan' }),
      question()
    ]

    expect(doing(items).map(({ id, runs }) => [id, runs])).toEqual([
      ['w_working', true],
      ['w_queued', false],
      ['w_unknown', false],
      ['w_plan', true],
      ['w_memory', false]
    ])
    expect(doing(items).at(-1)!.words).toBe('Waits for your go-ahead.')
  })

  test('says that a job is being cancelled, and never that it is', () => {
    const undo = { answer: null, ask: 'a_1', asked: true, at: 1, event_id: 1, from: 'needs_you', job: 'running' as const, kind: 'run', label: null, refused: null, run: '0000000000000004', to: 'working' }

    expect(doing([running({ undo })])[0]).toMatchObject({ runs: true, words: expect.stringContaining('is being cancelled') })
  })

  test('has the jobs of chats, and one that belongs to a ticket once', () => {
    const jobs = [chatJob(), chatJob({ key: hpcJobKey('4104'), name: 'count.sh' }), chatJob({ key: 'e', place: 'expedition', waiting: true, time: 'waiting to start' })]

    expect(doing([running()], { jobs }).map(({ title, words }) => [title, words])).toEqual([
      ['count.sh', 'Running on HPC.'],
      ['sort.sh', 'HPC, 12 min so far.'],
      ['sort.sh', 'Expedition, waiting to start.']
    ])
  })

  test('has a ticket that came free since the user was there, and none from before', () => {
    const free = ticket({ group: 'ready', id: 'w_free', status: 'backlog', title: 'Next', unblocked: { at: 500, why: 'P1 is done' } })

    expect(doing([free], { since: 400 }).map(({ words }) => words)).toEqual(['Unblocked: P1 is done.'])
    expect(doing([free], { since: 600 })).toEqual([])
    expect(doing([{ ...free, group: 'blocked' }], { since: 400 })).toEqual([])
  })
})
