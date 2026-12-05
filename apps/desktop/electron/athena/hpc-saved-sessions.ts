// Athena HPC cluster (F19 slice 20): the session last accepted in each working directory.
//
// `$HERMES_HOME/athena/hpc-saved-sessions.json`, beside `hpc.json`, readable by the user only, written whole and
// renamed into place:
//
//   { "v": 1, "sessions": [ { "workingDirectory": "/hpf/…/project", "account": "<name>", "partition": "<name>",
//                             "environmentSetup": "module load R" }, … ] }
//
// - The newest first, one per working directory, at most `HPC_SAVED_SESSIONS_MAX`: the oldest goes.
// - It holds what the user accepted in the session dialog and nothing else: no user name, no password, no chat.
// - It is read with the rules an accepted session passes, so a file edited by hand cannot name what the dialog
//   would refuse. An entry that does not pass is left out; a file of another version reads as empty.
// - Deleting the HPC settings removes it (`HpcCluster.delete`).

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { checkHpcSessionValues, type HpcSessionValues } from './hpc-agent-session-types'

export const HPC_SAVED_SESSIONS_FILE = 'hpc-saved-sessions.json'

export const HPC_SAVED_SESSIONS_MAX = 32

const VERSION = 1

/** The saved sessions, newest first. Empty when there is no file, or none this build can read. */
export function readHpcSavedSessions(athenaDir: string): HpcSessionValues[] {
  let data: unknown

  try {
    data = JSON.parse(readFileSync(path.join(athenaDir, HPC_SAVED_SESSIONS_FILE), 'utf8'))
  } catch {
    return []
  }

  const file = (data && typeof data === 'object' ? data : {}) as { sessions?: unknown; v?: unknown }

  if (file.v !== VERSION || !Array.isArray(file.sessions)) {
    return []
  }

  const sessions: HpcSessionValues[] = []

  for (const entry of file.sessions.slice(0, HPC_SAVED_SESSIONS_MAX)) {
    const checked = checkHpcSessionValues(entry)

    if ('values' in checked && !sessions.some(known => known.workingDirectory === checked.values.workingDirectory)) {
      sessions.push(checked.values)
    }
  }

  return sessions
}

/** The session last accepted in a working directory, or null. */
export const savedHpcSession = (athenaDir: string, workingDirectory: string): HpcSessionValues | null =>
  readHpcSavedSessions(athenaDir).find(session => session.workingDirectory === workingDirectory) ?? null

/** Keep an accepted session: it takes the place of the one saved for its working directory, and is the newest. */
export function saveHpcSession(athenaDir: string, session: HpcSessionValues): void {
  const file = path.join(athenaDir, HPC_SAVED_SESSIONS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  const sessions = [
    session,
    ...readHpcSavedSessions(athenaDir).filter(known => known.workingDirectory !== session.workingDirectory)
  ].slice(0, HPC_SAVED_SESSIONS_MAX)

  const body = {
    v: VERSION,
    sessions: sessions.map(({ account, environmentSetup, partition, workingDirectory }) => ({
      workingDirectory,
      ...(account === null ? {} : { account }),
      ...(partition === null ? {} : { partition }),
      ...(environmentSetup === '' ? {} : { environmentSetup })
    }))
  }

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows: the Profile folder's own access list applies
  }

  renameSync(tmp, file)
}

export function removeHpcSavedSessions(athenaDir: string): void {
  rmSync(path.join(athenaDir, HPC_SAVED_SESSIONS_FILE), { force: true })
}
