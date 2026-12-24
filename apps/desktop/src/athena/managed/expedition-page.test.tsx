// F28 slice 35: the Expedition page. With row F28 on, a row "Expedition" below HPC in the left navigation opens a page
// at `/expedition`; with it off there is no row and the route guard refuses the path. The page shows what ran across
// the user's projects and one project's jobs and runs, each run with Output (the end of its log, as main read it) and,
// under level `full`, Stop. It reads again once a minute while it is open and the window is visible.
// Main is a stand-in (`window.athenaDesktop.expeditionView`). The sidebar and the route guard are the app's.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ChatSidebar } from '@/app/chat/sidebar'
import { appViewForPath, contributedRoutes, SIDEBAR_NAV_AREA } from '@/app/routes'
import { SidebarProvider } from '@/components/ui/sidebar'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { _resetLegacyDiscardForTests } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { EXPEDITION_NETWORK_SENTENCE, type ExpeditionState } from '../../../electron/athena/expedition-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { useAppRouteGuard } from './entry-point-guards'
import { $expedition, $expeditionTest } from './expedition'
import { EXPEDITION_JOBS, installExpeditionJobsSections } from './expedition-jobs-section'
import {
  $expeditionPageOn,
  EXPEDITION_PAGE,
  EXPEDITION_PAGE_ID,
  EXPEDITION_PAGE_ROUTE,
  ExpeditionPage,
  installExpeditionPage
} from './expedition-page'
import { EXPEDITION_SETTINGS } from './expedition-settings'
import { EXPEDITION_SETTINGS_HREF } from './expedition-settings-page'
import { expeditionStatusSentence } from './expedition-status-item'
import { EXPEDITION_PAGE_PACE_MS, useExpeditionPageReads } from './expedition-view'
import { installFeaturePolicy } from './feature-policy'
import { HPC_PAGE } from './hpc-page'
import { installHpcPage } from './hpc-page'
import { LUNA, managedSnapshot, SOL } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const AT = '2026-12-13T02:00:00Z'

const RUNNING = { ended_at: null, id: 'run000000001', started_at: AT, state: 'running' as const }

const FAILED = {
  ended_at: AT,
  failure: { kind: 'out_of_memory' as const, sentence: 'The run ran out of memory.' },
  id: 'run000000002',
  started_at: AT,
  state: 'failed' as const
}

const JOB = {
  athena: true,
  environment: [],
  id: 'job000000001',
  name: 'Monthly report',
  runs: [RUNNING, FAILED],
  runs_after: null,
  schedule: { cron: '0 6 * * 1', timezone: 'America/Toronto' },
  script: 'scripts/report.py'
}

const PROJECT = { id: 'prj000000001', jobs: 1, name: 'Strategic projects' }

/** Main's side of `window.athenaDesktop.expeditionView`. */
function fakeView() {
  return {
    chats: vi.fn(async () => []),
    jobs: vi.fn(async (projectId: string) => ({
      jobs: [JOB],
      project_id: projectId,
      status: 'listed' as const,
      truncated: false
    })),
    onChats: () => () => {},
    onModelRefused: () => () => {},
    output: vi.fn(async () => ({
      job: JOB,
      output: { bytes: 30, content: 'step done\nTraceback: boom\n', status: 'read' as const, truncated: true },
      project_id: PROJECT.id,
      run: FAILED,
      status: 'run' as const
    })),
    overview: vi.fn(async () => ({
      age_seconds: 0,
      jobs: [{ ...JOB, project_id: PROJECT.id, project_name: PROJECT.name }],
      left_out: [],
      more_jobs: false,
      projects: [PROJECT],
      read_at: AT,
      runs_not_read: [],
      status: 'overview' as const,
      summary: { failed: 1, running: 1, scheduled: 1, succeeded: 0 },
      truncated: false
    })),
    stop: vi.fn(async () => ({
      athena: true,
      job_id: JOB.id,
      project_id: PROJECT.id,
      run_id: RUNNING.id,
      state: 'stopping' as const,
      status: 'stopped' as const
    }))
  }
}

interface Setup {
  f28?: 'off'
  f37?: 'off'
  level?: 'full' | 'read'
}

