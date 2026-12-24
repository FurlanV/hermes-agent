// F20 slice 05: the HPC page. A row "HPC" in the left navigation, below Artifacts, opens a page at `/hpc`; the row
// lights up while the page is open, and a reload goes back to the page. The header follows the connection as the
// status item does (the state in words, the user name, the login host, "Pause agent", "HPC settings"). Until it is
// set up the page has the title and one card with the steps and one button (F37 slice 08); not connected later on, a
// Connect button, and it asks the cluster nothing. Later slices add sections with `registerHpcPageSection`. The status item's popover gains "Open HPC". With row F19 or
// F20 off, or in a stock build, there is no row, no page and no "Open HPC", and `/hpc` does not open.
// Main is a stand-in (`window.athenaDesktop.hpcCluster`). The sidebar, the restore and the status bar are the app's.
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ChatSidebar } from '@/app/chat/sidebar'
import { useDesktopIntegrations } from '@/app/contrib/hooks/use-desktop-integrations'
import { useStatusbarContributions } from '@/app/contrib/panes'
import { appViewForPath, contributedRoutes, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@/app/routes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { SidebarProvider } from '@/components/ui/sidebar'
import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { _resetLegacyDiscardForTests, getRememberedRoute, setRememberedRoute } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { AthenaHpcClusterApi, HpcClusterState, HpcTestResult } from '../../../electron/athena/hpc-cluster-types'
import { makeSessionInfo } from '../../test/session-info'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { useAppRouteGuard } from './entry-point-guards'
import { allowedStatusbarItems, isAppPathAllowed } from './entry-points'
import { installFeaturePolicy } from './feature-policy'
import { useFeatureFilter } from './features'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import {
  $hpcPageOn,
  HPC_PAGE,
  HPC_PAGE_ID,
  HPC_PAGE_ROUTE,
  HPC_PAGE_SECTIONS_AREA,
  HpcPage,
  type HpcPageSectionProps,
  installHpcPage,
  registerHpcPageSection
} from './hpc-page'
import { HPC_SETTINGS_HREF } from './hpc-settings-page'
import { HPC_STATUS, HPC_STATUS_AREAS, installHpcStatusItem } from './hpc-status-item'
import { $localModelsDialog, resetLocalModels } from './local-models'
import { LUNA, managedSnapshot, SOL } from './managed-models-fixture'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const USER = 'researcher1'
const HOST = 'slogin.ccm.sickkids.ca'
const FOLDER = `/hpf/largeprojects/tcagstor/users/${USER}`

/** Main's side of `window.athenaDesktop.hpcCluster`: the saved settings, the sign-in, the pause. */
function fakeCluster(options: { paused?: boolean; saved?: boolean; signedIn?: boolean } = {}) {
  const listeners = new Set<(next: HpcClusterState) => void>()

  const main = {
    paused: options.paused ?? false,
    saved: options.saved ?? true,
    signedIn: options.signedIn ?? false
  }

  const state = (): HpcClusterState => ({
    host: HOST,
    ...(main.paused ? { paused: true as const } : {}),
    saved: main.saved,
    settings: main.saved
      ? { account: null, partition: null, projectFolder: FOLDER, username: USER }
      : { account: null, partition: null, projectFolder: null, username: null },
    signedIn: main.signedIn
  })

  /** Change what main holds, and tell every window. */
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
    signOut: vi.fn(async () => {
      set({ signedIn: false })

      return state()
    }),
    status: vi.fn(async () => state()),
    // Main holds nothing to sign in with, so the dialog must ask.
    test: vi.fn(async (): Promise<HpcTestResult> => ({ failure: 'sign_in_needed', ok: false, state: state() })),
    trash: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashList: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const })),
    trashRestore: vi.fn(async () => ({ failure: 'not_signed_in' as const, ok: false as const }))
  } satisfies AthenaHpcClusterApi

  return { api, set }
}

