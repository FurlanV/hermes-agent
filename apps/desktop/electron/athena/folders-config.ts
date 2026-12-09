// Athena project folders (F18 slice 29): what the signed client config says of where a role's new folders are made
// (`folders.location`, `folders.location_locked`).
//
// The laptop's hermes backend makes the folders, so it is the authority: athena's applier writes the role's location
// into hermes managed scope (`athena.folders.default_location`, or `athena.folders.location` when locked), and the
// backend answers `folders.location` from there. The Desktop reads the section of the verified snapshot only to show
// the lock at once, before the applier's next write has reached the backend. Main forwards the whole verified
// document (client-config.ts), so nothing in main changes; an older Desktop ignores the section, and a laptop with no
// verified config, or a config without the section, reads "not set".
//
// A location must be a full path as athena's schema takes one (`~`, `~/…`, `/…`, `C:\…`, `\\server\…`); anything else
// reads as not set, and a lock without a location as no lock.

import type { ClientConfigSnapshot } from './client-config-types'

export interface FoldersConfig {
  /** Where the role's new folders are made, as written (may start with `~`); null when the config sets none. */
  location: null | string
  /** Users cannot change it. Only ever true with a location. */
  locked: boolean
}

const FULL_PATH = /^(~(?:[/\\]|$)|\/|[A-Za-z]:[/\\]|\\\\[^\\/])/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The section under a snapshot; not set and unlocked with no snapshot, no section or a malformed value. */
export function foldersConfig(snapshot: null | Pick<ClientConfigSnapshot, 'config'>): FoldersConfig {
  const section = isRecord(snapshot?.config.folders) ? snapshot.config.folders : {}
  const raw = typeof section.location === 'string' ? section.location.trim() : ''
  const location = raw && FULL_PATH.test(raw) ? raw : null

  return { location, locked: location !== null && section.location_locked === true }
}
