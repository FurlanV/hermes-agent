// F36 slice 18: the window's side of Athena › Settings…. Main is a stand-in for `window.athenaDesktop.settingsMenu`.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { SETTINGS_ROUTE } from '@/app/routes'
import { $routeRequest } from '@/store/recovery-requests'

import { connectSettingsMenu } from './settings-menu'

let waiting = false

let ping: () => void = () => {}

let off: () => void = () => {}

const connect = () => {
  off = connectSettingsMenu({
    onOpen: callback => {
      ping = callback

      return () => void (ping = () => {})
    },
    take: async () => {
      const asked = waiting
      waiting = false

      return asked
    }
  })
}

const click = () => {
  waiting = true
  ping()
}

const settled = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  waiting = false
  $routeRequest.set(null)
})

afterEach(() => off())

test('a click opens Settings, and a second click opens it again', async () => {
  connect()
  await settled()
  expect($routeRequest.get()).toBeNull()

  click()
  await vi.waitFor(() => expect($routeRequest.get()?.path).toBe(SETTINGS_ROUTE))
  const first = $routeRequest.get()!.seq

  click()
  await vi.waitFor(() => expect($routeRequest.get()!.seq).toBeGreaterThan(first))
})

test('a request made before the window could hear it is taken at the start', async () => {
  waiting = true
  connect()

  await vi.waitFor(() => expect($routeRequest.get()?.path).toBe(SETTINGS_ROUTE))
})

test('without the bridge (a browser, a test) nothing happens', () => {
  expect(() => connectSettingsMenu(undefined)()).not.toThrow()
})
