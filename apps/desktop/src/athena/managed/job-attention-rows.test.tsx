// F37 slice 22: the HPC and Expedition rows of the left panel say how many jobs run or failed, and a chat with such a
// job has a mark. The sidebar is the app's; main is a stand-in.
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ChatSidebar } from '@/app/chat/sidebar'
import { $workspaceIsPage, contributedRoutes } from '@/app/routes'
import { SidebarProvider } from '@/components/ui/sidebar'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $selectedStoredSessionId, $sessions, _resetLegacyDiscardForTests } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import { makeSessionInfo } from '@/test/session-info'

import type { ExpeditionState } from '../../../electron/athena/expedition-types'
import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { $expedition } from './expedition'
import { EXPEDITION_PAGE_ROUTE, installExpeditionPage } from './expedition-page'
import { $expeditionOverview } from './expedition-view'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster } from './hpc-cluster'
import { followHpcConnection } from './hpc-connection'
import { followHpcJobsView } from './hpc-jobs-view'
import { HPC_PAGE_ROUTE, installHpcPage } from './hpc-page'
import { fakeHpcCluster, hpcFixtureJob } from './hpc-view-fixture'
import { installJobAttention } from './job-attention-rows'
import { $jobFailures, EXPEDITION_OVERVIEW_PACE_MS, JOB_FAILURES_KEY } from './job-attention-store'
import { LUNA, managedSnapshot, SOL } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

const EXPEDITION: ExpeditionState = {
  baseUrl: 'https://workbench.example',
  connection: { state: 'connected', username: 'researcher1' },
  key: { canSave: true, saved: true }
}

const failedJob = (id: string, chat: null | string = null) =>
  hpcFixtureJob(id, { chat, ended: '2026-12-23T10:00:00', phase: 'ended', state: 'FAILED' })

const run = (id: string, state: string) => ({ ended_at: null, id, started_at: null, state })

const overviewOf = (...states: string[]) => ({
  age_seconds: 0,
  jobs: [
    {
      athena: true,
      chat: 'chat-b',
      environment: [],
      id: 'job-1',
      name: 'fit-model',
      project_id: 'project-1',
      project_name: 'Project',
      runs: states.map((state, i) => run(`run-${i}`, state)),
      runs_after: null,
      schedule: null,
      script: 'fit.py'
    }
  ],
  left_out: [],
  more_jobs: false,
  projects: [],
  read_at: '2026-12-23T10:00:00Z',
  runs_not_read: [],
  status: 'overview' as const,
  summary: { failed: 0, running: 0, scheduled: 0, succeeded: 0 },
  truncated: false
})

let offs: (() => void)[] = []
let jobs: HpcViewJob[] = []
let overview = overviewOf()
let readOverview: ReturnType<typeof vi.fn>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

function snapshot(f37: 'off' | 'on') {
  const base = managedSnapshot([SOL, LUNA], { default: 'gpt-6-sol' })

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { level: 'full' },
      features: { ...(base.config.features as object), F28: 'on', F37: f37 }
    }
  } as typeof base
}

async function boot({ f37 = 'on', saved = true }: { f37?: 'off' | 'on'; saved?: boolean } = {}) {
  readOverview = vi.fn(async () => overview)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    expeditionView: { overview: readOverview },
    hpcCluster: fakeHpcCluster({ saved, signedIn: saved }).api,
    hpcView: { jobs: vi.fn(async () => ({ accountingRead: true, at: Date.now(), jobs, ok: true, queueRead: true })) },
    policy: { record: vi.fn() }
  }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcPage(),
    installExpeditionPage(),
    followHpcConnection(),
    followHpcJobsView(),
    installJobAttention()
  ]
  setClientConfigSnapshot(snapshot(f37))
  $expedition.set(saved ? EXPEDITION : { ...EXPEDITION, connection: undefined, key: { canSave: true, saved: false } })
  await flush()
  await flush()
}

/** The app closed: what is not stored is gone. */
function quit() {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $expedition.set(null)
  $expeditionOverview.set(null)
  $hpcCluster.set(null)
}

const noop = () => {}

const sidebar = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <SidebarProvider>
        <ChatSidebar
          currentView="chat"
          onArchiveSession={noop}
          onBranchSession={noop}
          onDeleteSession={noop}
          onLoadMoreSessions={noop}
          onManageCronJob={noop}
          onNavigate={noop}
          onNewSessionInWorkspace={noop}
          onNewSessionSplit={noop}
          onResumeSession={noop}
          onRetrySessions={async () => {}}
          onTriggerCronJob={async () => {}}
        />
      </SidebarProvider>
    </MemoryRouter>
  )

/** The page at `path`, as its route draws it. */
const page = (path: string) =>
  render(
    <MemoryRouter>
      {contributedRoutes()
        .find(route => route.path === path)!
        .render!()}
    </MemoryRouter>
  )

const row = (name: string) => screen.queryByRole('button', { name })
const mark = (name: string) => screen.queryByRole('img', { name })

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  window.localStorage.clear()
  _resetLegacyDiscardForTests()
  $jobFailures.set({ seen: [], unseen: [] })
  jobs = []
  overview = overviewOf()
  $sessions.set([
    makeSessionInfo({ id: 'chat-a', last_active: 2, started_at: 1, title: 'Annotate both cohorts' }),
    makeSessionInfo({ id: 'chat-b', last_active: 1, started_at: 1, title: 'Fit the model' })
  ])
})

