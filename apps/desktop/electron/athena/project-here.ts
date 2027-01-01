// Athena's Project section (F39 slice 13): the side of a copy that is on this computer. Which folder takes the copies of
// what is on the HPC, whether a service such as OneDrive sends that folder to its servers, where nothing is written or read,
// and what the files are that the user dropped.
//
// - **The copies** go to `hpc-results` in the project's main folder, under the path the file has on the HPC. That folder
//   has a `.gitignore` that leaves all of it out of git: a result can hold patient data. No link on the way is followed.
// - **A synced folder** is told by where it really is and by its name. What cannot be told is taken as not synced.

import { execFile } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { isNetworkShare } from '../network-share'

import { hpcProtectedLocalFolders } from './hpc-transfer'
import { type MeasuredFile, RESULTS_FOLDER } from './project-bring-types'
import { looksSecret } from './project-secret-names'

/** The start of a hidden name of something that is not whole yet. */
export const PART = '.athena-part-'

/** A part this old is of a copy that was cut off with the app: one that runs is stopped before (`COPY_MS`, `CLONE_MS`). */
const STALE_MS = 30 * 60_000

/** The most folders a look for old parts goes through. */
const MAX_SWEPT = 20_000

export const isWithin = (inner: string, outer: string): boolean => {
  const from = path.relative(outer, inner)

  return from === '' || (!/^\.\.(?:[/\\]|$)/.test(from) && !path.isAbsolute(from))
}

/** Where a path really is; null when nothing is there. */
export function realPath(file: string): null | string {
  try {
    return realpathSync(file)
  } catch {
    return null
  }
}

/** A path from a place's folder that can be put under a folder: parts with a name, and none that leads out. */
export const isRelative = (file: unknown): file is string =>
  typeof file === 'string' &&
  file !== '' &&
  Buffer.byteLength(file) <= 4096 &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f\ufffd]/.test(file) &&
  // How a name that is no text is spelled in the list: this is not the name on the disk.
  !/\\x[0-9A-F]{2}/.test(file) &&
  file.split('/').every(part => part !== '' && part !== '.' && part !== '..')

/** Whether a path is in git's own folder of a repository. */
export const isInGit = (file: string): boolean => file.split(/[/\\]/).some(part => /^\.git[. ]*$|^git~\d$/i.test(part))

// ── a folder that is synced ─────────────────────────────────────────────────

