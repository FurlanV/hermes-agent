// F39 slice 05: the rows of the Compute tab. Each state a job can have, what comes next, the worst case in words, and
// which jobs are in the table: those of the tickets, those of the project's chats and those started by hand.
import { describe, expect, test } from 'vitest'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'
import { PROJECT_LEVELS } from '../../../electron/athena/project-rule-types'
import type { ProjectJob } from '../folders/project-running'

import { COMPUTE_TEXT, connectionWords, jobRows, LEVEL_WORDS, levelSentence, worstRowWords } from './compute-words'
import { asksToMove, lastRun, noFix, notFromHere, outOfMemory, proposed, toCheck, twoFixes, working } from './work-fixture'
import { jobValues, type WorkItem } from './work-types'

const NOW = new Date(2026, 11, 30, 15, 0).getTime()

const live = (over: Partial<HpcViewJob>): HpcViewJob => ({
  account: 'lab',
  array: false,
  athena: true,
  chat: null,
  elapsed: '1:05:00',
  ended: '',
  id: '4104',
  name: 'count.sh',
  nodes: '1',
  partition: 'short',
  phase: 'running',
  reason: '',
  state: 'RUNNING',
  timeLimit: '6:00:00',
  ...over
})

const rows = (items: WorkItem[], over: Partial<Parameters<typeof jobRows>[0]> = {}) =>
  jobRows({ chatJobs: [], hpcJobs: [], inFolders: [], items, level: 'asks', now: NOW, ...over })

const row = (item: WorkItem, over: Partial<Parameters<typeof jobRows>[0]> = {}) => rows([item], over)[0]!

const runningNow = (over: Partial<WorkItem['runs'][number]> = {}): WorkItem => {
  const item = working()

  return { ...item, runs: [{ ...item.runs[0]!, state: 'running', ...over }, ...item.runs.slice(1)] }
}

describe('the state of a job and what comes next', () => {
  test('one that waits, and one that runs with the time used of the time it asked for', () => {
    expect(row(working())).toMatchObject({ look: 'waiting', next: 'It ends, and you look at it', state: 'Waiting in the queue' })
    expect(row(runningNow(), { hpcJobs: [live({})] })).toMatchObject({ look: 'running', state: 'Running, 1 h 5 min of 8 h' })
    // No list of the cluster's, or an array, whose times are one task's.
    expect(row(runningNow()).state).toBe('Running')
    const array = runningNow({ asked_for: { ...working().runs[0]!.asked_for, array: '0-9' } })
    expect(row(array, { hpcJobs: [live({ array: true })] }).state).toBe('Running')
  })

  test('one that ended', () => {
    const endedAt = (days: number) => ({
      ...toCheck(),
      runs: [{ ...toCheck().runs[0]!, ended_at: NOW / 1000 - days * 86_400 }]
    })

    expect(row(endedAt(0))).toMatchObject({ look: 'completed', next: 'You check the result', state: 'Finished today' })
    expect(row(endedAt(1)).state).toBe('Finished yesterday')
    expect(row(endedAt(5)).state).toMatch(/^Finished .*25/)
    expect(row(toCheck()).state).toBe('Finished')
    expect(row(toCheck(null)).state).toBe('Ended, result not known')
    expect(row({ ...toCheck(), ask: null, status: 'done' }).next).toBe('Nothing more')
  })

  test('one that stopped, with a fix and without one', () => {
    expect(row(outOfMemory())).toMatchObject({ look: 'failed', next: 'You choose a fix', state: 'Stopped, out of memory' })
    expect(row(noFix())).toMatchObject({ next: 'You decide what now', state: 'Stopped, with an error' })
    expect(row(twoFixes()).state).toContain('2 out of memory')
  })

  test('one whose Submit nobody confirmed is never said to run', () => {
    expect(row(lastRun('intended'))).toMatchObject({ look: 'waiting', next: 'Athena asks the HPC', state: 'Checking whether this was submitted' })
    expect(row(lastRun('unknown'))).toMatchObject({
      next: 'You say whether it was submitted',
      state: 'Not known whether this was submitted'
    })
  })

  test('a planned one has a row too, with what it would ask for', () => {
    expect(row(proposed())).toEqual({
      key: 'w_proposed',
      link: { item: 'w_proposed' },
      look: null,
      next: 'You start it, or close it',
      note: null,
      place: 'HPC',
      state: 'Planned',
      title: 'fit.sh',
      worst: '6 hours, no GPU'
    })
  })

  test('where Athena only suggests, the end of a job is a question', () => {
    expect(row(working(), { level: 'suggests' }).next).toBe('It ends, and Athena asks to move it')
    expect(row(asksToMove(), { level: 'suggests' }).next).toBe('You say whether it moves')
  })

  test('a ticket without a job is not in the table', () => {
    expect(rows([{ ...outOfMemory(), runs: [] }])).toEqual([])
  })
})

test('the worst case is the time limit, each for an array, with the GPUs', () => {
  const values = (over: object) => jobValues({ cpus_per_task: 4, gpus: 0, memory: '1G', tasks: 1, time: '03:00:00', ...over })

  expect(worstRowWords(values({}))).toBe('3 hours, no GPU')
  expect(worstRowWords(values({ array: '1-9' }))).toBe('3 hours each, no GPU')
  expect(worstRowWords(values({ gpus: 1, time: '12:00:00' }))).toBe('12 hours on 1 GPU')
  expect(worstRowWords(values({ gpus: 2 }))).toBe('3 hours on 2 GPUs')
  expect(worstRowWords(null)).toBe(COMPUTE_TEXT.noLimit)
})

