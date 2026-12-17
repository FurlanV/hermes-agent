// @vitest-environment jsdom
// F34 slice 08: the key section of a package's card: paste a key, see that it is saved, replace it, remove it.
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as HermesApi from '@/hermes'
import type * as ExternalLink from '@/lib/external-link'
import { queryClient } from '@/lib/query-client'

import type { UserKeyResult, UserKeyView } from '../../../electron/athena/user-key-types'
import { $clientConfig } from '../managed/client-config'

import { BUNDLED_CATALOG } from './catalog'
import { $installedPackages, $packageAccess, $packageSettings, $toolPrefs } from './tool-prefs'

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof HermesApi>()),
  getOfficialSkills: async () => ({ skills: [] }),
  getProfiles: async () => ({ profiles: [{ is_default: true, name: 'default' }] }),
  getSkills: async () => [],
  getToolsets: async () => []
}))

vi.mock('@/store/notifications', () => ({ notify: vi.fn(), notifyError: vi.fn() }))

const openExternalLink = vi.fn()

vi.mock('@/lib/external-link', async importOriginal => ({
  ...(await importOriginal<typeof ExternalLink>()),
  openExternalLink: (url: string) => openExternalLink(url)
}))

const { CapabilitiesView } = await import('@/app/capabilities')

const KEY = 'marker-key-7q8r'
const NONE: UserKeyView = { hint: '', set: false, state: 'none' }
const SAVED: UserKeyView = { hint: '7q8r', set: true, state: 'ok' }

const ENTRY = {
  ...BUNDLED_CATALOG.entries['stub-echo'],
  id: 'keyed-echo',
  title: 'Keyed echo',
  user_key: { check_tool: 'echo', help_url: 'https://stub.example.org/keys', label: 'Stub API key' }
}

const TOOLS = { available: ['files', 'keyed-echo'], default_on: ['files'], experimental: ['keyed-echo'], locked_on: [] }

/** The window's bridges, over a server that holds `view`. */
function bridge(view: UserKeyView = NONE, scope?: string, entry: object = ENTRY) {
  const server = { view }

  const userKeys = {
    check: vi.fn(async (): Promise<UserKeyResult> => {
      server.view = { ...server.view, state: 'ok' }

      return { key: { ...server.view, account: { budget: 1, left: 0.75, used: 0.25 } }, ok: true }
    }),
    get: vi.fn(async (): Promise<UserKeyResult> => ({ key: server.view, ok: true })),
    remove: vi.fn(async (): Promise<UserKeyResult> => ({ key: (server.view = NONE), ok: true })),
    set: vi.fn(async (_id: string, key: string): Promise<UserKeyResult> =>
      key.startsWith('bad')
        ? { code: 'key_refused', message: 'Keyed echo did not accept this key.', ok: false }
        : { key: (server.view = { ...SAVED, hint: key.slice(-4) }), ok: true }
    )
  }

  const catalog = {
    catalog: { catalog_version: '2026.12.1', entries: { 'keyed-echo': entry } },
    error: null,
    rejected: [],
    source: 'remote'
  }

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    catalog: { get: async () => catalog, snapshot: catalog },
    tools: {
      getAccess: async () =>
        scope ? { packages: { 'keyed-echo': { scopes: { 'echo.basic': scope, 'echo.reverse': scope }, state: 'active' } } } : null,
      getInstalled: async () => ({ 'keyed-echo': { sha256: 'a'.repeat(64), version: '0.2.0' } }),
      getPrefs: async () => ({ 'keyed-echo': true }),
      getSettings: async () => ({}),
      package: vi.fn(),
      set: vi.fn()
    },
    userKeys
  }

  return userKeys
}

async function openCard() {
  $clientConfig.set({
    config: { managed: { features: 'enforce', models: 'enforce', tools: 'enforce' }, tools: TOOLS },
    configVersion: 9,
    devOverridesActive: false,
    error: null,
    role: 'researcher',
    source: 'server',
    verifiedAt: null
  })
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/capabilities']}>
          <CapabilitiesView />
        </MemoryRouter>
      </QueryClientProvider>
    )
  })

  return (await screen.findByText('Keyed echo')).closest<HTMLElement>('[data-slot="athena-catalog-card"]')!
}

const section = (card: HTMLElement) => card.querySelector<HTMLElement>('[data-slot="athena-user-key"]')
const field = (card: HTMLElement) => within(card).getByLabelText('Your Stub API key') as HTMLInputElement
const press = (card: HTMLElement, name: string) => act(async () => fireEvent.click(within(card).getByRole('button', { name })))

const enter = async (card: HTMLElement, key: string) => {
  fireEvent.change(field(card), { target: { value: key } })
  await press(card, 'Save key')
}

