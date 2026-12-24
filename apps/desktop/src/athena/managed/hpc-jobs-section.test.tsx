// F20 slice 06: the user's jobs on the HPC page and in the status item.
// - The Jobs section is a table of the user's jobs, running and waiting first, with Refresh and "Only from Athena".
//   A job submitted from a chat is marked, and "Open chat" opens that chat.
// - The status item says "· 2 jobs" while two jobs run or wait, and nothing with none; its popover lists five.
// - The list is read when the HPC becomes connected, every 2 minutes for the item, once a minute while the page is
//   open, and never while the window is hidden, the HPC is not connected, or a row is off. A request names no user.
// - It works while the agent is paused. Not connected, the section says so in one line: the page's notice has the
//   one Connect button.
// F20 slice 07: one job from its row, and "Cancel all Athena jobs" on the page.
// - "Output" opens a dialog with the job's id and name and the end of its output file, scrolled to the end, with
//   Refresh; when there is none, why, in words. The window sends the job's id only.
// - "Cancel", on a job that runs or waits, asks once, then has main cancel that job only and reads the list again;
//   a refusal is said in words.
// - "Cancel all Athena jobs" is under the table and works as it did in Settings.
// F25 slice 02: the table shows a page of the jobs at a time.
// - More than 10 jobs: 10 rows and a pager under the table; 10 or fewer, no pager.
// - "Only from Athena" goes back to page 1; a read keeps the page; a list that became shorter shows its last page.
// - The dialogs, the status item, the chat's jobs and "Cancel all Athena jobs" are about every page.
// F25 slice 03: the pager has a choice of 10, 15 or 25 jobs a page, kept on this computer.
// Main is a stand-in (`window.athenaDesktop.hpcCluster` and `.hpcView`). The status bar is the app's own.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { sessionRoute } from '@/app/routes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type {
  AthenaHpcClusterApi,
  HpcAthenaJobsResult,
  HpcClusterState,
  HpcTestResult
} from '../../../electron/athena/hpc-cluster-types'
import type {
  AthenaHpcViewApi,
  HpcViewJob,
  HpcViewJobCancelResult,
  HpcViewJobOutputFailure,
  HpcViewJobOutputResult,
  HpcViewJobsResult
} from '../../../electron/athena/hpc-view-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { allowedStatusbarItems } from './entry-points'
import { installFeaturePolicy } from './feature-policy'
import { useFeatureFilter } from './features'
import { HPC_ATHENA_JOBS } from './hpc-athena-jobs'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import {
  HPC_JOB_OUTPUT_FAILURES,
  HPC_JOBS,
  HPC_JOBS_FAILURES,
  HPC_JOBS_ID,
  HPC_JOBS_PAGE_SIZE,
  hpcJobCancelFailure,
  hpcJobProgress,
  HpcJobRowActions,
  installHpcJobsView
} from './hpc-jobs-section'
import {
  $hpcActiveJobs,
  $hpcJobsPageSize,
  $hpcJobsReadable,
  $hpcJobsView,
  HPC_JOBS_PAGE_PACE_MS,
  HPC_JOBS_PAGE_SIZE_KEY,
  HPC_JOBS_PAGE_SIZES,
  HPC_JOBS_STATUS_PACE_MS,
  hpcJobCount,
  hpcJobsOfChat,
  hpcJobsPageSize,
  readHpcJobsView
} from './hpc-jobs-view'
import { HPC_PAGE_SECTIONS_AREA, HpcPage, installHpcPage } from './hpc-page'
import { HPC_PAGER } from './hpc-pager'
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
    /** The jobs Athena submitted in the user's queue ("Cancel all Athena jobs"); null: main cannot read the queue. */
    athenaJobs: 0 as null | number,
    /** Told when "Cancel all Athena jobs" cancelled: the queue the list is read from changes with it. */
    onCancelledAll: () => {},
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
    jobs: vi.fn(async (action: 'cancel' | 'count'): Promise<HpcAthenaJobsResult> => {
      if (!main.signedIn) {
        return { failure: 'not_signed_in', ok: false }
      }

      if (main.athenaJobs === null) {
        return { failure: 'failed', ok: false }
      }

      const cancelled = action === 'cancel' ? main.athenaJobs : 0

      main.athenaJobs -= cancelled

      if (cancelled > 0) {
        main.onCancelledAll()
      }

      return { cancelled, count: main.athenaJobs, ok: true }
    }),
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
    trash: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashList: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashRestore: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const }))
  } satisfies AthenaHpcClusterApi

  return { api, main, set }
}

/** Main's side of `window.athenaDesktop.hpcView`: the jobs it would read, a job's output, and a cancel. */
function fakeView(jobs: HpcViewJob[]) {
  const main = {
    answer: null as HpcViewJobsResult | null,
    /** What main answers a cancel; null: it cancels the job, which then is no longer in the queue. */
    cancel: null as HpcViewJobCancelResult | null,
    jobs,
    /** What main answers for a job's output. */
    output: { failure: 'no_output_file', ok: false } as HpcViewJobOutputResult
  }

  const api = {
    jobCancel: vi.fn(async (id: string): Promise<HpcViewJobCancelResult> => {
      if (main.cancel) {
        return main.cancel
      }

      main.jobs = main.jobs.map(queued =>
        queued.id === id ? { ...queued, ended: '2026-12-08T12:00:00', phase: 'ended', state: 'CANCELLED' } : queued
      )

      return { ok: true }
    }),
    jobOutput: vi.fn(async (_id: string): Promise<HpcViewJobOutputResult> => main.output),
    jobs: vi.fn(
      async (_options?: { refresh?: boolean }): Promise<HpcViewJobsResult> =>
        main.answer ?? { accountingRead: true, at: Date.now(), jobs: main.jobs, ok: true, queueRead: true }
    )
  } satisfies Pick<AthenaHpcViewApi, 'jobCancel' | 'jobOutput' | 'jobs'>

  return { api, main }
}

