// F39 slice 17: the jobs Athena starts without asking, as the window shows them. The script before a start, the start that
// goes and the one that asks, the list on the Compute tab with Cancel, the toast, "Not asked" beside the job, and nothing
// of it while row F39d is off. What main lets go is tested in electron/athena/project-small-jobs*.test.ts.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { notifyProjectsChanged } from '@/store/live-sync'
import { $notifications, clearNotifications, dismissNotification } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, projectPagePath, ticketPath } from './address'
import { backlogTicket, sent } from './backlog-fixture'
import { COMPUTE_TAB } from './compute'
import { COMPUTE_TEXT, LEVEL_WORDS } from './compute-words'
import { planOf, sliceOf } from './plan-fixture'
import type { Plan } from './plan-store'
import { type FakeSlices, fakeSlices } from './slice-fixture'
import { SLICE_TEXT } from './slice-words'
import { type FakeSmall, fakeSmall, noticeOf, ranOf } from './small-fixture'
import { $smallStarts, connectSmallJobs } from './small-store'
import { leftWords, limitsWords, noticeWords, SMALL_STOPPED, SMALL_TEXT, SMALL_WHY } from './small-words'
import { TICKET_TEXT } from './words'
import { NEW_TOKEN, PROJECT, renderProject, settle, setUpProject, shownScript } from './work-fixture'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))
vi.mock('../folders/folder-gone', () => ({ folderGone: vi.fn(async () => false) }))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39c: 'on', F39d: 'on' } as const
const ID = 'w_ready'
const TITLE = 'Count the samples'
const SHA = 'a'.repeat(64)
const START = SLICE_TEXT.start(1)

let restore = () => {}

let tidy = () => {}
let fake: FakeSlices
let small: FakeSmall

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  $smallStarts.set({})
  $notifications.get().forEach(({ id }) => dismissNotification(id))
  vi.clearAllMocks()
})

const planned = (plan: Partial<Plan> = {}) => {
  fake = fakeSlices(
    activeGateway,
    [backlogTicket({ id: ID, ref: 'P1', status: plan.status === 'in_review' ? 'plan_review' : 'ready', title: TITLE })],
    { [ID]: [planOf({ question: null, status: 'approved', ...plan })] }
  )
  small = fakeSmall(fake)
}

const openPlan = async () => {
  renderProject(undefined, `/folder?id=${PROJECT}&tab=${BACKLOG_TAB}&item=${ID}&plan=now`)
  await screen.findByRole('heading', { level: 1 })
  await settle()
}

const openCompute = async () => {
  renderProject(undefined, projectPagePath(PROJECT, COMPUTE_TAB))
  await screen.findByTestId('athena-project-autonomy')
  await settle()
}

const press = async (name: RegExp | string) => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })))
  await settle()
}

const allowed = () => small.api.allowSmallJobs.mock.calls.map(([ask]) => ask)
const asked = () => small.api.runSmallJob.mock.calls.map(([ask]) => ask)

