// F18 slice 07: "Where project folders are kept" in Settings › Sessions. It shows the backend's answer (the default location
// until the user picks another), Change stores the user's choice through `folders.set_location`, and "Use the default"
// clears it. With row F18 off, or in a stock build, the row is absent (upstream-when-off.tsx).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SessionsSettings } from '@/app/settings/sessions-settings'

import { FOLDERS_LOCATION_RPC, FOLDERS_SET_LOCATION_RPC } from '../../../electron/athena/project-folders-types'

import { applyFoldersConfig } from './folders-fixture'
import { $foldersLocation, type FoldersLocationInfo } from './location'
import { FoldersLocationSetting, LOCATION_TEXT } from './location-setting'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true),
  ensureActiveGatewayOpen: vi.fn()
}))

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  selectDesktopPaths: vi.fn()
}))

const gw = await import('@/store/gateway')
const fs = await import('@/lib/desktop-fs')

const DEFAULT: FoldersLocationInfo = {
  default: '~/Documents/Athena',
  location: '~/Documents/Athena',
  locked: false,
  path: '/Users/someone/Documents/Athena',
  setting: 'Where project folders are kept',
  source: 'default'
}

function backend(initial: FoldersLocationInfo = DEFAULT) {
  let current = initial

  const request = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === FOLDERS_SET_LOCATION_RPC) {
      const location = params.location as null | string

      current = location
        ? { ...current, location, path: location, source: 'user' }
        : { ...current, location: current.default, path: DEFAULT.path, source: 'default' }
    }

    return current
  })

  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

let restore: () => void = () => {}

beforeEach(() => {
  $foldersLocation.set(null)
})

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({})
  })

  test('Settings › Sessions shows the setting with the default location', async () => {
    const request = backend()

    render(<SessionsSettings subpage="default-directory" />)

    expect(await screen.findByText(LOCATION_TEXT.title)).toBeTruthy()
    expect(await screen.findByText('~/Documents/Athena')).toBeTruthy()
    expect(request).toHaveBeenCalledWith(FOLDERS_LOCATION_RPC, expect.objectContaining({ profile: 'default' }))
    expect(screen.queryByText(LOCATION_TEXT.admin)).toBeNull()
  })

  test('Change stores the picked folder, and "Use the default" goes back', async () => {
    const request = backend()

    vi.mocked(fs.selectDesktopPaths).mockResolvedValue(['/Volumes/Research/Athena'])
    render(<FoldersLocationSetting />)
    fireEvent.click(await screen.findByRole('button', { name: LOCATION_TEXT.change }))

    expect(await screen.findByText('/Volumes/Research/Athena')).toBeTruthy()
    expect(request).toHaveBeenCalledWith(
      FOLDERS_SET_LOCATION_RPC,
      expect.objectContaining({ location: '/Volumes/Research/Athena' })
    )

    fireEvent.click(screen.getByRole('button', { name: LOCATION_TEXT.reset }))
    await waitFor(() => expect($foldersLocation.get()?.source).toBe('default'))
    expect(request).toHaveBeenLastCalledWith(FOLDERS_SET_LOCATION_RPC, expect.objectContaining({ location: null }))
  })

  test('a cancelled pick changes nothing', async () => {
    const request = backend()

    vi.mocked(fs.selectDesktopPaths).mockResolvedValue([])
    render(<FoldersLocationSetting />)
    fireEvent.click(await screen.findByRole('button', { name: LOCATION_TEXT.change }))
    await waitFor(() => expect(fs.selectDesktopPaths).toHaveBeenCalled())
    expect(request).not.toHaveBeenCalledWith(FOLDERS_SET_LOCATION_RPC, expect.anything())
  })

  test('the control is gone when its entry is off', async () => {
    restore()
    restore = applyFoldersConfig({ F18: 'off' })
    backend()
    const { container } = render(<FoldersLocationSetting />)

    expect(container.innerHTML).toBe('')
  })
})
