// F39 slice 02: a run whose submission nobody has confirmed. The page says so and has no Submit, main's answer or the
// user's word settles it, and what this page sends itself is not such a run.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import type { ProjectRunSettleResult, ProjectRunSubmitResult } from '../../../electron/athena/project-run-types'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { connectToHpc } from '../managed/hpc-connection'

import { NEEDS_YOU_TEXT, settleRefusal, TICKET_TEXT } from './words'
import {
  connectionIs,
  type FakeAthena,
  fakeAthena,
  lastRun,
  outOfMemory,
  renderProject,
  settle,
  setUpProject,
  UNSETTLED_TOKEN,
  working
} from './work-fixture'
import type { WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

vi.mock('../managed/hpc-connection', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  connectToHpc: vi.fn()
}))

const { activeGateway } = await import('@/store/gateway')

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on' })
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

const JOBS = [
  { elapsed: '4:10', jobId: '4212', name: 'align.sh', partition: 'short', state: 'RUNNING' },
  { elapsed: '0:00', jobId: '4211', name: 'plot.sh', partition: 'short', state: 'PENDING' }
]

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const heading = (name: string) => screen.getByRole('heading', { name })
const state = () => screen.getByTestId('athena-ticket-state').textContent
const said = () => screen.getByTestId('athena-ticket-sent').textContent
const submit = () => screen.queryByRole('button', { name: TICKET_TEXT.submit })

async function press(name: string): Promise<void> {
  button(name).focus()
  await act(async () => void fireEvent.click(button(name)))
}

async function open(item: WorkItem, prepare: (fake: FakeAthena) => void = () => {}): Promise<FakeAthena> {
  const fake = fakeAthena(activeGateway, [item])
  prepare(fake)
  renderProject(item.id)
  await screen.findByRole('heading', { level: 1, name: item.title })
  await settle()

  return fake
}

/** Main's record changed, and the plugin has taken it over. */
async function becomes(fake: FakeAthena, item: WorkItem): Promise<void> {
  fake.items = [{ ...item, rev: fake.items[0]!.rev + 1 }]
  act(() => fake.mainChanged())
  await settle()
}

describe('while main asks the HPC', () => {
  test('the page says so and has no Submit; then it shows the job', async () => {
    const fake = await open(lastRun('intended'))

    expect(state()).toBe('Checking whether this was submitted')
    expect(said()).toBe(TICKET_TEXT.checkingWhy)
    expect(submit()).toBeNull()
    // There is nothing to answer, and no job to cancel.
    expect(screen.queryByRole('button', { name: TICKET_TEXT.wasNotSubmitted })).toBeNull()
    expect(screen.queryByRole('button', { name: TICKET_TEXT.cancelJob })).toBeNull()
    expect(screen.queryByRole('button', { name: TICKET_TEXT.connect })).toBeNull()

    await becomes(fake, { ...working(), id: 'w_memory', title: 'align.sh' })
    expect(state()).toBe('Working, queued on HPC')
    expect(said()).toBe(TICKET_TEXT.queued)
    expect(button(TICKET_TEXT.cancelJob)).toBeTruthy()
  })

  test('nothing had been submitted: it says that, and Submit is on', async () => {
    const fake = await open(lastRun('intended'))

    await becomes(fake, lastRun('not_submitted'))
    expect(state()).toBe('Needs you')
    expect(said()).toBe(TICKET_TEXT.lastNotSubmitted)
    expect(submit()).toBeTruthy()

    await press(TICKET_TEXT.submit)
    expect(fake.projects.submit.mock.calls[0]![0]).toMatchObject({ previous: '0000000000000001' })
    await waitFor(() => expect(said()).toBe(TICKET_TEXT.submitted))
  })

  test('not connected: it stays so, and offers Connect', async () => {
    connectionIs({ state: 'not_connected' })
    await open(lastRun('intended'))

    expect(state()).toBe('Checking whether this was submitted')
    expect(said()).toBe(TICKET_TEXT.checkingOffline)
    expect(submit()).toBeNull()
    await press(TICKET_TEXT.connect)
    expect(connectToHpc).toHaveBeenCalledTimes(1)

    act(() => connectionIs({ state: 'connecting' }))
    expect(button(TICKET_TEXT.connecting).disabled).toBe(true)
    act(() => connectionIs({ state: 'connected' }))
    expect(said()).toBe(TICKET_TEXT.checkingWhy)
  })

  test('paused: the HPC page, where it is resumed', async () => {
    connectionIs({ paused: true, state: 'paused' })
    await open(lastRun('intended'))

    expect(said()).toBe(TICKET_TEXT.checkingPaused)
    await press(TICKET_TEXT.openHpc)
    expect($routeRequest.get()?.path).toBe(HPC_PAGE_ROUTE)
  })

  test('the Overview says it in place of why the last job stopped', async () => {
    fakeAthena(activeGateway, [lastRun('intended')])
    renderProject()

    const row = await screen.findByTestId('athena-you-row')

    expect(row.textContent).toContain('Checking whether this was submitted')
    expect(row.textContent).not.toContain('Ran out of memory')
    expect(screen.getByRole('button', { name: NEEDS_YOU_TEXT.label(NEEDS_YOU_TEXT.see, 'align.sh') })).toBeTruthy()
  })
})

