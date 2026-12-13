// F28 slice 13: the Expedition item in the status bar. It is a contribution to `statusBar.right`, so it is on every
// page; it says "not set up", "key saved", "checking…", the user name, "key refused" and "unreachable" as main's state
// changes. With no key a click opens Settings › Expedition; otherwise a popover says the state in words. With row F28
// off, in a stock build, or outside Electron, there is no item. Slice 47: a key of the user's that expires within 14
// days is named in the bar (the soonest date) and in the popover (each key, its date, and how to make a new one).
// Main is a stand-in (`window.athenaDesktop.expedition`). The bar is the app's own: the contributions of
// `statusBar.right`, through the feature filter, in `StatusbarControls`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import {
  type AthenaExpeditionApi,
  EXPEDITION_STATUS_ITEM_ENTRY,
  EXPEDITION_STATUS_ITEM_ID,
  type ExpeditionState
} from '../../../electron/athena/expedition-types'
import { rowsForEntry } from '../../../electron/athena/feature-registry'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { allowedStatusbarItems } from './entry-points'
import { $expedition } from './expedition'
import { EXPEDITION_EXPIRY } from './expedition-expiry'
import { EXPEDITION_SETTINGS_HREF } from './expedition-settings-page'
import {
  EXPEDITION_STATUS,
  expeditionItemState,
  expeditionStatusLabel,
  expeditionStatusSentence,
  installExpeditionStatusItem
} from './expedition-status-item'
import { installFeaturePolicy } from './feature-policy'
import { useFeatureFilter } from './features'
import { LUNA, managedSnapshot } from './managed-models-fixture'

const ADDRESS = 'https://research.apps.dap.sickkids.ca'
const USER = 'researcher1'

const NO_KEY: ExpeditionState = { baseUrl: ADDRESS, key: { canSave: true, saved: false } }
const SAVED: ExpeditionState = { baseUrl: ADDRESS, key: { canSave: true, saved: true } }
const CONNECTED: ExpeditionState = { ...SAVED, connection: { state: 'connected', username: USER } }
const UNREACHABLE: ExpeditionState = { ...SAVED, connection: { failure: 'unreachable', state: 'unreachable' } }
const REFUSED: ExpeditionState = { baseUrl: ADDRESS, key: { canSave: true, refused: true, saved: true } }

/** Main's side of `window.athenaDesktop.expedition`: its state, pushed to the window on each change. */
function fakeMain(initial: ExpeditionState) {
  const listeners = new Set<(next: ExpeditionState) => void>()
  const main = { current: initial }

  const push = (next: ExpeditionState) => {
    main.current = next
    listeners.forEach(listener => listener(next))
  }

  const api = {
    onChanged: (callback: (next: ExpeditionState) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    pause: vi.fn(async () => main.current),
    remove: vi.fn(async () => main.current),
    save: vi.fn(async () => ({ ok: true as const, state: main.current })),
    status: vi.fn(async () => main.current),
    test: vi.fn(async () => ({ failure: 'no_key' as const, ok: false as const, state: main.current }))
  } satisfies AthenaExpeditionApi

  return { api, push }
}

interface Setup {
  f28?: 'off' | 'on'
  state?: ExpeditionState
  variant?: 'stock'
}

function snapshot(setup: Setup): ClientConfigSnapshot {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), F28: setup.f28 ?? 'on' },
      managed: { ...(base.config.managed as object), features: 'enforce' }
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
let main: ReturnType<typeof fakeMain>

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

/** The window as boot.ts wires it: the feature policy, the item and the bar. */
async function start(setup: Setup = {}) {
  main = fakeMain(setup.state ?? NO_KEY)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expedition: main.api, policy: { record: vi.fn() } }
  offs = [installFeaturePolicy(), installExpeditionStatusItem()]
  setClientConfigSnapshot(snapshot(setup))
  render(
    <MemoryRouter>
      <Bar />
    </MemoryRouter>
  )
  await flush()
}

