// F39 slice 05: what the window tells main for the rules of the projects. Main is a stand-in; what it makes of it is in
// electron/athena/project-note.test.ts.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { $selectedStoredSessionId } from '../../store/session'
import { $clientConfig, setClientConfigSnapshot } from '../managed/client-config'
import { LUNA, managedSnapshot } from '../managed/managed-models-fixture'

import { connectOpenedChats, tellProjectRemoved } from './tell-rules'

const main = { chatOpened: vi.fn(async () => {}), forget: vi.fn(async () => ({ status: 'ok' })) }

let off = () => {}

const row = (F39: 'off' | 'on') => {
  const snapshot = managedSnapshot([LUNA])

  setClientConfigSnapshot({ ...snapshot, config: { ...snapshot.config, features: { ...(snapshot.config.features as object), F39 } } })
}

beforeEach(() => {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { projects: main }
  off = connectOpenedChats()
})

afterEach(() => {
  off()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  $selectedStoredSessionId.set(null)
  $clientConfig.set(null)
  vi.clearAllMocks()
})

test('main is told of each chat the user opens, and of a project the user removed', () => {
  row('on')
  expect(main.chatOpened).not.toHaveBeenCalled()
  $selectedStoredSessionId.set('one')
  $selectedStoredSessionId.set(null)
  $selectedStoredSessionId.set('two')
  expect(main.chatOpened.mock.calls).toEqual([[{ chat: 'one' }], [{ chat: 'two' }]])
  tellProjectRemoved('p_1')
  expect(main.forget).toHaveBeenCalledExactlyOnceWith({ project: 'p_1' })
})

test('with row F39 off nothing is told; a chat that is open when it comes on is', () => {
  row('off')
  $selectedStoredSessionId.set('one')
  tellProjectRemoved('p_1')
  expect(main.chatOpened).not.toHaveBeenCalled()
  expect(main.forget).not.toHaveBeenCalled()
  row('on')
  expect(main.chatOpened).toHaveBeenCalledExactlyOnceWith({ chat: 'one' })
})

test('without main, or with one that knows neither, nothing breaks', () => {
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { projects: {} }
  row('on')
  $selectedStoredSessionId.set('one')
  tellProjectRemoved('p_1')
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  $selectedStoredSessionId.set('two')
  tellProjectRemoved('p_1')
})
