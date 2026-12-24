/**
 * F36 slice 14: is this a new install, or one that was used before this build?
 *
 * `noteFirstStart()` runs once per load from `src/entry.ts`, before the app's modules are loaded. At that moment a
 * really new install has an empty localStorage: nothing of the app has run, and the page's own inline script only
 * reads. An install that opened even once has keys there (upstream writes `hermes-boot-background` on every load,
 * whatever the user does), or, if only its browser data was cleared, the machine's `ui-preferences.json`, which main
 * hands over as `hermesDesktop.uiPreferences.snapshot`.
 *
 * The answer is stored at once, so it stays right when the app is restarted, or used for days, before the first
 * sign-in: by then a new install has keys too, and is told from an old one only by this mark.
 *
 * No imports: `entry.ts` may not load a store before the shared preferences are read.
 */

/** `waiting`: a new install that has not had its first signed-in config. `done`: nothing to apply, now or later. */
export type StartModeMark = 'done' | 'waiting'

export const START_MODE_KEY = 'athena.desktop.startMode.v1'

export function readStartModeMark(): null | StartModeMark {
  try {
    const value = window.localStorage.getItem(START_MODE_KEY)

    return value === 'waiting' || value === 'done' ? value : null
  } catch {
    return null
  }
}

export function writeStartModeMark(mark: StartModeMark): void {
  try {
    window.localStorage.setItem(START_MODE_KEY, mark)
  } catch {
    // No storage: no mark, and with no mark nothing is ever applied.
  }
}

/** Store whether this install is new, the first time this build runs in it. */
export function noteFirstStart(): void {
  try {
    if (window.localStorage.getItem(START_MODE_KEY) !== null) {
      return
    }

    const used = window.localStorage.length > 0 || window.hermesDesktop?.uiPreferences?.snapshot?.exists === true

    writeStartModeMark(used ? 'done' : 'waiting')
  } catch {
    // As above.
  }
}
