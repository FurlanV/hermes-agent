// F39 slice 18: the words of a job on Expedition: its size, its longest time, each end and each failure.
import { describe, expect, test } from 'vitest'

import { expeditionRunKey } from '../managed/job-output-seen'

import { jobRows } from './compute-words'
import {
  endLook,
  endWord,
  expeditionProblem,
  expeditionSize,
  jobKeyOf,
  jobPlace,
  logProblem,
  mostOnExpedition,
  sizeWords,
  ticketJobs,
  timeoutWords,
  worstOnExpedition
} from './expedition-job'
import { outOfMemory, outThere } from './work-fixture'

const SIZE = { arguments: '', cpu: 2, gpu: 0, memory: 8, timeout: 30 }

describe('what it asks for', () => {
  test('is read from the workbench’s own names, and from nothing else', () => {
    expect(expeditionSize({ cpu: 2, gpu: 0, memory: 8, timeout: 30 })).toEqual(SIZE)
    expect(expeditionSize({ cpu: 1, memory: 2 })).toEqual({ arguments: '', cpu: 1, gpu: 0, memory: 2, timeout: null })
    expect(expeditionSize({ cpus_per_task: 4, memory: '8G', time: '02:00:00' })).toBeNull()
  })

  test('is said with its longest time', () => {
    expect(sizeWords(SIZE)).toBe('8 GB, 2 CPUs, no GPU')
    expect(sizeWords({ ...SIZE, cpu: 1, gpu: 1 })).toBe('8 GB, 1 CPU, 1 GPU')
    expect([30, 1, 60, 90, 120].map(timeout => timeoutWords({ ...SIZE, timeout }))).toEqual([
      '30 minutes', '1 minute', '1 hour', '90 minutes', '2 hours'
    ])
    expect(timeoutWords({ ...SIZE, timeout: null })).toBe('No time limit')
    expect(worstOnExpedition({ cpu: 2, gpu: 0, memory: 8, timeout: 10 })).toBe('10 minutes, no GPU')
    expect(worstOnExpedition({ cpu: 2, gpu: 2, memory: 8, timeout: 60 })).toBe('1 hour on 2 GPUs')
    expect(mostOnExpedition({ cpus: 0, gpus: 0, memoryMb: 0, minutes: 30 })).toBe('At most 30 minutes, as the plan says.')
    expect(mostOnExpedition({ cpus: 0, gpus: 0, memoryMb: 0, minutes: 0 })).toBeNull()
  })
})

test.each([
  ['COMPLETED', 'completed', 'Finished'],
  ['OUT_OF_MEMORY', 'failed', 'Out of memory'],
  ['CANCELLED', 'cancelled', 'Cancelled'],
  ['NOT_STARTED', 'failed', 'Did not start'],
  ['NO_RUNTIME', 'failed', 'Stopped, its runtime is not there'],
  ['QUOTA', 'failed', 'Stopped, over your quota'],
  ['SKIPPED', 'cancelled', 'Skipped']
])('the end %s has a mark and a word', (state, look, word) => {
  expect(endLook(state)).toBe(look)
  expect(endWord(state)).toBe(word)
})

test('each failure says what was not done and what to do about it', () => {
  const words = (['key_refused', 'no_key', 'not_configured', 'not_found', 'not_permitted', 'unreachable', 'workbench_error'] as const).map(
    failure => expeditionProblem(failure, 'Nothing was submitted.')
  )

  expect(words.every(({ text }) => text.startsWith('Nothing was submitted. '))).toBe(true)
  expect(new Set(words.map(({ text }) => text)).size).toBe(words.length)
  expect(words.filter(({ action }) => action === 'expedition')).toHaveLength(2)
  expect(words[0]!.text).toContain('It may have expired')
  expect(words[5]!.text).toContain('hospital’s network')
})

test('why there is no output is said in words of Expedition', () => {
  expect(logProblem({ status: 'not_kept' })).toContain('its runtime does not keep it')
  expect(logProblem({ status: 'file_missing' })).toContain('The output is not there')
  expect(logProblem({ failure: 'unreachable', status: 'expedition' })).toContain('Expedition did not answer')
  expect(logProblem({ status: 'no_answer' })).toBe('Athena could not read the output. Try again.')
})

test('a job is the same one in the lists of the HPC and of Expedition', () => {
  const known = ticketJobs([outOfMemory(), outThere()])

  expect(known.has(jobKeyOf({ key: expeditionRunKey({ jobId: 'job-7', projectId: 'pr-1', runId: 'run-3' }), place: 'expedition' }))).toBe(true)
  expect(known.has(jobKeyOf({ key: expeditionRunKey({ jobId: 'job-8', projectId: 'pr-1', runId: 'run-3' }), place: 'expedition' }))).toBe(false)
  expect(known.size).toBe(2)
  expect([jobPlace({ place: 'hpc' }), jobPlace({ place: 'expedition' })]).toEqual(['hpc', 'expedition'])
})

test('a chat’s job that is on a ticket is in the table once', () => {
  const job = (id: string) => ({
    chat: 'chat-1',
    key: expeditionRunKey({ jobId: id, projectId: 'pr-1', runId: 'run-3' }),
    name: 'fit.py',
    place: 'expedition' as const,
    time: '4 min so far',
    waiting: false
  })

  const rows = jobRows({ chatJobs: [job('job-7'), job('job-9')], hpcJobs: [], inFolders: [], items: [outThere()], level: 'asks' })

  expect(rows.map(({ note, place, title }) => [title, place, note ?? null])).toEqual([
    ['fit.py', 'Expedition', 'From a chat'],
    ['fit.py', 'Expedition', null]
  ])
})