describe('Start', () => {
  test('shows the script open with the limits first, then sends the job with no form, and says that nobody was asked', async () => {
    planned()
    await openPlan()

    const before = within(screen.getByTestId('athena-small-start'))

    expect(before.getByRole('group', { name: SLICE_TEXT.script }).textContent).toContain('Rscript count.R --year 2023')
    expect(screen.getByTestId('athena-small-start').textContent).toContain('At most 2 hours, 16 CPUs, 64 GB and no GPU. 2 at a time and 20 in 24 hours')
    expect(before.getByText(SMALL_TEXT.uncovered).textContent).toMatch(/can start other jobs itself/)
    // Read with the button, and above the slices.
    expect(window.document.getElementById(screen.getByRole('button', { name: START }).getAttribute('aria-describedby')!)?.textContent).toMatch(/submits this script once, without the form/)
    // Looking at it allows nothing.
    expect(allowed()).toEqual([])

    await press(START)
    expect(allowed()).toEqual([{ item: ID, project: PROJECT, scripts: { s_1: SHA } }])
    expect(sent(fake, 'slice.start')).toHaveLength(1)
    expect(asked()).toEqual([{ item: ID, project: PROJECT, slice: 's_1' }])
    // The user allowed it before anything started.
    expect(small.api.allowSmallJobs.mock.invocationCallOrder[0]!).toBeLessThan(small.api.runSmallJob.mock.invocationCallOrder[0]!)
    expect(screen.queryByTestId('athena-slice-job')).toBeNull()
    expect(screen.getByTestId('athena-slice-at-work').textContent).toContain('It is job 4210.')
    expect(await screen.findByTestId('athena-not-asked')).toBeTruthy()
    expect(screen.getByTestId('athena-not-asked').textContent).toBe(SMALL_TEXT.notAsked)
    expect(screen.queryByTestId('athena-small-start')).toBeNull()
  })

  test('of a script main cannot confirm shows it too, and approves it with this worst case before it is allowed', async () => {
    planned({ slices: [sliceOf(1, { script_sha256: SHA }), sliceOf(2)] })
    fake.script = shownScript({ state: 'unconfirmed' })
    await openPlan()
    expect(screen.getByTestId('athena-small-start').textContent).toContain('Athena could not confirm')

    await press(START)
    expect(fake.projects.approveSlices.mock.calls.map(([ask]) => ask)).toEqual([
      {
        item: ID,
        plan: 'p_1',
        project: PROJECT,
        slices: [{ most: { cpus: 4, gpus: 0, memoryMb: 16_384, minutes: 120 }, sha256: SHA, slice: 's_1' }]
      }
    ])
    expect(fake.projects.approveSlices.mock.invocationCallOrder[0]!).toBeLessThan(small.api.allowSmallJobs.mock.invocationCallOrder[0]!)
    expect(asked()).toHaveLength(1)
  })

  test('while main is asked there is no form to press Submit on', async () => {
    let answer: (value: { status: 'asks'; why: 'at_once' }) => void = () => {}
    planned()
    small.api.runSmallJob.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)))
    await openPlan()
    await press(START)
    await act(async () => notifyProjectsChanged())
    await settle()
    expect(screen.queryByTestId('athena-slice-job')).toBeNull()
    expect(screen.getByText(SMALL_TEXT.sending)).toBeTruthy()

    await act(async () => answer({ status: 'asks', why: 'at_once' }))
    await settle()
    expect(screen.getByTestId('athena-slice-job')).toBeTruthy()
  })

  test.each(Object.keys(SMALL_WHY) as (keyof typeof SMALL_WHY)[])('main asks (%s): the form is there with why, and Submit sends it', async why => {
    planned()
    small.asks = why
    await openPlan()
    await press(START)
    expect(screen.getByTestId('athena-small-asks').textContent).toBe(SMALL_WHY[why])
    expect(fake.projects.submit).not.toHaveBeenCalled()

    await press(TICKET_TEXT.submit)
    expect(fake.projects.submit).toHaveBeenCalledTimes(1)
    expect(fake.projects.submit.mock.calls[0]![0]).toMatchObject({ scriptSha256: SHA, slice: 's_1' })
    expect(screen.queryByTestId('athena-not-asked')).toBeNull()
  })

  test('main gives no answer: the form is there', async () => {
    planned()
    small.api.runSmallJob.mockRejectedValueOnce(new Error('gone'))
    await openPlan()
    await press(START)
    expect(screen.getByTestId('athena-slice-job')).toBeTruthy()
  })

  const big = { cpus: 4, gpus: 0, memory_mb: 16_384, minutes: 180 }

  test.each<[string, () => void]>([
    ['a job of 3 hours', () => planned({ slices: [sliceOf(1, { worst: big })] })],
    ['a GPU', () => planned({ slices: [sliceOf(1, { worst: { ...big, gpus: 1, minutes: 20 } })] })],
    ['a worst case that is not known', () => planned({ slices: [sliceOf(1, { worst: { ...big, minutes: null } })] })],
    ['a slice on Expedition', () => planned({ slices: [sliceOf(1, { how: 'job', place: 'expedition' })] })],
    ['two that wait or run already', () => (planned(), void (small.view = { ...small.view, left: { now: 0, today: 12 } }))],
    ['a list that was changed', () => (planned(), void (small.view = { ...small.view, stopped: 'record' }))],
    ['a script that changed', () => (planned(), void (fake.script = shownScript({ before: 'old', state: 'changed' })))],
    ['a script that is on this computer', () => (planned(), void (fake.script = shownScript({ copiesTo: '/hpf/projects/lab' })))],
    ['another level', () => (planned(), void (fake.level = { level: 'asks', off: {} }))]
  ])('%s: nothing is offered or allowed, and Start leads to the form', async (_name, set) => {
    set()
    await openPlan()
    expect(screen.queryByTestId('athena-small-start')).toBeNull()
    await press(START)
    expect(allowed()).toEqual([])
    expect(asked()).toEqual([])
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test('from the Backlog tab, where no script is shown, nothing is allowed', async () => {
    planned()
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await screen.findByTestId('athena-backlog')
    await settle()
    await press(`${START}: ${TITLE}`)
    expect(allowed()).toEqual([])
    expect(asked()).toEqual([])
    expect(screen.getByTestId('athena-slice-job')).toBeTruthy()
  })

  test('an approval alone allows nothing', async () => {
    planned({ status: 'in_review' })
    await openPlan()
    expect(screen.getByTestId('athena-small-start')).toBeTruthy()
    await press('Approve')
    expect(allowed()).toEqual([])
  })
})