interface Setup {
  cluster?: Parameters<typeof fakeCluster>[0]
  f19?: 'off'
  f20?: 'off'
  /** The new look (F37) off; it is on by default. */
  f37?: 'off'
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
        ...(setup.f20 ? { F20: setup.f20 } : {}),
        ...(setup.f37 ? { F37: setup.f37 } : {})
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
  $hpcJobsPageSize.set(HPC_JOBS_PAGE_SIZES[0])
  window.localStorage.removeItem(HPC_JOBS_PAGE_SIZE_KEY)
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the Jobs section of the HPC page', () => {
  // F37 slice 09: the name first, the state on a tag, the time in words.
  test('a table of the user`s jobs: running and waiting first, then the ended ones; an array is one row', async () => {
    // Main's order is kept; a list out of order is put in order.
    await boot({ jobs: [DONE, WAITING, FAILED, ARRAY, RUNNING] })
    await show()

    const rowText = (id: string) => [...row(id).children].map(cell => cell.textContent)

    expect(screen.getByRole('heading', { level: 2, name: HPC_JOBS.title })).not.toBeNull()
    expect(
      [...screen.getByTestId('athena-hpc-jobs-table').querySelectorAll('thead th')].map(head => head.textContent)
    ).toEqual(['Job', 'State', 'Time', 'Partition', 'Actions'])
    expect(rowIds()).toEqual(['1005', '1001', '1002', '991', '990'])
    expect(rowText('1001')).toEqual([
      'align1001 · Athena',
      'Running',
      '5 min, limit 2 h',
      'short',
      'Open chatSee outputCancel'
    ])
    // A waiting job says why it waits where a running one says how long it has run.
    expect(rowText('1002')).toEqual(['job 10021002 · Athena', 'Waiting', 'Reason: Priority', 'short', 'Cancel'])
    expect(rowText('991')).toEqual(['call variants991', 'Failed', 'Stopped after 10 min', 'short', 'See output'])
    expect(rowText('990')).toEqual(['job 990990', 'Finished', 'Took 20 min', 'short', 'See output'])
    expect(rowText('1005')).toEqual([
      'per sample1005 (array)',
      '1 waiting, 1 running',
      'One task: 5 min, limit 2 h',
      'short',
      'See outputCancel'
    ])

    // Slurm's own word, its own numbers, the account and the nodes are in the tooltips.
    const [, state, time, partition] = row('1001').children

    expect(state!.querySelector('[data-job-look]')!.getAttribute('title')).toBe('Slurm: RUNNING')
    expect(time!.getAttribute('title')).toBe('5:00 of 2:00:00')
    expect(partition!.getAttribute('title')).toBe('Account lab_acct · Nodes 1')

    // The request names no user: nothing but whether main reads again.
    expect(view.api.jobs.mock.calls.every(([options]) => options === undefined)).toBe(true)
  })

  test('the state is told by an icon and a word; a narrow table keeps its buttons and leaves out the partition', async () => {
    await boot({ jobs: [RUNNING, FAILED, DONE, job('989', { phase: 'ended', state: 'WARP' })] })
    await show()

    const tag = (id: string) => row(id).querySelector('[data-slot=athena-job-tag]')!

    expect(['1001', '991', '990', '989'].map(id => tag(id).getAttribute('data-job-look'))).toEqual([
      'running',
      'failed',
      'completed',
      null
    ])
    expect(['1001', '991', '990', '989'].map(id => tag(id).querySelector('svg') !== null)).toEqual([
      true,
      true,
      true,
      false
    ])
    // An unknown word as it comes.
    expect(tag('989').textContent).toBe('WARP')

    const [name, , , partition, actions] = row('1001').children

    expect(actions!.className).toContain('sticky right-0')
    expect(partition!.className).toContain('@max-[43.75rem]:hidden')
    expect(name!.querySelector('[title]')!.getAttribute('title')).toBe('align\nPartition: short')
    expect(within(actions as HTMLElement).getByRole('button', { name: HPC_JOBS.openChat })).not.toBeNull()
  })

  test('Refresh is an icon with a name, and a word with the look off', async () => {
    await boot()
    await show()
    expect(screen.getByTestId('athena-hpc-jobs-refresh').textContent).toBe('')
    expect(screen.getByTestId('athena-hpc-jobs-refresh').getAttribute('aria-label')).toBe(HPC_JOBS.refresh)

    await act(async () => setClientConfigSnapshot(snapshot({ f37: 'off' })))
    expect(screen.getByTestId('athena-hpc-jobs-refresh').textContent).toBe(HPC_JOBS.refresh)
  })

