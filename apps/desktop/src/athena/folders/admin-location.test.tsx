// F18 slice 29: a folders location an administrator set for the role. Locked, "Where project folders are kept" shows the
// admin's location with "Set by your administrator" and no way to change it, also before the backend has heard of the
// lock (the signed config already says it). Unlocked, the backend's answer (the admin's location as the default, or
// the user's own choice) shows as in slice 07. In a stock build nothing of it shows.
import { cleanup, render, screen } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $clientConfig } from '../managed/client-config'

import { applyFoldersConfig, foldersSnapshot } from './folders-fixture'
import { $adminFoldersLocation, $foldersLocation, type FoldersLocationInfo } from './location'
import { FoldersLocationSetting, LOCATION_TEXT } from './location-setting'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true),
  ensureActiveGatewayOpen: vi.fn()
}))

const gw = await import('@/store/gateway')

const ANSWER: FoldersLocationInfo = {
  default: '~/Documents/Athena',
  location: '~/Documents/Athena',
  locked: false,
  path: '/Users/someone/Documents/Athena',
  setting: 'Where project folders are kept',
  source: 'default'
}

function backend(answer: FoldersLocationInfo) {
  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request: vi.fn(async () => answer) } as never)
}

let restore: () => void = () => {}

function withFolders(folders: Record<string, unknown>, variant: 'athena' | 'stock' = 'athena') {
  restore = applyFoldersConfig({}, { variant })
  const snapshot = foldersSnapshot({}, variant)

  $clientConfig.set({ ...snapshot, config: { ...snapshot.config, folders } })
}

beforeEach(() => $foldersLocation.set(null))

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

describe('an administrator set the location', () => {
  test('locked: the backend says so, and there is no way to change it', async () => {
    withFolders({ location: '~/OneDrive - SickKids/Athena', location_locked: true })
    backend({ ...ANSWER, default: '~/OneDrive - SickKids/Athena', location: '~/OneDrive - SickKids/Athena', locked: true, source: 'admin' })
    render(<FoldersLocationSetting />)

    expect(await screen.findByText(LOCATION_TEXT.admin)).toBeTruthy()
    expect(screen.getByText('~/OneDrive - SickKids/Athena')).toBeTruthy()
    expect(screen.queryByRole('button', { name: LOCATION_TEXT.change })).toBeNull()
    expect(screen.queryByRole('button', { name: LOCATION_TEXT.reset })).toBeNull()
  })

  test('locked in the signed config before the backend knows: the lock shows already', async () => {
    withFolders({ location: '~/Locked', location_locked: true })
    backend({ ...ANSWER, location: '/Users/someone/Mine', source: 'user' })
    render(<FoldersLocationSetting />)

    expect(await screen.findByText(LOCATION_TEXT.admin)).toBeTruthy()
    expect(await screen.findByText('~/Locked')).toBeTruthy()
    expect(screen.queryByRole('button', { name: LOCATION_TEXT.change })).toBeNull()
  })

  test('not locked: the backend answer shows and can be changed', async () => {
    withFolders({ location: '~/Research' })
    backend({ ...ANSWER, default: '~/Research', location: '~/Research', source: 'admin' })
    render(<FoldersLocationSetting />)

    expect(await screen.findByText('~/Research')).toBeTruthy()
    expect(screen.getByRole('button', { name: LOCATION_TEXT.change })).toBeTruthy()
    expect(screen.queryByText(LOCATION_TEXT.admin)).toBeNull()
    expect($adminFoldersLocation.get()).toEqual({ location: '~/Research', locked: false })
  })

  test('a stock build shows nothing and reads no admin location', () => {
    withFolders({ location: '~/Locked', location_locked: true }, 'stock')
    backend(ANSWER)
    const { container } = render(<FoldersLocationSetting />)

    expect(container.innerHTML).toBe('')
    expect($adminFoldersLocation.get()).toEqual({ location: null, locked: false })
  })
})
