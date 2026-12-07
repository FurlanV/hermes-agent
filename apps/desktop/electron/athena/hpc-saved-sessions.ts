// Athena HPC cluster (F19 slices 20, 22 and 48): the session last accepted in each working directory.
//
// `$HERMES_HOME/athena/hpc-saved-sessions.json`, beside `hpc.json`, readable by the user only, written whole and
// renamed into place:
//
//   { "v": 2, "sessions": [ { "workingDirectory": "/hpf/…/project", "writeFolders": ["/scratch/<name>"],
//                             "account": "<name>", "partition": "<name>", "environmentSetup": "module load R" },
//                           … ] }
//
// - The newest first, one per working directory, at most `HPC_SAVED_SESSIONS_MAX`: the oldest goes.
// - It holds what the user accepted in the session dialog and nothing else: no user name, no password, no chat.
// - It is read with the rules an accepted session passes, so a file edited by hand cannot name what the dialog
//   would refuse. An entry that does not pass is left out; a file of a version this build does not know reads as
//   empty.
// - Version 2 (slice 22) added the folders, always written, also when empty. A version 1 file is still read: its
//   sessions were accepted before there were folders, so each is one whose folders the user never saw
//   (`foldersAccepted: false`). Such a session still fills a proposal's account, partition and setup, but its
//   folders are proposed fresh and it is never "the same as last time": the user sees the full dialog once, and
//   the Accept writes the file as version 2.
// - Slice 48 took the read folders out of a session. A version 2 file written before it also holds `readFolders`
//   in each entry: the entry still reads, its read folders are ignored, and the next Accept writes the file without
//   them. The version stays 2: nothing a session is made of now reads differently.
// - Deleting the HPC settings removes it (`HpcCluster.delete`).

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { checkHpcSessionValues, type HpcSessionValues } from './hpc-agent-session-types'

export const HPC_SAVED_SESSIONS_FILE = 'hpc-saved-sessions.json'

export const HPC_SAVED_SESSIONS_MAX = 32

const VERSION = 2

/** A saved session, and whether the user accepted its folders (false: saved before sessions had folders). */
export interface HpcSavedSession {
  foldersAccepted: boolean
  values: HpcSessionValues
}

/** The saved sessions, newest first. Empty when there is no file, or none this build can read. */
export function readHpcSavedSessions(athenaDir: string): HpcSavedSession[] {
  let data: unknown

  try {
    data = JSON.parse(readFileSync(path.join(athenaDir, HPC_SAVED_SESSIONS_FILE), 'utf8'))
  } catch {
    return []
  }

  const file = (data && typeof data === 'object' ? data : {}) as { sessions?: unknown; v?: unknown }

  if ((file.v !== VERSION && file.v !== 1) || !Array.isArray(file.sessions)) {
    return []
  }

  const sessions: HpcSavedSession[] = []

  for (const entry of file.sessions.slice(0, HPC_SAVED_SESSIONS_MAX)) {
    const checked = checkHpcSessionValues(entry)
    const given = (entry ?? {}) as { writeFolders?: unknown }

    if (
      'values' in checked &&
      !sessions.some(known => known.values.workingDirectory === checked.values.workingDirectory)
    ) {
      sessions.push({
        foldersAccepted: file.v === VERSION && Array.isArray(given.writeFolders),
        values: checked.values
      })
    }
  }

  return sessions
}

/** The session last accepted in a working directory, or null. */
export const savedHpcSession = (athenaDir: string, workingDirectory: string): HpcSavedSession | null =>
  readHpcSavedSessions(athenaDir).find(session => session.values.workingDirectory === workingDirectory) ?? null

/** Keep an accepted session: it takes the place of the one saved for its working directory, and is the newest. */
export function saveHpcSession(athenaDir: string, session: HpcSessionValues): void {
  const file = path.join(athenaDir, HPC_SAVED_SESSIONS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  // A session of a version 1 file that is carried over keeps saying that its folders were never accepted: it is
  // written without them.
  const sessions: HpcSavedSession[] = [
    { foldersAccepted: true, values: session },
    ...readHpcSavedSessions(athenaDir).filter(known => known.values.workingDirectory !== session.workingDirectory)
  ].slice(0, HPC_SAVED_SESSIONS_MAX)

  const body = {
    v: VERSION,
    sessions: sessions.map(({ foldersAccepted, values }) => {
      const { account, environmentSetup, partition, workingDirectory, writeFolders } = values

      return {
        workingDirectory,
        ...(foldersAccepted ? { writeFolders } : {}),
        ...(account === null ? {} : { account }),
        ...(partition === null ? {} : { partition }),
        ...(environmentSetup === '' ? {} : { environmentSetup })
      }
    })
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