  test('with the look (F37) off, a table of the user`s jobs: running and waiting first, then the ended ones; an array is one row', async () => {
    // Main's order is kept; a list out of order is put in order.
    await boot({ f37: 'off', jobs: [DONE, WAITING, FAILED, ARRAY, RUNNING] })
    await show()

    expect(screen.getByRole('heading', { level: 2, name: HPC_JOBS.title })).not.toBeNull()
    expect(
      [...screen.getByTestId('athena-hpc-jobs-table').querySelectorAll('th')].map(head => head.textContent)
    ).toEqual(['ID', 'Name', 'State', 'Elapsed', 'Partition', 'Chat', ''])
    expect(rowIds()).toEqual(['1005', '1001', '1002', '991', '990'])
    expect(cells('1001')).toEqual([
      '1001',
      'align',
      'RUNNING',
      '5:00 of 2:00:00',
      'short',
      'Athena',
      'OutputCancelOpen chat'
    ])
    // A waiting job says why it waits where a running one says how long it has run.
    expect(cells('1002')).toEqual(['1002', 'job 1002', 'PENDING', 'Waiting: Priority', 'short', 'Athena', 'Cancel'])
    expect(cells('991')).toEqual(['991', 'call variants', 'FAILED', '00:10:00', 'short', '', 'Output'])
    expect(cells('1005')).toEqual([
      '1005 (array)',
      'per sample',
      '1 PENDING, 1 RUNNING',
      '5:00 of 2:00:00',
      'short',
      '',
      'OutputCancel'
    ])
    expect(row('1001').querySelectorAll('td')[4]!.getAttribute('title')).toBe('Account lab_acct · Nodes 1')

    // The request names no user: nothing but whether main reads again.
    expect(view.api.jobs.mock.calls.every(([options]) => options === undefined)).toBe(true)
  })

