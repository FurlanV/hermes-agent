// Athena HPC cluster (F19 slices 13, 22, 36 and 48): the saved settings file.
//
// `$HERMES_HOME/athena/hpc.json`, readable by the user only, written whole and renamed into place:
//
//   { "v": 1, "projectFolder": "/hpf/largeprojects/tcagstor/users/<name>", "account": "<name>", "partition": "<name>",
//     "writeFolders": ["/hpf/…/shared-results"], "paused": true }
//
// - It holds no secret, and not the user name: that is the one the sign-in remembers (`hpc-bridge-user.json`,
//   hpc-bridge-user.ts), so the settings form and the local-models dialog can never disagree about it.
// - `account` and `partition` are left out when the user gave none, and so is `writeFolders` (slice 22: the extra
//   folders the agent may write to, proposed in every new session). They are read with the rules a save passes; a
//   list that does not pass reads as empty.
// - `readFolders`, which a Desktop before slice 48 saved (the extra folders the agent might read), is not a setting
//   any more: the agent reads anywhere the user's account on the cluster may. A file that holds it still reads, the
//   value is ignored, and the next save leaves it out.
// - `paused` (slice 36) is there, and true, while the user has paused the agent's cluster access: so the pause is
//   still on after the app is started again. It is not one of the settings: saving the form keeps it, and a file
//   that holds it and no project folder is a cluster that is not set up, and paused.
// - Keys this build does not know are kept when the file is written again: a later slice adds the pinned login
//   node. The session last accepted in each working directory is in a file of
//   its own beside this one (hpc-saved-sessions.ts).

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { folderList, type HpcClusterSettings, projectFolder, slurmName } from './hpc-cluster-types'

export const HPC_SETTINGS_FILE = 'hpc.json'

/** What the file says of the settings: all of them but the user name. */
export type HpcSettingsFile = Omit<HpcClusterSettings, 'username'>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function readRecord(athenaDir: string): null | Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(readFileSync(path.join(athenaDir, HPC_SETTINGS_FILE), 'utf8'))

    return isRecord(data) ? data : null
  } catch {
    return null
  }
}

/** The saved settings; null before the first save, and for a file that does not hold a usable project folder. */
export function readHpcSettingsFile(athenaDir: string): HpcSettingsFile | null {
  const data = readRecord(athenaDir)
  // Read with the rules a save passes, so a file edited by hand cannot name `/` or a shared folder.
  const folder = projectFolder(data?.projectFolder)

  if (!data || 'problem' in folder) {
    return null
  }

  const writeFolders = folderList(data.writeFolders)

  return {
    account: slurmName(data.account) ?? null,
    partition: slurmName(data.partition) ?? null,
    projectFolder: folder.folder,
    writeFolders: 'folders' in writeFolders ? writeFolders.folders : []
  }
}

export function writeHpcSettingsFile(athenaDir: string, settings: HpcSettingsFile): void {
  const {
    account: _account,
    partition: _partition,
    // Slice 48: an old file's read folders are dropped, not kept as a key this build does not know.
    readFolders: _readFolders,
    writeFolders: _writeFolders,
    ...kept
  } = readRecord(athenaDir) ?? {}

  const body = {
    ...kept,
    v: 1,
    projectFolder: settings.projectFolder,
    ...(settings.account === null ? {} : { account: settings.account }),
    ...(settings.partition === null ? {} : { partition: settings.partition }),
    ...(settings.writeFolders.length === 0 ? {} : { writeFolders: settings.writeFolders })
  }

  writeRecord(athenaDir, body)
}

/** Write the file whole, for the user only, and rename it into place. */
function writeRecord(athenaDir: string, body: Record<string, unknown>): void {
  const file = path.join(athenaDir, HPC_SETTINGS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows: the Profile folder's own access list applies
  }

  renameSync(tmp, file)
}

/** Whether the user has paused the agent's cluster access (slice 36). */
export function readHpcPaused(athenaDir: string): boolean {
  return readRecord(athenaDir)?.paused === true
}

/**
 * Keep, or forget, that the agent's cluster access is paused. Everything else in the file stays. A file that would
 * hold nothing of the user's is removed.
 */
export function writeHpcPaused(athenaDir: string, paused: boolean): void {
  const { paused: _paused, ...kept } = readRecord(athenaDir) ?? {}
  const body = { ...kept, v: 1, ...(paused ? { paused: true } : {}) }

  if (Object.keys(body).length === 1) {
    removeHpcSettingsFile(athenaDir)
  } else {
    writeRecord(athenaDir, body)
  }
}

export function removeHpcSettingsFile(athenaDir: string): void {
  rmSync(path.join(athenaDir, HPC_SETTINGS_FILE), { force: true })
}
