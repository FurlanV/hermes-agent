// F39 slice 01: the words of a ticket. Every refusal of main has a sentence of its own that says what to do.
import { describe, expect, test } from 'vitest'

import { asksForWords, cancelRefusal, candidateWords, memoryWords, NEEDS_YOU_TEXT, settleRefusal, submitRefusal, TICKET_TEXT, ticketState, worstCaseWords } from './words'
import { lastRun, outOfMemory, toCheck, working } from './work-fixture'
import { jobValues, type SubmitRefusal } from './work-types'

const job = (over: Record<string, null | number | string> = {}) =>
  jobValues({ cpus_per_task: 4, gpus: 0, memory: '16G', tasks: 1, time: '02:00:00', ...over })!

describe('what a job asks for', () => {
  test('memory in the unit a person would say', () => {
    expect([500, 1024, 1536, 131_072].map(memoryWords)).toEqual(['500 MB', '1 GB', '1.5 GB', '128 GB'])
  })

  test('GPUs, scratch and several tasks are named', () => {
    expect(asksForWords(job({ gpus: 1, tasks: 2 }))).toBe('16 GB, 8 CPUs, 1 GPU')
    expect(asksForWords(job({ cpus_per_task: 1, scratch: '100G' }))).toBe('16 GB, 1 CPU, no GPU, 100 GB of local scratch')
  })

  test('the worst case, also for a limit that is not whole hours', () => {
    expect(worstCaseWords(job({ time: '01:00:00', cpus_per_task: 1 }))).toBe('1 hour, 1 CPU hour')
    expect(worstCaseWords(job({ time: '01:30:00' }))).toBe('1 h 30 min, 6 CPU hours')
    expect(worstCaseWords(job({ array: '1-7', time: '03:00:00' }))).toBe('3 hours each, 84 CPU hours')
  })
})

test('the state of a ticket has words and a mark', () => {
  expect(ticketState(outOfMemory())).toEqual({ look: 'waiting', text: 'Needs you' })
  expect(ticketState(working())).toEqual({ look: 'running', text: 'Working, queued on HPC' })
  expect(ticketState({ ...toCheck(), status: 'done' })).toEqual({ look: 'completed', text: 'Done' })
  expect(ticketState({ ...toCheck(), status: 'a_later_word' })).toEqual({ look: null, text: 'a_later_word' })
})

test('a run that nobody has confirmed is told before the state of the ticket', () => {
  expect(ticketState(lastRun('intended'))).toEqual({ look: 'waiting', text: 'Checking whether this was submitted' })
  expect(ticketState(lastRun('unknown'))).toEqual({ look: 'waiting', text: 'Not known whether this was submitted' })
  expect(ticketState(lastRun('not_submitted')).text).toBe('Needs you')
})

test('a job that it could be, in words; what is not known is left out', () => {
  const job = { elapsed: '4:10', jobId: '4211', name: 'align.sh', partition: 'short', state: 'RUNNING' }

  expect(candidateWords(job)).toBe('align.sh, running, 4 min, short')
  expect(candidateWords({ ...job, elapsed: '0:00', partition: '', state: 'PENDING' })).toBe('align.sh, waiting')
})

test('the user’s word for a run that was not taken says why; one that settled it says nothing here', () => {
  for (const status of ['not_submitted', 'not_unknown'] as const) {
    expect(settleRefusal({ status })).toBeNull()
  }

  expect(settleRefusal({ jobId: '1', status: 'submitted' })).toBeNull()
  expect(settleRefusal({ reason: 'not_signed_in', status: 'not_connected' })).toMatch(/Connect/)

  for (const status of [
    'bad_request',
    'failed',
    'known_job',
    'no_answer',
    'not_found',
    'other_user',
    'slurm_unavailable',
    'unknown_run'
  ] as const) {
    expect(settleRefusal({ status })).toMatch(/\.$/)
  }
})

test('the user`s word that could not be written on the cluster', () => {
  expect(settleRefusal({ message: 'No space left on device.', status: 'not_recorded', where: 'cluster' })).toMatch(
    /home on the HPC: No space left on device\. Nothing changed\./
  )
})

test('the time that "Needs you" takes', () => {
  expect([5, 60, 95].map(NEEDS_YOU_TEXT.total)).toEqual(['About 5 min', 'About 1 h', 'About 1 h 35 min'])
})

test('the number of fixes', () => {
  expect([1, 2, 3].map(TICKET_TEXT.ways)).toEqual(['One way to fix it', 'Two ways to fix it', '3 ways to fix it'])
})

