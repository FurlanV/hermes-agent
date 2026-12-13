// Athena Expedition (F28 slices 10 and 11): Settings › Expedition as main and the renderer both see it, and the rule a
// key must pass. No runtime imports, so the renderer and the sandboxed preload can use these. Main is the authority:
// the form checks with the same rule only to say sooner what main would refuse.

import type { HpcSaveBlocked } from './hpc-bridge-types'

/** The feature row that gates Settings › Expedition, the `athena:expedition:*` channels and everything else of F28. */
export const EXPEDITION_FEATURE = 'F28'

/** The Settings page's entry in the feature registry (row F28): the view `expedition`, `?tab=expedition`. */
export const EXPEDITION_SETTINGS_PAGE_ENTRY = 'settings:expedition'

/** The form on that page (row F28). */
export const EXPEDITION_SETTINGS_ENTRY = 'settings-control:expedition'

/** The window's channels (mirrored in preload-bridge.ts). Row F28's wildcard (`athena:expedition:*`) covers them. */
export const EXPEDITION_CHANNELS = Object.freeze({
  /** main → every window: the state after each change. */
  changed: 'athena:expedition:changed',
  /** renderer → main: remove the saved key (slice 11). */
  remove: 'athena:expedition:remove',
  /** renderer → main: `{ key }`, save the key the user entered (slice 11). Never answered back. */
  save: 'athena:expedition:save',
  status: 'athena:expedition:status'
} as const)

/** The longest key main takes. A workbench key is far shorter; this only bounds what is held and encrypted. */
export const EXPEDITION_KEY_MAX_LENGTH = 4096

/** Why a key is refused before it is saved: `required` (empty) or `invalid` (not one line of visible characters). */
export type ExpeditionKeyProblem = 'invalid' | 'required'

/**
 * The key as main holds it, or why it cannot be: one line of visible ASCII characters (no space), at most
 * `EXPEDITION_KEY_MAX_LENGTH`, after the spaces and line ends around it are taken off (a key copied with them still
 * works). It goes into an HTTP header only, so nothing else could be sent.
 */
export function checkExpeditionKey(value: unknown): { key: string } | { problem: ExpeditionKeyProblem } {
  const key = typeof value === 'string' ? value.trim() : ''

  if (key === '') {
    return { problem: 'required' }
  }

  return key.length <= EXPEDITION_KEY_MAX_LENGTH && /^[\x21-\x7e]+$/.test(key) ? { key } : { problem: 'invalid' }
}

/**
 * The key as the window may know it (slice 11): never the key, nor any part of it.
 */
export interface ExpeditionKeyState {
  /**
   * Whether a key can be saved on this computer: false where the system has no secret store (`reason`). A key is
   * then held in memory until Athena quits.
   */
  canSave: boolean
  reason?: HpcSaveBlocked
  /**
   * Present, and true, when the workbench refused the saved key (F28 decision 11). It is kept, and not sent again
   * until the user tests it or saves another.
   */
  refused?: true
  /** Whether a key is held: in `expedition-credential.bin`, or in memory where the system has no secret store. */
  saved: boolean
}

/**
 * What the window is told of Expedition. Never the key, nor any part of it.
 */
export interface ExpeditionState {
  /**
   * The workbench's address, from the signed client config (`expedition.base_url`). The page shows it and never asks
   * for it. Null when the config's section is one Athena refuses: Expedition is then not configured on this laptop.
   */
  baseUrl: null | string
  /** The key: whether one is saved, and how. */
  key: ExpeditionKeyState
}

export type ExpeditionSaveResult = { ok: false; problem: ExpeditionKeyProblem } | { ok: true; state: ExpeditionState }

/** `window.athenaDesktop.expedition`. The calls reject while row F28 is off, in a stock build and outside Electron. */
export interface AthenaExpeditionApi {
  onChanged: (callback: (state: ExpeditionState) => void) => () => void
  /** Remove the saved key: the file, and the key in memory. */
  remove: () => Promise<ExpeditionState>
  /** Save the key the user entered. It is handed to main once and never answered back. */
  save: (key: string) => Promise<ExpeditionSaveResult>
  status: () => Promise<ExpeditionState>
}