describe('the Compute tab', () => {
  test('the level can be chosen; under it are the limits, what is left and what is not covered', async () => {
    planned()
    fake.level = { level: 'asks', off: {} }
    await openCompute()
    expect(screen.queryByTestId('athena-small-jobs')).toBeNull()

    await press(LEVEL_WORDS.small)
    expect(fake.projects.setLevel).toHaveBeenCalledWith({ level: 'small', project: PROJECT })

    const part = await screen.findByTestId('athena-small-jobs')

    expect(part.textContent).toContain(limitsWords(small.view.limits))
    expect(part.textContent).toContain('2 more can start now, 20 more in these 24 hours.')
    expect(part.textContent).toContain(SMALL_TEXT.uncovered)
    expect(part.textContent).toContain(SMALL_TEXT.none)
  })

  test('lists what ran without asking, with the way to its ticket and Cancel for one that is not over', async () => {
    planned()
    small.view = {
      ...small.view,
      jobs: [ranOf(), ranOf({ end: 'COMPLETED', jobId: '4100', state: 'ended', token: 'old' }), ranOf({ jobId: null, state: 'unknown', token: 'lost' })]
    }
    await openCompute()

    const rows = screen.getAllByTestId('athena-small-job')

    expect(rows.map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/^Count the samplesJob 4210, 20 min, no GPU, .*Waiting in the queueCancel job$/),
      expect.stringMatching(/^Count the samplesJob 4100, .*Finished$/),
      expect.not.stringContaining('Cancel job')
    ])

    await press(SMALL_TEXT.cancelOf(TITLE))
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: TICKET_TEXT.cancelConfirm })))
    await waitFor(() => expect(fake.projects.cancel).toHaveBeenCalledWith({ token: NEW_TOKEN }))
    await waitFor(() => expect(screen.getAllByTestId('athena-small-job')[0]!.textContent).toContain('Being cancelled'))

    await act(async () => void fireEvent.click(within(screen.getAllByTestId('athena-small-job')[1]!).getByRole('button', { name: TITLE })))
    await settle()
    expect(new URLSearchParams(screen.getByTestId('address').textContent!).get('item')).toBe(ID)
  })

  test('at another level what ran is still there, without the limits', async () => {
    planned()
    fake.level = { back: { at: new Date().toISOString(), job: '4711' }, level: 'asks', off: {} }
    small.view = { ...small.view, jobs: [ranOf()] }
    await openCompute()
    expect(screen.getByTestId('athena-small-job')).toBeTruthy()
    expect(screen.queryByText(SMALL_TEXT.uncovered)).toBeNull()
    expect(screen.queryByText(leftWords(small.view.left))).toBeNull()
  })

  test.each(['clock', 'record'] as const)('says that nothing goes any more (%s), and what helps', async stopped => {
    planned()
    small.view = { ...small.view, left: { now: 0, today: 0 }, stopped }
    await openCompute()
    expect(screen.getByText(SMALL_STOPPED[stopped])).toBeTruthy()
  })

  test('main gave no answer', async () => {
    planned()
    small.api.smallJobs.mockRejectedValue(new Error('gone'))
    await openCompute()
    expect(screen.getByText(SMALL_TEXT.failed)).toBeTruthy()
  })
})

