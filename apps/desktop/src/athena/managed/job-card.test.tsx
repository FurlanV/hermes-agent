// F37 slice 20: a job the agent started is a card in its chat.
// - It follows what is read already (the list of jobs, the overview of the workbench) and asks main for nothing
//   unless the user presses a button.
// - The last known state is kept on this computer, and the card says when it was read while it is not the current one.
// - "Ask Athena to fix it" writes in the message box and sends nothing.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubThreadEnvironment, stubThreadViewportSize, ThreadRuntime } from '@/components/assistant-ui/test-utils'
import { Thread } from '@/components/assistant-ui/thread'
import { fmtClock } from '@/lib/time'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { $clientConfig } from './client-config'
import { $expedition } from './expedition'
import { $expeditionOverview, $expeditionRunRead } from './expedition-view'
import { $hpcCluster } from './hpc-cluster'
import { resetHpcJobsView } from './hpc-jobs-view'
import { fakeHpcCluster, hpcFixtureJob, hpcFixtureSnapshot } from './hpc-view-fixture'
import { jobCallOf } from './job-calls'
import { JobCard } from './job-card'
import { expeditionCallFixture, hpcCallFixture, overviewFixture, readJobs, RUN_FIXTURE } from './job-card-fixture'
import { $jobLastLines } from './job-output-seen'
import { $jobRecords, installJobRecords, JOB_RECORDS_KEY } from './job-records'

stubThreadEnvironment()
stubThreadViewportSize()

const NAME = 'annotate-cohorts'

const job = (patch: Partial<HpcViewJob> = {}) => hpcFixtureJob('4103', { elapsed: '12:00', name: NAME, ...patch })

const snapshot = (row: 'off' | 'on' = 'on') => {
  const base = hpcFixtureSnapshot()

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { base_url: 'https://workbench.example.org', level: 'full' },
      features: { ...(base.config.features as object), F28: 'on', F37c: row }
    }
  }
}

const api = {
  hpcView: { jobCancel: vi.fn(), jobOutput: vi.fn(), jobs: vi.fn() },
  expeditionView: { output: vi.fn(), overview: vi.fn(), stop: vi.fn() }
}

const asked = () => [...Object.values(api.hpcView), ...Object.values(api.expeditionView)].flatMap(fn => fn.mock.calls)

async function signedIn(is: boolean) {
  const state = await fakeHpcCluster({ signedIn: is }).api.status()

  act(() => {
    if (!is) {
      resetHpcJobsView()
    }

    $hpcCluster.set(state)
  })
}

const show = (call = hpcCallFixture()) => render(<JobCard call={jobCallOf(call)!} />)
const card = () => screen.getByRole('group')

let uninstall = () => {}

beforeEach(async () => {
  Object.assign(window, { athenaDesktop: api })
  $clientConfig.set(snapshot())
  uninstall = installJobRecords()
  await signedIn(true)
})