  // F36 slice 17. jsdom draws nothing: the classes are what keeps the buttons in view.
  test('with the look (F37) off, a failed job is marked, and a narrow table keeps its buttons and leaves out two columns', async () => {
    await boot({ f37: 'off', jobs: [RUNNING, FAILED, DONE, job('989', { phase: 'ended', state: 'WARP' })] })
    await show()

    const look = (id: string) => row(id).querySelector('[data-job-look]')?.getAttribute('data-job-look')

    expect(['1001', '991', '990', '989'].map(look)).toEqual(['running', 'failed', 'completed', undefined])
    expect(cells('989')[2]).toBe('WARP')

    const [, name, , , partition, chat, actions] = row('1001').querySelectorAll('td')

    expect(actions!.className).toContain('sticky right-0')
    expect(partition!.className).toContain('@max-[43.75rem]:hidden')
    expect(chat!.className).toContain('@max-[43.75rem]:hidden')
    expect(name!.getAttribute('title')).toBe('align\nPartition: short')
    expect(within(actions as HTMLElement).getByRole('button', { name: HPC_JOBS.openChat })).not.toBeNull()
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

  test('not connected: the section says so in one line, with no Connect of its own, and no list is read', async () => {
    await boot()
    // Connected before, so the page is past its setup card.
    await act(async () => cluster.set({ signedIn: false }))
    view.api.jobs.mockClear()
    await show()

    const section = screen.getByTestId('athena-hpc-jobs-not-connected')

    expect(section.textContent).toBe(HPC_JOBS.notConnected)
    expect(section.querySelector('button')).toBeNull()
    expect(screen.queryByTestId('athena-hpc-jobs')).toBeNull()
    // "Cancel all Athena jobs" is not there either, and main is asked nothing.
    expect(screen.queryByTestId('athena-hpc-jobs-cancel')).toBeNull()
    expect(cluster.api.jobs).not.toHaveBeenCalled()
    expect(view.api.jobs).not.toHaveBeenCalled()
    await readHpcJobsView({ refresh: true })
    expect(view.api.jobs).not.toHaveBeenCalled()

    // One Connect button on the page: the page's own notice. Main holds nothing, so the dialog opens.
    const connect = screen.getAllByRole('button', { name: HPC_STATUS.connect })

    expect(connect).toHaveLength(1)
    expect(screen.getByTestId('athena-hpc-page-notice').contains(connect[0]!)).toBe(true)
    await act(async () => void fireEvent.click(connect[0]!))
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

describe('one job`s output (slice 07)', () => {
  const inRow = (id: string, name: string) => within(row(id)).getByRole('button', { name })
  const openOutput = (id: string) => act(async () => void fireEvent.click(inRow(id, HPC_JOBS.outputLook)))
  const dialog = () => screen.getByTestId('athena-hpc-job-output')
  const shownText = () => screen.getByTestId('athena-hpc-job-output-text')
  const refresh = () => act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-job-output-refresh')))

  const output = (text: string, truncated = false): HpcViewJobOutputResult => ({
    at: Date.now(),
    ok: true,
    size: text.length,
    text,
    truncated
  })

  test('"Output" is on a job that runs or ended, not on one that waits', async () => {
    await boot()
    await show()

    expect(within(row('1001')).queryByRole('button', { name: HPC_JOBS.outputLook })).not.toBeNull()
    expect(within(row('991')).queryByRole('button', { name: HPC_JOBS.outputLook })).not.toBeNull()
    expect(within(row('1002')).queryByRole('button', { name: HPC_JOBS.outputLook })).toBeNull()
  })

  test('the dialog shows the job`s id and name and the end of the file, at its end; Refresh reads again', async () => {
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')

    // jsdom lays nothing out: every element is this tall inside.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 480 })

    try {
      await boot()
      await show()
      view.main.output = output('step 1 done\nstep 2 done\n')
      expect(view.api.jobOutput).not.toHaveBeenCalled()

      await openOutput('1001')

      expect(dialog().textContent).toContain(HPC_JOBS.outputTitle('1001'))
      expect(dialog().textContent).toContain('align')
      expect(shownText().textContent).toBe('step 1 done\nstep 2 done\n')
      expect(shownText().className).toContain('font-mono')
      expect(shownText().className).toContain('overflow-auto')
      expect(shownText().scrollTop).toBe(480)
      expect(dialog().textContent).not.toContain(HPC_JOBS.outputCut)
      // The job's id and nothing else: no path leaves the window.
      expect(view.api.jobOutput.mock.calls).toEqual([['1001']])

      view.main.output = output('step 2 done\nstep 3 done\n', true)
      shownText().scrollTop = 0
      await refresh()

      expect(view.api.jobOutput.mock.calls).toEqual([['1001'], ['1001']])
      expect(shownText().textContent).toBe('step 2 done\nstep 3 done\n')
      expect(shownText().scrollTop).toBe(480)
      expect(dialog().textContent).toContain(HPC_JOBS.outputCut)

      // Closed and opened for another job: that job's output, read again.
      await act(async () => void fireEvent.keyDown(dialog(), { key: 'Escape' }))
      expect(screen.queryByTestId('athena-hpc-job-output')).toBeNull()
      view.main.output = output('')
      await openOutput('991')
      expect(dialog().textContent).toContain(HPC_JOBS.outputTitle('991'))
      expect(screen.getByTestId('athena-hpc-job-output-empty').textContent).toBe(HPC_JOBS.outputEmpty)
      expect(view.api.jobOutput.mock.calls.at(-1)).toEqual(['991'])
    } finally {
      if (height) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', height)
      } else {
        delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      }
    }
  })

  test('when there is no output the dialog says why, in words; Refresh asks again', async () => {
    await boot()
    await show()

    const said = () => screen.getByTestId('athena-hpc-job-output-failure')
    const failures = Object.keys(HPC_JOB_OUTPUT_FAILURES) as HpcViewJobOutputFailure[]

    view.main.output = { failure: 'file_missing', ok: false }
    await openOutput('1001')
    expect(said().textContent).toBe(HPC_JOB_OUTPUT_FAILURES.file_missing)
    expect(said().getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId('athena-hpc-job-output-text')).toBeNull()

    for (const failure of failures) {
      view.main.output = { failure, ok: false }
      await refresh()
      expect(said().textContent, failure).toBe(HPC_JOB_OUTPUT_FAILURES[failure])
    }

    expect(failures.sort()).toEqual([
      'bad_request',
      'denied_path',
      'failed',
      'file_missing',
      'no_output_file',
      'not_configured',
      'not_found',
      'not_signed_in',
      'not_text',
      'other_user',
      'slurm_unavailable',
      'unreadable'
    ])
    expect(HPC_JOB_OUTPUT_FAILURES.denied_path).toContain('administrator keeps Athena out of')
    expect(HPC_JOB_OUTPUT_FAILURES.not_text).toContain('not text')

    // Main did not answer at all.
    view.api.jobOutput.mockRejectedValueOnce(new Error('no answer'))
    await refresh()
    expect(said().textContent).toBe(HPC_JOB_OUTPUT_FAILURES.failed)

    // The file is there now.
    view.main.output = output('started\n')
    await refresh()
    expect(shownText().textContent).toBe('started\n')
    expect(screen.queryByTestId('athena-hpc-job-output-failure')).toBeNull()
  })
})

describe('cancelling one job (slice 07)', () => {
  const cancelIn = (id: string) =>
    act(async () => void fireEvent.click(within(row(id)).getByRole('button', { name: HPC_JOBS.cancel })))

  const confirm = () =>
    act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelConfirm })))

  test('"Cancel" is on a job that runs or waits, not on one that ended', async () => {
    await boot()
    await show()

    expect(within(row('1001')).queryByRole('button', { name: HPC_JOBS.cancel })).not.toBeNull()
    expect(within(row('1002')).queryByRole('button', { name: HPC_JOBS.cancel })).not.toBeNull()
    expect(within(row('991')).queryByRole('button', { name: HPC_JOBS.cancel })).toBeNull()
  })

  test('it asks once; "Keep it" cancels nothing; "Cancel job" cancels that job only and reads the list again', async () => {
    await boot()
    await show()

    await cancelIn('1002')
    expect(screen.getByRole('dialog').textContent).toContain('Cancel job 1002?')
    expect(screen.getByRole('dialog').textContent).toContain('job 1002')
    expect(view.api.jobCancel).not.toHaveBeenCalled()

    await press(HPC_JOBS.cancelKeep)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.api.jobCancel).not.toHaveBeenCalled()

    const reads = view.api.jobs.mock.calls.length

    await cancelIn('1002')
    await confirm()
    await flush()

    // That job, by its id and nothing else; then the list from the cluster again.
    expect(view.api.jobCancel.mock.calls).toEqual([['1002']])
    expect(view.api.jobs.mock.calls.slice(reads)).toEqual([[{ refresh: true }]])
    expect(row('1002').getAttribute('data-athena-hpc-job-phase')).toBe('ended')
    expect(row('1001').getAttribute('data-athena-hpc-job-phase')).toBe('running')
    expect(within(row('1002')).queryByRole('button', { name: HPC_JOBS.cancel })).toBeNull()
    // Asked once: the dialog closes by itself.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(view.api.jobCancel).toHaveBeenCalledTimes(1)
  })

