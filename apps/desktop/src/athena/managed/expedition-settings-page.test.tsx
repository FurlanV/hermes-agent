// F28 slice 10: Settings › Expedition, a page of its own, as Settings › HPC cluster is.
// - With row F28 on the sidebar lists "Expedition" after "HPC cluster" (after "Model" while the HPC cluster is off),
//   and `?tab=expedition` shows the workbench's address from the signed config, read-only, and that no key is saved.
// - With row F28 off the entry is gone and `?tab=expedition` lands on the Settings home with the quiet notice; in a
//   stock build the entry is gone and the link lands on the Settings home.
// - The command palette (the root list, and the Settings search) lists the page while it is on.
// The real Settings view and command palette are rendered; main is a stand-in (`window.athenaDesktop.expedition`).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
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

import type { ExpeditionState } from '../../../electron/athena/expedition-types'
import type { HpcClusterState } from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $expedition } from './expedition'
import { EXPEDITION_SETTINGS } from './expedition-settings'
import { EXPEDITION_SETTINGS_HREF, expeditionPaletteEntries, openExpeditionSettings } from './expedition-settings-page'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster } from './hpc-cluster'
import { LUNA, managedSnapshot } from './managed-models-fixture'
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

const ADDRESS = 'https://research.apps.dap.sickkids.ca'

const HPC_STATE: HpcClusterState = {
  host: 'slogin.ccm.sickkids.ca',
  saved: false,
  settings: { account: null, partition: null, projectFolder: null, username: null },
  signedIn: false
}

let mainState: ExpeditionState = { baseUrl: ADDRESS, key: { canSave: true, saved: false } }

const snapshot = (
  options: { f19?: 'off' | 'on'; f28?: 'off' | 'on'; variant?: 'stock' } = { f28: 'on' }
): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(options.f28 ? { F28: options.f28 } : {}),
        ...(options.f19 ? { F19: options.f19 } : {})
      },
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
  mainState = { baseUrl: ADDRESS, key: { canSave: true, saved: false } }
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    expedition: { onChanged: () => () => {}, status: async () => mainState },
    hpcCluster: { onChanged: () => () => {}, status: async () => HPC_STATE }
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
  $expedition.set(null)
  $hpcCluster.set(null)
  $routeRequest.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

const ids = (groups: OverlayNavGroup[]) => groups.map(group => group.id)

