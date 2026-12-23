// F36 slice 18: Athena › Settings… in the macOS app menu. The item asks the right window to open Settings, creates one
// when none is left, keeps the request for a window that is still loading, and shows no shortcut (⌘, stays the app's
// own). main.ts puts it after "Check for Updates…" in the macOS branch alone.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { installSettingsMenu, type SettingsMenuWindow } from './settings-menu'
import { SETTINGS_MENU_CHANNELS } from './settings-menu-types'

let nextId = 1

function fakeWindow() {
  const window = {
    destroyed: false,
    isDestroyed: () => window.destroyed,
    webContents: { id: nextId++, send: vi.fn() }
  } satisfies SettingsMenuWindow & { destroyed: boolean }

  return window
}

type FakeWindow = ReturnType<typeof fakeWindow>

function setup(state: { focused?: FakeWindow; peers?: FakeWindow[]; primary?: FakeWindow } = {}) {
  const handlers = new Map<string, (event: { sender: { id: number } }) => unknown>()
  const activate = vi.fn()
  const create = vi.fn(() => void (state.primary = fakeWindow()))

  const items = installSettingsMenu<FakeWindow>({
    activate,
    create,
    focused: () => state.focused ?? null,
    ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler as never) },
    peers: () => state.peers ?? [],
    primary: () => state.primary
  })

  const item = items.at(-1)!

  return {
    activate,
    click: () => item.click!({} as never, undefined, {} as never),
    create,
    item,
    items,
    state,
    take: (window: FakeWindow) => handlers.get(SETTINGS_MENU_CHANNELS.take)!({ sender: window.webContents })
  }
}

describe('the item', () => {
  test('is "Settings…" after a separator, with no shortcut', () => {
    const { item, items } = setup()

    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({ type: 'separator' })
    expect(item.label).toBe('Settings…')
    expect(item.accelerator).toBeUndefined()
    expect(item.role).toBeUndefined()
  })

  test('asks the primary window, and brings it forward', () => {
    const primary = fakeWindow()
    const menu = setup({ primary })
    menu.click()

    expect(menu.activate).toHaveBeenCalledWith(primary)
    expect(primary.webContents.send).toHaveBeenCalledWith(SETTINGS_MENU_CHANNELS.open)
    expect(menu.create).not.toHaveBeenCalled()
    expect(menu.take(primary)).toBe(true)
    // The request is answered once.
    expect(menu.take(primary)).toBe(false)
  })

  test('asks the window in front when it is a full app window', () => {
    const primary = fakeWindow()
    const peer = fakeWindow()
    const menu = setup({ focused: peer, peers: [peer], primary })
    menu.click()

    expect(peer.webContents.send).toHaveBeenCalledOnce()
    expect(primary.webContents.send).not.toHaveBeenCalled()
    expect(menu.take(primary)).toBe(false)
  })

  test('asks the primary window when the one in front is another kind (a chat window, the HUD)', () => {
    const primary = fakeWindow()
    const menu = setup({ focused: fakeWindow(), primary })
    menu.click()

    expect(primary.webContents.send).toHaveBeenCalledOnce()
  })

  test('with every window closed, creates the primary one, which takes the request when it starts', () => {
    const closed = fakeWindow()
    closed.destroyed = true
    const menu = setup({ primary: closed })
    menu.click()

    expect(menu.create).toHaveBeenCalledOnce()
    expect(menu.state.primary).not.toBe(closed)
    expect(menu.take(menu.state.primary!)).toBe(true)
  })
})

describe('where it is', () => {
  const read = (...parts: string[]) => readFileSync(path.join(import.meta.dirname, ...parts), 'utf8')

  test('main.ts puts it in the macOS app menu, after "Check for Updates…", and nowhere else', () => {
    const main = read('..', 'main.ts')
    const menu = main.slice(main.indexOf('function buildApplicationMenu()'), main.indexOf('function toggleDevTools('))
    const appMenu = menu.slice(menu.indexOf('if (IS_MAC) {'), menu.indexOf("label: 'File'"))

    expect(appMenu).toMatch(/checkForUpdatesItem,\s*\.\.\.athenaSettingsMenuItems,\s*\{ type: 'separator' \}/)
    expect(menu.split('athenaSettingsMenuItems')).toHaveLength(2)
  })

  test('the preload uses the same channels', () => {
    const preload = read('preload-bridge.ts')

    for (const channel of Object.values(SETTINGS_MENU_CHANNELS)) {
      expect(preload).toContain(`'${channel}'`)
    }
  })
})