afterEach(() => {
  quit()
  $sessions.set([])
  $selectedStoredSessionId.set(null)
  $sessionStates.set({})
  $workspaceIsPage.set(false)
  vi.useRealTimers()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe("the pages' rows", () => {
  test('say how many jobs run, as one item with the name', async () => {
    jobs = [hpcFixtureJob('1'), hpcFixtureJob('2', { phase: 'waiting', state: 'PENDING' })]
    overview = overviewOf('running', 'scheduling', 'succeeded')
    await boot()
    sidebar()

    expect(row('HPC, 1 running')).not.toBeNull()
    expect(row('Expedition, 2 running')).not.toBeNull()
  })

  test('a failure takes the place of the running count', async () => {
    jobs = [hpcFixtureJob('1'), failedJob('2')]
    await boot()
    sidebar()

    expect(row('HPC, 1 failed')).not.toBeNull()
    expect(screen.queryByText('1 running')).toBeNull()
  })

  test.each([
    ['with nothing running', {}],
    ['before setup', { saved: false }]
  ])('are as before %s', async (_name, setup) => {
    await boot(setup)
    sidebar()

    expect(row('HPC')).not.toBeNull()
    expect(row('Expedition')).not.toBeNull()
  })

  test('are as before with row F37 off, and Expedition is not read for them', async () => {
    jobs = [hpcFixtureJob('1'), failedJob('2', 'chat-a')]
    overview = overviewOf('running')
    await boot({ f37: 'off' })
    sidebar()

    expect(row('HPC')).not.toBeNull()
    expect(row('Expedition')).not.toBeNull()
    expect(mark('HPC job failed')).toBeNull()
    expect(readOverview).not.toHaveBeenCalled()
  })
})

describe('a failure is seen', () => {
  test('by opening the page, and stays so after a restart', async () => {
    jobs = [failedJob('1', 'chat-a')]
    await boot()
    sidebar()
    expect(row('HPC, 1 failed')).not.toBeNull()
    expect(mark('HPC job failed')).not.toBeNull()

    await act(async () => void page(HPC_PAGE_ROUTE))
    expect(row('HPC')).not.toBeNull()
    expect(mark('HPC job failed')).toBeNull()

    quit()
    await boot()
    sidebar()
    expect(row('HPC')).not.toBeNull()
  })

  test("by opening its chat, and not another chat's", async () => {
    jobs = [failedJob('1', 'chat-a')]
    overview = overviewOf('failed')
    await boot()
    sidebar()

    await act(async () => $selectedStoredSessionId.set('chat-a'))
    expect(row('HPC')).not.toBeNull()
    expect(row('Expedition, 1 failed')).not.toBeNull()
    expect(mark('Expedition job failed')).not.toBeNull()
  })

  test('not by a page in front of the chat', async () => {
    jobs = [failedJob('1', 'chat-a')]
    $workspaceIsPage.set(true)
    $selectedStoredSessionId.set('chat-a')
    await boot()
    sidebar()

    expect(row('HPC, 1 failed')).not.toBeNull()
  })

  test('only then: an unseen one is marked after a restart, before the cluster answers', async () => {
    jobs = [failedJob('1', 'chat-a')]
    await boot()
    expect(window.localStorage.getItem(JOB_FAILURES_KEY)).toContain('hpc:1:')

    quit()
    sidebar()
    offs = [installFeaturePolicy(), installModelPolicy(), installJobAttention()]
    await act(async () => setClientConfigSnapshot(snapshot('on')))
    expect(mark('HPC job failed')).not.toBeNull()
  })

  test("on Expedition, by opening Expedition's page", async () => {
    overview = overviewOf('failed', 'running')
    await boot()
    sidebar()
    expect(row('Expedition, 1 failed')).not.toBeNull()

    await act(async () => void page(EXPEDITION_PAGE_ROUTE))
    expect(row('Expedition, 1 running')).not.toBeNull()
  })
})

describe("a chat's row", () => {
  test("has the page's icon while its job runs, and nothing more once the chat waits for the user", async () => {
    jobs = [hpcFixtureJob('1', { chat: 'chat-a' })]
    overview = overviewOf('running')
    await boot()
    sidebar()

    expect(mark('Job running on HPC')!.querySelector('.tabler-icon-server-2')).not.toBeNull()
    expect(mark('Job running on Expedition')!.querySelector('.tabler-icon-cloud')).not.toBeNull()

    await act(async () => $sessionStates.set({ runtime: { ...createClientSessionState('chat-a'), needsInput: true } }))
    expect(mark('Job running on HPC')).toBeNull()
    expect(mark('Job running on Expedition')).not.toBeNull()
  })
})

test('Expedition is read again every two minutes, and not while the window is hidden', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  await boot()
  expect(readOverview).toHaveBeenCalledTimes(1)

  await act(async () => void vi.advanceTimersByTime(EXPEDITION_OVERVIEW_PACE_MS))
  expect(readOverview).toHaveBeenCalledTimes(2)

  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  await act(async () => void vi.advanceTimersByTime(EXPEDITION_OVERVIEW_PACE_MS * 3))
  expect(readOverview).toHaveBeenCalledTimes(2)
  state.mockRestore()
})