interface Setup {
  cluster?: Parameters<typeof fakeCluster>[0]
  f19?: 'off'
  f20?: 'off'
  /** The user has not connected since the cluster was set up. Default: they have, once. */
  fresh?: true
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

let offs: (() => void)[] = []
let cluster: ReturnType<typeof fakeCluster>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

/** The window as boot.ts wires it: the policies, the status item and the page, with the config main verified. */
async function boot(setup: Setup = {}) {
  cluster = fakeCluster(setup.cluster)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcCluster: cluster.api, policy: { record: vi.fn() } }
  offs = [installFeaturePolicy(), installModelPolicy(), installHpcStatusItem(), installHpcPage()]
  setClientConfigSnapshot(snapshot(setup))
  await flush()

  const { saved = true, signedIn = false } = setup.cluster ?? {}

  await act(async () => {
    if (setup.fresh) {
      cluster.set({ saved: false })
      cluster.set({ saved })
    } else if (saved && !signedIn) {
      cluster.set({ signedIn: true })
      cluster.set({ signedIn: false })
    }
  })
}

const change = (setup: Setup) => act(async () => setClientConfigSnapshot(snapshot(setup)))

const pagePaths = () => contributedRoutes().map(route => route.path)
const navRows = () => registry.getArea(SIDEBAR_NAV_AREA).map(row => row.id)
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
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the row in the navigation', () => {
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

  const row = () => screen.queryByRole('button', { name: new RegExp(`^${HPC_PAGE.title}`) })
  const lit = (button: HTMLElement | null) => button?.classList.contains('bg-(--ui-control-active-background)')

  test('is below Artifacts, and lights up while the page is open', async () => {
    await boot()
    renderSidebar(HPC_PAGE_ROUTE)

    const artifacts = screen.getByRole('button', { name: 'Artifacts' })
    const rows = [...artifacts.closest('ul')!.querySelectorAll('button')]

    expect(row()).not.toBeNull()
    expect(rows.indexOf(row() as HTMLButtonElement)).toBe(rows.indexOf(artifacts as HTMLButtonElement) + 1)
    expect(lit(row())).toBe(true)
    expect(lit(artifacts)).toBe(false)
  })

  test('is not lit on another page', async () => {
    await boot()
    renderSidebar('/artifacts')

    expect(row()).not.toBeNull()
    expect(lit(row())).toBe(false)
  })

  test.each<[string, Setup]>([
    ['row F19 off', { f19: 'off' }],
    ['row F20 off', { f20: 'off' }],
    ['a stock build', { variant: 'stock' }]
  ])('is not there with %s', async (_name, setup) => {
    await boot(setup)
    renderSidebar('/')

    expect(screen.getByRole('button', { name: 'Artifacts' })).not.toBeNull()
    expect(row()).toBeNull()
  })
})

describe('where the page is', () => {
  test('rows F19 and F20 on: the page is at /hpc, and is a page, not a chat', async () => {
    await boot()

    expect($hpcPageOn.get()).toBe(true)
    expect(pagePaths()).toContain(HPC_PAGE_ROUTE)
    expect(navRows()).toContain(HPC_PAGE_ID)
    expect(appViewForPath(HPC_PAGE_ROUTE)).toBe('extension')
    expect(isAppPathAllowed(HPC_PAGE_ROUTE)).toBe(true)
  })

  test.each<[string, Setup]>([
    ['row F19 off', { f19: 'off' }],
    ['row F20 off', { f20: 'off' }],
    ['a stock build', { variant: 'stock' }]
  ])('%s: no page, no row, no "Open HPC"', async (_name, setup) => {
    await boot(setup)

    expect($hpcPageOn.get()).toBe(false)
    expect(pagePaths()).not.toContain(HPC_PAGE_ROUTE)
    expect(navRows()).not.toContain(HPC_PAGE_ID)
    expect(registry.getArea(HPC_STATUS_AREAS.actions)).toEqual([])
    expect(appViewForPath(HPC_PAGE_ROUTE)).not.toBe('extension')
    // Mounted anyway, the page shows nothing.
    render(
      <MemoryRouter>
        <HpcPage />
      </MemoryRouter>
    )
    expect(screen.queryByTestId('athena-hpc-page')).toBeNull()
  })

  test('a row going off takes the page and the row out, and back on puts them back', async () => {
    await boot()
    await change({ f19: 'off' })
    expect(pagePaths()).not.toContain(HPC_PAGE_ROUTE)
    expect(navRows()).not.toContain(HPC_PAGE_ID)

    await change({})
    expect(pagePaths()).toContain(HPC_PAGE_ROUTE)
    expect(navRows()).toContain(HPC_PAGE_ID)

    await change({ f20: 'off' })
    expect(pagePaths()).not.toContain(HPC_PAGE_ROUTE)
    expect(isAppPathAllowed(HPC_PAGE_ROUTE)).toBe(false)
  })

  const guard = (pathname: string) => {
    const goHome = vi.fn()
    renderHook(() => useAppRouteGuard(pathname, '', goHome))

    return goHome
  }

  test('the route guard leaves /hpc open with both rows on', async () => {
    await boot()
    expect(guard(HPC_PAGE_ROUTE)).not.toHaveBeenCalled()
  })

  test.each<[string, Setup]>([
    ['row F19 off', { f19: 'off' }],
    ['row F20 off', { f20: 'off' }]
  ])('%s: /hpc typed or linked goes to the new chat', async (_name, setup) => {
    await boot(setup)
    expect(guard(HPC_PAGE_ROUTE)).toHaveBeenCalledTimes(1)
    expect(guard('/artifacts')).not.toHaveBeenCalled()
  })

  test('a stock build is left as it is: /hpc is not a page, and the guard does nothing', async () => {
    await boot({ variant: 'stock' })
    expect(guard(HPC_PAGE_ROUTE)).not.toHaveBeenCalled()
    expect(appViewForPath(HPC_PAGE_ROUTE)).toBe('chat')
  })
})

