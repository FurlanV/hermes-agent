// F27 slice 05: Settings › About shows the Athena build that runs, "Check for updates" with the time of the last
// check, and the next build's number and notes. With row F27 off, or in a stock build, About is as before (upstream's
// Updates card). Main is a stand-in (`window.athenaDesktop.update`).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { AboutSettings } from '@/app/settings/about-settings'
import type { DesktopUpdateStatus, DesktopVersionInfo } from '@/global'
import type * as UpdatesStore from '@/store/updates'

import type { AppUpdateState, AthenaAppUpdateApi } from '../../../electron/athena/app-update-types'
import { $clientConfig, type ClientConfigSnapshot } from '../managed/client-config'

import { AthenaUpdateCard } from './update-card'
import { $appUpdate, checkedAgo, connectAppUpdate, UPDATE_TEXT, updateView } from './update-store'

// About's upstream update cards talk to Electron; keep them idle (the same stubs as about-credit.test.tsx).
vi.mock('@/store/updates', async (): Promise<Record<string, unknown>> => {
  const { atom } = await import('nanostores')
  const actual = await vi.importActual<typeof UpdatesStore>('@/store/updates')
  const idle = { applying: false, command: null, error: null, log: [], message: '', percent: null, stage: 'idle' }

  return {
    $backendUpdateApply: atom(idle),
    $backendUpdateChecking: atom(false),
    $backendUpdateStatus: atom<DesktopUpdateStatus | null>(null),
    $desktopVersion: atom<DesktopVersionInfo | null>(null),
    $updateApply: atom(idle),
    $updateChecking: atom(false),
    $updateStatus: atom<DesktopUpdateStatus | null>({ behind: 0, supported: true }),
    checkBackendUpdates: vi.fn(async () => null),
    checkUpdates: vi.fn(async () => null),
    openUpdateOverlayFor: vi.fn(),
    openUpdatesWindow: vi.fn(),
    refreshDesktopVersion: vi.fn(async () => null),
    setUpdateChannel: vi.fn(async () => null),
    sourceUpdateChannel: actual.sourceUpdateChannel,
    sourceUpdateTrack: actual.sourceUpdateTrack,
    startActiveUpdate: vi.fn()
  }
})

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

const NOW = Date.parse('2026-12-11T20:00:00Z')