  test('a cancel main refused is said in words, and the list is read again', async () => {
    await boot()
    await show()

    const reads = view.api.jobs.mock.calls.length

    view.main.cancel = { failure: 'other_user', ok: false }
    await cancelIn('1001')
    await confirm()
    await flush()

    expect(screen.getByRole('dialog').textContent).toContain('another user')
    expect(view.api.jobs.mock.calls.slice(reads)).toEqual([[{ refresh: true }]])
    expect(row('1001').getAttribute('data-athena-hpc-job-phase')).toBe('running')

    // Main did not answer at all.
    view.api.jobCancel.mockRejectedValueOnce(new Error('no answer'))
    await confirm()
    await flush()
    expect(screen.getByRole('dialog').textContent).toContain('Athena could not cancel the job. Try again.')

    await press(HPC_JOBS.cancelKeep)
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(hpcJobCancelFailure({ failure: 'already_ended', ok: false, state: 'COMPLETED' })).toBe(
      'The job has already ended (COMPLETED).'
    )
    expect(hpcJobCancelFailure({ failure: 'already_ended', ok: false, state: '' })).toBe('The job has already ended.')
    expect(hpcJobCancelFailure({ failure: 'failed', message: 'scancel: error: no', ok: false })).toBe(
      'Slurm did not cancel the job: scancel: error: no'
    )

    for (const failure of [
      'not_configured',
      'not_found',
      'not_signed_in',
      'slurm_unavailable',
      'bad_request'
    ] as const) {
      expect(hpcJobCancelFailure({ failure, ok: false }), failure).toMatch(/\.$/)
    }
  })

  test('an array says that every task is cancelled', async () => {
    await boot({ jobs: [ARRAY] })
    await show()

    await cancelIn('1005')
    expect(screen.getByRole('dialog').textContent).toContain(HPC_JOBS.cancelArray)
  })
})

// F25 slice 01: the two dialogs are the section's, so one stays when its job's row leaves the table.
describe('a dialog whose job leaves the table (F25 slice 01)', () => {
  const inRow = (id: string, name: string) => within(row(id)).getByRole('button', { name })

  test('the Output dialog stays, with the job`s id and name, when a read no longer holds the job', async () => {
    await boot()
    await show()
    view.main.output = { at: Date.now(), ok: true, size: 5, text: 'done\n', truncated: false }

    await act(async () => void fireEvent.click(inRow('1001', HPC_JOBS.outputLook)))
    expect(screen.getByTestId('athena-hpc-job-output').textContent).toContain(HPC_JOBS.outputTitle('1001'))

    // The section's Refresh, behind the dialog.
    view.main.jobs = [WAITING, FAILED, DONE]
    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-refresh')))
    await flush()

    expect(screen.queryByTestId('athena-hpc-job-1001')).toBeNull()
    expect(screen.getByTestId('athena-hpc-job-output').textContent).toContain(HPC_JOBS.outputTitle('1001'))
    expect(screen.getByTestId('athena-hpc-job-output').textContent).toContain('align')
    expect(screen.getByTestId('athena-hpc-job-output-text').textContent).toBe('done\n')
  })

  test('the Cancel confirm reaches "Cancelled" when the read after the cancel no longer holds the job', async () => {
    await boot()
    await show()
    // Main cancels the job, and the cluster then lists it nowhere.
    view.api.jobCancel.mockImplementationOnce(async id => {
      view.main.jobs = view.main.jobs.filter(queued => queued.id !== id)

      return { ok: true }
    })

    await act(async () => void fireEvent.click(inRow('1002', HPC_JOBS.cancel)))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelConfirm })))
    await flush()

    expect(view.api.jobCancel.mock.calls).toEqual([['1002']])
    expect(screen.queryByTestId('athena-hpc-job-1002')).toBeNull()
    expect(screen.getByRole('dialog').textContent).toContain('Cancel job 1002?')
    expect(screen.getByRole('dialog').textContent).toContain(HPC_JOBS.cancelDone)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('one Output dialog and one Cancel confirm at most', async () => {
    await boot()
    await show()

    await act(async () => void fireEvent.click(inRow('1001', HPC_JOBS.outputLook)))
    expect(screen.getAllByTestId('athena-hpc-job-output')).toHaveLength(1)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close' })))

    await act(async () => void fireEvent.click(inRow('1001', HPC_JOBS.cancel)))
    await press(HPC_JOBS.cancelKeep)
    await act(async () => void fireEvent.click(inRow('1002', HPC_JOBS.cancel)))

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog').textContent).toContain('Cancel job 1002?')
    expect(view.api.jobCancel).not.toHaveBeenCalled()
  })
})

