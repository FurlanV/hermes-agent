// F19 slice 45: the HPC cluster settings are a Settings page of their own, listed after "Model".
// - The sidebar lists "HPC cluster" after "Model", and `?tab=hpc` shows the settings.
// - With row F19 off the entry is gone and `?tab=hpc` lands on the Settings home with the quiet notice; in a stock
//   build the entry is gone and the link lands on the Settings home.
// - The command palette (the root list, and the Settings search behind the search pill) lists the page while it is on.
// - The local models link to the page while the HPC cluster is on.
// The real Settings view and command palette are rendered; main is a stand-in (`window.athenaDesktop.hpcCluster`).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as ConfigRecord from '@/app/hooks/use-config-record'
import type * as OverlayLayout from '@/app/overlays/overlay-split-layout'
import type { OverlayNavGroup } from '@/app/overlays/overlay-split-layout'
import type * as BillingState from '@/app/settings/billing/use-billing-state'
import type * as HermesApi from '@/hermes'
import { $commandPaletteOpen, $commandPalettePage } from '@/store/command-palette'
import { $notifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'

import type { HpcClusterState } from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_SETTINGS } from './hpc-settings'
import { HPC_SETTINGS_HREF, hpcPaletteEntries } from './hpc-settings-page'
import { resetLocalModels } from './local-models'
import { AthenaLocalModelsSettings, LOCAL_MODELS_SETTINGS } from './local-models-settings'
import { LUNA, managedSnapshot, QWEN } from './managed-models-fixture'
import { FEATURE_UNAVAILABLE_NOTICE_ID } from './settings-route-guard'

const navCapture = vi.hoisted(() => ({ groups: [] as OverlayNavGroup[] }))
const requestGateway = vi.hoisted(() => async () => ({}))

vi.mock('@/app/overlays/overlay-split-layout', async importOriginal => ({
  ...(await importOriginal<typeof OverlayLayout>()),
  OverlayNav: ({ groups }: { groups: OverlayNavGroup[] }) => {
    navCapture.groups = groups

    return null
  }
}))

// The other pages' bodies are not under test.
vi.mock('@/app/settings/config-settings', () => ({ ConfigSettings: () => null }))
vi.mock('@/app/settings/about-settings', () => ({ AboutSettings: () => null }))

vi.mock('@/app/settings/billing/use-billing-state', async importOriginal => ({
  ...(await importOriginal<typeof BillingState>()),
  useBillingState: () => ({ data: undefined }),
  useSubscriptionState: () => ({ data: undefined })
}))

vi.mock('@/app/gateway/hooks/use-gateway-request', () => ({
  useGatewayRequest: () => ({ requestGateway })
}))

vi.mock('@/app/hooks/use-config-record', async importOriginal => ({
  ...(await importOriginal<typeof ConfigRecord>()),
  useHermesConfigRecord: () => ({ data: {}, isError: false, isFetching: false })
}))

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof HermesApi>()),
  getEnvVars: vi.fn(async () => ({})),
  getHermesConfigRecord: vi.fn(async () => ({})),
  getHermesConfigSchema: vi.fn(async () => ({ category_order: [], fields: {} })),
  listAllProfileSessions: vi.fn(async () => ({ sessions: [], total: 0 }))
}))

const STATE: HpcClusterState = {
  host: 'slogin.ccm.sickkids.ca',
  saved: false,
  settings: { account: null, partition: null, projectFolder: null, username: null },
  signedIn: false
}

const snapshot = (options: { feature?: 'off' | 'on'; variant?: 'stock' } = {}): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), ...(options.feature ? { F19: options.feature } : {}) },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    },
    ...(options.variant ? { variant: options.variant } : {})
  }
}

function wrapper(initialEntry: string, probe?: (search: string) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  function Probe() {
    const { search } = useLocation()
    probe?.(search)

    return null
  }

  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialEntry]}>
          {children}
          <Probe />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }
}

async function renderSettings(tab: string, probe?: (search: string) => void) {
  const { SettingsView } = await import('@/app/settings')
  navCapture.groups = []
  render(<SettingsView onClose={() => {}} />, { wrapper: wrapper(`/settings?${tab}`, probe) })
  await waitFor(() => expect(navCapture.groups.length).toBeGreaterThan(0))

  return navCapture.groups
}

async function paletteRows(page: 'settings' | null): Promise<{ label: string; value: string }[]> {
  const { CommandPalette } = await import('@/app/command-palette')
  render(<CommandPalette />, { wrapper: wrapper('/') })
  act(() => {
    $commandPalettePage.set(page)
    $commandPaletteOpen.set(true)
  })

  return waitFor(() => {
    const rows = screen
      .getAllByRole('option')
      .filter(item => item.closest('[cmdk-group]')?.querySelector('[cmdk-group-heading]')?.textContent === 'Settings')
      .map(item => ({
        label: item.textContent ?? '',
        value: (item.getAttribute('data-value') ?? '').split('\u0001')[1] ?? ''
      }))

    expect(rows.length).toBeGreaterThan(0)

    return rows
  })
}

let offPolicy: () => void

// The Settings view and the palette are large: load them before the first test's clock starts.
beforeAll(async () => {
  await import('@/app/settings')
  await import('@/app/command-palette')
}, 120_000)