const item = () => screen.queryByTestId('athena-expedition-status')
const label = () => item()?.textContent ?? null
const click = () => act(async () => void fireEvent.click(item()!))
const popover = () => screen.queryByTestId('athena-expedition-status-popover')

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $expedition.set(null)
  $routeRequest.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the words of the item', () => {
  test('the state, the label in the bar and the sentence in the popover', () => {
    expect(
      [NO_KEY, SAVED, CONNECTED, UNREACHABLE, REFUSED].map(state => [
        expeditionItemState(state),
        expeditionStatusLabel(state)
      ])
    ).toEqual([
      ['not_set_up', 'not set up'],
      ['not_checked', 'key saved'],
      ['connected', USER],
      ['unreachable', 'unreachable'],
      ['refused', 'key refused']
    ])
    expect(expeditionStatusLabel({ ...SAVED, connection: { state: 'checking' } })).toBe('checking…')
    expect(expeditionStatusLabel({ ...SAVED, connection: { state: 'connected', username: '' } })).toBe('connected')
    // No workbench configured is not set up too, whatever the key.
    expect(expeditionItemState({ ...CONNECTED, baseUrl: null })).toBe('not_set_up')

    expect(expeditionStatusSentence(CONNECTED)).toBe(`Connected to the workbench as ${USER}.`)
    expect(expeditionStatusSentence(UNREACHABLE)).toBe(
      'Athena could not reach the workbench. The workbench is reached only from the hospital network or its VPN. Athena tries again by itself.'
    )
    expect(expeditionStatusSentence({ ...SAVED, connection: { failure: 'no_answer', state: 'unreachable' } })).toBe(
      'The workbench did not answer in time. Try again later. Athena tries again by itself.'
    )
    expect(expeditionStatusSentence(REFUSED)).toBe(EXPEDITION_STATUS.refused)
    expect(expeditionStatusSentence(NO_KEY)).toBe(EXPEDITION_STATUS.noKey)
    expect(expeditionStatusSentence({ ...NO_KEY, baseUrl: null })).toMatch(/not set up/)

    for (const text of Object.values(EXPEDITION_STATUS)) {
      expect(text).not.toMatch(/hermes/i)
    }
  })

  test('the item is row F28`s entry', () => {
    expect(EXPEDITION_STATUS_ITEM_ID).toBe('athena-expedition')
    expect(EXPEDITION_STATUS_ITEM_ENTRY).toBe('statusbar:athena-expedition')
    expect(rowsForEntry(EXPEDITION_STATUS_ITEM_ENTRY)).toEqual(['F28'])
  })
})

describe('the item in the status bar', () => {
  test('with no key it says not set up, and a click opens Settings › Expedition', async () => {
    await start()

    expect(label()).toBe('Expedition · not set up')
    expect(item()!.getAttribute('title')).toBeNull()
    await click()
    expect($routeRequest.get()?.path).toBe(EXPEDITION_SETTINGS_HREF)
    expect(popover()).toBeNull()
  })

  test('main`s read at launch shows: checking, then the user, with no reload', async () => {
    await start({ state: SAVED })

    expect(label()).toBe('Expedition · key saved')
    act(() => main.push({ ...SAVED, connection: { state: 'checking' } }))
    expect(label()).toBe('Expedition · checking…')
    act(() => main.push(CONNECTED))
    expect(label()).toBe(`Expedition · ${USER}`)
    expect(item()!.getAttribute('data-athena-expedition-state')).toBe('connected')

    await click()
    expect(screen.getByTestId('athena-expedition-status-sentence').textContent).toBe(
      `Connected to the workbench as ${USER}.`
    )
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: EXPEDITION_STATUS.openSettings })))
    expect($routeRequest.get()?.path).toBe(EXPEDITION_SETTINGS_HREF)
    expect(popover()).toBeNull()
  })

  test('off the VPN it says unreachable, and the popover names the VPN and that Athena tries again', async () => {
    await start({ state: UNREACHABLE })

    expect(label()).toBe('Expedition · unreachable')
    await click()
    expect(screen.getByTestId('athena-expedition-status-sentence').textContent).toMatch(/VPN.*tries again/)
  })

  test('a refused key says so', async () => {
    await start({ state: REFUSED })

    expect(label()).toBe('Expedition · key refused')
    expect(item()!.getAttribute('data-athena-expedition-state')).toBe('refused')
  })

  test('a key that expires within 14 days: the bar names the soonest date, the popover each key and how to replace it', async () => {
    await start({
      state: {
        ...CONNECTED,
        expiring: [
          { comment: 'Athena on the laptop', expiresAt: '2026-12-20T12:00:00.000Z' },
          { comment: '', expiresAt: '2026-12-24T12:00:00.000Z' }
        ]
      }
    })

    expect(label()).toBe(`Expedition · ${USER}· key expires Dec 20`)
    expect(screen.getByTestId('athena-expedition-status-expiry').textContent).toBe('· key expires Dec 20')
    await click()
    expect(screen.getByTestId('athena-expedition-status-expiring').textContent).toBe(
      'The key "Athena on the laptop" expires on December 20, 2026.' +
        'A key with no comment expires on December 24, 2026.' +
        EXPEDITION_EXPIRY.howToReplaceShort
    )
  })

  test('with no key near its end there is no warning', async () => {
    await start({ state: CONNECTED })

    expect(screen.queryByTestId('athena-expedition-status-expiry')).toBeNull()
    await click()
    expect(screen.queryByTestId('athena-expedition-status-expiring')).toBeNull()
  })

  test('row F28 off: no item', async () => {
    await start({ f28: 'off', state: CONNECTED })

    expect(item()).toBeNull()
    expect(main.api.status).not.toHaveBeenCalled()
  })

  test('a stock build: no item', async () => {
    await start({ state: CONNECTED, variant: 'stock' })

    expect(item()).toBeNull()
  })

  test('outside Electron (no config from main): no item', async () => {
    offs = [installFeaturePolicy(), installExpeditionStatusItem()]
    render(
      <MemoryRouter>
        <Bar />
      </MemoryRouter>
    )
    await flush()

    expect(item()).toBeNull()
  })
})
