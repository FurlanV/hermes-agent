// Athena's Project section (F39 slice 13): which files on this computer main copied from the HPC. Hermes reads it
// (hermes_cli/athena_file_origins.py) before a file of a project goes to a model: some may not have data of the HPC.
//
// - One line a file or folder in `$HERMES_HOME/athena/file-origins.jsonl`, readable by the user only. A line is only added,
//   and never changed. A folder's line holds for all that is in it.
// - **It is written before the file has its name.** When it cannot be, the file is not brought.

import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, writeSync } from 'node:fs'
import path from 'node:path'

/** In `$HERMES_HOME/athena`. */
export const FILE_ORIGINS_FILE = 'file-origins.jsonl'

export interface FileOrigin {
  how: 'clone' | 'copy' | 'pull'
  /** The full path here. */
  path: string
  /** Of its content; null for a folder, or when it is not known. */
  sha256: null | string
}

/** Write down that a file came from the HPC. Throws what the disk says. */
export function recordFromHpc(athenaDir: string, { how, path: file, sha256 }: FileOrigin): void {
  mkdirSync(athenaDir, { recursive: true })

  const line = Buffer.from(`${JSON.stringify({ at: Date.now(), how, path: file, places: ['hpc'], sha256 })}\n`)
  const handle = openSync(path.join(athenaDir, FILE_ORIGINS_FILE), 'a+', 0o600)

  try {
    fchmodSync(handle, 0o600)

    if (writeSync(handle, line) !== line.length) {
      throw Object.assign(new Error('The record could not be written whole.'), { code: 'ENOSPC' })
    }

    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }
}