describe('the jobs that no ticket has', () => {
  const fromChat: ProjectJob = { chat: 's9', key: 'hpc:4300', name: 'plot', place: 'hpc', time: '12 min so far', waiting: false }

  test('one that a chat started says so and opens the chat', () => {
    const [only] = rows([], { chatJobs: [fromChat], hpcJobs: [live({ id: '4300', name: 'plot' })] })

    expect(only).toMatchObject({
      link: { chat: 's9' },
      note: 'From a chat',
      state: 'Running, 12 min so far',
      worst: '6 hours'
    })
  })

  test('one started by hand in the project’s folder is marked so; one elsewhere, or of Athena, is not there', () => {
    const hand = live({ athena: false, id: '4400', name: 'by-hand' })
    const elsewhere = live({ athena: false, id: '4401' })
    const ours = live({ id: '4402' })
    const over = live({ athena: false, id: '4403', phase: 'ended', state: 'COMPLETED' })
    const all = rows([], { hpcJobs: [hand, elsewhere, ours, over], inFolders: ['4400', '4402', '4403'] })

    expect(all.map(({ note, title }) => [title, note])).toEqual([['by-hand', 'Started by hand, job 4400']])
    expect(all[0]!.next).toBe('Athena leaves it alone')
  })

  test('a job of a ticket is said once, by its ticket', () => {
    const own = { ...fromChat, key: 'hpc:4104' }

    expect(
      rows([working()], { chatJobs: [own], hpcJobs: [live({ athena: false })], inFolders: ['4104'] }).map(({ key }) => key)
    ).toEqual(['w_working'])
  })
})

describe('a job that was not started from here', () => {
  const byHand = live({ athena: false, id: '4711', name: 'sweep.sh' })
  const inList = { hpcJobs: [byHand], inFolders: ['4711'] }

  test('is there once, by its ticket, while nobody has said whose it is', () => {
    expect(rows([notFromHere({ tasks: 12 })], inList)).toEqual([
      {
        key: 'w_foreign',
        link: { item: 'w_foreign' },
        look: 'running',
        next: 'You say what it is',
        note: 'Not started from here, job 4711',
        place: 'HPC',
        state: 'Running',
        title: 'sweep.sh',
        worst: '6 hours each'
      }
    ])
    expect(row(notFromHere({ state: 'waiting', time_limit: null }))).toMatchObject({ look: 'waiting', worst: 'No limit known' })
    expect(row(notFromHere({ end_state: 'TIMEOUT', state: 'ended' }))).toMatchObject({ look: 'failed', state: 'Timed out' })
  })

  test('is one started by hand once the user said that it is theirs', () => {
    const mine = notFromHere({}, { ask: null, status: 'done' })

    expect(rows([mine], inList)).toMatchObject([{ next: 'Athena leaves it alone', note: 'Started by hand, job 4711' }])
    expect(rows([mine])).toEqual([])
  })

  test('that was cancelled is only said to be so by Slurm', () => {
    const cancelled = (job: Parameters<typeof notFromHere>[0], status: string) =>
      row(notFromHere({ cancel: 'cancelled', ...job }, { ask: null, status }), inList)

    expect(cancelled({}, 'working')).toMatchObject({ next: 'Slurm ends it, as you asked', state: 'Running' })
    expect(cancelled({ end_state: 'CANCELLED', state: 'ended' }, 'done')).toMatchObject({ next: 'Nothing more', state: 'Cancelled' })
  })
})

test('what is not over comes first, then what needs the user, then what is done', () => {
  const done: WorkItem = { ...toCheck(), ask: null, id: 'w_done', status: 'done' }

  expect(rows([done, proposed(), working(), runningNow()].map((item, at) => ({ ...item, title: `${at}` }))).map(({ title }) => title)).toEqual(
    ['3', '2', '1', '0']
  )
})

describe('the words', () => {
  test('of each level, in a sentence too', () => {
    expect(PROJECT_LEVELS.map(level => LEVEL_WORDS[level])).toEqual(['Only suggests', 'Prepares, then asks', 'Runs small jobs'])
    expect(levelSentence('asks')).toBe('prepares, then asks')
  })

  test('of the connections name the user, and no place the role does not have', () => {
    const expedition = { baseUrl: 'https://workbench.example.org', key: { canSave: true, saved: true } }

    expect(connectionWords({ expedition, hpc: 'connected' }, 'researcher1', 'read')).toBe(
      'HPC connected as researcher1. Expedition connected, read only.'
    )
    expect(connectionWords({ expedition, hpc: 'connected' }, 'researcher1', 'full')).toBe(
      'HPC connected as researcher1. Expedition connected.'
    )
    expect(connectionWords({ expedition: null, hpc: 'not_connected' }, null, 'read')).toBe('HPC not connected.')
    expect(connectionWords({ expedition: null, hpc: 'off' }, null, 'read')).toBe('')
  })
})