describe('Settings › Expedition, a page of its own', () => {
  test('the sidebar lists "Expedition" right after "HPC cluster", and the page shows the address of the signed config', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    const groups = await renderSettings('tab=expedition', value => (search = value))
    const nav = ids(groups)

    expect(nav.slice(nav.indexOf('config:model'), nav.indexOf('config:model') + 3)).toEqual([
      'config:model',
      'hpc',
      'expedition'
    ])
    expect(groups.find(group => group.id === 'expedition')).toMatchObject({ active: true, label: 'Expedition' })
    expect(await screen.findByTestId('athena-expedition-settings')).toBeTruthy()
    expect(screen.getByTestId('athena-expedition-address').textContent).toBe(`Athena connects to ${ADDRESS}.`)
    expect(screen.getByTestId('athena-expedition-status-line').getAttribute('data-athena-expedition-status')).toBe(
      'no-key'
    )
    expect(screen.getByTestId('athena-expedition-status-line').textContent).toContain('No key is saved')
    // The address is shown, never asked for: there is no field that holds it.
    expect(screen.queryByDisplayValue(ADDRESS)).toBeNull()
    expect(search).toBe('?tab=expedition')
    expect($notifications.get()).toEqual([])
  })

  test('with the HPC cluster off the entry follows "Model"', async () => {
    setClientConfigSnapshot(snapshot({ f19: 'off', f28: 'on' }))
    const nav = ids(await renderSettings('tab=about'))

    expect(nav).not.toContain('hpc')
    expect(nav[nav.indexOf('config:model') + 1]).toBe('expedition')
  })

  test('choosing the entry opens the page', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    const groups = await renderSettings('tab=about', value => (search = value))

    act(() => groups.find(group => group.id === 'expedition')!.onSelect?.())
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBe('expedition'))
    expect(await screen.findByTestId('athena-expedition-settings')).toBeTruthy()
  })

  test('a config whose section Athena refuses: the page says Expedition is not set up, with no address', async () => {
    mainState = { baseUrl: null, key: { canSave: true, saved: false } }
    setClientConfigSnapshot(snapshot())
    await renderSettings('tab=expedition')

    const line = await screen.findByTestId('athena-expedition-status-line')
    expect(line.getAttribute('data-athena-expedition-status')).toBe('not-configured')
    expect(line.textContent).toContain(EXPEDITION_SETTINGS.notConfigured)
    expect(screen.queryByTestId('athena-expedition-address')).toBeNull()
  })

  test('with row F28 off (its default) the entry is gone, and a link to the page lands on the Settings home with the notice', async () => {
    for (const config of [snapshot({ f28: 'off' }), snapshot({})]) {
      setClientConfigSnapshot(config)
      $notifications.set([])
      let search = '?'
      const groups = await renderSettings('tab=expedition', value => (search = value))

      expect(ids(groups)).not.toContain('expedition')
      await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
      expect($notifications.get().some(note => note.id === FEATURE_UNAVAILABLE_NOTICE_ID)).toBe(true)
      expect(screen.queryByTestId('athena-expedition-settings')).toBeNull()
      cleanup()
    }
  })

  test('an open page closes to the Settings home when the row goes off', async () => {
    setClientConfigSnapshot(snapshot())
    let search = ''
    await renderSettings('tab=expedition', value => (search = value))
    expect(await screen.findByTestId('athena-expedition-settings')).toBeTruthy()

    act(() => setClientConfigSnapshot(snapshot({ f28: 'off' })))
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
    expect(ids(navCapture.groups)).not.toContain('expedition')
    expect(screen.queryByTestId('athena-expedition-settings')).toBeNull()
    expect($expedition.get()).toBeNull()
  })

  test('in a stock build the entry is gone, and a link to the page lands on the Settings home', async () => {
    setClientConfigSnapshot(snapshot({ f28: 'on', variant: 'stock' }))
    let search = '?'
    const groups = await renderSettings('tab=expedition', value => (search = value))

    expect(ids(groups)).not.toContain('expedition')
    await waitFor(() => expect(new URLSearchParams(search).get('tab')).toBeNull())
    expect(screen.queryByTestId('athena-expedition-settings')).toBeNull()
  })

  test('the page opens from anywhere in the app', () => {
    openExpeditionSettings()
    expect($routeRequest.get()?.path).toBe('/settings?tab=expedition')
  })
})

describe('Settings › Expedition in the command palette and the settings search', () => {
  test('both list the page while Expedition is on', async () => {
    setClientConfigSnapshot(snapshot())

    expect(await paletteRows(null)).toContainEqual({ label: 'Expedition', value: 'set-expedition' })
    cleanup()
    $commandPaletteOpen.set(false)
    expect(await paletteRows('settings')).toContainEqual({ label: 'Expedition', value: 'sp-expedition' })
    expect(EXPEDITION_SETTINGS_HREF).toBe('/settings?tab=expedition')
  })

  test('neither lists it with row F28 off, in a stock build, or before a config is there', async () => {
    for (const config of [snapshot({ f28: 'off' }), snapshot({ f28: 'on', variant: 'stock' }), null]) {
      $clientConfig.set(null)

      if (config) {
        setClientConfigSnapshot(config)
      }

      expect(expeditionPaletteEntries()).toEqual([])

      for (const page of [null, 'settings'] as const) {
        expect((await paletteRows(page)).map(row => row.value).filter(value => /-expedition$/.test(value))).toEqual([])
        cleanup()
        $commandPaletteOpen.set(false)
      }
    }
  })
})
