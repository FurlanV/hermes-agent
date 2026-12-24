// @vitest-environment jsdom
// The compact rows of the Capabilities page (F37 slice 10), and the cards of before with row F37 off: what stays on
// the row, what moved to its details, and how the details open.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $clientConfig } from '../managed/client-config'

import { BUNDLED_CATALOG, type CatalogEntry, sendsLine } from './catalog'
import { AthenaCatalogPage } from './catalog-page'
import { $installedPackages, $packageAccess, $toolPrefs } from './tool-prefs'

vi.mock('@/store/notifications', () => ({ notify: vi.fn(), notifyError: vi.fn() }))
vi.mock('./learned-skills', () => ({ LearnedSkills: () => null }))

const STUB = BUNDLED_CATALOG.entries['stub-echo']
const VERSION = STUB.version
const NOTHING = 'Sends: nothing beyond your chat'

const echo = (id: string, patch: Partial<CatalogEntry> = {}): CatalogEntry => ({ ...STUB, id, title: `Echo ${id}`, ...patch })

const sending = (...data: string[]) => ({ permissions: { ...STUB.permissions, data } })

interface Page {
  access?: object
  entries?: CatalogEntry[]
  installed?: Record<string, unknown>
  look?: 'off'
}

async function openPage({ access, entries = [], installed = {}, look }: Page = {}) {
  const known = entries.length ? entries : Object.values(BUNDLED_CATALOG.entries)
  const available = known.map(entry => entry.id)

  const catalog = {
    catalog: { catalog_version: '2026.12.1', entries: Object.fromEntries(entries.map(entry => [entry.id, entry])) },
    error: null,
    rejected: [],
    source: 'remote'
  }

  vi.stubGlobal('athenaDesktop', {
    catalog: { get: async () => catalog, snapshot: catalog },
    tools: {
      getAccess: async () => access ?? null,
      getInstalled: async () => Object.fromEntries(available.map(id => [id, installed[id] ?? { version: VERSION }])),
      getPrefs: async () => Object.fromEntries(available.map(id => [id, true])),
      set: vi.fn()
    },
    userKeys: { get: async () => ({ key: { hint: '', set: false, state: 'none' }, ok: true }) }
  })
  $clientConfig.set({
    config: {
      features: look ? { F37: look } : {},
      managed: { features: 'enforce', models: 'enforce', tools: 'enforce' },
      tools: { available, default_on: [], experimental: [], locked_on: [] }
    },
    configVersion: 9,
    devOverridesActive: false,
    error: null,
    role: null,
    source: 'server',
    verifiedAt: null
  })
  await act(async () => void render(<AthenaCatalogPage />))
}

const card = (id: string) => document.querySelector<HTMLElement>(`[data-slot="athena-catalog-card"][data-entry="${id}"]`)!
const slot = (id: string, name: string) => card(id).querySelector<HTMLElement>(`[data-slot="athena-catalog-${name}"]`)
const opener = (id: string) => within(card(id)).getByRole('button', { name: `Echo ${id}` })

beforeEach(() => {
  $toolPrefs.set({})
  $installedPackages.set({})
  $packageAccess.set(null)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  $clientConfig.set(null)
  $packageAccess.set(null)
})

describe('what a tool sends', () => {
  test('each case of the line', () => {
    expect(sendsLine(echo('a', sending('search terms')))).toBe('Sends: search terms')
    expect(sendsLine(echo('a', sending('search terms', 'file names')))).toBe('Sends: search terms; file names')
    expect(sendsLine(echo('a', sending('', 'file names', ' ')))).toBe('Sends: file names')
    expect(sendsLine(echo('a', sending()))).toBe(NOTHING)
    expect(sendsLine(echo('a', sending('', ' ')))).toBe(NOTHING)
  })

  test.each(['Installed', 'Browse'])('every tool of the catalog that sends data says so on its row, in %s', async tab => {
    await openPage()
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: tab })))
    const entries = Object.values(BUNDLED_CATALOG.entries)
    expect(document.querySelectorAll('[data-slot="athena-catalog-card"]')).toHaveLength(entries.length)

    for (const entry of entries) {
      const sends = entry.permissions.data.length > 0
      expect([entry.id, slot(entry.id, 'sends')?.textContent]).toEqual([entry.id, sends ? sendsLine(entry) : undefined])
      expect(slot(entry.id, 'details')).toBeNull()
    }
  })

  test('its details say all of it, or that nothing is sent', async () => {
    await openPage({ entries: [echo('loud', sending('search terms', 'file names')), echo('quiet', sending())] })

    for (const id of ['loud', 'quiet']) {
      fireEvent.click(opener(id))
    }

    expect(slot('loud', 'sends-all')!.textContent).toBe('search terms; file names')
    expect(slot('quiet', 'sends-all')!.textContent).toBe('nothing beyond your chat')
    expect(slot('quiet', 'sends')).toBeNull()
  })
})

