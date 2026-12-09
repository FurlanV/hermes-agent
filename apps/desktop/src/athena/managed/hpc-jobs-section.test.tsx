// F20 slice 06: the user's jobs on the HPC page and in the status item.
// - The Jobs section is a table of the user's jobs, running and waiting first, with Refresh and "Only from Athena".
//   A job submitted from a chat is marked, and "Open chat" opens that chat.
// - The status item says "· 2 jobs" while two jobs run or wait, and nothing with none; its popover lists five.
// - The list is read when the HPC becomes connected, every 2 minutes for the item, once a minute while the page is
//   open, and never while the window is hidden, the HPC is not connected, or a row is off. A request names no user.
// - It works while the agent is paused. Not connected, the section offers Connect.
// Main is a stand-in (`window.athenaDesktop.hpcCluster` and `.hpcView`). The status bar is the app's own.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { sessionRoute } from '@/app/routes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { AthenaHpcClusterApi, HpcClusterState, HpcTestResult } from '../../../electron/athena/hpc-cluster-types'
import type { AthenaHpcViewApi, HpcViewJob, HpcViewJobsResult } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { allowedStatusbarItems } from './entry-points'
import { installFeaturePolicy } from './feature-policy'
import { useFeatureFilter } from './features'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import {
  HPC_JOBS,
  HPC_JOBS_FAILURES,
  HPC_JOBS_ID,
  hpcJobProgress,
  HpcJobRowActions,
  installHpcJobsView
} from './hpc-jobs-section'
import {
  $hpcActiveJobs,
  $hpcJobsReadable,
  $hpcJobsView,
  HPC_JOBS_PAGE_PACE_MS,
  HPC_JOBS_STATUS_PACE_MS,
  hpcJobCount,
  hpcJobsOfChat,
  readHpcJobsView
} from './hpc-jobs-view'
import { HPC_PAGE_SECTIONS_AREA, HpcPage, installHpcPage } from './hpc-page'
import { HPC_STATUS, HPC_STATUS_AREAS, installHpcStatusItem } from './hpc-status-item'
import { $localModelsDialog, resetLocalModels } from './local-models'
import { LUNA, managedSnapshot, SOL } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const USER = 'researcher1'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`

const job = (id: string, patch: Partial<HpcViewJob> = {}): HpcViewJob => ({
  account: 'lab_acct',
  array: false,
  athena: false,
  chat: null,
  elapsed: '5:00',
  ended: '',
  id,
  name: `job ${id}`,
  nodes: '1',
  partition: 'short',
  phase: 'running',
  reason: '',
  state: 'RUNNING',
  timeLimit: '2:00:00',
  ...patch
})

const RUNNING = job('1001', { athena: true, chat: 'chat-1', name: 'align' })
const WAITING = job('1002', { athena: true, elapsed: '0:00', phase: 'waiting', reason: 'Priority', state: 'PENDING' })

const FAILED = job('991', {
  elapsed: '00:10:00',
  ended: '2026-12-08T11:00:00',
  name: 'call variants',
  phase: 'ended',
  state: 'FAILED'
})

const DONE = job('990', { elapsed: '00:20:00', ended: '2026-12-08T10:10:00', phase: 'ended', state: 'COMPLETED' })
const ARRAY = job('1005', { array: true, name: 'per sample', state: '1 PENDING, 1 RUNNING' })

/** Main's side of `window.athenaDesktop.hpcCluster`: the saved settings, the sign-in, the pause. */
function fakeCluster(options: { paused?: boolean; saved?: boolean; signedIn?: boolean } = {}) {
  const listeners = new Set<(next: HpcClusterState) => void>()

  const main = {
    paused: options.paused ?? false,
    saved: options.saved ?? true,
    signedIn: options.signedIn ?? true
  }

  const state = (): HpcClusterState => ({
    host: 'slogin.ccm.sickkids.ca',
    ...(main.paused ? { paused: true as const } : {}),
    saved: main.saved,
    settings: main.saved
      ? { account: null, partition: null, projectFolder: FOLDER, username: USER }
      : { account: null, partition: null, projectFolder: null, username: null },
    signedIn: main.signedIn
  })

  const set = (patch: Partial<typeof main>) => {
    Object.assign(main, patch)
    listeners.forEach(listener => listener(state()))
  }

  const api = {
    delete: vi.fn(async () => state()),
    jobs: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    onChanged: (callback: (next: HpcClusterState) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    pause: vi.fn(async (paused: boolean) => {
      set({ paused })

      return state()
    }),
    save: vi.fn(async () => ({ ok: true as const, state: state() })),
    signOut: vi.fn(async () => state()),
    status: vi.fn(async () => state()),
    test: vi.fn(async (): Promise<HpcTestResult> => ({ failure: 'sign_in_needed', ok: false, state: state() })),
    trash: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const }))
  } satisfies AthenaHpcClusterApi

  return { api, set }
}

/** Main's side of `window.athenaDesktop.hpcView`: the jobs it would read. */
function fakeView(jobs: HpcViewJob[]) {
  const main = { answer: null as HpcViewJobsResult | null, jobs }

  const api = {
    jobs: vi.fn(
      async (_options?: { refresh?: boolean }): Promise<HpcViewJobsResult> =>
        main.answer ?? { accountingRead: true, at: Date.now(), jobs: main.jobs, ok: true, queueRead: true }
    )
  } satisfies AthenaHpcViewApi

  return { api, main }
}

interface Setup {
  cluster?: Parameters<typeof fakeCluster>[0]
  f19?: 'off'
  f20?: 'off'
  jobs?: HpcViewJob[]
  variant?: 'stock'
}

function snapshot(setup: Setup): ClientConfigSnapshot {
  const base = managedSnapshot([SOL, LUNA], { default: 'gpt-6-sol' })

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(setup.f19 ? { F19: setup.f19 } : {}),
        ...(setup.f20 ? { F20: setup.f20 } : {})
      }
    },
    ...(setup.variant ? { variant: setup.variant } : {})
  }
}

/** The app's status bar: what is contributed to the right side, through the feature filter. */
function Bar() {
  const items = allowedStatusbarItems(useStatusbarContributions('right'), useFeatureFilter())

  return <StatusbarControls items={items} />
}

let offs: (() => void)[] = []
let cluster: ReturnType<typeof fakeCluster>
let view: ReturnType<typeof fakeView>

const flush = () =>
  act(async () => {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(0)
    } else {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  })

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** The window as boot.ts wires it, signed in to the HPC unless told otherwise; the bar is always on the screen. */
async function boot(setup: Setup = {}) {
  cluster = fakeCluster(setup.cluster)
  view = fakeView(setup.jobs ?? [RUNNING, WAITING, FAILED, DONE])
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: cluster.api,
    hpcView: view.api,
    policy: { record: vi.fn() }
  }
  offs = [installFeaturePolicy(), installModelPolicy(), installHpcStatusItem(), installHpcPage(), installHpcJobsView()]
  setClientConfigSnapshot(snapshot(setup))
  await flush()
}

/** The bar, and the page when it is open. */
function Screen({ page }: { page: boolean }) {
  return (
    <MemoryRouter>
      <Bar />
      {page ? <HpcPage /> : null}
    </MemoryRouter>
  )
}

async function show(page = true) {
  const shown = render(<Screen page={page} />)

  await flush()

  return { closePage: () => act(async () => shown.rerender(<Screen page={false} />)) }
}

function setVisible(visible: boolean) {
  Object.defineProperty(window.document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden')
  })

  return act(async () => {
    window.document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
  })
}

const rows = () => [...window.document.querySelectorAll('[data-testid^="athena-hpc-job-"][data-athena-hpc-job-phase]')]
const rowIds = () => rows().map(row => row.getAttribute('data-testid')!.replace('athena-hpc-job-', ''))
const row = (id: string) => screen.getByTestId(`athena-hpc-job-${id}`)
const cells = (id: string) => [...row(id).querySelectorAll('td')].map(cell => cell.textContent)
const label = () => screen.getByTestId('athena-hpc-status').textContent
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(async () => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  vi.useRealTimers()
  await setVisible(true)
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the Jobs section of the HPC page', () => {
  test('a table of the user`s jobs: running and waiting first, then the ended ones; an array is one row', async () => {
    // Main's order is kept; a list out of order is put in order.
    await boot({ jobs: [DONE, WAITING, FAILED, ARRAY, RUNNING] })
    await show()

    expect(screen.getByRole('heading', { level: 2, name: HPC_JOBS.title })).not.toBeNull()
    expect(
      [...screen.getByTestId('athena-hpc-jobs-table').querySelectorAll('th')].map(head => head.textContent)
    ).toEqual(['ID', 'Name', 'State', 'Elapsed', 'Partition', 'Chat', ''])
    expect(rowIds()).toEqual(['1005', '1001', '1002', '991', '990'])
    expect(cells('1001')).toEqual(['1001', 'align', 'RUNNING', '5:00 of 2:00:00', 'short', 'Athena', 'Open chat'])
    // A waiting job says why it waits where a running one says how long it has run.
    expect(cells('1002')).toEqual(['1002', 'job 1002', 'PENDING', 'Waiting: Priority', 'short', 'Athena', ''])
    expect(cells('991')).toEqual(['991', 'call variants', 'FAILED', '00:10:00', 'short', '', ''])
    expect(cells('1005')).toEqual([
      '1005 (array)',
      'per sample',
      '1 PENDING, 1 RUNNING',
      '5:00 of 2:00:00',
      'short',
      '',
      ''
    ])
    expect(row('1001').querySelectorAll('td')[4]!.getAttribute('title')).toBe('Account lab_acct · Nodes 1')

    // The request names no user: nothing but whether main reads again.
    expect(view.api.jobs.mock.calls.every(([options]) => options === undefined)).toBe(true)
  })

  test('"Only from Athena" leaves the jobs Athena submitted', async () => {
    await boot()
    await show()

    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-only-athena')))
    expect(rowIds()).toEqual(['1001', '1002'])

    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-only-athena')))
    expect(rowIds()).toEqual(['1001', '1002', '991', '990'])
  })

  test('a job submitted from a chat is marked, and "Open chat" opens that chat', async () => {
    await boot()
    await show()

    expect(screen.getByTestId('athena-hpc-job-athena-1001').getAttribute('title')).toBe(HPC_JOBS.athenaHint)
    expect(screen.queryByTestId('athena-hpc-job-athena-991')).toBeNull()
    // Only the job whose chat this computer knows has the button.
    expect(screen.getAllByRole('button', { name: HPC_JOBS.openChat })).toHaveLength(1)

    await act(async () => void fireEvent.click(within(row('1001')).getByRole('button', { name: HPC_JOBS.openChat })))
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))
  })

  test('Refresh makes main read the cluster again', async () => {
    await boot()
    await show()

    const before = view.api.jobs.mock.calls.length

    view.main.jobs = [RUNNING]
    await press(HPC_JOBS.refresh)

    expect(view.api.jobs.mock.calls.slice(before)).toEqual([[{ refresh: true }]])
    expect(rowIds()).toEqual(['1001'])
  })

  test('no jobs: one plain line; a filter with nothing to show says so', async () => {
    await boot({ jobs: [] })
    await show()

    expect(screen.getByTestId('athena-hpc-jobs-empty').textContent).toBe(HPC_JOBS.empty)
    expect(screen.queryByTestId('athena-hpc-jobs-table')).toBeNull()

    view.main.jobs = [DONE]
    await press(HPC_JOBS.refresh)
    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-only-athena')))
    expect(screen.getByTestId('athena-hpc-jobs-empty').textContent).toBe(HPC_JOBS.emptyAthena)
  })

  test('a read that failed is said, and the last list stays', async () => {
    await boot()
    await show()

    view.main.answer = { failure: 'slurm_unavailable', ok: false }
    await press(HPC_JOBS.refresh)

    expect(screen.getByTestId('athena-hpc-jobs-failure').textContent).toBe(HPC_JOBS_FAILURES.slurm_unavailable)
    expect(rowIds()).toEqual(['1001', '1002', '991', '990'])

    // Main did not answer at all.
    view.api.jobs.mockRejectedValueOnce(new Error('no answer'))
    await press(HPC_JOBS.refresh)
    expect(screen.getByTestId('athena-hpc-jobs-failure').textContent).toBe(HPC_JOBS_FAILURES.failed)
  })

  test('it works while the agent is paused', async () => {
    await boot({ cluster: { paused: true } })
    await show()

    expect(screen.getByTestId('athena-hpc-page-state').getAttribute('data-athena-hpc-state')).toBe('paused')
    expect(rowIds()).toEqual(['1001', '1002', '991', '990'])
    expect(label()).toBe('HPC · agent paused· 2 jobs')
  })

  test('not connected: the section says so and offers Connect, and no list is read', async () => {
    await boot({ cluster: { signedIn: false } })
    await show()

    const section = screen.getByTestId('athena-hpc-jobs-not-connected')

    expect(section.textContent).toContain(HPC_JOBS.notConnected)
    expect(screen.queryByTestId('athena-hpc-jobs')).toBeNull()
    expect(view.api.jobs).not.toHaveBeenCalled()
    await readHpcJobsView({ refresh: true })
    expect(view.api.jobs).not.toHaveBeenCalled()

    // Connect is the one sign-in: main holds nothing, so the dialog opens.
    await act(async () => void fireEvent.click(within(section).getByRole('button', { name: HPC_STATUS.connect })))
    await flush()
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
    expect($localModelsDialog.get()).not.toBeNull()

    // Connected: the list is read with no reload.
    await act(async () => cluster.set({ signedIn: true }))
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(1)
    expect(rowIds()).toEqual(['1001', '1002', '991', '990'])

    // Disconnected again: the list is forgotten.
    await act(async () => cluster.set({ signedIn: false }))
    expect($hpcJobsView.get().jobs).toEqual([])
    expect(screen.getByTestId('athena-hpc-jobs-not-connected')).not.toBeNull()
  })
})