describe('a reload', () => {
  const bridge = window as unknown as { hermesDesktop: unknown }
  const original = bridge.hermesDesktop

  beforeEach(() => {
    bridge.hermesDesktop = {
      onClosePreviewRequested: vi.fn(),
      onDeepLink: vi.fn(),
      onFocusSession: vi.fn(),
      onNotificationAction: vi.fn(),
      onNotificationActivate: vi.fn(),
      onOpenFolderRequested: vi.fn(),
      onOpenUpdatesRequested: vi.fn(),
      setPreviewShortcutActive: vi.fn(),
      signalDeepLinkReady: vi.fn()
    }
  })

  afterEach(() => {
    bridge.hermesDesktop = original
  })

  /** The shell's own restore, on a cold start at the default route. */
  function restore(locationPathname = '/') {
    const navigate = vi.fn()

    renderHook(() =>
      useDesktopIntegrations({
        activeProfile: 'default',
        chatOpen: false,
        hasPreview: false,
        locationPathname,
        navigate,
        profileReady: true,
        refreshSessions: vi.fn(),
        resumeExhaustedSessionId: null,
        resumeLastSession: true,
        routedSessionId: null,
        runtimeIdByStoredSessionId: { current: new Map() },
        sessions: [makeSessionInfo({ id: 'sess-1' })]
      } as unknown as Parameters<typeof useDesktopIntegrations>[0])
    )

    return navigate
  }

  test('the open page is remembered, and the next start goes back to it', async () => {
    await boot()
    restore(HPC_PAGE_ROUTE)
    expect(getRememberedRoute('default')).toBe(HPC_PAGE_ROUTE)

    cleanup()
    expect(restore()).toHaveBeenCalledWith(HPC_PAGE_ROUTE, { replace: true })
  })

  test('with row F19 off the next start does not go to it', async () => {
    setRememberedRoute(HPC_PAGE_ROUTE, 'default')
    await boot({ f19: 'off' })

    expect(restore()).not.toHaveBeenCalledWith(HPC_PAGE_ROUTE, expect.anything())
  })
})