function snapshot(setup: Setup): ClientConfigSnapshot {
  const base = managedSnapshot([SOL, LUNA], { default: 'gpt-6-sol' })

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { level: setup.level ?? 'full' },
      features: { ...(base.config.features as object), F28: setup.f28 ?? 'on', ...(setup.f37 ? { F37: setup.f37 } : {}) }
    }
  }
}

const STATE: ExpeditionState = {
  baseUrl: 'https://research.apps.dap.sickkids.ca',
  connection: { state: 'connected', username: 'researcher1' },
  key: { canSave: true, saved: true }
}

let offs: (() => void)[] = []
let view: ReturnType<typeof fakeView>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

async function boot(setup: Setup = {}) {
  view = fakeView()
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expeditionView: view, policy: { record: vi.fn() } }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcPage(),
    installExpeditionPage(),
    installExpeditionJobsSections()
  ]
  setClientConfigSnapshot(snapshot(setup))
  $expedition.set(STATE)
  await flush()
}

const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  window.localStorage.clear()
  _resetLegacyDiscardForTests()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $expedition.set(null)
  $expeditionTest.set({ running: false })
  $routeRequest.set(null)
  clearNotifications()
  vi.useRealTimers()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the row in the navigation and the route', () => {
  const noop = () => {}

  const noopAsync = async () => {}

  const renderSidebar = (pathname: string) =>
    render(
      <MemoryRouter initialEntries={[pathname]}>
        <SidebarProvider>
          <ChatSidebar
            currentView={appViewForPath(pathname)}
            onArchiveSession={noop}
            onBranchSession={noop}
            onDeleteSession={noop}
            onLoadMoreSessions={noop}
            onManageCronJob={noop}
            onNavigate={noop}
            onNewSessionInWorkspace={noop}
            onNewSessionSplit={noop}
            onResumeSession={noop}
            onRetrySessions={noopAsync}
            onTriggerCronJob={noopAsync}
          />
        </SidebarProvider>
      </MemoryRouter>
    )

  const row = () => screen.queryByRole('button', { name: EXPEDITION_PAGE.title })

  test('with row F28 on the row is right below HPC and opens the page; the page is at /expedition', async () => {
    await boot()
    renderSidebar(EXPEDITION_PAGE_ROUTE)

    const hpc = screen.getByRole('button', { name: HPC_PAGE.title })
    const rows = [...hpc.closest('ul')!.querySelectorAll('button')]

    expect(row()).not.toBeNull()
    expect(rows.indexOf(row() as HTMLButtonElement)).toBe(rows.indexOf(hpc as HTMLButtonElement) + 1)
    expect(row()!.classList.contains('bg-(--ui-control-active-background)')).toBe(true)
    expect($expeditionPageOn.get()).toBe(true)
    expect(contributedRoutes().map(route => route.path)).toContain(EXPEDITION_PAGE_ROUTE)
    expect(registry.getArea(SIDEBAR_NAV_AREA).map(entry => entry.id)).toContain(EXPEDITION_PAGE_ID)
    expect(appViewForPath(EXPEDITION_PAGE_ROUTE)).toBe('extension')
  })

  test('with row F28 off there is no row, no page, and the route guard refuses /expedition', async () => {
    await boot({ f28: 'off' })
    renderSidebar('/')

    expect(screen.getByRole('button', { name: 'Artifacts' })).not.toBeNull()
    expect(row()).toBeNull()
    expect(contributedRoutes().map(route => route.path)).not.toContain(EXPEDITION_PAGE_ROUTE)

    const goHome = vi.fn()

    renderHook(() => useAppRouteGuard(EXPEDITION_PAGE_ROUTE, '', goHome))
    expect(goHome).toHaveBeenCalledTimes(1)
  })

  test('row F28 going on and off puts the page in and takes it out', async () => {
    await boot()
    await act(async () => setClientConfigSnapshot(snapshot({ f28: 'off' })))
    expect(contributedRoutes().map(route => route.path)).not.toContain(EXPEDITION_PAGE_ROUTE)
    await act(async () => setClientConfigSnapshot(snapshot({})))
    expect(contributedRoutes().map(route => route.path)).toContain(EXPEDITION_PAGE_ROUTE)
  })
})

