// F37: main's side of the window's top edge under the Athena look. Each window says what is under its native buttons
// (src/athena/look/window-frame.ts), and main moves them. The primary window's answer is kept, so that the next start
// draws them in place before the page has loaded. A window that never asks keeps Hermes' own.

import fs from 'node:fs'

import type { IpcMain } from 'electron'

import {
  isWindowButtonsPlace,
  LOOK_TITLEBAR_HEIGHT,
  WINDOW_BUTTONS,
  WINDOW_CHROME_CHANNEL,
  type WindowButtonsPlace
} from './window-chrome-types'

export interface WindowChromeOptions<W extends object> {
  /** Draw the window's buttons again, and tell its page. */
  apply: (window: W) => void
  /** Where the primary window's answer is kept. */
  file: string
  ipcMain: Pick<IpcMain, 'on'>
  isPrimary: (window: W) => boolean
  log: (line: string) => void
  windowOf: (sender: Electron.WebContents) => null | W
}

export interface WindowChrome<W extends object> {
  /** The height of the bar; null for Hermes' own. Without a window: for one that is about to open. */
  barHeight: (window?: W) => null | number
  buttons: (window?: W) => null | { x: number; y: number }
}

export function installAthenaWindowChrome<W extends object>(options: WindowChromeOptions<W>): WindowChrome<W> {
  const places = new WeakMap<W, null | WindowButtonsPlace>()
  let next: null | WindowButtonsPlace = null

  try {
    const { place } = JSON.parse(fs.readFileSync(options.file, 'utf8'))
    next = isWindowButtonsPlace(place) ? place : null
  } catch {
    // The first start, or a file that cannot be read: Hermes' own place until the page says.
  }

  const keep = (place: null | WindowButtonsPlace) => {
    next = place

    try {
      fs.writeFileSync(options.file, JSON.stringify({ place }), 'utf8')
    } catch (error) {
      options.log(`[window] could not keep the place of the window buttons: ${(error as Error).message}`)
    }
  }

  options.ipcMain.on(WINDOW_CHROME_CHANNEL, (event, value: unknown) => {
    const window = options.windowOf(event.sender)
    const place = isWindowButtonsPlace(value) ? value : null

    if (!window) {
      return
    }

    if (options.isPrimary(window) && place !== next) {
      keep(place)
    }

    places.set(window, place)
    options.apply(window)
  })

  const placeOf = (window?: W) => (window && places.has(window) ? places.get(window)! : next)

  return {
    barHeight: window => (placeOf(window) ? LOOK_TITLEBAR_HEIGHT : null),
    buttons: window => {
      const place = placeOf(window)

      return place && WINDOW_BUTTONS[place]
    }
  }
}
