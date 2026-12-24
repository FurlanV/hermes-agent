// F36 slice 18: Athena › Settings… in the macOS app menu.
//
// - The item shows no shortcut. On macOS a menu shortcut takes the key before the app sees it, and ⌘, is the app's
//   own and can be rebound (`nav.settings`).
// - The click opens Settings in the window in front, when that is a full app window; otherwise in the primary window,
//   or in another full window. A hidden or minimized window is brought forward. With no window left, the primary
//   window is created and opens Settings once it is up.
// - A window that is still loading does not hear a message, so main keeps the request until the window takes it: when
//   the message arrives, or when its renderer starts (src/athena/managed/settings-menu.ts).
//
// Windows and Linux have no app menu, and their menus do not change.

import type { IpcMain, MenuItemConstructorOptions } from 'electron'

import { SETTINGS_MENU_CHANNELS } from './settings-menu-types'

/** What this module uses of a BrowserWindow. */
export interface SettingsMenuWindow {
  isDestroyed: () => boolean
  webContents: { id: number; send: (channel: string) => void }
}

export interface SettingsMenuOptions<W extends SettingsMenuWindow> {
  /** Bring a window forward. */
  activate: (window: W) => void
  /** Create the primary window. */
  create: () => void
  focused: () => null | W
  ipcMain: Pick<IpcMain, 'handle'>
  /** The primary window; null when it is closed. */
  primary: () => null | undefined | W
  /** The other full app windows (File › New Window). */
  peers: () => Iterable<W>
}

/** The separator and the item, for the app menu's template. */
export function installSettingsMenu<W extends SettingsMenuWindow>(
  options: SettingsMenuOptions<W>
): MenuItemConstructorOptions[] {
  const waiting = new Set<number>()

  options.ipcMain.handle(SETTINGS_MENU_CHANNELS.take, event => waiting.delete(event.sender.id))

  const target = (): null | W => {
    const full = [options.primary(), ...options.peers()].filter((w): w is W => Boolean(w && !w.isDestroyed()))
    const focused = options.focused()

    return full.find(w => w === focused) ?? full[0] ?? null
  }

  const click = () => {
    const open = target()

    if (!open) {
      options.create()
    }

    const window = open ?? target()

    if (!window) {
      return
    }

    waiting.add(window.webContents.id)

    if (open) {
      options.activate(window)
      window.webContents.send(SETTINGS_MENU_CHANNELS.open)
    }
  }

  return [{ type: 'separator' }, { click, label: 'Settings…' }]
}