describe('when the HPC cannot say', () => {
  const withJobs = (fake: FakeAthena) => void fake.projects.candidates.mockResolvedValue({ jobs: JOBS, status: 'ok' })

  test('it is this job: the user chooses it, and the ticket has it', async () => {
    const fake = await open(lastRun('unknown'), withJobs)

    expect(state()).toBe('Not known whether this was submitted')
    expect(said()).toBe(TICKET_TEXT.unknownWhy)
    expect(submit()).toBeNull()
    expect(fake.projects.candidates).toHaveBeenCalledExactlyOnceWith({ token: UNSETTLED_TOKEN })
    expect(screen.getByRole('group', { name: TICKET_TEXT.whichJob })).toBeTruthy()

    // None is chosen for the user.
    expect(screen.getAllByRole<HTMLInputElement>('radio').map(({ checked }) => checked)).toEqual([false, false])
    expect(button(TICKET_TEXT.isThisJob).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { description: 'align.sh, running, 4 min, short', name: 'Job 4212' }))
    await press(TICKET_TEXT.isThisJob)

    expect(fake.projects.settle).toHaveBeenCalledExactlyOnceWith({ jobId: '4212', token: UNSETTLED_TOKEN })
    await waitFor(() => expect(state()).toBe('Working, queued on HPC'))
    expect(document.activeElement).toBe(heading(TICKET_TEXT.thisRun))
  })

  test('it was not submitted: Submit is back, with what another one could do said before', async () => {
    const fake = await open(lastRun('unknown'), withJobs)

    expect(button(TICKET_TEXT.wasNotSubmitted).getAttribute('aria-describedby')).toBe(
      screen.getByText(TICKET_TEXT.wasNotSubmittedHint).id
    )
    await press(TICKET_TEXT.wasNotSubmitted)

    expect(fake.projects.settle).toHaveBeenCalledExactlyOnceWith({ notSubmitted: true, token: UNSETTLED_TOKEN })
    await waitFor(() => expect(submit()).toBeTruthy())
    expect(said()).toBe(TICKET_TEXT.lastNotSubmitted)
    expect(document.activeElement).toBe(heading(TICKET_TEXT.nextRun))
  })

  test('with no job it could be, "It was not submitted" is the only answer', async () => {
    await open(lastRun('unknown'))

    expect(screen.getByText(TICKET_TEXT.noJobs)).toBeTruthy()
    expect(screen.queryByRole('button', { name: TICKET_TEXT.isThisJob })).toBeNull()
    expect(button(TICKET_TEXT.wasNotSubmitted)).toBeTruthy()
  })

  test('the jobs cannot be read: it says so, and they can be asked for again', async () => {
    const fake = await open(lastRun('unknown'), ({ projects }) =>
      void projects.candidates.mockResolvedValue({ status: 'slurm_unavailable' })
    )

    expect(screen.getByRole('alert').textContent).toBe(TICKET_TEXT.noJobList)
    withJobs(fake)
    await press(TICKET_TEXT.tryAgain)
    expect(await screen.findByRole('radio', { name: 'Job 4211' })).toBeTruthy()
  })

  test('an answer that main does not take says why, and nothing changes', async () => {
    const fake = await open(lastRun('unknown'), withJobs)

    let answer: (result: ProjectRunSettleResult) => void = () => {}
    fake.projects.settle.mockImplementation(() => new Promise(resolve => (answer = resolve)))
    fireEvent.click(screen.getByRole('radio', { name: 'Job 4212' }))
    await press(TICKET_TEXT.isThisJob)
    expect(button(TICKET_TEXT.wasNotSubmitted).disabled).toBe(true)
    await act(async () => answer({ status: 'known_job' }))

    expect((await screen.findByRole('alert')).textContent).toBe(settleRefusal({ status: 'known_job' }))
    expect(state()).toBe('Not known whether this was submitted')
    expect(document.activeElement).toBe(button(TICKET_TEXT.isThisJob))
    expect(submit()).toBeNull()
  })

  test('not connected: Connect first, then the answers', async () => {
    connectionIs({ state: 'not_connected' })
    const fake = await open(lastRun('unknown'), withJobs)

    expect(said()).toBe(TICKET_TEXT.unknownOffline)
    expect(fake.projects.candidates).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: TICKET_TEXT.wasNotSubmitted })).toBeNull()

    act(() => connectionIs({ state: 'connected' }))
    expect(await screen.findByRole('radio', { name: 'Job 4212' })).toBeTruthy()
  })

  test('paused: the user can answer all the same', async () => {
    connectionIs({ paused: true, state: 'paused' })
    await open(lastRun('unknown'), withJobs)

    expect(button(TICKET_TEXT.wasNotSubmitted)).toBeTruthy()
  })
})

