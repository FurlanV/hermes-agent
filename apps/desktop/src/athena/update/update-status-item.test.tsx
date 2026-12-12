// F27 slice 06: when a newer Athena is served, a quiet item on the right of the status bar says so, and its popover
// has the version and the notes. Up to date, before any answer, with row F27 off or in a stock build there is no item.
// Main is a stand-in (`window.athenaDesktop.update`). The bar is the app's own: the contributions of
// `statusBar.right`, through the feature filter, in `StatusbarControls`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { $notifications, clearNotifications } from '@/store/notifications'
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
  download: { phase: 'idle' },
  installed: '0.2.0-alpha.12',
  minVersion: '0.2.0-alpha.1',
  notes: '',
  platform: 'macos',
  restartError: null,
  restarting: false,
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
    apply: vi.fn(async () => initial as AppUpdateState),
    cancel: vi.fn(async () => ({ ...(initial as AppUpdateState), download: { phase: 'idle' as const } })),
    check: vi.fn(async () => initial as AppUpdateState),
    download: vi.fn(async () => ({
      ...(initial as AppUpdateState),
      download: { bytes: 0, phase: 'downloading' as const, total: null, version: '0.2.0-alpha.13' }
    })),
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
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the update item in the status bar', () => {
  test('a newer build shows "Update available", with no popover, dialog or toast until a click', async () => {
    const before = window.document.activeElement

    await start(AVAILABLE)

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemAvailable)
    expect(screen.queryByTestId('athena-update-popover')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect($notifications.get()).toEqual([])
    expect(window.document.activeElement).toBe(before)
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

describe('downloading from the status bar (slice 07)', () => {
  const downloading = (bytes: number, total: null | number = 200): AppUpdateState => ({
    ...AVAILABLE,
    download: { bytes, phase: 'downloading', total, version: '0.2.0-alpha.13' }
  })

  const READY: AppUpdateState = {
    ...AVAILABLE,
    download: { payload: '/root/desktop/update-cache/0.2.0-alpha.13/p.tar.gz', phase: 'ready', version: '0.2.0-alpha.13' }
  }

  const open = () => act(async () => void fireEvent.click(item()!))

  test('"Download update" in the popover asks main, and the item then shows the percent', async () => {
    const bridge = await start(AVAILABLE)

    await open()
    await act(async () => void fireEvent.click(screen.getByTestId('athena-update-download')))
    expect(bridge.download).toHaveBeenCalledTimes(1)

    act(() => push(downloading(84)))
    expect(item()?.textContent).toBe('Downloading 42%')
    expect(screen.getByTestId('athena-update-percent').textContent).toBe('Downloading 42%')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
  })

  test('before the size is known it says "Downloading…"', async () => {
    await start(downloading(0, null))

    expect(item()?.textContent).toBe('Downloading update')
    await open()
    expect(screen.getByTestId('athena-update-percent').textContent).toBe('Downloading…')
  })

  test('Cancel asks main to end the download', async () => {
    const bridge = await start(downloading(10))

    await open()
    await act(async () => void fireEvent.click(screen.getByTestId('athena-update-cancel')))

    expect(bridge.cancel).toHaveBeenCalledTimes(1)
  })

  test('a complete download reads "Update ready" and shows one quiet toast, bottom right, with no button', async () => {
    await start(downloading(190))

    act(() => push(READY))
    act(() => push(READY))

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemReady)

    const toasts = $notifications.get()

    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({ kind: 'success', placement: 'bottom-right', title: 'Update ready' })
    expect(toasts[0]?.action).toBeUndefined()
    expect(screen.queryByRole('dialog')).toBeNull()

    await open()
    expect(screen.getByTestId('athena-update-ready-text').textContent).toBe(UPDATE_TEXT.ready('0.2.0-alpha.13'))
  })

  test('a payload already downloaded at start is ready with no toast', async () => {
    await start(READY)

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemReady)
    expect($notifications.get()).toEqual([])
  })

  test('a failed download says why and offers "Try again"', async () => {
    const bridge = await start({
      ...AVAILABLE,
      download: { message: 'the releases service did not answer', phase: 'failed', version: '0.2.0-alpha.13' }
    })

    expect(item()?.textContent).toBe(UPDATE_TEXT.itemAvailable)
    await open()
    expect(screen.getByTestId('athena-update-download-error').textContent).toBe(
      'The download stopped: the releases service did not answer.'
    )

    const retry = screen.getByTestId('athena-update-download')

    expect(retry.textContent).toBe(UPDATE_TEXT.tryAgain)
    await act(async () => void fireEvent.click(retry))
    expect(bridge.download).toHaveBeenCalledTimes(1)
  })

  test('on Linux there is no download button', async () => {
    await start({ ...AVAILABLE, platform: 'linux' })

    await open()
    expect(screen.queryByTestId('athena-update-download')).toBeNull()
  })
})

