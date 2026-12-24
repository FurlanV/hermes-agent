// F37 slice 20: which tool calls started a job, by the id in the call's result.
import { describe, expect, test } from 'vitest'

import { jobCallOf } from './job-calls'
import { expeditionCallFixture, hpcCallFixture } from './job-card-fixture'

describe('jobCallOf', () => {
  test('a submitted HPC job, with what the user agreed to', () => {
    expect(jobCallOf(hpcCallFixture())).toEqual({
      id: '4103',
      key: 'hpc:4103',
      limit: 7200,
      memory: '8G',
      name: 'annotate.sh',
      run: null,
      tasks: null,
      where: 'hpc'
    })
    expect(jobCallOf(hpcCallFixture('4104', {}, { array: '0-23' }))?.tasks).toBe(24)
  })

  test('a started Expedition run', () => {
    expect(jobCallOf(expeditionCallFixture())).toMatchObject({
      key: 'expedition:project-1/job-7/run-3',
      limit: 14_400,
      name: 'fit-model',
      where: 'expedition'
    })
    expect(jobCallOf(expeditionCallFixture({ status: 'run_started' }))).not.toBeNull()
  })

  test('a call through the gateway, and a result already read', () => {
    const call = hpcCallFixture()

    expect(jobCallOf({ ...call, args: { arguments: call.args, name: call.toolName }, toolName: 'tool_call' })?.id).toBe(
      '4103'
    )
    expect(jobCallOf({ ...call, result: JSON.parse(call.result) })?.id).toBe('4103')
  })

  test('any other call and any other answer is no job', () => {
    expect(jobCallOf({ ...hpcCallFixture(), result: undefined })).toBeNull()
    expect(jobCallOf({ ...hpcCallFixture(), result: 'error: no answer' })).toBeNull()
    expect(jobCallOf({ ...hpcCallFixture(), toolName: 'terminal' })).toBeNull()
    expect(jobCallOf(hpcCallFixture('4103', { status: 'declined' }))).toBeNull()
    expect(jobCallOf(hpcCallFixture('', {}))).toBeNull()
    expect(jobCallOf(expeditionCallFixture({ run_id: undefined, status: 'run_not_started' }))).toBeNull()
  })
})
