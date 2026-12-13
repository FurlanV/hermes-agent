// Athena Expedition (F28 slices 11 and 16): the settings file, `$HERMES_HOME/athena/expedition.json`, readable by the
// user only, written whole and renamed into place, as `hpc.json` is (hpc-settings.ts):
//
//   { "v": 1, "keyRefused": true, "paused": true }
//
// - It holds no secret: the key is in `expedition-credential.bin` (expedition-credential.ts), or in memory.
// - `keyRefused` is there, and true, while the workbench has refused the saved key (F28 decision 11): the key is
//   kept and not sent again until the user tests it or saves another, also after the app is started again.
// - `paused` (slice 16) is there, and true, while the user has paused Athena's access to Expedition ("Pause
//   Expedition access"): so the pause is still on after the app is started again. Removing the key keeps it: only the
//   switch ends a pause.
// - Keys this build does not know are kept when the file is written again: a later slice adds the default project. A
//   file that would hold nothing of the user's is removed.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const EXPEDITION_SETTINGS_FILE = 'expedition.json'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function readRecord(athenaDir: string): null | Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(readFileSync(path.join(athenaDir, EXPEDITION_SETTINGS_FILE), 'utf8'))

    return isRecord(data) ? data : null
  } catch {
    return null
  }
}

/** Write the file whole, for the user only, and rename it into place. One that would hold nothing is removed. */
function writeRecord(athenaDir: string, body: Record<string, unknown>): void {
  const file = path.join(athenaDir, EXPEDITION_SETTINGS_FILE)

  if (Object.keys(body).every(key => key === 'v')) {
    rmSync(file, { force: true })

    return
  }

  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify({ ...body, v: 1 }, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows: the Profile folder's own access list applies
  }

  renameSync(tmp, file)
}

/** Whether the workbench refused the saved key. */
export function readExpeditionKeyRefused(athenaDir: string): boolean {
  return readRecord(athenaDir)?.keyRefused === true
}

/** Keep, or forget, that the workbench refused the saved key. Everything else in the file stays. */
export function writeExpeditionKeyRefused(athenaDir: string, refused: boolean): void {
  const { keyRefused: _keyRefused, ...kept } = readRecord(athenaDir) ?? {}

  writeRecord(athenaDir, { ...kept, ...(refused ? { keyRefused: true } : {}) })
}

/** Whether the user has paused Athena's access to Expedition (slice 16). */
export function readExpeditionPaused(athenaDir: string): boolean {
  return readRecord(athenaDir)?.paused === true
}

/** Keep, or forget, that Athena's access to Expedition is paused. Everything else in the file stays. */
export function writeExpeditionPaused(athenaDir: string, paused: boolean): void {
  const { paused: _paused, ...kept } = readRecord(athenaDir) ?? {}

  writeRecord(athenaDir, { ...kept, ...(paused ? { paused: true } : {}) })
}