beforeEach(() => {
  $toolPrefs.set({})
  $installedPackages.set({})
  $packageAccess.set(null)
  $packageSettings.set({})
  openExternalLink.mockClear()
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  $clientConfig.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the key section', { timeout: 30_000 }, () => {
  test('save, replace and remove', async () => {
    const keys = bridge()
    const card = await openCard()
    expect(field(card).type).toBe('password')
    expect(section(card)!.textContent).toContain('Stored encrypted on the Athena server')
    expect((within(card).getByRole('button', { name: 'Save key' }) as HTMLButtonElement).disabled).toBe(true)

    await enter(card, KEY)
    expect(keys.set).toHaveBeenCalledWith('keyed-echo', KEY)
    expect(section(card)!.textContent).toContain('Key ending in 7q8r')
    expect(within(card).queryByLabelText('Your Stub API key')).toBeNull()
    expect(card.innerHTML).not.toContain(KEY)

    await press(card, 'Replace')
    expect(field(card).value).toBe('')
    await enter(card, 'another-key-1a2b')
    expect(section(card)!.textContent).toContain('Key ending in 1a2b')

    await press(card, 'Remove your Stub API key')
    expect(keys.remove).toHaveBeenCalledWith('keyed-echo')
    expect(section(card)!.textContent).not.toContain('Key ending')
    expect(field(card).value).toBe('')
  })

  test('a refused key says why, the field is emptied and the earlier key stays', async () => {
    bridge(SAVED)
    const card = await openCard()
    await press(card, 'Replace')
    await enter(card, 'bad-marker-key')
    expect(within(card).getByRole('alert').textContent).toBe('Keyed echo did not accept this key.')
    expect(field(card).value).toBe('')
    expect(section(card)!.textContent).toContain('Key ending in 7q8r')
    expect(card.innerHTML).not.toContain('bad-marker-key')
    await press(card, 'Cancel')
    expect(within(card).queryByLabelText('Your Stub API key')).toBeNull()
  })

  test('a main that fails is a message, not a crash', async () => {
    const keys = bridge()
    keys.set.mockRejectedValueOnce(new Error(`boom ${KEY}`))
    const card = await openCard()
    await enter(card, KEY)
    expect(within(card).getByRole('alert').textContent).toBe('This did not work. Try again shortly.')
    expect(card.innerHTML).not.toContain(KEY)
  })

  test('the help page opens in the browser', async () => {
    bridge()
    await press(await openCard(), 'Where to find your key')
    expect(openExternalLink).toHaveBeenCalledWith('https://stub.example.org/keys')
  })

  test('a key the service stopped accepting says so; a check that works clears it', async () => {
    const keys = bridge({ ...SAVED, state: 'refused' })
    const card = await openCard()
    expect(section(card)!.textContent).toContain('Keyed echo no longer accepts this key (ending in 7q8r)')
    expect(within(card).getByRole('button', { name: 'Replace' })).toBeTruthy()
    await press(card, 'Check your Stub API key')
    expect(keys.check).toHaveBeenCalledWith('keyed-echo')
    expect(section(card)!.textContent).toContain('Key ending in 7q8r')
    expect(within(section(card)!).getByRole('status').textContent).toBe('Today: $0.25 of $1.00 used, $0.75 left')
    keys.check.mockResolvedValueOnce({ code: 'unchecked', message: 'Could not check the key right now.', ok: false })
    await press(card, 'Check your Stub API key')
    expect(within(card).getByRole('alert').textContent).toBe('Could not check the key right now.')
    expect(section(card)!.textContent).toContain('Key ending in 7q8r')
  })

  test('a key the server cannot read is entered again', async () => {
    bridge({ ...SAVED, state: 'reenter' })
    const card = await openCard()
    expect(section(card)!.textContent).toContain('Enter it again')
    expect(field(card)).toBeTruthy()
  })

  test('without access no key can be added, and a saved one can be removed', async () => {
    bridge(NONE, 'none')
    expect(section(await openCard())).toBeNull()
    cleanup()
    queryClient.clear()
    $packageAccess.set(null)
    const keys = bridge(SAVED, 'none')
    const card = await openCard()
    expect(within(card).queryByRole('button', { name: 'Replace' })).toBeNull()
    await press(card, 'Remove your Stub API key')
    expect(keys.remove).toHaveBeenCalled()
    expect(section(card)).toBeNull()
  })

  test('a package that asks for no key looks as before', async () => {
    const keys = bridge(NONE, undefined, { ...ENTRY, user_key: undefined })
    expect(section(await openCard())).toBeNull()
    expect(keys.get).not.toHaveBeenCalled()
  })
})