describe('the table a page at a time (F25 slice 02)', () => {
  /** `count` running jobs, 3001 up: the table lists the newest first. */
  const running = (count: number, patch: (index: number) => Partial<HpcViewJob> = () => ({})) =>
    Array.from({ length: count }, (_, index) => job(String(3001 + index), patch(index)))

  /** The ids `from` down to `to`, as the table lists them. */
  const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, index) => String(from - index))

  const pager = () => screen.queryByTestId('athena-hpc-pager')
  const range = () => screen.getByTestId('athena-hpc-pager-range').textContent
  const next = () => press('Go to next page')
  const goTo = (page: number) => press(HPC_PAGER.goToPage(page))
  const refresh = () => act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-refresh')))
  const onlyAthena = () => act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-only-athena')))

  test('25 jobs: 10 rows and the pager under the table; Next shows the next 10, and the last page 5', async () => {
    await boot({ jobs: running(25) })
    cluster.main.athenaJobs = 1
    await show()

    expect(HPC_JOBS_PAGE_SIZE).toBe(10)
    expect(rowIds()).toEqual(down(3025, 3016))
    expect(range()).toBe('1-10 of 25')
    // Under the table, above "Cancel all Athena jobs".
    expect(
      screen.getByTestId('athena-hpc-jobs-table').compareDocumentPosition(pager()!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      pager()!.compareDocumentPosition(screen.getByTestId('athena-hpc-jobs-cancel')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: HPC_PAGER.goToPage(1) }).getAttribute('aria-current')).toBe('page')

    await next()
    expect(rowIds()).toEqual(down(3015, 3006))
    expect(range()).toBe('11-20 of 25')

    await next()
    expect(rowIds()).toEqual(down(3005, 3001))
    expect(range()).toBe('21-25 of 25')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Go to next page' }).disabled).toBe(true)

    // Main was asked for nothing more: the list is cut in the window.
    expect(view.api.jobs.mock.calls.every(([options]) => options === undefined)).toBe(true)
  })

  test('10 jobs or fewer: no pager', async () => {
    await boot({ jobs: running(10) })
    await show()

    expect(rowIds()).toEqual(down(3010, 3001))
    expect(pager()).toBeNull()

    view.main.jobs = []
    await refresh()
    expect(screen.getByTestId('athena-hpc-jobs-empty').textContent).toBe(HPC_JOBS.empty)
    expect(pager()).toBeNull()
  })

  test('a waiting job and the sentence under it are one job of the page', async () => {
    await boot({
      jobs: running(11, () => ({
        phase: 'waiting',
        reason: 'Resources',
        reasonKind: 'busy',
        reasonSentence: 'The cluster is busy.',
        state: 'PENDING'
      }))
    })
    await show()

    expect(rowIds()).toEqual(down(3011, 3002))
    expect(screen.getAllByTestId(/^athena-hpc-job-wait-\d+$/)).toHaveLength(10)
  })

  test('"Only from Athena" goes back to page 1, and the range counts the jobs it leaves', async () => {
    // Athena submitted the 12 oldest.
    await boot({ jobs: running(25, index => ({ athena: index < 12 })) })
    await show()

    await goTo(3)
    expect(range()).toBe('21-25 of 25')

    await onlyAthena()
    expect(range()).toBe('1-10 of 12')
    expect(rowIds()).toEqual(down(3012, 3003))

    await next()
    expect(rowIds()).toEqual(['3002', '3001'])

    await onlyAthena()
    expect(range()).toBe('1-10 of 25')
    expect(rowIds()).toEqual(down(3025, 3016))
  })

  test('a read keeps the page: the one-minute read, Refresh, and a read that failed', async () => {
    vi.useFakeTimers()
    await boot({ jobs: running(25) })
    await show()
    await next()

    const reads = view.api.jobs.mock.calls.length

    await later(HPC_JOBS_PAGE_PACE_MS)
    expect(view.api.jobs.mock.calls.length).toBe(reads + 1)
    expect(range()).toBe('11-20 of 25')

    await refresh()
    await flush()
    expect(range()).toBe('11-20 of 25')

    view.main.answer = { failure: 'slurm_unavailable', ok: false }
    await refresh()
    await flush()
    expect(screen.getByTestId('athena-hpc-jobs-failure')).not.toBeNull()
    expect(range()).toBe('11-20 of 25')
    expect(rowIds()).toEqual(down(3015, 3006))
  })

  test('a list that became shorter shows its last page', async () => {
    await boot({ jobs: running(25) })
    await show()
    await goTo(3)

    // 12 left: page 3 is gone, page 2 is the last.
    view.main.jobs = running(12)
    await refresh()
    expect(range()).toBe('11-12 of 12')
    expect(rowIds()).toEqual(['3002', '3001'])

    // 8 left: one page, and no pager.
    view.main.jobs = running(8)
    await refresh()
    expect(rowIds()).toEqual(down(3008, 3001))
    expect(pager()).toBeNull()
  })

  test('cancelling a job that then moves to another page still ends with "Cancelled"', async () => {
    // 11 run: the cancelled one becomes the 11th of the list, on page 2.
    await boot({ jobs: running(11) })
    await show()

    await act(async () => void fireEvent.click(within(row('3011')).getByRole('button', { name: HPC_JOBS.cancel })))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelConfirm })))
    await flush()

    expect(view.api.jobCancel.mock.calls).toEqual([['3011']])
    expect(screen.queryByTestId('athena-hpc-job-3011')).toBeNull()
    expect(rowIds()).toEqual(down(3010, 3001))
    expect(screen.getByRole('dialog').textContent).toContain('Cancel job 3011?')
    expect(screen.getByRole('dialog').textContent).toContain(HPC_JOBS.cancelDone)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await next()
    expect(row('3011').getAttribute('data-athena-hpc-job-phase')).toBe('ended')
  })

  test('an open Output dialog stays when its job changes page', async () => {
    await boot({ jobs: running(11) })
    await show()
    view.main.output = { at: Date.now(), ok: true, size: 5, text: 'done\n', truncated: false }

    await act(async () => void fireEvent.click(within(row('3011')).getByRole('button', { name: HPC_JOBS.outputLook })))

    // The job ended since: the next read lists it last.
    view.main.jobs = view.main.jobs.map(queued =>
      queued.id === '3011' ? { ...queued, ended: '2026-12-08T12:00:00', phase: 'ended', state: 'COMPLETED' } : queued
    )
    await refresh()
    await flush()

    expect(screen.queryByTestId('athena-hpc-job-3011')).toBeNull()
    expect(screen.getByTestId('athena-hpc-job-output').textContent).toContain(HPC_JOBS.outputTitle('3011'))
    expect(screen.getByTestId('athena-hpc-job-output-text').textContent).toBe('done\n')
  })

  test('the status item, a chat`s jobs and "Cancel all Athena jobs" are about every page', async () => {
    // Athena submitted the oldest job, from a chat: it is on page 3.
    await boot({ jobs: running(25, index => (index === 0 ? { athena: true, chat: 'chat-9' } : {})) })
    cluster.main.athenaJobs = 1
    await show()

    expect(screen.queryByTestId('athena-hpc-job-3001')).toBeNull()
    expect(label()).toBe(`HPC · ${USER}· 25 jobs`)
    expect(hpcJobsOfChat($hpcJobsView.get().jobs, 'chat-9').map(mine => mine.id)).toEqual(['3001'])
    expect(screen.getByTestId('athena-hpc-jobs-count').textContent).toBe('1 job Athena submitted is in your queue.')

    // That job left the queue, on a page that is not shown: the count is asked again.
    const counts = cluster.api.jobs.mock.calls.length

    cluster.main.athenaJobs = 0
    view.main.jobs = view.main.jobs.filter(queued => queued.id !== '3001')
    await refresh()
    await flush()

    expect(cluster.api.jobs.mock.calls.slice(counts)).toEqual([['count']])
    // Nothing is left to cancel, so nothing is said of it.
    expect(screen.queryByTestId('athena-hpc-jobs-count')).toBeNull()
  })
})

