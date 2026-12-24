// F37: the window's top edge under the Athena look. One place for the numbers that the page and the native window
// buttons share. Imported by the renderer too, so it has no Node imports.

/** The bar at the top of the window, in px. */
export const LOOK_TITLEBAR_HEIGHT = 46

/**
 * Where macOS draws the three window buttons, by what is under them: the left panel, or the sheet, which starts 8px
 * in from the window's edges. In both they are in the middle of the bar.
 */
export const WINDOW_BUTTONS = {
  panel: { x: 16, y: 16 },
  sheet: { x: 28, y: 24 }
} as const

export type WindowButtonsPlace = keyof typeof WINDOW_BUTTONS

export const isWindowButtonsPlace = (value: unknown): value is WindowButtonsPlace =>
  typeof value === 'string' && Object.hasOwn(WINDOW_BUTTONS, value)

/** A window says where its buttons go; null puts them back where Hermes has them. */
export const WINDOW_CHROME_CHANNEL = 'athena:window-chrome:place'

export interface AthenaWindowChromeApi {
  place: (place: null | WindowButtonsPlace) => void
}