beforeEach(() => {
  offPolicy = installFeaturePolicy()
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: { onChanged: () => () => {}, status: async () => STATE }
  }
  $commandPaletteOpen.set(false)
  $commandPalettePage.set(null)
  $notifications.set([])
})

afterEach(() => {
  cleanup()
  offPolicy()
  $commandPaletteOpen.set(false)
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

const ids = (groups: OverlayNavGroup[]) => groups.map(group => group.id)

describe('Settings › HPC cluster, a page of its own', () => {
  test('the sidebar lists "HPC cluster" right after "Model", and the page shows the settings', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    const groups = await renderSettings('tab=hpc', value => (search = value))
    const nav = ids(groups)

    expect(nav[nav.indexOf('config:model') + 1]).toBe('hpc')
    expect(groups.find(group => group.id === 'hpc')).toMatchObject({ active: true, label: 'HPC cluster' })
    expect(await screen.findByTestId('athena-hpc-settings')).toBeTruthy()
    expect(screen.getByTestId('athena-hpc-form')).toBeTruthy()
    expect(search).toBe('?tab=hpc')
    expect($notifications.get()).toEqual([])
  })

  test('choosing the entry opens the page', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    const groups = await renderSettings('tab=about', value => (search = value))

    act(() => groups.find(group => group.id === 'hpc')!.onSelect?.())
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBe('hpc'))
    expect(await screen.findByTestId('athena-hpc-settings')).toBeTruthy()
  })

  test('with row F19 off the entry is gone, and a link to the page lands on the Settings home with the notice', async () => {
    setClientConfigSnapshot(snapshot({ feature: 'off' }))
    let search = '?'
    const groups = await renderSettings('tab=hpc', value => (search = value))

    expect(ids(groups)).not.toContain('hpc')
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
    expect($notifications.get().some(note => note.id === FEATURE_UNAVAILABLE_NOTICE_ID)).toBe(true)
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })

  test('an open page closes to the Settings home when the row goes off', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    await renderSettings('tab=hpc', value => (search = value))
    expect(await screen.findByTestId('athena-hpc-settings')).toBeTruthy()

    act(() => setClientConfigSnapshot(snapshot({ feature: 'off' })))
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
    expect(ids(navCapture.groups)).not.toContain('hpc')
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })

  test('in a stock build the entry is gone, and a link to the page lands on the Settings home', async () => {
    setClientConfigSnapshot(snapshot({ variant: 'stock' }))
    let search = '?'
    const groups = await renderSettings('tab=hpc', value => (search = value))

    expect(ids(groups)).not.toContain('hpc')
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
    expect(screen.queryByTestId('athena-hpc-settings')).toBeNull()
  })
})

describe('Settings › HPC cluster in the command palette and the settings search', () => {
  test('both list the page while the HPC cluster is on', async () => {
    setClientConfigSnapshot(snapshot())

    expect(await paletteRows(null)).toContainEqual({ label: 'HPC cluster', value: 'set-hpc' })
    cleanup()
    $commandPaletteOpen.set(false)
    expect(await paletteRows('settings')).toContainEqual({ label: 'HPC cluster', value: 'sp-hpc' })
    expect(HPC_SETTINGS_HREF).toBe('/settings?tab=hpc')
  })

  test('neither lists it with row F19 off, in a stock build, or before a config is there', async () => {
    for (const config of [snapshot({ feature: 'off' }), snapshot({ variant: 'stock' }), null]) {
      $clientConfig.set(null)

      if (config) {
        setClientConfigSnapshot(config)
      }

      expect(hpcPaletteEntries()).toEqual([])

      for (const page of [null, 'settings'] as const) {
        expect((await paletteRows(page)).map(row => row.value).filter(value => /-hpc$/.test(value))).toEqual([])
        cleanup()
        $commandPaletteOpen.set(false)
      }
    }
  })
})

describe('Settings › Model, "Local models": the link to the HPC cluster settings', () => {
  // Local models on for the role, so their section shows.
  const local = (feature: 'off' | 'on'): ClientConfigSnapshot => {
    const base = managedSnapshot([LUNA, QWEN], { localModelsFeature: 'on', localModelsSwitch: true })

    return { ...base, config: { ...base.config, features: { ...(base.config.features as object), F19: feature } } }
  }

  test('opens the page', () => {
    setClientConfigSnapshot(local('on'))
    render(<AthenaLocalModelsSettings />)

    const link = screen.getByTestId('athena-local-models-hpc-settings')
    expect(link.textContent).toBe(LOCAL_MODELS_SETTINGS.hpcSettings)
    expect(link.textContent).toBe('HPC cluster settings')

    fireEvent.click(link)
    expect($routeRequest.get()?.path).toBe('/settings?tab=hpc')
  })

  test('is not there with row F19 off', () => {
    setClientConfigSnapshot(local('off'))
    render(<AthenaLocalModelsSettings />)

    expect(screen.getByTestId('athena-local-models-settings')).toBeTruthy()
    expect(screen.queryByTestId('athena-local-models-hpc-settings')).toBeNull()
  })

  test('the page is named as the form names itself', () => {
    expect(HPC_SETTINGS.title).toBe('HPC cluster')
  })
})