afterEach(() => {
  cleanup()
  uninstall()
  resetHpcJobsView()
  $jobRecords.set({})
  $jobLastLines.set({})
  $expeditionOverview.set(null)
  $expeditionRunRead.set(null)
  $expedition.set(null)
  $hpcCluster.set(null)
  $clientConfig.set(null)
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('an HPC job', () => {
  test('its time is worded as before with the look off', () => {
    const { config, ...rest } = snapshot()

    $clientConfig.set({ ...rest, config: { ...config, features: { ...config.features, F37: 'off' } } } as never)
    show()
    act(() => readJobs([job()]))
    expect(card().textContent).toContain('HPC · job 4103 · 12 min, limit 2 h')
  })

  test('goes from submitted to waiting, running and finished, says each change once, and asks for nothing', () => {
    show()
    expect(card().textContent).toContain('annotate.sh')
    expect(card().textContent).toContain('Submitted')
    expect(screen.getByRole('status').textContent).toBe('')

    act(() => readJobs([job({ phase: 'waiting', reason: 'Priority', state: 'PENDING' })]))
    expect(card().textContent).toContain(`${NAME}HPC · job 4103 · reason: Priority`)
    expect(screen.getByRole('status').textContent).toBe(`${NAME}: Waiting`)
    // A job that waits has written nothing.
    expect(screen.queryByRole('button', { name: 'Output' })).toBeNull()
    screen.getByRole('button', { name: 'Cancel' })

    act(() => readJobs([job()], { at: Date.now() + 1 }))
    expect(card().textContent).toContain('HPC · job 4103 · 12 min so far, limit 2 h')
    expect(screen.getByRole('status').textContent).toBe(`${NAME}: Running`)
    expect(screen.queryByRole('progressbar')).toBeNull()
    screen.getByRole('button', { name: 'Output' })
    screen.getByRole('button', { name: 'Cancel' })

    // The same state again is not said again.
    const said = screen.getByRole('status').firstChild

    act(() => readJobs([job({ elapsed: '14:00' })], { at: Date.now() + 2 }))
    expect(card().textContent).toContain('14 min')
    expect(screen.getByRole('status').firstChild).toBe(said)

    act(() => readJobs([job({ elapsed: '00:47:00', phase: 'ended', state: 'COMPLETED' })], { at: Date.now() + 3 }))
    expect(card().textContent).toContain('HPC · job 4103 · took 47 min')
    expect(screen.getByRole('status').textContent).toBe(`${NAME}: Finished`)
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    screen.getByRole('button', { name: 'Output' })
    expect(asked()).toEqual([])
  })

  test('is right after the app was closed and opened again: the kept state first, then the one just read', () => {
    readJobs([job()])

    const stored = localStorage.getItem(JOB_RECORDS_KEY)

    expect(stored).toContain(NAME)
    // Only the state is kept: nothing of an output.
    expect(Object.keys(JSON.parse(stored!)['hpc:4103']).sort()).toEqual([
      'at',
      'elapsed',
      'limit',
      'name',
      'phase',
      'reason',
      'state'
    ])
    resetHpcJobsView()
    show()
    expect(card().textContent).toContain('Running')
    expect(card().textContent).toContain('Last read')

    act(() => readJobs([job({ phase: 'ended', state: 'COMPLETED' })], { at: Date.now() + 1 }))
    expect(card().textContent).toContain('Finished')
    expect(card().textContent).not.toContain('Last read')
  })

  test('signed out, it says what was last known and when that was read, and offers no act', async () => {
    const at = Date.now() - 60_000

    readJobs([job()], { at })
    await signedIn(false)
    show()
    expect(card().textContent).toContain('Running')
    expect(card().textContent).toContain(`Last read ${fmtClock.format(at)}. HPC is not connected`)
    expect(within(card()).queryAllByRole('button')).toEqual([])
  })

  test('a job no longer in the list keeps its last state, with its time; one main saw end says how', () => {
    readJobs([job()], { at: 1000 })
    show()
    act(() => readJobs([]))
    expect(card().textContent).toContain('Running')
    expect(card().textContent).toContain('Last read')

    act(() =>
      readJobs([], { at: Date.now() + 1, ended: [{ at: Date.now(), exitCode: '1:0', id: '4103', state: 'FAILED' }] })
    )
    expect(card().textContent).toContain('Failed')
    expect(card().textContent).toContain('It ended with exit code 1.')
  })

  test.each([
    [{ exitCode: '0:125', state: 'OUT_OF_MEMORY' }, 'It needed more memory than the 8G it asked for.'],
    [{ exitCode: '0:0', state: 'TIMEOUT' }, 'It reached its time limit of 2 h.'],
    [{ exitCode: '2:0', state: 'FAILED' }, 'It ended with exit code 2.'],
    [{ exitCode: '0:9', state: 'FAILED' }, 'It was stopped by signal 9 (killed).'],
    [{ state: 'NODE_FAIL' }, 'The cluster node it ran on failed.'],
    [{ state: 'FAILED' }, 'Slurm gave no exit code.']
  ])('that failed says why, without opening anything: %o', (end, why) => {
    readJobs([job({ elapsed: '00:47:00', phase: 'ended', ...end })])
    show()
    expect(card().textContent).toContain('stopped after 47 min')
    expect(card().textContent).toContain(why)
    screen.getByRole('button', { name: 'Full output' })
    expect(asked()).toEqual([])
  })

  test('shows the last line of an output the user opened, and keeps it nowhere', async () => {
    api.hpcView.jobOutput.mockResolvedValue({
      ok: true,
      text: 'loading\nslurmstepd: error: Detected 1 oom_kill event.\n\n',
      truncated: false
    })
    readJobs([job({ exitCode: '0:125', phase: 'ended', state: 'OUT_OF_MEMORY' })])
    show()
    expect(card().textContent).not.toContain('slurmstepd')
    fireEvent.click(screen.getByRole('button', { name: 'Full output' }))
    await screen.findByTestId('athena-hpc-job-output-text')
    expect(api.hpcView.jobOutput.mock.calls).toEqual([['4103']])
    expect(document.querySelector('[data-athena-job-card]')!.textContent).toContain(
      'slurmstepd: error: Detected 1 oom_kill event.'
    )
    expect(JSON.stringify(localStorage)).not.toContain('slurmstepd')
  })

  test('"Ask Athena to fix it" writes in the message box of its own chat, and sends nothing', async () => {
    const insert = vi.fn()
    const submit = vi.fn()

    window.addEventListener('hermes:composer-insert', insert)
    window.addEventListener('hermes:composer-submit', submit)
    readJobs([job({ exitCode: '1:0', phase: 'ended', state: 'FAILED' })])
    render(
      <div data-composer-target="tile:chat-2">
        <JobCard call={jobCallOf(hpcCallFixture())!} />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ask Athena to fix it' }))
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1))
    expect((insert.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({
      mode: 'block',
      target: 'tile:chat-2',
      text: `HPC job 4103 (${NAME}) failed. It ended with exit code 1.\nFind out why, and fix it.`
    })
    expect(submit).not.toHaveBeenCalled()
    expect(asked()).toEqual([])
    window.removeEventListener('hermes:composer-insert', insert)
    window.removeEventListener('hermes:composer-submit', submit)
  })

  test('"Cancel" asks first, as on the HPC page', async () => {
    api.hpcView.jobCancel.mockResolvedValue({ ok: true })
    api.hpcView.jobs.mockResolvedValue({ accountingRead: true, at: Date.now(), jobs: [], ok: true, queueRead: true })
    readJobs([job()])
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    screen.getByText('Cancel job 4103?')
    expect(api.hpcView.jobCancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }))
    await waitFor(() => expect(api.hpcView.jobCancel.mock.calls).toEqual([['4103']]))
  })
})

describe('24 jobs from one call', () => {
  const array = hpcCallFixture('4200', {}, { array: '1-24' })

  const tasks = [
    { count: 3, elapsed: '5:00', id: '4200_[22-24]', state: 'RUNNING' },
    ...Array.from({ length: 20 }, (_, index) => ({
      count: 1,
      elapsed: '00:04:00',
      id: `4200_${index + 1}`,
      state: 'COMPLETED'
    })),
    { count: 1, elapsed: '00:01:00', exitCode: '1:0', id: '4200_21', state: 'FAILED' }
  ]

  test('are one card with their counts, that opens to the list, the failed one first', () => {
    readJobs([hpcFixtureJob('4200', { array: true, name: NAME, tasks })])
    show(array)
    expect(card().textContent).toContain('HPC · job 4200 · 24 jobs: 20 finished, 3 running, 1 failed')
    expect(card().querySelector('[data-slot=athena-job-tag]')!.textContent).toBe('Running')
    expect(card().textContent).toContain('Job 21: It ended with exit code 1.')
    expect(screen.queryAllByRole('listitem')).toEqual([])

    const button = screen.getByRole('button', { name: 'Show the jobs' })

    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(screen.getAllByRole('listitem')).toHaveLength(22)
    expect(screen.getAllByRole('listitem')[0]!.textContent).toBe('21FailedStopped after 1 min')
  })

  test('what Slurm did not list is said, not guessed', () => {
    readJobs([hpcFixtureJob('4200', { array: true, tasks: tasks.slice(0, 11) })])
    show(array)
    expect(card().textContent).toContain('24 jobs: 10 finished, 3 running, 11 not read')
  })

  test('the full output is the failed one`s', async () => {
    api.hpcView.jobOutput.mockResolvedValue({ ok: true, text: 'no such file', truncated: false })
    readJobs([hpcFixtureJob('4200', { array: true, tasks })])
    show(array)
    fireEvent.click(screen.getByRole('button', { name: 'Full output' }))
    await screen.findByTestId('athena-hpc-job-output-text')
    expect(api.hpcView.jobOutput.mock.calls).toEqual([['4200_21']])
  })

  test('too old for the list, they are counted from how main saw the array end', () => {
    readJobs([], { ended: [{ at: Date.now(), id: '4200', state: '23 COMPLETED, 1 FAILED' }] })
    show(array)
    expect(card().textContent).toContain('24 jobs: 23 finished, 1 failed')
    expect(card().querySelector('[data-slot=athena-job-tag]')!.textContent).toBe('Failed')
  })
})

describe('an Expedition run', () => {
  const connected = () =>
    $expedition.set({ baseUrl: 'https://workbench', key: { saved: true } } as unknown as Parameters<
      typeof $expedition.set
    >[0])

  test('follows the overview, and says the workbench`s reason when it failed', () => {
    connected()
    $expeditionOverview.set(
      overviewFixture({ started_at: new Date(Date.now() - 720_000).toISOString(), state: 'running' })
    )
    show(expeditionCallFixture())
    expect(card().textContent).toContain('fit-modelExpedition · 12 min so far, limit 4 h')
    expect(card().textContent).toContain('Running')
    act(() =>
      $expeditionOverview.set(
        overviewFixture(
          {
            ended_at: new Date().toISOString(),
            failure: { kind: 'other', reason: 'No space left' } as never,
            started_at: new Date(Date.now() - 60_000).toISOString(),
            state: 'failed'
          },
          Date.now() + 10
        )
      )
    )
    expect(card().textContent).toContain('No space left')
    screen.getByRole('button', { name: 'Ask Athena to fix it' })
    expect(asked()).toEqual([])
  })

  test('says when it was read once that is long ago, and is read again when the user asks', async () => {
    connected()
    api.expeditionView.output.mockResolvedValue({
      job: { name: 'fit-model' },
      output: { bytes: 4, content: 'done', status: 'read', truncated: false },
      project_id: RUN_FIXTURE.projectId,
      run: { ended_at: null, id: RUN_FIXTURE.runId, started_at: null, state: 'succeeded' },
      status: 'run'
    })
    $expeditionOverview.set(overviewFixture({ state: 'running' }, Date.now() - 10 * 60_000))
    show(expeditionCallFixture())
    expect(card().textContent).toContain('Last read')
    expect(asked()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }))
    await waitFor(() => expect(card().textContent).toContain('Finished'))
    expect(api.expeditionView.output.mock.calls).toEqual([[RUN_FIXTURE]])
    expect(card().textContent).not.toContain('Last read')
  })
})