describe('the jobs in the status item', () => {
  test('"· 2 jobs" with two jobs running or waiting; the popover lists them', async () => {
    await boot()
    await show(false)

    expect(label()).toBe(`HPC · ${USER}· 2 jobs`)

    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-status')))

    const jobs = screen.getByTestId('athena-hpc-status-jobs')

    expect([...jobs.querySelectorAll('div')].map(line => line.textContent)).toEqual([
      '1001 alignRUNNING · 5:00',
      '1002 job 1002PENDING · Priority'
    ])
    expect(jobs.textContent).not.toContain('more')
    expect(jobs.textContent).not.toContain('991')
  })

  test('"1 job" with one, and nothing with none', async () => {
    await boot({ jobs: [WAITING, DONE] })
    await show(false)
    expect(label()).toBe(`HPC · ${USER}· 1 job`)

    view.main.jobs = [FAILED, DONE]
    await act(async () => void (await readHpcJobsView({ refresh: true })))
    expect(label()).toBe(`HPC · ${USER}`)

    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-status')))
    expect(screen.getByTestId('athena-hpc-status-popover')).not.toBeNull()
    expect(screen.queryByTestId('athena-hpc-status-jobs')).toBeNull()
    expect(hpcJobCount(1)).toBe('1 job')
    expect(hpcJobCount(12)).toBe('12 jobs')
  })

  test('the popover lists five jobs at most, and counts the rest', async () => {
    await boot({ jobs: ['7', '6', '5', '4', '3', '2', '1'].map(id => job(id)) })
    await show(false)

    expect(label()).toBe(`HPC · ${USER}· 7 jobs`)
    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-status')))

    const jobs = screen.getByTestId('athena-hpc-status-jobs')

    expect(jobs.querySelectorAll('div')).toHaveLength(5)
    expect(jobs.lastElementChild?.textContent).toBe('and 2 more')
  })
})