describe('the toast', () => {
  let off = () => {}

  const toast = () => $notifications.get()[0]

  beforeEach(() => {
    planned()
    off = connectSmallJobs()
  })

  afterEach(() => off())

  test('stays, says what is left, and has the way to the ticket and Cancel', async () => {
    small.ran()
    clearNotifications()
    expect(toast()).toMatchObject({ message: noticeWords(noticeOf()), title: SMALL_TEXT.ran })
    expect(toast()!.message).toMatch(/^Job 4210 in .*\. 1 more can start now, 19 more in these 24 hours\.$/)

    toast()!.action!.onClick()
    expect($routeRequest.get()).toMatchObject({ path: ticketPath(PROJECT, ID) })

    toast()!.secondaryAction!.onClick()
    await waitFor(() => expect(fake.projects.cancel).toHaveBeenCalledWith({ token: NEW_TOKEN }))
    await waitFor(() => expect(toast()!.message).toBe(SMALL_TEXT.cancelled('4210')))
  })

  test('a cancel that did not happen is said', async () => {
    fake.projects.cancel.mockResolvedValueOnce({ status: 'slurm_unavailable' } as never)
    small.ran()
    toast()!.secondaryAction!.onClick()
    await waitFor(() => expect(toast()).toMatchObject({ kind: 'error', title: SMALL_TEXT.cancelFailed('4210') }))
  })

  test('a job the HPC has not confirmed is told too, with nothing to cancel yet', () => {
    small.ran(noticeOf({ jobId: null, left: { now: 0, today: 0 } }))
    expect(toast()!.message).toMatch(/^A job the HPC has not confirmed yet in .*No more can start today without asking\.$/)
    expect(toast()!.secondaryAction).toBeUndefined()
  })
})

describe('with row F39d off', () => {
  test.each([
    ['F39d', {}],
    ['F39c', { F39c: 'off', F39d: 'on' }],
    ['F19', { F19: 'off', F39d: 'on' }]
  ] as const)('(%s off) main is asked nothing of it, and nothing of it is shown', async (row, over) => {
    restore()
    restore = applyFoldersConfig({ ...ON, F39d: 'off', ...over })
    planned()
    fake.level = { level: 'asks', off: { small: 'not_yet' } }
    small.view = { ...small.view, jobs: [ranOf()] }
    await openCompute()
    expect(screen.queryByTestId('athena-small-jobs')).toBeNull()
    expect(screen.getByRole('button', { name: new RegExp(`^${LEVEL_WORDS.small}`) }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('group', { name: COMPUTE_TEXT.levels }).textContent).toContain(COMPUTE_TEXT.notYet)
    cleanup()

    if (row !== 'F39c') {
      await openPlan()
      expect(screen.queryByTestId('athena-small-start')).toBeNull()
      await press(START)
    }

    expect(small.api.smallJobs).not.toHaveBeenCalled()
    expect(allowed()).toEqual([])
    expect(asked()).toEqual([])
  })
})