describe('how many jobs a page holds (F25 slice 03)', () => {
  const running = (count: number) => Array.from({ length: count }, (_, index) => job(String(3001 + index)))
  const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, index) => String(from - index))
  const pager = () => screen.queryByTestId('athena-hpc-pager')
  const range = () => screen.getByTestId('athena-hpc-pager-range').textContent
  const picker = () => screen.getByRole('group', { name: HPC_PAGER.perPage })

  const choose = (size: number) =>
    act(async () => void fireEvent.click(within(picker()).getByRole('button', { name: String(size) })))

  const inUse = () => within(picker()).getByRole('button', { pressed: true }).textContent

  test('10, 15 or 25: 10 unless chosen; 25 shows 25 jobs on one page, 15 shows 15 and then 10', async () => {
    await boot({ jobs: running(25) })
    await show()

    expect(HPC_JOBS_PAGE_SIZES).toEqual([10, 15, 25])
    expect([...picker().querySelectorAll('button')].map(size => size.textContent)).toEqual(['10', '15', '25'])
    expect(inUse()).toBe('10')
    expect(rows()).toHaveLength(10)

    await choose(25)
    expect(rowIds()).toEqual(down(3025, 3001))
    expect(range()).toBe('1-25 of 25')
    // One page: the range and the picker stay, Prev, the numbers and Next go.
    expect(inUse()).toBe('25')
    expect(screen.queryByRole('navigation', { name: 'pagination' })).toBeNull()

    await choose(15)
    expect(rowIds()).toEqual(down(3025, 3011))
    expect(range()).toBe('1-15 of 25')
    await press('Go to next page')
    expect(rowIds()).toEqual(down(3010, 3001))
    expect(range()).toBe('16-25 of 25')
  })

  test('another size goes back to page 1', async () => {
    await boot({ jobs: running(40) })
    await show()

    await press(HPC_PAGER.goToPage(3))
    expect(range()).toBe('21-30 of 40')

    await choose(15)
    expect(range()).toBe('1-15 of 40')
    expect(screen.getByRole('button', { name: HPC_PAGER.goToPage(1) }).getAttribute('aria-current')).toBe('page')
  })

  test('the choice is kept: on this computer, and when the page is opened again', async () => {
    await boot({ jobs: running(25) })

    const { closePage } = await show()

    await choose(15)
    expect(window.localStorage.getItem(HPC_JOBS_PAGE_SIZE_KEY)).toBe('15')

    await closePage()
    cleanup()
    await show()
    expect(inUse()).toBe('15')
    expect(rows()).toHaveLength(15)
  })

  test('the app started again reads the choice; a kept value that is not one of the three reads as 10', async () => {
    const started = async () => {
      vi.resetModules()

      return (await import('./hpc-jobs-view')).$hpcJobsPageSize.get()
    }

    window.localStorage.setItem(HPC_JOBS_PAGE_SIZE_KEY, '25')
    expect(await started()).toBe(25)

    for (const kept of ['12', '"25"', '0', 'null', '{}', 'not json']) {
      window.localStorage.setItem(HPC_JOBS_PAGE_SIZE_KEY, kept)
      expect(await started(), kept).toBe(10)
    }

    window.localStorage.removeItem(HPC_JOBS_PAGE_SIZE_KEY)
    expect(await started()).toBe(10)
    expect([10, 15, 25, 12, '15', null, undefined].map(hpcJobsPageSize)).toEqual([10, 15, 25, 10, 10, 10, 10])
  })

  test('10 jobs or fewer: no pager, whatever size is kept', async () => {
    $hpcJobsPageSize.set(25)
    await boot({ jobs: running(10) })
    await show()

    expect(rows()).toHaveLength(10)
    expect(pager()).toBeNull()
  })

  test('from 11 jobs up to the size in use: the range and the picker, with no Prev, numbers or Next', async () => {
    $hpcJobsPageSize.set(15)
    await boot({ jobs: running(12) })
    await show()

    expect(rows()).toHaveLength(12)
    expect(range()).toBe('1-12 of 12')
    expect(inUse()).toBe('15')
    expect(screen.queryByRole('navigation', { name: 'pagination' })).toBeNull()

    // A smaller size makes a second page.
    await choose(10)
    expect(range()).toBe('1-10 of 12')
    expect(screen.getByRole('navigation', { name: 'pagination' })).not.toBeNull()
  })
})