describe('a row', () => {
  test('shows the name, summary and switch; the version waits in the details', async () => {
    await openPage({ entries: [echo('a')] })
    const row = within(card('a'))
    expect(row.getByText(STUB.summary)).toBeTruthy()
    expect(row.getByRole('switch', { name: 'Echo a' })).toBeTruthy()
    expect(card('a').textContent).not.toContain(VERSION)
    fireEvent.click(opener('a'))
    expect(row.getByText(VERSION)).toBeTruthy()
    expect(row.getByRole('button', { name: 'Remove Echo a' })).toBeTruthy()
  })

  test('its name is a real button that says whether the details are open', async () => {
    await openPage({ entries: [echo('a')] })
    const button = opener('a')
    // A native button in the tab order: Enter and Space press it.
    expect([button.tagName, button.getAttribute('type'), button.tabIndex]).toEqual(['BUTTON', 'button', 0])
    expect(button.getAttribute('aria-expanded')).toBe('false')
    button.focus()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const details = document.getElementById(button.getAttribute('aria-controls')!)!
    expect(details.contains(slot('a', 'details'))).toBe(true)
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(slot('a', 'details')).toBeNull()
  })

  test('the switch does not open the details', async () => {
    await openPage({ entries: [echo('a')] })
    await act(async () => fireEvent.click(within(card('a')).getByRole('switch')))
    expect(opener('a').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('what needs the user is on the row without opening it', () => {
  const scopes = (state: string) => Object.fromEntries((STUB.scopes ?? []).map(scope => [scope.id, state]))
  const [first, ...others] = STUB.scopes ?? []

  const PAGE: Page = {
    access: {
      packages: {
        ask: { scopes: scopes('none'), state: 'active' },
        some: { scopes: { ...scopes('none'), [first!.id]: 'granted' }, state: 'active' },
        suspended: { scopes: scopes('granted'), state: 'suspended' }
      }
    },
    entries: [
      echo('ask'),
      echo('gone', { status: 'withdrawn', status_note: { by: 'athena-admins', reason: 'It was retired.' } }),
      echo('held'),
      echo('keyed', { user_key: { check_tool: 'echo', help_url: 'https://stub.example.org', label: 'Stub key' } }),
      echo('old', { status: 'deprecated', status_note: { by: 'Core', ends: '2026-12-31', reason: 'Use another.' } }),
      echo('pair', { works_best_with: ['gone'] }),
      echo('review'),
      echo('some'),
      echo('suspended'),
      echo('updated')
    ],
    installed: {
      held: { held: { reason: 'needs Athena 9', version: VERSION }, version: '0.0.1' },
      review: { pending: { changes: ['adds scope echo.shout'], version: VERSION }, version: '0.0.1' },
      updated: { updated_at: new Date().toISOString(), updated_from: '0.0.1', version: VERSION }
    }
  }

  // The same words with the look on and off: a notice of a card is a notice of a row.
  test.each([undefined, 'off'] as const)('every notice of a card (F37 %s)', async look => {
    await openPage({ ...PAGE, look })
    expect(slot('gone', 'withdrawn')!.textContent).toBe('Withdrawn by athena-admins: It was retired.')
    expect(slot('old', 'deprecated')!.textContent).toBe('Deprecated by Core: Use another. It will be withdrawn on 2026-12-31.')
    expect(slot('review', 'update-review')!.textContent).toContain('adds scope echo.shout')
    expect(within(card('review')).getByRole('button', { name: 'Accept the update of Echo review' })).toBeTruthy()
    expect(slot('held', 'held')!.textContent).toContain('Not updated: needs Athena 9')
    expect(slot('updated', 'updated')!.textContent).toBe('Updated from v0.0.1')
    expect(slot('suspended', 'suspended')!.textContent).toBe('Suspended')
    expect(slot('suspended', 'suspended-note')!.textContent).toContain('new chats leave it out')
    expect(slot('ask', 'request-access')).toBeTruthy()
    expect(slot('some', 'pending')!.textContent).toContain(others[0]!.title)
    expect(slot('pair', 'works-best-with')!.textContent).toBe('Works best with Echo gone')
    expect(within(card('keyed')).getByLabelText('Your Stub key')).toBeTruthy()
    expect(document.querySelector('[data-slot="athena-catalog-details"]')).toBeNull()
  })

  test('asking for access opens its form on the row', async () => {
    await openPage(PAGE)
    fireEvent.click(slot('ask', 'request-access')!)
    expect(slot('ask', 'request-form')).toBeTruthy()
    expect(opener('ask').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('with row F37 off', () => {
  test('a tool is the card of before', async () => {
    await openPage({ entries: [echo('a', sending())], look: 'off' })
    const row = within(card('a'))
    expect(row.getByText(`v${VERSION}`)).toBeTruthy()
    expect(slot('a', 'sends')!.textContent).toBe(NOTHING)
    expect(row.getByRole('button', { name: 'Remove Echo a' })).toBeTruthy()
    expect(row.queryByRole('button', { name: 'Echo a' })).toBeNull()

    fireEvent.click(row.getByRole('button', { name: 'Details' }))
    expect(row.getByRole('button', { name: 'Hide details' }).getAttribute('aria-expanded')).toBe('true')
    expect(slot('a', 'details')).toBeTruthy()
    expect(slot('a', 'sends-all')).toBeNull()
  })
})
