// F39 slice 18: each state of a run on the workbench, as the record of the projects' runs keeps it.
import { describe, expect, test } from 'vitest'

import type { ExpeditionWireRun } from './expedition-jobs'
import { followedRun } from './expedition-run-states'
import type { ProjectRun } from './project-run-types'

const NOW = Date.parse('2027-03-01T12:00:00Z')

const run = (more: Partial<ProjectRun> = {}) =>
  ({
    end: null,
    expedition: { projectId: 'aaaa-bbbb-cccc-dddd', projectName: 'Pipelines', runId: 'run1' },
    jobId: 'job1',
    place: 'expedition',
    state: 'submitted',
    token: '0123456789abcdef',
    usage: null,
    ...more
  }) as ProjectRun

const its = (state: ExpeditionWireRun['state'], more: Partial<ExpeditionWireRun> = {}): ExpeditionWireRun => ({
  ended_at: null,
  id: 'run1',
  started_at: null,
  state,
  ...more
})

describe('a run that is not over', () => {
  test.each([
    ['scheduling', 'submitted'],
    ['starting', 'submitted'],
    ['running', 'running'],
    ['stopping', 'running']
  ] as const)('%s is %s', (state, word) => {
    expect(followedRun(run({ state: 'submitted' }), its(state), NOW)).toMatchObject({ end: null, state: word })
  })

  test('a word nobody knows changes nothing, and the same news is no news', () => {
    const running = run({ state: 'running' })

    expect(followedRun(running, its('unknown'), NOW)).toBe(running)
    expect(followedRun(running, its('running'), NOW)).toBe(running)
  })
})

describe('a run that is over', () => {
  test.each([
    ['succeeded', undefined, 'COMPLETED'],
    ['stopped', undefined, 'CANCELLED'],
    ['timed_out', undefined, 'TIMEOUT'],
    ['skipped', undefined, 'SKIPPED'],
    ['failed', undefined, 'FAILED'],
    ['failed', 'out_of_memory', 'OUT_OF_MEMORY'],
    ['failed', 'quota', 'QUOTA'],
    ['failed', 'runtime_not_found', 'NO_RUNTIME']
  ] as const)('%s (%s) is %s', (state, kind, word) => {
    const failure = kind ? ({ kind, sentence: 'its words' }) : undefined

    expect(followedRun(run(), its(state, { failure }), NOW)).toMatchObject({
      end: { at: '2027-03-01T12:00:00.000Z', state: word },
      state: 'ended',
      usage: null
    })
    // A reason Athena has its own words for is not kept.
    expect(followedRun(run(), its(state, { failure }), NOW).end).not.toHaveProperty('reason')
  })

  test('how long it took, and the workbench’s own words where Athena has none', () => {
    const failure = { kind: 'other', reason: 'the image is broken' } as const
    const ended = its('failed', { ended_at: '2027-03-01T11:10:00Z', failure, started_at: '2027-03-01T11:00:00Z' })

    expect(followedRun(run(), ended, NOW)).toMatchObject({
      end: { endedAt: '2027-03-01T11:10:00.000Z', reason: 'the image is broken', state: 'FAILED' },
      usage: { elapsedSeconds: 600, maxRssMb: null }
    })
  })
})