const state = (patch: Partial<AppUpdateState> = {}): AppUpdateState => ({
  checkError: null,
  checkedAt: NOW - 5 * 60_000,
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

function stand(initial: AppUpdateState, next: AppUpdateState = initial) {
  let listener: ((value: AppUpdateState) => void) | null = null

  const bridge: AthenaAppUpdateApi = {
    apply: vi.fn(async () => initial),
    cancel: vi.fn(async () => initial),
    check: vi.fn(async () => next),
    download: vi.fn(async () => initial),
    onChanged: callback => {
      listener = callback

      return () => {
        listener = null
      }
    },
    status: vi.fn(async () => initial)
  }

  Object.assign(window, { athenaDesktop: { ...(window as { athenaDesktop?: object }).athenaDesktop, update: bridge } })

  return { bridge, push: (value: AppUpdateState) => listener?.(value) }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  $clientConfig.set(null)
  $appUpdate.set(null)
})

describe('the Athena update card', () => {
  test('shows the Athena build from VERSION, "up to date" and when it last checked', () => {
    render(<AthenaUpdateCard state={state()} />)

    expect(screen.getByTestId('athena-update-running').textContent).toBe('Athena 0.2.0-alpha.12')
    expect(screen.getByTestId('athena-update-headline').textContent).toBe(UPDATE_TEXT.upToDate)
    expect(screen.getByTestId('athena-update-checked').textContent).toBe('Last checked 5 minutes ago.')
    expect(screen.queryByTestId('athena-update-notes')).toBeNull()
  })

  test('a newer build shows its number and its notes, as written', () => {
    render(<AthenaUpdateCard state={AVAILABLE} />)

    expect(screen.getByTestId('athena-update-headline').textContent).toBe('Athena 0.2.0-alpha.13 is available.')
    expect(screen.getByTestId('athena-update-notes').textContent).toBe('Faster HPC pages.\nA new About card.')
  })

  test('a required build says this version will not open again', () => {
    render(<AthenaUpdateCard state={{ ...AVAILABLE, status: 'required' }} />)

    expect(screen.getByTestId('athena-update-headline').textContent).toBe('Athena 0.2.0-alpha.13 is required.')
    expect(screen.getByText(/will not open again until it is updated/)).toBeTruthy()
  })

  test('on Linux it says how to install from the terminal', () => {
    render(<AthenaUpdateCard state={{ ...AVAILABLE, platform: 'linux' }} />)

    expect(screen.getByText(UPDATE_TEXT.linuxHint)).toBeTruthy()
  })

  test('"Check for updates" asks main, and shows the newer build it found', async () => {
    const { bridge } = stand(state(), AVAILABLE)

    $appUpdate.set(state())
    const { rerender } = render(<AthenaUpdateCard state={state()} />)

    fireEvent.click(screen.getByTestId('athena-update-check'))
    await waitFor(() => expect(bridge.check).toHaveBeenCalledTimes(1))
    await waitFor(() => expect($appUpdate.get()?.version).toBe('0.2.0-alpha.13'))

    rerender(<AthenaUpdateCard state={$appUpdate.get()} />)
    expect(screen.getByTestId('athena-update-headline').textContent).toBe('Athena 0.2.0-alpha.13 is available.')
  })

  test('a check the user asked for that failed says why', async () => {
    const failed = state({ checkError: 'the releases service did not answer (ConnectError)' })

    stand(state(), failed)
    const { rerender } = render(<AthenaUpdateCard state={state()} />)

    fireEvent.click(screen.getByTestId('athena-update-check'))
    await waitFor(() => expect($appUpdate.get()?.checkError).toBeTruthy())
    rerender(<AthenaUpdateCard state={$appUpdate.get()} />)

    expect(screen.getByTestId('athena-update-check-error').textContent).toBe(
      'Could not check for updates: the releases service did not answer (ConnectError).'
    )
  })

  test('while checking, the button says so and waits', () => {
    render(<AthenaUpdateCard state={state({ checking: true })} />)

    const button = screen.getByTestId('athena-update-check') as HTMLButtonElement

    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe(UPDATE_TEXT.checking)
  })

  test('in a dev checkout (not supported) there is no button and no "last checked"', () => {
    render(<AthenaUpdateCard state={state({ checkedAt: null, installed: null, status: 'not_installed', supported: false })} />)

    expect(screen.getByTestId('athena-update-running').textContent).toBe(UPDATE_TEXT.versionUnknown)
    expect(screen.queryByTestId('athena-update-check')).toBeNull()
    expect(screen.queryByTestId('athena-update-checked')).toBeNull()
  })
})

describe('About with F27', () => {
  test('the Athena build shows the Athena card in place of upstream\'s', async () => {
    stand(AVAILABLE)
    $clientConfig.set(snapshot())
    const disconnect = connectAppUpdate()

    render(<AboutSettings />)

    await waitFor(() => expect(screen.getByTestId('athena-update-card')).toBeTruthy())
    expect(screen.getByTestId('athena-update-headline').textContent).toBe('Athena 0.2.0-alpha.13 is available.')
    disconnect()
  })

  test('main pushes a new state: the card follows it', async () => {
    const { push } = stand(state())
    $clientConfig.set(snapshot())
    const disconnect = connectAppUpdate()

    render(<AboutSettings />)
    await waitFor(() => expect(screen.getByTestId('athena-update-headline').textContent).toBe(UPDATE_TEXT.upToDate))

    act(() => push(AVAILABLE))
    expect(screen.getByTestId('athena-update-headline').textContent).toBe('Athena 0.2.0-alpha.13 is available.')
    disconnect()
  })

  test('with row F27 off, About is as before: no Athena card', async () => {
    const { bridge } = stand(AVAILABLE)
    $clientConfig.set(snapshot({ config: { features: { F27: 'off' } } }))
    const disconnect = connectAppUpdate()

    render(<AboutSettings />)

    await act(async () => undefined)
    expect(screen.queryByTestId('athena-update-card')).toBeNull()
    expect(bridge.status).not.toHaveBeenCalled()
    disconnect()
  })

  test('in a stock build, About is as before', async () => {
    stand(AVAILABLE)
    $clientConfig.set(snapshot({ variant: 'stock' }))
    const disconnect = connectAppUpdate()

    render(<AboutSettings />)

    await act(async () => undefined)
    expect(screen.queryByTestId('athena-update-card')).toBeNull()
    disconnect()
  })
})

describe('the update words', () => {
  test('updateView: nothing offered, available, required', () => {
    expect(updateView(state())).toMatchObject({ offered: false, required: false })
    expect(updateView(AVAILABLE)).toMatchObject({ offered: true, required: false, notes: 'Faster HPC pages.\nA new About card.' })
    expect(updateView({ ...AVAILABLE, status: 'required' })).toMatchObject({ offered: true, required: true })
    expect(updateView(state({ status: null }))).toMatchObject({ headline: UPDATE_TEXT.neverChecked, offered: false })
  })

  test('checkedAgo', () => {
    expect(checkedAgo(null, NOW)).toBeNull()
    expect(checkedAgo(NOW - 10_000, NOW)).toBe('just now')
    expect(checkedAgo(NOW - 60_000, NOW)).toBe('1 minute ago')
    expect(checkedAgo(NOW - 2 * 3_600_000, NOW)).toBe('2 hours ago')
    expect(checkedAgo(NOW - 3 * 86_400_000, NOW)).toBe('3 days ago')
  })
})

describe('downloading from About (slice 07)', () => {
  test('the card offers "Download update" for the offered build, and shows the progress while it runs', () => {
    const { rerender } = render(<AthenaUpdateCard state={AVAILABLE} />)

    expect(screen.getByTestId('athena-update-download').textContent).toBe(UPDATE_TEXT.download)

    rerender(
      <AthenaUpdateCard
        state={{ ...AVAILABLE, download: { bytes: 50, phase: 'downloading', total: 100, version: '0.2.0-alpha.13' } }}
      />
    )
    expect(screen.getByTestId('athena-update-percent').textContent).toBe('Downloading 50%')
    expect(screen.getByTestId('athena-update-cancel')).toBeTruthy()
  })

  test('up to date there is nothing to download', () => {
    render(<AthenaUpdateCard state={state()} />)

    expect(screen.queryByTestId('athena-update-download')).toBeNull()
  })
})

