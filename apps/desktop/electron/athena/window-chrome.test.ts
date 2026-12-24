// F37: the window's native buttons under the Athena look. They stand in the middle of the 46px bar, over the left panel
// or over the sheet; a window that says nothing keeps Hermes' own; the primary window's place is there at the next start.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { installAthenaWindowChrome } from './window-chrome'
import { LOOK_TITLEBAR_HEIGHT, WINDOW_BUTTONS, WINDOW_CHROME_CHANNEL } from './window-chrome-types'

/** macOS draws the buttons 14px high. */
const MAC_BUTTON = 14
const SHEET_INSET = 8

let folder: string
let file: string

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'window-chrome-'))
  file = path.join(folder, 'place.json')
})

afterEach(() => rmSync(folder, { force: true, recursive: true }))

function start(primary: object = { name: 'main' }, at = file) {
  let say: (event: unknown, value: unknown) => void = () => {}
  const apply = vi.fn()
  const log = vi.fn()

  const chrome = installAthenaWindowChrome<object>({
    apply,
    file: at,
    ipcMain: {
      on: ((channel: string, handler: typeof say) => {
        expect(channel).toBe(WINDOW_CHROME_CHANNEL)
        say = handler
      }) as never
    },
    isPrimary: window => window === primary,
    log,
    windowOf: sender => sender as never
  })

  return { apply, chrome, log, primary, say: (window: null | object, value: unknown) => say({ sender: window }, value) }
}

describe('the numbers', () => {
  test('the buttons are in the middle of the bar, on the panel and on the sheet', () => {
    expect(WINDOW_BUTTONS.panel.y + MAC_BUTTON / 2).toBe(LOOK_TITLEBAR_HEIGHT / 2)
    expect(WINDOW_BUTTONS.sheet.y + MAC_BUTTON / 2).toBe(SHEET_INSET + LOOK_TITLEBAR_HEIGHT / 2)
  })
})

describe('the place of the buttons', () => {
  test('is Hermes’ own until the window says where', () => {
    const { apply, chrome, primary, say } = start()
    expect([chrome.barHeight(primary), chrome.buttons(primary)]).toEqual([null, null])

    say(primary, 'sheet')
    expect(apply).toHaveBeenCalledWith(primary)
    expect([chrome.barHeight(primary), chrome.buttons(primary)]).toEqual([46, WINDOW_BUTTONS.sheet])

    say(primary, null)
    expect([chrome.barHeight(primary), chrome.buttons(primary)]).toEqual([null, null])
  })

  test('is there before the page has loaded at the next start, from the primary window alone', () => {
    const first = start()
    first.say(first.primary, 'panel')
    first.say({ name: 'a chat in its own window' }, 'sheet')

    const { chrome } = start()
    expect([chrome.barHeight(), chrome.buttons()]).toEqual([46, WINDOW_BUTTONS.panel])
  })

  test('is each window’s own', () => {
    const { chrome, primary, say } = start()
    const other = {}
    say(primary, 'panel')
    say(other, null)
    expect(chrome.buttons(primary)).toEqual(WINDOW_BUTTONS.panel)
    expect(chrome.buttons(other)).toBeNull()
  })

  test.each(['toString', 'left', 7, undefined, { x: 1 }])('%s is no place', value => {
    const { chrome, primary, say } = start()
    say(primary, 'panel')
    say(primary, value)
    expect(chrome.buttons(primary)).toBeNull()
  })

  test('a file that cannot be read, or written, is no reason to fail', () => {
    writeFileSync(file, '{"place":"toString"}')
    expect(start().chrome.buttons()).toBeNull()
    writeFileSync(file, 'no json')
    expect(start().chrome.buttons()).toBeNull()

    const { chrome, log, primary, say } = start(undefined, path.join(folder, 'missing', 'place.json'))
    say(primary, 'panel')
    expect(chrome.buttons(primary)).toEqual(WINDOW_BUTTONS.panel)
    expect(log).toHaveBeenCalledOnce()
  })

  test('a page whose window is gone changes nothing', () => {
    const { apply, say } = start()
    say(null, 'panel')
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('the bridge', () => {
  test('the preload script, which cannot import, has the same channel', () => {
    const preload = readFileSync(path.join(import.meta.dirname, 'preload-bridge.ts'), 'utf8')
    expect(preload).toContain(`const WINDOW_CHROME_PLACE = '${WINDOW_CHROME_CHANNEL}'`)
  })
})
