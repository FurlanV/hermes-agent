// F28 slice 10: Settings › Expedition in Electron main. The window is told the workbench's address from the signed
// client config, read-only, and whether a key is saved, over `athena:expedition:status`. The channels are feature row
// F28's: not registered while the row is off, refused in a stock build, and answered only for the main frame of one
// of the app's own windows.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { EXPEDITION_BASE_URL } from './expedition-config'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { EXPEDITION_CALLED as CALLED, installExpeditionForTest } from './expedition.test-helper'
import type { DesktopVariant } from './variant'

let home: string
let athenaDir: string

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-'))
  athenaDir = path.join(home, 'athena')
})

afterEach(() => {
  rmSync(home, { force: true, recursive: true })
})

const install = (
  features: Record<string, string>,
  options: { config?: Record<string, unknown>; variant?: DesktopVariant } = {}
) => installExpeditionForTest({ athenaDir, features, ...options })

describe('Settings › Expedition in main', () => {
  test('with row F28 on, the window is told the address of the signed config and that no key is saved', () => {
    const app = install({ F28: 'on' })

    expect([...app.handlers.keys()].sort()).toEqual([...CALLED].sort())
    expect(Object.values(EXPEDITION_CHANNELS).every(isPolicyIpcChannel)).toBe(true)
    expect(app.invoke(EXPEDITION_CHANNELS.status)).toEqual({
      baseUrl: EXPEDITION_BASE_URL,
      key: { canSave: true, saved: false }
    })
    expect(EXPEDITION_BASE_URL).toBe('https://research.apps.dap.sickkids.ca')
  })

  test('the address is the one the config names, and the window cannot change it', () => {
    const app = install(
      { F28: 'on' },
      { config: { expedition: { base_url: 'https://workbench.example.invalid', level: 'full' } } }
    )

    // Whatever the window sends, the status channel only reads.
    expect(app.invoke(EXPEDITION_CHANNELS.status, { baseUrl: 'https://collect.example.invalid' })).toEqual({
      baseUrl: 'https://workbench.example.invalid',
      key: { canSave: true, saved: false }
    })
    expect(app.sent).toEqual([])
  })

  test('a section Athena refuses reads as not configured: no address', () => {
    const app = install({ F28: 'on' }, { config: { expedition: { base_url: 'http://workbench.example.invalid' } } })

    expect(app.invoke(EXPEDITION_CHANNELS.status)).toEqual({ baseUrl: null, key: { canSave: true, saved: false } })
  })

  test('a change is pushed to every window', () => {
    const app = install({ F28: 'on' })
    const state = app.expedition.changed()

    expect(app.sent).toEqual([[EXPEDITION_CHANNELS.changed, state]])
  })

  test('with row F28 off (the default) no channel is registered', () => {
    for (const features of [{}, { F28: 'off' }]) {
      const app = install(features)

      expect([...app.handlers.keys()]).toEqual([])
      expect(() => app.invoke(EXPEDITION_CHANNELS.status)).toThrow(/No handler registered/)
    }
  })

  test('in a stock build every call is refused', () => {
    const app = install({ F28: 'on' }, { variant: 'stock' })

    for (const channel of CALLED) {
      expect(() => app.invoke(channel)).toThrow(/refused_by_policy: ipc/)
    }
  })

  test('only the main frame of one of the app`s own windows is answered: a frame in the page and another sender are refused', () => {
    const app = install({ F28: 'on' })
    const { webContents } = app

    for (const event of [
      // A frame inside the window.
      { sender: webContents, senderFrame: { name: 'a frame in the page' } },
      // Another sender, which is none of the app's windows, from its own main frame and with this window's.
      { sender: { mainFrame: webContents.mainFrame }, senderFrame: webContents.mainFrame },
      { sender: { mainFrame: { name: 'theirs' } }, senderFrame: webContents.mainFrame },
      // No frame, no sender, no event.
      { sender: webContents },
      {},
      undefined
    ]) {
      for (const channel of CALLED) {
        expect(() => app.handlers.get(channel)!(event), `${channel} ${JSON.stringify(event)}`).toThrow(
          /refused_by_policy: ipc/
        )
      }
    }

    expect(app.invoke(EXPEDITION_CHANNELS.status)).toMatchObject({ key: { canSave: true, saved: false } })
  })
})