test.each([
  ['cancelled', /^The HPC took an earlier try of this job after all, as job 1001\. Athena cancelled it\.$/],
  ['ended', /job 1001\. It has ended\. Look at what it wrote/],
  ['runs', /job 1001\. Athena could not cancel it yet and tries again/]
] as const)('a try that was said not to be submitted had a job after all: %s', async (how, words) => {
  await open(lastRun('not_submitted'), fake => void (fake.kept = [{ late: { how, jobId: '1001' }, token: UNSETTLED_TOKEN }]))

  expect((await screen.findByTestId('athena-ticket-late')).textContent).toMatch(words)
  expect(submit()).toBeTruthy()
})

describe('what this page submits', () => {
  /** A Submit that main has written down and not answered yet. */
  async function sending() {
    const fake = await open(outOfMemory())

    let answer: (result: ProjectRunSubmitResult) => void = () => {}
    fake.projects.submit.mockImplementation(() => new Promise(resolve => (answer = resolve)))
    fireEvent.change(screen.getByRole('textbox', { name: TICKET_TEXT.memory }), { target: { value: '4G' } })
    await press(TICKET_TEXT.submit)
    await becomes(fake, lastRun('intended'))

    return { answer: (result: ProjectRunSubmitResult) => act(async () => answer(result)), fake }
  }

  test('is not checked while it is sent, and a refusal keeps the numbers of the user', async () => {
    const { answer, fake } = await sending()

    expect(state()).toBe('Needs you')
    expect(button(TICKET_TEXT.submitting).disabled).toBe(true)

    fake.items = [{ ...lastRun('not_submitted'), rev: 9 }]
    await answer({ exit_code: 1, message: 'Invalid account', status: 'submit_failed' })
    await settle()

    expect(screen.getByTestId('athena-ticket-refusal').textContent).toContain('Invalid account')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: TICKET_TEXT.memory }).value).toBe('4G')
    // Not said twice.
    expect(said()).toBe('')
    expect(submit()).toBeTruthy()
  })

  test('is checked once main says that the answer was lost', async () => {
    const { answer } = await sending()

    await answer({ status: 'submit_unknown' })
    await settle()

    expect(state()).toBe('Checking whether this was submitted')
    expect(submit()).toBeNull()
  })

  test('is submitted when main says so, also while the plugin is behind', async () => {
    const { answer } = await sending()

    await answer({ jobId: '4210', status: 'submitted', token: UNSETTLED_TOKEN })
    await settle()

    expect(state()).toBe('Needs you')
    expect(said()).toBe(TICKET_TEXT.submittedOnly)
    expect(submit()).toBeNull()
    expect(button(TICKET_TEXT.cancelJob)).toBeTruthy()
  })
})
