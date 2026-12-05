// Athena HPC cluster (F19 slice 13): the saved settings file.
//
// `$HERMES_HOME/athena/hpc.json`, readable by the user only, written whole and renamed into place:
//
//   { "v": 1, "projectFolder": "/hpf/largeprojects/tcagstor/users/<name>", "account": "<name>", "partition": "<name>" }
//
// - It holds no secret, and not the user name: that is the one the sign-in remembers (`hpc-bridge-user.json`,
//   hpc-bridge-user.ts), so the settings form and the local-models dialog can never disagree about it.
// - `account` and `partition` are left out when the user gave none.
// - Keys this build does not know are kept when the file is written again: later slices add the extra write and
//   read folders and the pinned login node. The session last accepted in each working directory is in a file of
//   its own beside this one (hpc-saved-sessions.ts).

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { type HpcClusterSettings, projectFolder, slurmName } from './hpc-cluster-types'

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

  return {
    account: slurmName(data.account) ?? null,
    partition: slurmName(data.partition) ?? null,
    projectFolder: folder.folder
  }
}

export function writeHpcSettingsFile(athenaDir: string, settings: HpcSettingsFile): void {
  const file = path.join(athenaDir, HPC_SETTINGS_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  const { account: _account, partition: _partition, ...kept } = readRecord(athenaDir) ?? {}

  const body = {
    ...kept,
    v: 1,
    projectFolder: settings.projectFolder,
    ...(settings.account === null ? {} : { account: settings.account }),
    ...(settings.partition === null ? {} : { partition: settings.partition })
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

export function removeHpcSettingsFile(athenaDir: string): void {
  rmSync(path.join(athenaDir, HPC_SETTINGS_FILE), { force: true })
}
