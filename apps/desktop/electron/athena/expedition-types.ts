// Athena Expedition (F28 slices 10, 11 and 12): Settings › Expedition as main and the renderer both see it, the rule a
// key must pass, and how the connection test ended. No runtime imports, so the renderer and the sandboxed preload can use these. Main is the authority:
// the form checks with the same rule only to say sooner what main would refuse.

import type { HpcSaveBlocked } from './hpc-bridge-types'

/** The feature row that gates Settings › Expedition, the `athena:expedition:*` channels and everything else of F28. */
export const EXPEDITION_FEATURE = 'F28'

/** The Settings page's entry in the feature registry (row F28): the view `expedition`, `?tab=expedition`. */
export const EXPEDITION_SETTINGS_PAGE_ENTRY = 'settings:expedition'

/** The form on that page (row F28). */
export const EXPEDITION_SETTINGS_ENTRY = 'settings-control:expedition'

/** The id of the Expedition item in the status bar (a contribution to `statusBar.right`, slice 13). */
export const EXPEDITION_STATUS_ITEM_ID = 'athena-expedition'

/** The item's entry in the feature registry (row F28). */
export const EXPEDITION_STATUS_ITEM_ENTRY = `statusbar:${EXPEDITION_STATUS_ITEM_ID}`

/** The window's channels (mirrored in preload-bridge.ts). Row F28's wildcard (`athena:expedition:*`) covers them. */
export const EXPEDITION_CHANNELS = Object.freeze({
  /** main → every window: the state after each change. */
  changed: 'athena:expedition:changed',
  /**
   * renderer → main: `{ paused }`, the "Pause Expedition access" switch (slice 16). Paused, main refuses every request
   * of the agent's Expedition tools; the window's own calls go on.
   */
  pause: 'athena:expedition:pause',
  /** renderer → main: remove the saved key (slice 11). */
  remove: 'athena:expedition:remove',
  /** renderer → main: `{ key }`, save the key the user entered (slice 11). Never answered back. */
  save: 'athena:expedition:save',
  status: 'athena:expedition:status',
  /**
   * renderer → main: Test connection (slice 12), with the saved key, or with `{ key }`, one the user typed and has not
   * saved: it is saved only when the workbench takes it.
   */
  test: 'athena:expedition:test'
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
 * What main knows of the connection with the saved key (slice 13): a read is running (`checking`), the workbench took
 * the key (`connected`, with the user it named), or the read ended another way and is tried again later
 * (`unreachable`, with the test's word for why: off the VPN, a certificate, no answer, …). A refused key is said by
 * `key.refused`, not here.
 */
export type ExpeditionConnection =
  | { failure: ExpeditionTestFailure; state: 'unreachable' }
  | { state: 'checking' }
  | { state: 'connected'; username: string }

/** How many days ahead a key's expiry is warned of (slice 47). */
export const EXPEDITION_EXPIRY_WARNING_DAYS = 14

/**
 * One of the user's workbench keys that expires within `EXPEDITION_EXPIRY_WARNING_DAYS` (slice 47): its comment and
 * its expiry date, nothing else. The workbench does not say which listed key is the saved one, so every key of the
 * user's that expires soon is named. For the window only: never for the agent.
 */
export interface ExpeditionExpiringKey {
  /** The comment the user gave the key on the workbench, cut short; empty when it has none. */
  comment: string
  /** When it expires, as an ISO 8601 time. */
  expiresAt: string
}

/**
 * What the window is told of Expedition. Never the key, nor any part of it.
 */
export interface ExpeditionState {
  /**
   * The connection with the saved key (slice 13): left out while nothing is known (no key, a key saved and not read
   * yet, a refused key).
   */
  connection?: ExpeditionConnection
  /**
   * The user's keys that expire soon, the soonest first (slice 47): read once a day while connected. Left out when
   * none does, or before the list was read.
   */
  expiring?: ExpeditionExpiringKey[]
  /**
   * The workbench's address, from the signed client config (`expedition.base_url`). The page shows it and never asks
   * for it. Null when the config's section is one Athena refuses: Expedition is then not configured on this laptop.
   */
  baseUrl: null | string
  /** The key: whether one is saved, and how. */
  key: ExpeditionKeyState
  /**
   * Present, and true, while the user has paused Athena's access to Expedition (slice 16): main answers every request
   * of the agent's Expedition tools with `paused`. Absent while access is not paused.
   */
  paused?: true
}

/**
 * Why the connection test failed, as a stable word (slice 12): `not_configured` (the config names no workbench
 * Athena can use), `no_key` (none saved and none typed), `unreachable` (a name that does not resolve, a refused or cut
 * connection: off the hospital network or its VPN), `certificate` (the workbench's certificate is not trusted here),
 * `key_refused` (401, or the workbench says the key is not valid), `no_audience` (the key is not for the API),
 * `not_permitted` (403), `not_a_workbench` (a redirect, a page that is not JSON, an answer that is not the workbench's
 * API), `no_answer` (no answer within the limit) and `workbench_error` (the workbench answered with another error).
 */
export type ExpeditionTestFailure =
  | 'certificate'
  | 'key_refused'
  | 'no_answer'
  | 'no_audience'
  | 'no_key'
  | 'not_a_workbench'
  | 'not_configured'
  | 'not_permitted'
  | 'unreachable'
  | 'workbench_error'

/** Where the workbench can be reached from, said with every failure that may mean the laptop is not there. */
export const EXPEDITION_NETWORK_SENTENCE = 'The workbench is reached only from the hospital network or its VPN.'

/** What the page says of each failure. Fixed texts: nothing the workbench answered is shown. */
export const EXPEDITION_TEST_FAILURES: Readonly<Record<ExpeditionTestFailure, string>> = {
  certificate:
    "The workbench's certificate is not one this computer trusts, so Athena did not send the key. Contact your administrator.",
  key_refused:
    'The workbench refused this key. It may have expired or been deleted there: make a new key and save it here.',
  no_answer: 'The workbench did not answer in time. Try again later.',
  no_audience:
    'This key is not for the workbench API. Make a new key for Athena with the audience "API", and save it here.',
  no_key: 'Paste your key first.',
  not_a_workbench: `What answered is not the workbench: a sign-in page or another site. ${EXPEDITION_NETWORK_SENTENCE} Check your connection and try again.`,
  not_configured: 'Expedition is not set up: your administrator has not named a workbench Athena can use.',
  not_permitted: 'The workbench took the key but does not let it do this (403). Ask the workbench administrators.',
  unreachable: `Athena could not reach the workbench. ${EXPEDITION_NETWORK_SENTENCE} Check your connection and try again.`,
  workbench_error: 'The workbench answered with an error. Try again later.'
}

/** What the page says when the test passed, with the user name the workbench answered. */
export const expeditionTestPassed = (username: string): string =>
  username ? `Connected to the workbench as ${username}.` : 'Connected to the workbench.'

/**
 * How the connection test ended (slice 12): the user the workbench named, or why it failed, or what is wrong with a
 * typed key. Never the key.
 */
export type ExpeditionTestResult =
  | { failure: ExpeditionTestFailure; ok: false; state: ExpeditionState }
  | { ok: false; problem: ExpeditionKeyProblem; state: ExpeditionState }
  | { ok: true; state: ExpeditionState; username: string }

export type ExpeditionSaveResult = { ok: false; problem: ExpeditionKeyProblem } | { ok: true; state: ExpeditionState }

/** `window.athenaDesktop.expedition`. The calls reject while row F28 is off, in a stock build and outside Electron. */
export interface AthenaExpeditionApi {
  onChanged: (callback: (state: ExpeditionState) => void) => () => void
  /**
   * Pause Athena's access to Expedition, or turn it back on (slice 16). Paused, main refuses every request of the
   * agent's Expedition tools; Test connection and the window's own calls still work. Answers the state.
   */
  pause: (paused: boolean) => Promise<ExpeditionState>
  /** Remove the saved key: the file, and the key in memory. */
  remove: () => Promise<ExpeditionState>
  /** Save the key the user entered. It is handed to main once and never answered back. */
  save: (key: string) => Promise<ExpeditionSaveResult>
  status: () => Promise<ExpeditionState>
  /**
   * Test connection: one call to the workbench with the saved key, or with a typed one, which is saved only when the
   * workbench takes it. A test of the saved key also clears or sets its refused mark.
   */
  test: (key?: string) => Promise<ExpeditionTestResult>
}