describe('"Cancel all Athena jobs" on the page (F19 slice 30, moved by slice 07)', () => {
  const said = () => screen.getByTestId('athena-hpc-jobs-count')
  const cancelAll = () => screen.getByTestId<HTMLButtonElement>('athena-hpc-jobs-cancel')

  test('under the table: the count, one more question, then main cancels Athena`s jobs and the list is read again', async () => {
    await boot()
    cluster.main.athenaJobs = 2

    cluster.main.onCancelledAll = () => {
      view.main.jobs = [FAILED, DONE]
    }

    await show()

    const section = screen.getByTestId('athena-hpc-jobs')

    const notCovered = 'Snakemake or Nextflow run submitted itself are not covered'

    expect(section.contains(cancelAll())).toBe(true)
    expect(section.textContent).not.toContain(notCovered)
    expect(said().textContent).toBe('2 jobs Athena submitted are in your queue.')
    expect(cluster.api.jobs.mock.calls).toEqual([['count']])

    // The first press only asks; "Keep them" changes nothing.
    fireEvent.click(cancelAll())
    expect(screen.getByTestId('athena-hpc-jobs-confirm').textContent).toBe('Cancel 2 jobs')
    // What it does not cover is said with the question.
    expect(section.textContent).toContain(notCovered)
    fireEvent.click(screen.getByText(HPC_ATHENA_JOBS.cancelJobsKeep))
    expect(screen.queryByTestId('athena-hpc-jobs-confirm')).toBeNull()
    expect(cluster.api.jobs.mock.calls).toEqual([['count']])

    const reads = view.api.jobs.mock.calls.length

    fireEvent.click(cancelAll())
    await act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-jobs-confirm')))
    await flush()
    await flush()

    expect(cluster.api.jobs.mock.calls.slice(0, 2)).toEqual([['count'], ['cancel']])
    expect(view.api.jobs.mock.calls.slice(reads)).toEqual([[{ refresh: true }]])
    expect(rowIds()).toEqual(['991', '990'])
    // The list changed, so the count was asked again; nothing changed, so the result is still said.
    expect(said().textContent).toBe('Cancelled 2 jobs.')
    expect(screen.queryByTestId('athena-hpc-jobs-cancel')).toBeNull()
  })

  test('the count follows the list: a job of Athena`s that left the queue is counted out', async () => {
    await boot()
    cluster.main.athenaJobs = 2
    await show()
    expect(said().textContent).toBe('2 jobs Athena submitted are in your queue.')

    // One was cancelled from its row.
    cluster.main.athenaJobs = 1
    await act(async () => void fireEvent.click(within(row('1002')).getByRole('button', { name: HPC_JOBS.cancel })))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: HPC_JOBS.cancelConfirm })))
    await flush()
    await flush()

    expect(said().textContent).toBe('1 job Athena submitted is in your queue.')
  })

  test('a queue main cannot read is said', async () => {
    await boot()
    cluster.main.athenaJobs = null
    await show()

    expect(said().textContent).toBe(HPC_ATHENA_JOBS.jobsFailed)
    expect(said().getAttribute('role')).toBe('alert')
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

  test('the row`s actions are one cell', () => {
    render(<HpcJobRowActions job={WAITING} onCancel={() => {}} onOutput={() => {}} />)

    expect(screen.getByTestId('athena-hpc-job-actions-1002').textContent).toBe('Cancel')
    expect(hpcJobProgress(WAITING)).toBe('Waiting: Priority')
    expect(hpcJobProgress({ ...WAITING, reason: '' })).toBe('Waiting')
    expect(hpcJobProgress(DONE)).toBe('00:20:00')
  })
})
