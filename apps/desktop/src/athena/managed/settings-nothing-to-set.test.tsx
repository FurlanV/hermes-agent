// F36 slice 12: Settings pages with nothing to set. The Gateways page offers no Save without a connection mode and is
// gone while no gateway row is on; Open logs is on About (S88); Memory & Context names no control its rows hide.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createRef } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { AboutSettings } from '@/app/settings/about-settings'
import { ConfigSettings } from '@/app/settings/config-settings'
import { GatewaySettings } from '@/app/settings/gateway-settings'
import { settingSearchTargets } from '@/app/settings/settings-manifest'
import { settingsSubpageForTarget } from '@/app/settings/subpages'
import type * as HermesApi from '@/hermes'
import { en } from '@/i18n/en'

import { featureEntryFilter } from '../../../electron/athena/feature-registry'

import { setFeatureFilter } from './features'
import { allowedSettingsSearchEntries, filterSettingsNav } from './settings-entries'

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof HermesApi>()),
  getHermesConfigRecord: vi.fn(async () => ({
    memory: { memory_enabled: true, provider: '', user_profile_enabled: true }
  })),
  getHermesConfigSchema: vi.fn(async () => ({
    category_order: [],
    fields: {
      'memory.memory_enabled': { type: 'boolean' },
      'memory.provider': { type: 'string' },
      'memory.user_profile_enabled': { type: 'boolean' }
    }
  })),
  getElevenLabsVoices: vi.fn(async () => ({ available: false, voices: [] })),
  getMemoryStatus: vi.fn(async () => ({ active: '', builtin_files: { memory: 0, user: 0 }, providers: [] }))
}))

vi.mock('@/app/settings/connections-registry', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ConnectionsRegistrySection: () => null
}))
vi.mock('@/app/settings/managed-updates-section', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ManagedUpdatesSection: () => null
}))

const revealLogs = vi.fn(async () => undefined)

const connection = {
  cloudOrg: '',
  envOverride: false,
  mode: 'local',
  remoteAuthMode: 'token',
  remoteOauthConnected: false,
  remoteTokenPreview: null,
  remoteTokenSet: false,
  remoteUrl: ''
}

const rows = (features: Record<string, 'off' | 'on'>) => {
  const filter = featureEntryFilter({ features })
  setFeatureFilter(filter)

  return filter
}

const show = (ui: ReactNode) =>
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {ui}
      </QueryClientProvider>
    </MemoryRouter>
  )

beforeEach(() => {
  vi.stubGlobal('hermesDesktop', { getConnectionConfig: vi.fn(async () => connection), revealLogs })
})

afterEach(() => {
  cleanup()
  setFeatureFilter(null)
  vi.unstubAllGlobals()
  revealLogs.mockClear()
})

describe('Gateways', () => {
  const nav = [{ active: false, icon: () => null, id: 'gateway', label: 'Gateways', onSelect: () => undefined }] as never[]

  test('leaves the navigation with the defaults; any gateway row brings it back', () => {
    expect(filterSettingsNav(nav, rows({}))).toHaveLength(0)

    for (const row of ['S83', 'S85', 'S86', 'S87', 'S89', 'S90']) {
      expect(filterSettingsNav(nav, rows({ [row]: 'on' })), row).toHaveLength(1)
    }
  })

  test.each([
    ['S87 only: no Save without a connection mode', { S87: 'on' }, 0],
    ['S83 on: Save is back', { S83: 'on' }, 1]
  ] as const)('%s', async (_name, features, count) => {
    rows(features)
    show(<GatewaySettings subpage="connection" />)

    expect(await screen.findByRole('button', { name: 'Open logs' })).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: 'Save for next restart' })).toHaveLength(count)
    expect(screen.queryAllByRole('button', { name: 'Save and reconnect' })).toHaveLength(count)
  })
})

describe('Open logs on About (S88)', () => {
  const found = (features: Record<string, 'off' | 'on'>) => {
    const filter = rows(features)

    const entries = settingSearchTargets(en)
      .filter(target => target.keywords.includes('logs'))
      .map(target => ({ id: `setting:${target.id}`, target: { setting: target.id, view: target.view } }))

    return allowedSettingsSearchEntries(entries as never[], settingsSubpageForTarget, filter).map(
      (entry: { id: string }) => entry.id
    )
  }

  test('the button opens the logs', async () => {
    rows({})
    show(<AboutSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open logs' }))

    expect(revealLogs).toHaveBeenCalledOnce()
  })

  test('off: the row is gone', async () => {
    rows({ S88: 'off' })
    show(<AboutSettings />)

    expect(screen.queryByRole('button', { name: 'Open logs' })).toBeNull()
  })

  test('searching for "logs" leads to About, and to Gateways too while that page is there', () => {
    expect(found({})).toEqual(['setting:about.logs'])
    expect(found({ S83: 'on' })).toEqual(['setting:gateway.diagnostics', 'setting:about.logs'])
    expect(found({ S83: 'on', S88: 'off' })).toEqual([])
  })
})

describe('Memory & Context', () => {
  const m = en.settings.memoryLayers
  const page = () => show(<ConfigSettings activeSectionId="memory" importInputRef={createRef()} subpage="persistent" />)

  test('with S55 and S57 off it says how memory works and names no control', async () => {
    rows({})
    page()
    const layers = await screen.findByTestId('memory-layers')
    await waitFor(() => expect(within(layers).getByText(m.noProviderFixedDesc)).toBeTruthy())

    expect(within(layers).getByText(m.builtinFixedDesc)).toBeTruthy()
    expect(layers.textContent).not.toMatch(/Settings ›|toggle|provider under/)
    expect(screen.queryByText(en.settings.config.emptyTitle)).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  test('with them on it is as upstream has it', async () => {
    rows({ S55: 'on', S57: 'on' })
    page()
    const layers = await screen.findByTestId('memory-layers')
    await waitFor(() => expect(within(layers).getByText(m.noProviderDesc)).toBeTruthy())

    expect(within(layers).getByText(m.builtinDesc)).toBeTruthy()
    expect(screen.getAllByRole('switch')).toHaveLength(2)
  })
})