const SERVICES: readonly [RegExp, string][] = [
  [/^onedrive(?:$|[ -])/i, 'OneDrive'],
  [/^dropbox(?:$|[ (])/i, 'Dropbox'],
  [/^(?:google ?drive|googledrive-.*|my drive)$/i, 'Google Drive'],
  [/^box(?: sync)?$|^box-box$/i, 'Box'],
  [/^icloud ?drive$/i, 'iCloud Drive']
]

export interface Computer {
  env: NodeJS.ProcessEnv
  homeDir: string
  platform: NodeJS.Platform
}

/** iCloud keeps the Desktop and the Documents folder when the user turned that on: they are links in its own folder. */
function inCloudDocuments(real: string, homeDir: string): boolean {
  const cloud = path.join(homeDir, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')

  return ['Desktop', 'Documents'].some(name => {
    const own = path.join(homeDir, name)
    const link = path.join(cloud, name)

    return (
      isWithin(real, own) &&
      lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() === true &&
      realPath(link) === realPath(own)
    )
  })
}

/** The service that syncs a folder; null when none that Athena knows does. */
export function syncedBy(folder: string, { env, homeDir, platform }: Computer): null | string {
  const real = realPath(folder) ?? folder
  const home = realPath(homeDir) ?? homeDir

  if (platform === 'win32') {
    const kept = [env.OneDrive, env.OneDriveCommercial, env.OneDriveConsumer].filter((one): one is string => Boolean(one))

    if (kept.some(one => isWithin(real, realPath(one) ?? one))) {
      return 'OneDrive'
    }
  }

  if (platform === 'darwin') {
    if (isWithin(real, path.join(home, 'Library', 'Mobile Documents')) || inCloudDocuments(real, home)) {
      return 'iCloud Drive'
    }

    const providers = path.join(home, 'Library', 'CloudStorage')

    if (isWithin(real, providers)) {
      const provider = path.relative(providers, real).split(path.sep)[0]!

      return SERVICES.find(([name]) => name.test(provider))?.[1] ?? (provider.split('-')[0] || 'a cloud service')
    }
  }

  for (const part of real.split(/[/\\]/)) {
    const service = SERVICES.find(([name]) => name.test(part))?.[1]

    if (service) {
      return service
    }
  }

  return null
}

// ── where nothing is read or written ────────────────────────────────────────

/** Whether a path is among the settings of the user's apps, their keys or Athena's own files. */
export function isProtectedHere(real: string, athenaDir: string, homeDir: string): boolean {
  // macOS keeps the folders of iCloud and OneDrive in ~/Library: these are the user's own files.
  return (
    !/[/\\]Library[/\\](?:CloudStorage|Mobile Documents)[/\\]/.test(real) &&
    hpcProtectedLocalFolders(athenaDir, homeDir).some(folder => isWithin(real, realPath(folder) ?? folder))
  )
}

// ── the folder of the copies ────────────────────────────────────────────────

/** Remove what copies that were cut off left in a folder. One that will not go is no matter. */
export function sweep(folder: string): void {
  for (const name of namesIn(folder)) {
    const file = path.join(folder, name)

    try {
      if (name.startsWith(PART) && Date.now() - lstatSync(file).mtimeMs > STALE_MS) {
        rmSync(file, { force: true, recursive: true })
      }
    } catch {
      // Another program holds it.
    }
  }
}

const namesIn = (folder: string): string[] => {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

/** The same in all of a project's `hpc-results`. No link is followed. */
export function sweepCopies(main: string): void {
  const waiting = [path.join(main, RESULTS_FOLDER)]

  for (let looked = 0; waiting.length > 0 && looked < MAX_SWEPT; looked += 1) {
    const at = waiting.pop()!

    if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) {
      sweep(at)

      for (const name of namesIn(at)) {
        waiting.push(path.join(at, name))
      }
    }
  }
}

/** Whether this computer can have a file or a folder with this name. Windows takes less than the HPC. */
export const isNameHere = (name: string, platform: NodeJS.Platform): boolean =>
  platform !== 'win32' ||
  (!/[<>:"/\\|?*]|[. ]$/.test(name) && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|$)/i.test(name))

/** Mark a file as one that came from elsewhere, so that Office and the system open it with care. */
export async function markFromElsewhere(file: string): Promise<void> {
  try {
    if (process.platform === 'darwin') {
      const now = Math.floor(Date.now() / 1000).toString(16)

      await promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${now};Athena;`, file], { timeout: 5000 })
    } else if (process.platform === 'win32') {
      writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
    }
  } catch {
    // A disk that keeps no such marks.
  }
}

/**
 * The place of a copy of `file`, a path on the HPC from the place's folder, in the project's main folder; its folder is
 * made. `name`: this computer cannot have a file with such a name. `no_folder`: a link, or something that is no folder, is
 * on the way. Throws what the disk says.
 */
export function placeForCopy(main: string, file: string, platform: NodeJS.Platform): { path: string } | { why: 'name' | 'no_folder' } {
  const root = realPath(main)

  if (!root || !statSync(root).isDirectory()) {
    return { why: 'no_folder' }
  }

  const parts = file.split('/')

  // The name is made on the HPC, where `..\x` is one like any other.
  if (!parts.every(part => isNameHere(part, platform)) || !isWithin(path.join(root, RESULTS_FOLDER, file), path.join(root, RESULTS_FOLDER))) {
    return { why: 'name' }
  }

  const name = parts.pop()!
  let at = root

  for (const part of [RESULTS_FOLDER, ...parts]) {
    at = path.join(at, part)

    const there = lstatSync(at, { throwIfNoEntry: false })

    if (!there) {
      mkdirSync(at)
    } else if (!there.isDirectory()) {
      return { why: 'no_folder' }
    }

    if (part === RESULTS_FOLDER && at === path.join(root, RESULTS_FOLDER)) {
      const ignore = path.join(at, '.gitignore')

      if (!lstatSync(ignore, { throwIfNoEntry: false })) {
        writeFileSync(ignore, '# Copies of what is on the HPC. They are not kept in git.\n*\n', { flag: 'wx' })
      }
    }
  }

  sweep(at)

  return { path: path.join(at, name) }
}

/** The next free name for a second file: `figure 2.png`. `isTaken` is asked of each. Null: there are too many. */
export async function freeName(file: string, isTaken: (file: string) => boolean | Promise<boolean>): Promise<null | string> {
  const slash = Math.max(file.lastIndexOf('/'), file.lastIndexOf(path.sep))
  const name = file.slice(slash + 1)
  // `reads.fastq.gz` keeps both of its ends.
  const [, stem, end] = /^(.+?)((?:\.[A-Za-z0-9]{1,8}){0,2})$/.exec(name) ?? [name, name, '']

  for (let number = 2; number < 100; number += 1) {
    const next = `${file.slice(0, slash + 1)}${stem} ${number}${end}`

    if (!(await isTaken(next))) {
      return next
    }
  }

  return null
}

// ── what was dropped ────────────────────────────────────────────────────────

const MAX_COUNTED = 20_000
const COUNT_MS = 2_000

/** The files in a folder and their size, as far as they are counted. Links are not followed. */
function counted(folder: string): { count: number; more: boolean; size: number } {
  const ends = Date.now() + COUNT_MS
  const waiting = [folder]
  let [count, size] = [0, 0]

  while (waiting.length > 0) {
    const at = waiting.pop()!
    let names: string[]

    try {
      names = readdirSync(at)
    } catch {
      return { count, more: true, size }
    }

    for (const name of names) {
      if (count >= MAX_COUNTED || Date.now() > ends) {
        return { count, more: true, size }
      }

      const stat = lstatSync(path.join(at, name), { throwIfNoEntry: false })

      if (stat?.isDirectory()) {
        waiting.push(path.join(at, name))
      } else if (stat?.isFile()) {
        count += 1
        size += stat.size
      }
    }
  }

  return { count, more: false, size }
}

/** What a file or a folder the user dropped is; null when Athena cannot read it. */
export function measured(file: string): MeasuredFile | null {
  if (!path.isAbsolute(file) || isNetworkShare(file)) {
    return null
  }

  let stat: Stats

  try {
    stat = statSync(file)
  } catch {
    return null
  }

  const said = { name: path.basename(file), path: file, secret: looksSecret(file) || isInGit(file) }

  if (stat.isFile()) {
    return { ...said, count: null, kind: 'file', more: false, size: stat.size }
  }

  if (!stat.isDirectory()) {
    return null
  }

  const { count, more, size } = counted(file)

  return {
    ...said,
    count: more ? null : count,
    kind: lstatSync(path.join(file, '.git'), { throwIfNoEntry: false }) ? 'repository' : 'folder',
    more,
    secret: false,
    size
  }
}