test('"Stop" on an Expedition run asks first, then the runs are read again', async () => {
  $expedition.set({ baseUrl: 'https://workbench', key: { saved: true } } as unknown as Parameters<
    typeof $expedition.set
  >[0])
  api.expeditionView.stop.mockResolvedValue({ status: 'stopped' })
  api.expeditionView.overview.mockResolvedValue(overviewFixture({ state: 'stopped' }, Date.now() + 10))
  $expeditionOverview.set(overviewFixture({ state: 'running' }))
  show(expeditionCallFixture())
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  screen.getByText('Stop this run?')
  expect(api.expeditionView.stop).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Stop run' }))
  await waitFor(() => expect(api.expeditionView.stop.mock.calls).toEqual([[RUN_FIXTURE]]))
  await waitFor(() => expect($jobRecords.get()['expedition:project-1/job-7/run-3']?.state).toBe('stopped'))
})

describe('in the chat', () => {
  const part = (call: ReturnType<typeof hpcCallFixture>, toolCallId: string) => ({
    ...call,
    argsText: JSON.stringify(call.args),
    toolCallId,
    type: 'tool-call'
  })

  const read = { args: { path: '/a' }, result: '{"content":"x"}', toolName: 'read_file' }

  const message = {
    content: [part(read, 'r1'), part(read, 'r2'), part(hpcCallFixture(), 'job'), part(read, 'r3')],
    createdAt: new Date(),
    id: 'assistant-1',
    metadata: { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null },
    role: 'assistant',
    status: { reason: 'stop', type: 'complete' }
  } as never

  const chat = () =>
    render(
      <ThreadRuntime messages={[message]}>
        <Thread />
      </ThreadRuntime>
    )

  test('the card is where the call is, not folded with the calls around it', () => {
    readJobs([job()])
    chat()
    expect(document.querySelector('[data-athena-job-card="hpc:4103"]')).not.toBeNull()
    expect(document.querySelector('[data-tool-group] [data-athena-job-card]')).toBeNull()
  })

  test('with row F37c off the call is drawn as before, and nothing is kept', () => {
    uninstall()
    $clientConfig.set(snapshot('off'))
    uninstall = installJobRecords()
    readJobs([job()])
    chat()
    expect(document.querySelector('[data-athena-job-card]')).toBeNull()
    expect(document.querySelector('[data-tool-group]')).not.toBeNull()
    expect($jobRecords.get()).toEqual({})
  })
})