describe('when the list is read', () => {
  test('once when the HPC is connected, then every 2 minutes for the item; the page closed reads no more', async () => {
    vi.useFakeTimers()
    await boot()
    await show(false)

    // Connected at boot: one read, with the page closed.
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await later(HPC_JOBS_STATUS_PACE_MS - 1)
    expect(view.api.jobs).toHaveBeenCalledTimes(1)
    await later(1)
    expect(view.api.jobs).toHaveBeenCalledTimes(2)
    await later(HPC_JOBS_STATUS_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(3)
    // None of them asks main to read again: main answers what it kept in the last 30 s.
    expect(view.api.jobs.mock.calls.every(([options]) => options === undefined)).toBe(true)
  })

  test('once a minute while the page is open; closed, back to the item`s pace', async () => {
    vi.useFakeTimers()
    await boot()

    const { closePage } = await show()

    // The list read at boot is fresh: opening the page reads nothing more.
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await later(HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(2)
    await later(HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(3)

    await closePage()
    await later(HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(3)
    await later(HPC_JOBS_STATUS_PACE_MS - HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(4)
  })

  test('the page opened after a while reads at once', async () => {
    vi.useFakeTimers()
    await boot()

    const closed = render(<Screen page={false} />)

    await flush()
    await later(HPC_JOBS_PAGE_PACE_MS + 1000)
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await act(async () => closed.rerender(<Screen page />))
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(2)
  })

  test('the window hidden: nothing is read, page open or not; shown again, a read that is due is made', async () => {
    vi.useFakeTimers()
    await boot()
    await show()
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await setVisible(false)
    await later(10 * HPC_JOBS_STATUS_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await setVisible(true)
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(2)

    // Shown again before a read is due: none is made until it is.
    await setVisible(false)
    await later(1000)
    await setVisible(true)
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(2)
    await later(HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(3)
  })

  test('not connected, nothing is read however long; a disconnect stops the reads', async () => {
    vi.useFakeTimers()
    await boot({ cluster: { signedIn: false } })
    await show()

    await later(10 * HPC_JOBS_STATUS_PACE_MS)
    expect(view.api.jobs).not.toHaveBeenCalled()

    await act(async () => cluster.set({ signedIn: true }))
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(1)

    await act(async () => cluster.set({ signedIn: false }))
    await later(10 * HPC_JOBS_STATUS_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(1)
    expect(label()).toBe('HPC · not connected')
  })

  test('the cluster not set up: nothing is read', async () => {
    vi.useFakeTimers()
    await boot({ cluster: { saved: false, signedIn: false } })
    await show()
    await later(10 * HPC_JOBS_STATUS_PACE_MS)

    expect($hpcJobsReadable.get()).toBe(false)
    expect(view.api.jobs).not.toHaveBeenCalled()
  })
})

describe('with a row off', () => {
  test.each<[string, Setup]>([
    ['row F19 off', { f19: 'off' }],
    ['row F20 off', { f20: 'off' }],
    ['a stock build', { variant: 'stock' }]
  ])('%s: no section, nothing in the status item, and nothing is read', async (_name, setup) => {
    vi.useFakeTimers()
    await boot(setup)
    await show()
    await later(10 * HPC_JOBS_STATUS_PACE_MS)

    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
    expect(registry.getArea(HPC_STATUS_AREAS.detail)).toEqual([])
    expect(registry.getArea(HPC_STATUS_AREAS.sections)).toEqual([])
    expect(screen.queryByTestId('athena-hpc-jobs')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-status-jobs-count')).toBeNull()
    expect($hpcJobsReadable.get()).toBe(false)
    await readHpcJobsView({ refresh: true })
    expect(view.api.jobs).not.toHaveBeenCalled()
  })

  test('a row going off takes the section and the count out and stops the reads; back on puts them back', async () => {
    vi.useFakeTimers()
    await boot()
    await show(false)
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA).map(section => section.id)).toEqual([HPC_JOBS_ID])
    expect(label()).toBe(`HPC · ${USER}· 2 jobs`)

    await act(async () => setClientConfigSnapshot(snapshot({ f19: 'off' })))
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
    expect(registry.getArea(HPC_STATUS_AREAS.detail)).toEqual([])
    expect($hpcJobsView.get().jobs).toEqual([])

    const before = view.api.jobs.mock.calls.length

    await later(10 * HPC_JOBS_STATUS_PACE_MS)
    expect(view.api.jobs).toHaveBeenCalledTimes(before)

    await act(async () => setClientConfigSnapshot(snapshot({})))
    await flush()
    expect(view.api.jobs).toHaveBeenCalledTimes(before + 1)
    expect($hpcActiveJobs.get().map(active => active.id)).toEqual(['1001', '1002'])
  })
})

describe('for later slices', () => {
  test('a chat`s jobs that run or wait, by the chat`s id (slice 10)', () => {
    const jobs = [
      RUNNING,
      WAITING,
      job('1003', { chat: 'chat-2' }),
      job('980', { chat: 'chat-1', ended: '2026-12-07T09:00:00', phase: 'ended', state: 'COMPLETED' })
    ]

    expect(hpcJobsOfChat(jobs, 'chat-1').map(mine => mine.id)).toEqual(['1001'])
    expect(hpcJobsOfChat(jobs, 'chat-1', 'all').map(mine => mine.id)).toEqual(['1001', '980'])
    expect(hpcJobsOfChat(jobs, 'chat-3')).toEqual([])
    expect(hpcJobsOfChat(jobs, null)).toEqual([])
  })

  test('the row`s actions are one cell (slice 07 adds Output and Cancel there)', () => {
    render(<HpcJobRowActions job={WAITING} />)

    expect(screen.getByTestId('athena-hpc-job-actions-1002').textContent).toBe('')
    expect(hpcJobProgress(WAITING)).toBe('Waiting: Priority')
    expect(hpcJobProgress({ ...WAITING, reason: '' })).toBe('Waiting')
    expect(hpcJobProgress(DONE)).toBe('00:20:00')
  })
})
