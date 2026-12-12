// Athena update while running (F27): what main, the preload and the renderer all name. No runtime imports, so the
// renderer and the sandboxed preload can use these.

/**
 * The feature row that gates everything F27 adds: the hourly check, the item in the status bar, the card in
 * Settings › About and the `athena:update:*` channels. With it off the Desktop is as it was before F27.
 */
export const APP_UPDATE_FEATURE = 'F27'

/** The id of the update item in the status bar (a contribution to `statusBar.right`). */
export const APP_UPDATE_STATUS_ITEM_ID = 'athena-update'

/** The item's entry in the feature registry (row F27). */
export const APP_UPDATE_STATUS_ITEM_ENTRY = `statusbar:${APP_UPDATE_STATUS_ITEM_ID}`

/** The card in Settings › About that takes the place of upstream's Updates card (row F27). */
export const APP_UPDATE_CARD_ENTRY = 'settings-control:athena-update-card'

/** The channels of F27 (mirrored in preload-bridge.ts). Row F27's entry `ipc:athena:update:*` registers them. */
export const APP_UPDATE_CHANNELS = Object.freeze({
  status: 'athena:update:status',
  check: 'athena:update:check',
  download: 'athena:update:download',
  cancel: 'athena:update:cancel',
  apply: 'athena:update:apply',
  changed: 'athena:update:changed'
})

/** What `athena update check --json` answers (athena `client/athena_cli/src/athena_cli/update.py`). */
export type AppUpdateCheckStatus =
  | 'available'
  | 'invalid'
  | 'no_releases_url'
  | 'not_installed'
  | 'required'
  | 'unreachable'
  | 'up_to_date'

/**
 * The payload download behind "Download update" (slice 07):
 * - `downloading`: `bytes` so far of `total` (null until the CLI knows it);
 * - `ready`: the payload is in the update cache (`payload`), or the release has none (`payload` null: the installer
 *   builds the install with the app closed);
 * - `failed`: why, in the CLI's words.
 */
export type AppUpdateDownload =
  | { bytes: number; phase: 'downloading'; total: null | number; version: string }
  | { message: string; phase: 'failed'; version: string }
  | { payload: null | string; phase: 'ready'; version: string }
  | { phase: 'idle' }

/** The names `release.json` gives the systems. */
export type AppUpdatePlatform = 'linux' | 'macos' | 'windows'

export interface AppUpdateState {
  /** True when this Desktop can look for updates: it runs from an install root and finds the athena CLI. */
  supported: boolean
  platform: AppUpdatePlatform | null
  /** The Athena build that runs (`<root>/VERSION`), not the hermes engine's version. */
  installed: string | null
  /** The last answer that said something about the server: up to date, available or required. */
  status: AppUpdateCheckStatus | null
  /** The newest build the server offers (with `available` and `required`). */
  version: string | null
  minVersion: string | null
  /** That build's notes, plain text, as `release.json` holds them. */
  notes: string
  /** When the last check that reached the server ended (ms since the epoch). */
  checkedAt: number | null
  checking: boolean
  /** Why the last check the user asked for did not reach the server; null after any check that did. */
  checkError: string | null
  download: AppUpdateDownload
  /** "Restart to update" was pressed and the launcher started: the app is quitting (slice 08). */
  restarting: boolean
  /** Why the last "Restart to update" did not restart; null otherwise. */
  restartError: string | null
}

/** The build the server offers, when there is one to install. */
export function offeredVersion(state: Pick<AppUpdateState, 'status' | 'version'>): null | string {
  return (state.status === 'available' || state.status === 'required') && state.version ? state.version : null
}

/** `window.athenaDesktop.update` (preload-bridge.ts). The calls reject while row F27 is off. */
export interface AthenaAppUpdateApi {
  status: () => Promise<AppUpdateState>
  /** The user's "Check for updates". */
  check: () => Promise<AppUpdateState>
  /** "Download update": the offered build's payload, into the update cache. */
  download: () => Promise<AppUpdateState>
  /** Ends a download; the partial file is removed. */
  cancel: () => Promise<AppUpdateState>
  /** "Restart to update": the app quits, the launcher installs the downloaded build and opens it. */
  apply: () => Promise<AppUpdateState>
  onChanged: (callback: (state: AppUpdateState) => void) => () => void
}

/** The download's progress as a whole percent, or null while the size is not known. */
export function downloadPercent(download: AppUpdateDownload): null | number {
  if (download.phase !== 'downloading' || !download.total) {
    return null
  }

  return Math.min(100, Math.floor((download.bytes / download.total) * 100))
}
