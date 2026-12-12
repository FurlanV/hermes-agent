// F27 slice 06: when a newer Athena is served, a quiet item on the right of the status bar says so, and its popover
// has the version and the notes. Up to date, before any answer, with row F27 off or in a stock build there is no item.
// Main is a stand-in (`window.athenaDesktop.update`). The bar is the app's own: the contributions of
// `statusBar.right`, through the feature filter, in `StatusbarControls`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { $notifications } from '@/store/notifications'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { AppUpdateState, AthenaAppUpdateApi } from '../../../electron/athena/app-update-types'
import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from '../managed/client-config'
import { allowedStatusbarItems } from '../managed/entry-points'
import { installFeaturePolicy } from '../managed/feature-policy'
import { useFeatureFilter } from '../managed/features'

import { installAppUpdateStatusItem } from './update-status-item'
import { $appUpdate, connectAppUpdate, UPDATE_TEXT } from './update-store'

const snapshot = (overrides: Partial<ClientConfigSnapshot> = {}): ClientConfigSnapshot => ({
  config: { features: {} },
  configVersion: 118,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant: 'athena',
  verifiedAt: '2026-11-09T19:00:00Z',
  ...overrides
})

const state = (patch: Partial<AppUpdateState> = {}): AppUpdateState => ({
  checkError: null,
  checkedAt: 1,
  checking: false,
  installed: '0.2.0-alpha.12',
  minVersion: '0.2.0-alpha.1',
  notes: '',
  platform: 'macos',
  status: 'up_to_date',
  supported: true,
  version: '0.2.0-alpha.12',
  ...patch
})

const AVAILABLE = state({ notes: 'Faster HPC pages.\nA new About card.', status: 'available', version: '0.2.0-alpha.13' })

function Bar() {
  const items = allowedStatusbarItems(useStatusbarContributions('right'), useFeatureFilter())

  return <StatusbarControls items={items} />
}

let offs: (() => void)[] = []
let push: (value: AppUpdateState) => void = () => undefined

const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

async function start(initial: AppUpdateState | null, config: Partial<ClientConfigSnapshot> = {}) {
  const bridge: AthenaAppUpdateApi = {
    check: vi.fn(async () => initial as AppUpdateState),
    onChanged: callback => {
      push = callback

      return () => undefined
    },
    status: vi.fn(async () => (initial === null ? Promise.reject(new Error('refused')) : initial))
  }

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { policy: { record: vi.fn() }, update: bridge }
  offs = [installFeaturePolicy(), connectAppUpdate(bridge), installAppUpdateStatusItem()]
  setClientConfigSnapshot(snapshot(config))
  render(
    <MemoryRouter>
      <Bar />
    </MemoryRouter>
  )
  await flush()

  return bridge
}

const item = () => screen.queryByTestId('athena-update-status')

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $appUpdate.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the update item in the status bar', () => {
  test('a newer build shows "Update available", with no popover, dialog or toast until a click', async () => {
    const before = document.activeElement

    await start(AVAILABLE)

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemAvailable)
    expect(screen.queryByTestId('athena-update-popover')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect($notifications.get()).toEqual([])
    expect(document.activeElement).toBe(before)
  })

  test('a click opens the popover with the version and the notes', async () => {
    await start(AVAILABLE)

    await act(async () => void fireEvent.click(item()!))

    expect(screen.getByTestId('athena-update-popover-headline').textContent).toBe('Athena 0.2.0-alpha.13 is available.')
    expect(screen.getByTestId('athena-update-popover-notes').textContent).toBe('Faster HPC pages.\nA new About card.')
  })

  test('a required build reads "Update required" and says why', async () => {
    await start({ ...AVAILABLE, status: 'required' })

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemRequired)
    expect(item()?.getAttribute('data-athena-update-state')).toBe('required')

    await act(async () => void fireEvent.click(item()!))
    expect(screen.getByText(/will not open again until it is updated/)).toBeTruthy()
  })

  test('on Linux the popover names `athena --update`', async () => {
    await start({ ...AVAILABLE, platform: 'linux' })

    await act(async () => void fireEvent.click(item()!))
    expect(screen.getByTestId('athena-update-popover-terminal').textContent).toBe(UPDATE_TEXT.linuxHint)
  })

  test('up to date there is no item; main finding a newer build later makes it appear', async () => {
    await start(state())
    expect(item()).toBeNull()

    act(() => push(AVAILABLE))
    expect(item()?.textContent).toBe(UPDATE_TEXT.itemAvailable)
  })

  test('before any answer, and after a failed check with no earlier answer, there is no item', async () => {
    await start(state({ checkError: 'offline', checkedAt: null, status: null, version: null }))
    expect(item()).toBeNull()
  })

  test('with row F27 off there is no item, and main is not asked', async () => {
    const bridge = await start(AVAILABLE, { config: { features: { F27: 'off' } } })

    expect(item()).toBeNull()
    expect(bridge.status).not.toHaveBeenCalled()
  })

  test('in a stock build there is no item', async () => {
    await start(AVAILABLE, { variant: 'stock' })

    expect(item()).toBeNull()
  })
})