describe('the page', () => {
  const show = async () => {
    render(
      <MemoryRouter initialEntries={[EXPEDITION_PAGE_ROUTE]}>
        <ExpeditionPage />
      </MemoryRouter>
    )
    await flush()
    await flush()
  }

  test('the header names the workbench`s user and address; the overview and the jobs show the runs', async () => {
    await boot()
    await show()

    expect(screen.getByTestId('athena-expedition-page-state').textContent).toContain('researcher1')
    expect(screen.getByTestId('athena-expedition-page-address').textContent).toBe(STATE.baseUrl)
    expect(screen.getByTestId('athena-expedition-overview-counts').textContent).toBe(EXPEDITION_JOBS.counts(1, 1, 0, 1))

    const overviewRow = screen.getByTestId(`athena-expedition-overview-job-${JOB.id}`)

    expect(overviewRow.textContent).toContain(PROJECT.name)
    expect(overviewRow.textContent).toContain('Monthly report')
    expect(overviewRow.textContent).toContain('Running')

    // The first project of the overview is the one whose jobs are listed.
    await waitFor(() => expect(view.jobs).toHaveBeenCalledWith(PROJECT.id))
    expect(screen.getByTestId(`athena-expedition-run-${RUNNING.id}`).textContent).toContain('Running')
    expect(screen.getByTestId(`athena-expedition-run-${FAILED.id}`).textContent).toContain('ran out of memory')
  })

  // F36 slice 17: the HPC page's mark, with the page's own words.
  test('a run`s state is a mark with its word, and a failed run has the failed look', async () => {
    await boot()
    await show()

    const mark = (id: string) => screen.getByTestId(`athena-expedition-run-${id}`).querySelector('[data-job-look]')!

    expect(mark(RUNNING.id).getAttribute('data-job-look')).toBe('running')
    expect(mark(RUNNING.id).textContent).toBe('Running')
    expect(mark(FAILED.id).getAttribute('data-job-look')).toBe('failed')
    expect(mark(FAILED.id).textContent).toBe('Failed')
  })

  // F37 slice 09: the row and the tag of the HPC page.
  test('both tables are the HPC page`s: the state on a tag, and the time in words', async () => {
    await boot()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(AT) + 12 * 60_000)
    view.jobs.mockImplementation(async projectId => ({
      jobs: [{ ...JOB, runs: [RUNNING, { ...FAILED, ended_at: '2026-12-14T04:03:04Z' }] }],
      project_id: projectId,
      status: 'listed' as const,
      truncated: false
    }))
    await show()

    const [run, state, time] = screen.getByTestId(`athena-expedition-run-${RUNNING.id}`).children

    expect(document.querySelectorAll('[data-slot=athena-job-table]')).toHaveLength(2)
    expect(run!.textContent).toContain(RUNNING.id)
    expect(state!.querySelector('[data-slot=athena-job-tag]')!.textContent).toBe('Running')
    // The workbench tells no limit.
    expect(time!.textContent).toBe('12 min')
    expect(screen.getByTestId(`athena-expedition-run-${FAILED.id}`).children[2]!.textContent).toBe('Stopped after 1 day 2 h')
    vi.mocked(Date.now).mockRestore()
  })

  test('with the look (F37) off the overview and the runs are drawn as before', async () => {
    await boot({ f37: 'off' })
    await show()

    expect(document.querySelector('[data-slot=athena-job-table]')).toBeNull()
    expect([...document.querySelectorAll('th')].map(head => head.textContent)).toEqual(['Project', 'Job', 'Latest run', 'Schedule'])
    expect(screen.getByTestId(`athena-expedition-run-${FAILED.id}`).tagName).toBe('LI')
    expect(screen.getByTestId('athena-expedition-jobs-refresh').textContent).toBe(EXPEDITION_JOBS.refresh)
  })

  test('Output shows the end of the run`s log as main read it, in a dialog', async () => {
    await boot()
    await show()

    await act(
      async () =>
        void fireEvent.click(
          within(screen.getByTestId(`athena-expedition-run-${FAILED.id}`)).getByRole('button', {
            name: EXPEDITION_JOBS.output
          })
        )
    )
    await flush()

    expect(view.output).toHaveBeenCalledWith({ jobId: JOB.id, projectId: PROJECT.id, runId: FAILED.id })
    expect(screen.getByTestId('athena-expedition-run-output-text').textContent).toContain('Traceback: boom')
    expect(screen.getByRole('dialog').textContent).toContain(EXPEDITION_JOBS.outputCut)
  })

  test('a run of a job Athena did not create says there is no output to read', async () => {
    await boot()
    view.output.mockImplementation(
      async () =>
        ({
          job: JOB,
          output: { status: 'none', why: 'not_athena' },
          project_id: PROJECT.id,
          run: FAILED,
          status: 'run'
        }) as never
    )
    await show()

    await act(
      async () =>
        void fireEvent.click(
          within(screen.getByTestId(`athena-expedition-run-${FAILED.id}`)).getByRole('button', {
            name: EXPEDITION_JOBS.output
          })
        )
    )
    await flush()

    expect(screen.getByTestId('athena-expedition-run-output-none').textContent).toBe(
      EXPEDITION_JOBS.outputNone.not_athena
    )
  })

  test('Stop is on a run that has not ended; it asks once, then main stops that run and the page reads again', async () => {
    await boot()
    await show()

    expect(
      within(screen.getByTestId(`athena-expedition-run-${FAILED.id}`)).queryByRole('button', {
        name: EXPEDITION_JOBS.stop
      })
    ).toBeNull()

    const overviews = view.overview.mock.calls.length

    await act(
      async () =>
        void fireEvent.click(
          within(screen.getByTestId(`athena-expedition-run-${RUNNING.id}`)).getByRole('button', {
            name: EXPEDITION_JOBS.stop
          })
        )
    )
    expect(screen.getByRole('dialog').textContent).toContain(EXPEDITION_JOBS.stopTitle)
    expect(view.stop).not.toHaveBeenCalled()

    await press(EXPEDITION_JOBS.stopConfirm)
    await flush()

    expect(view.stop.mock.calls).toEqual([[{ jobId: JOB.id, projectId: PROJECT.id, runId: RUNNING.id }]])
    await waitFor(() => expect(view.overview.mock.calls.length).toBeGreaterThan(overviews))
  })

  test('another user`s run: main`s refusal is said in words', async () => {
    await boot()
    view.stop.mockImplementation(async () => ({ code: 'other_user', status: 'refused' }) as never)
    await show()

    await act(
      async () =>
        void fireEvent.click(
          within(screen.getByTestId(`athena-expedition-run-${RUNNING.id}`)).getByRole('button', {
            name: EXPEDITION_JOBS.stop
          })
        )
    )
    await press(EXPEDITION_JOBS.stopConfirm)
    await flush()

    expect(screen.getByRole('dialog').textContent).toContain("another user's")
  })

  test('under level `read` there is no Stop', async () => {
    await boot({ level: 'read' })
    await show()

    await waitFor(() => expect(screen.getByTestId(`athena-expedition-run-${RUNNING.id}`)).not.toBeNull())
    expect(screen.queryByRole('button', { name: EXPEDITION_JOBS.stop })).toBeNull()
    expect(screen.getAllByRole('button', { name: EXPEDITION_JOBS.output }).length).toBeGreaterThan(0)
  })

  // F37 slice 08: before setup, one card and one button.
  describe('before setup', () => {
    const { setup } = EXPEDITION_PAGE
    const NO_KEY: ExpeditionState = { ...STATE, connection: undefined, key: { canSave: true, saved: false } }
    const UNCHECKED: ExpeditionState = { ...STATE, connection: undefined }

    const card = () => screen.queryByTestId('athena-setup-card')
    const steps = () => within(card()!).getAllByRole('listitem')
    const buttons = () => within(screen.getByTestId('athena-expedition-page')).getAllByRole('button')

    test('with no key: the steps, the network it needs and one button to Settings; nothing is asked', async () => {
      await boot()
      $expedition.set(NO_KEY)
      await show()

      expect(card()!.textContent).toContain(EXPEDITION_NETWORK_SENTENCE)
      expect(steps().map(step => step.dataset.done)).toEqual(['false', 'false'])
      // No "Pause agent" and no second settings button.
      expect(buttons().map(button => button.textContent)).toEqual([setup.keyAction])
      expect(screen.queryByTestId('athena-expedition-page-state')).toBeNull()
      expect(screen.queryByTestId('athena-expedition-page-notice')).toBeNull()
      expect(view.overview).not.toHaveBeenCalled()
      expect(view.jobs).not.toHaveBeenCalled()

      await press(setup.keyAction)
      expect($routeRequest.get()?.path).toBe(EXPEDITION_SETTINGS_HREF)
    })

    test('a key saved: its step is ticked, and the one button checks it; then the page is there', async () => {
      await boot()
      $expedition.set(UNCHECKED)

      const test = vi.fn(async () => ({ ok: true, state: STATE, username: 'researcher1' }))
      Object.assign((window as unknown as { athenaDesktop: object }).athenaDesktop, { expedition: { test } })
      await show()

      expect(steps().map(step => step.dataset.done)).toEqual(['true', 'false'])
      expect(buttons().map(button => button.textContent)).toEqual([setup.checkAction])
      expect(test).not.toHaveBeenCalled()

      await press(setup.checkAction)
      await flush()
      expect(test).toHaveBeenCalledTimes(1)
      expect(card()).toBeNull()
      expect(screen.getByRole('button', { name: EXPEDITION_PAGE.pause })).not.toBeNull()
    })

    test('a check main did not answer is said in the card', async () => {
      await boot()
      $expedition.set(UNCHECKED)
      Object.assign((window as unknown as { athenaDesktop: object }).athenaDesktop, {
        expedition: { test: vi.fn(async () => {
          throw new Error('gone')
        }) }
      })
      await show()
      await press(setup.checkAction)

      expect(within(card()!).getByRole('alert').textContent).toBe(EXPEDITION_SETTINGS.testFailed)
    })

    test('no workbench named: the first step is the administrator`s, and there is still one button', async () => {
      await boot()
      $expedition.set({ ...NO_KEY, baseUrl: null })
      await show()

      expect(steps()[0]!.textContent).toContain(EXPEDITION_SETTINGS.notConfiguredHint)
      expect(buttons().map(button => button.textContent)).toEqual([EXPEDITION_PAGE.openSettings])
    })

    test.each<[string, ExpeditionState]>([
      ['a refused key', { ...STATE, connection: undefined, key: { canSave: true, refused: true, saved: true } }],
      ['a lost connection', { ...STATE, connection: { failure: 'unreachable', state: 'unreachable' } }],
      ['the check at launch', { ...STATE, connection: { state: 'checking' } }]
    ])('%s is not a setup step: the page keeps its own words', async (_name, next) => {
      await boot()
      $expedition.set(next)
      await show()

      expect(card()).toBeNull()
      expect(screen.getByTestId('athena-expedition-page-state').textContent).toBe(expeditionStatusSentence(next))
      expect(screen.queryByTestId('athena-expedition-page-notice')?.textContent.includes(EXPEDITION_PAGE.keyRefused)).toBe(
        next.key.refused
      )
    })
  })
})

describe('the pace', () => {
  test('reads again once a minute while the window is visible, and not while it is hidden', () => {
    vi.useFakeTimers()
    const read = vi.fn()
    let hidden = false

    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockImplementation(() => (hidden ? 'hidden' : 'visible'))

    const { unmount } = renderHook(() => useExpeditionPageReads(read, true))

    expect(read).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(EXPEDITION_PAGE_PACE_MS)
    expect(read).toHaveBeenCalledTimes(2)

    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(EXPEDITION_PAGE_PACE_MS * 3)
    expect(read).toHaveBeenCalledTimes(2)

    // Shown again after a read was due: it reads at once.
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(read).toHaveBeenCalledTimes(3)

    unmount()
    vi.advanceTimersByTime(EXPEDITION_PAGE_PACE_MS * 2)
    expect(read).toHaveBeenCalledTimes(3)
    visibility.mockRestore()
  })
})