describe('the page', () => {
  const show = () =>
    render(
      <MemoryRouter initialEntries={[HPC_PAGE_ROUTE]}>
        <HpcPage />
      </MemoryRouter>
    )

  const state = () => screen.getByTestId('athena-hpc-page-state')
  const notice = () => screen.queryByTestId('athena-hpc-page-notice')

  test('the header follows the connection as the status item does', async () => {
    await boot()
    show()

    expect(state().getAttribute('data-athena-hpc-state')).toBe('not_connected')
    expect(state().textContent).toBe('Not connected to the HPC.')
    expect(screen.getByTestId('athena-hpc-page-user').textContent).toBe(USER)
    expect(screen.getByTestId('athena-hpc-page-host').textContent).toBe(HOST)

    await act(async () => cluster.set({ signedIn: true }))
    expect(state().getAttribute('data-athena-hpc-state')).toBe('connected')
    expect(state().textContent).toBe(`Connected to the HPC as ${USER}.`)
    expect(notice()).toBeNull()

    await act(async () => cluster.set({ paused: true }))
    expect(state().getAttribute('data-athena-hpc-state')).toBe('paused')
    expect(screen.getByText(HPC_STATUS.pausedHint)).not.toBeNull()

    await act(async () => cluster.set({ paused: false, signedIn: false }))
    expect(state().getAttribute('data-athena-hpc-state')).toBe('not_connected')
  })

  test('"Pause agent" and "Resume agent" turn the switch of Settings › HPC cluster', async () => {
    await boot({ cluster: { signedIn: true } })
    show()

    await press(HPC_STATUS.pause)
    expect(cluster.api.pause).toHaveBeenLastCalledWith(true)
    expect(state().getAttribute('data-athena-hpc-state')).toBe('paused')

    await press(HPC_STATUS.resume)
    expect(cluster.api.pause).toHaveBeenLastCalledWith(false)
    expect(state().getAttribute('data-athena-hpc-state')).toBe('connected')
  })

  test('a pause main did not make is said', async () => {
    await boot({ cluster: { signedIn: true } })
    cluster.api.pause.mockRejectedValueOnce(new Error('no answer'))
    show()

    await press(HPC_STATUS.pause)
    expect(screen.getByRole('alert').textContent).toBe(HPC_STATUS.pauseFailed)
  })

  test('"HPC settings" opens Settings › HPC cluster', async () => {
    await boot({ cluster: { signedIn: true } })
    show()

    await press(HPC_PAGE.settings)
    expect($routeRequest.get()?.path).toBe(HPC_SETTINGS_HREF)
  })

  const card = () => screen.queryByTestId('athena-setup-card')
  const steps = () => within(card()!).getAllByRole('listitem')
  const buttons = () => within(screen.getByTestId('athena-hpc-page')).getAllByRole('button')

  test('not set up: one card and one button, which opens the settings; no state, no pause, no section', async () => {
    const Section = vi.fn(() => null)
    await boot({ cluster: { saved: false } })
    offs.push(registerHpcPageSection({ id: 'jobs', order: 10, Section, title: 'Jobs' }))
    show()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(HPC_PAGE.title)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(HPC_PAGE.setup.title)
    expect(steps().map(step => step.dataset.done)).toEqual(['false', 'false'])
    expect(screen.queryByTestId('athena-hpc-page-state')).toBeNull()
    expect(notice()).toBeNull()
    expect(Section).not.toHaveBeenCalled()
    expect(buttons().map(button => button.textContent)).toEqual([HPC_PAGE.setup.folderAction])

    await press(HPC_PAGE.setup.folderAction)
    expect($routeRequest.get()?.path).toBe(HPC_SETTINGS_HREF)
  })

  test('the folder added: its step is ticked, and the one button connects', async () => {
    await boot({ fresh: true })
    show()

    expect(steps().map(step => step.dataset.done)).toEqual(['true', 'false'])
    expect(steps()[0]!.textContent).toContain('(done)')
    expect(buttons().map(button => button.textContent)).toEqual([HPC_PAGE.setup.connect])
    expect(cluster.api.test).not.toHaveBeenCalled()

    await press(HPC_PAGE.setup.connect)
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
    expect($localModelsDialog.get().open).toBe(true)
  })

  test('connected once, it is set up: a later sign-out is not a setup step, and deleted settings are', async () => {
    await boot({ fresh: true })
    show()
    expect(card()).not.toBeNull()

    await act(async () => cluster.set({ signedIn: true }))
    expect(card()).toBeNull()
    expect(state().getAttribute('data-athena-hpc-state')).toBe('connected')

    await act(async () => cluster.set({ signedIn: false }))
    expect(card()).toBeNull()
    expect(notice()?.textContent).toContain(HPC_PAGE.notConnected)

    await act(async () => cluster.set({ saved: false }))
    expect(card()).not.toBeNull()
    await act(async () => cluster.set({ saved: true }))
    expect(steps().map(step => step.dataset.done)).toEqual(['true', 'false'])
  })

  test('not connected: a Connect button, and the page asks the cluster nothing', async () => {
    await boot()
    show()
    await flush()

    expect(notice()?.textContent).toContain(HPC_PAGE.notConnected)
    // Main was asked what it holds (its own state), and nothing that goes to the cluster.
    expect(cluster.api.test).not.toHaveBeenCalled()
    expect(cluster.api.jobs).not.toHaveBeenCalled()
    expect(cluster.api.trash).not.toHaveBeenCalled()
    expect(cluster.api.pause).not.toHaveBeenCalled()

    // Connect is the one sign-in: main holds nothing, so the dialog opens.
    await press(HPC_STATUS.connect)
    expect(cluster.api.test).toHaveBeenCalledTimes(1)
    expect($localModelsDialog.get()).not.toBeNull()
  })

  test('a later slice adds a section, in order, and it is told whether the HPC is connected', async () => {
    const seen: Record<string, boolean[]> = { jobs: [], trash: [] }

    const section = (id: string) =>
      function Section({ connected }: HpcPageSectionProps) {
        seen[id]!.push(connected)

        return <p>{`${id}: ${connected ? 'connected' : 'not connected'}`}</p>
      }

    await boot()
    show()
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()

    await act(async () => {
      offs.push(registerHpcPageSection({ id: 'trash', order: 30, Section: section('trash'), title: 'Trash' }))
      offs.push(registerHpcPageSection({ id: 'jobs', order: 10, Section: section('jobs'), title: 'Jobs' }))
    })

    expect(screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual(['Jobs', 'Trash'])
    expect(screen.getByText('jobs: not connected')).not.toBeNull()
    // Not connected, the section is still there, below the Connect button.
    expect(notice()).not.toBeNull()

    await act(async () => cluster.set({ signedIn: true }))
    expect(screen.getByText('jobs: connected')).not.toBeNull()
    expect(screen.getByText('trash: connected')).not.toBeNull()

    // Paused is still connected: the user's own acts work while the agent is paused.
    await act(async () => cluster.set({ paused: true }))
    expect(seen.jobs!.at(-1)).toBe(true)
  })
})

describe('"Open HPC" in the status item', () => {
  function Bar() {
    const items = allowedStatusbarItems(useStatusbarContributions('right'), useFeatureFilter())

    return <StatusbarControls items={items} />
  }

  function Where() {
    return <span data-testid="where">{useLocation().pathname}</span>
  }

  const showBar = () =>
    render(
      <MemoryRouter initialEntries={['/']}>
        <Bar />
        <Where />
      </MemoryRouter>
    )

  const openPopover = () => act(async () => void fireEvent.click(screen.getByTestId('athena-hpc-status')))

  test('closes the popover and opens the page', async () => {
    await boot({ cluster: { signedIn: true } })
    showBar()
    await openPopover()

    await press(HPC_PAGE.open)
    expect(screen.getByTestId('where').textContent).toBe(HPC_PAGE_ROUTE)
    expect(screen.queryByTestId('athena-hpc-status-popover')).toBeNull()
  })

  test('is first among the actions', async () => {
    await boot({ cluster: { signedIn: true } })
    showBar()
    await openPopover()

    const actions = [...screen.getByTestId('athena-hpc-status-popover').querySelectorAll('button')]

    expect(actions.map(button => button.textContent)).toEqual([HPC_PAGE.open, HPC_STATUS.pause, HPC_STATUS.disconnect])
  })

  test('the page contributes it only while it is there', async () => {
    await boot()
    expect(registry.getArea(HPC_STATUS_AREAS.actions).map(action => action.id)).toEqual([HPC_PAGE_ID])
    expect(registry.getArea(ROUTES_AREA).map(route => route.id)).toContain(HPC_PAGE_ID)

    await change({ f19: 'off' })
    expect(registry.getArea(HPC_STATUS_AREAS.actions)).toEqual([])
  })
})