describe('a refused Submit', () => {
  const script = '/hpf/projects/lab/align.sh'

  const REFUSALS: readonly (readonly [SubmitRefusal, RegExp, ReturnType<typeof submitRefusal>['action']])[] = [
    [{ jobId: '7', since: new Date().toISOString(), status: 'already_running' }, /^Already running since .*, as job 7\./, undefined],
    [{ since: new Date().toISOString(), status: 'checking', token: '0' }, /still checks .* Nothing more was submitted/, undefined],
    [{ message: 'No space left on device.', status: 'not_recorded', where: 'cluster' }, /home on the HPC: No space left on device\. Nothing/, undefined],
    [{ message: '', status: 'not_recorded', where: 'computer' }, /on this computer\. Nothing was submitted/, undefined],
    [{ message: 'It is damaged: /x/runs.json. Move it.', record: 'damaged', status: 'not_recorded', where: 'computer' }, /^Nothing was submitted\. It is damaged: \/x\/runs\.json\. Move it\.$/, 'hpc'],
    [{ message: 'Update Athena.', record: 'newer', status: 'not_recorded', where: 'computer' }, /^Nothing was submitted\. Update Athena\.$/, undefined],
    [{ script, sha256: '', status: 'script_changed' }, /changed since the last run\. Nothing was submitted/, undefined],
    [{ problem: 'changing', script, status: 'script_refused' }, /kept changing/, 'chat'],
    [{ problems: { memory: 'invalid' }, status: 'invalid' }, /does not take these numbers/, undefined],
    [{ status: 'no_folder' }, /have not let Athena work in/, 'chat'],
    [{ reason: 'not_signed_in', status: 'not_connected' }, /is not connected/, 'connect'],
    [{ reason: 'connection_lost', status: 'not_connected' }, /was lost/, 'connect'],
    [{ reason: 'unreachable', status: 'not_connected' }, /did not answer/, 'connect'],
    [{ reason: 'not_configured', status: 'not_connected' }, /is not set up/, 'hpc'],
    [{ reason: 'host_key_unknown', status: 'not_connected' }, /right server/, undefined],
    [{ reason: 'host_key_mismatch', status: 'not_connected' }, /right server/, undefined],
    [{ status: 'paused' }, /paused/, 'hpc'],
    [{ exit_code: 1, message: 'Memory is too large.', status: 'refused_by_cluster' }, /: Memory is too large\. Change/, undefined],
    [{ exit_code: 1, message: '', status: 'submit_failed' }, /^Slurm did not take the job\./, undefined],
    [{ status: 'scratch_unavailable' }, /local scratch/, 'chat'],
    [{ status: 'slurm_not_trusted' }, /only its administrators can change.* Ask the person who manages Athena .*where Slurm’s programs are.*which account/, undefined],
    [{ problem: 'not_a_file', script, status: 'script_refused' }, /not there any more/, 'chat'],
    [{ problem: 'denied_path', script, status: 'script_refused' }, /administrator/, 'chat'],
    [{ options: ['--mem'], problem: 'sbatch_lines', script, status: 'script_refused' }, /: --mem\./, 'chat'],
    [{ problems: {}, status: 'session_refused' } as unknown as SubmitRefusal, /not allowed any more/, 'chat'],
    [{ exit_code: 1, output: '', status: 'session_setup_failed' }, /setup commands/, 'chat'],
    [{ status: 'start_folder_missing', working_directory: '/hpf/gone' }, /\/hpf\/gone is not on the HPC/, 'chat'],
    [{ status: 'unknown_run' }, /no longer has the record/, 'chat'],
    [{ status: 'busy' }, /Try again/, undefined],
    [{ status: 'too_many' }, /Try again/, undefined],
    [{ status: 'failed_to_start' }, /Try again/, undefined],
    [{ status: 'bad_request' }, /Try again/, undefined]
  ]

  test.each(REFUSALS)('%o', (refusal, words, action) => {
    const said = submitRefusal(refusal)

    expect(said.text).toMatch(words)
    expect(said.action).toBe(action)
    expect(said.text).not.toContain('_')
  })

  test('whether the job was taken is not known: it sends the user to look, and does not say "nothing was submitted"', () => {
    for (const status of ['submit_unknown', 'no_answer'] as const) {
      expect(submitRefusal({ status })).toMatchObject({ action: 'hpc' })
      expect(submitRefusal({ status }).text).not.toMatch(/nothing was submitted/i)
    }
  })
})

test('a job that was not cancelled says why; one that was says nothing here', () => {
  expect(cancelRefusal({ status: 'cancelled' })).toBeNull()
  expect(cancelRefusal({ state: 'TIMEOUT', status: 'already_ended' })).toMatch(/^The job has already ended \(.+\)\.$/)
  expect(cancelRefusal({ message: 'Access denied', status: 'failed' })).toContain('Access denied')

  for (const status of ['bad_request', 'no_answer', 'not_found', 'other_user', 'slurm_unavailable', 'unknown_run'] as const) {
    expect(cancelRefusal({ status })).toMatch(/\.$/)
  }
})
