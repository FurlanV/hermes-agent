// Athena HPC cluster (F19 slice 16): where the local socket lives, and the pointer file that names it.
//
// - macOS and Linux: a Unix socket, `<athenaDir>/hpc.sock`. A socket path has a hard length limit (104 bytes on
//   macOS, 108 on Linux, and Python refuses what Node still binds), so over `MAX_SOCKET_PATH_BYTES` the socket goes
//   to a short path instead: `athena-<uid>/hpc-<12 hex of sha256(athenaDir)>.sock` under the runtime directory
//   (`XDG_RUNTIME_DIR`) or the temp directory. That folder must be the user's own, a real folder, mode 0700: a
//   temp directory is shared, and whoever made the folder first could otherwise be listening in our place.
// - A socket file left by a crash is probed (`clearStaleSocket`): nobody answers, so it is removed. Somebody
//   answers: another Athena on this Profile owns it, and it is left alone.
// - Windows: a named pipe, `\\.\pipe\athena-hpc-<16 random hex>`, a new name at every launch. UNVERIFIED: it was
//   never run on Windows (the check for a person is athena `docs/f19/spike05/`).
// - The pointer file, `<athenaDir>/hpc-socket.json` (hpc-socket-types.ts `HpcSocketPointer`), is written whole and
//   renamed into place, mode 0600, once main listens, and removed when it stops. The plugin reads only this file.
// - Every name above is the HPC socket's (`HPC_SOCKET_FILES`, the default). A second server passes its own
//   (`HpcSocketFiles`, F28 slice 05): its pointer file, its socket, and the word in its short path and pipe name.

import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'

import { HPC_SOCKET_FILES, type HpcSocketFiles, type HpcSocketPointer } from './hpc-socket-types'

/** The longest socket path main binds, in bytes: under what Python's `connect` takes on macOS (103). */
export const MAX_SOCKET_PATH_BYTES = 100

export interface HpcSocketEndpoint {
  path: string
  transport: HpcSocketPointer['transport']
}

export interface HpcSocketEndpointOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  /** The names of the socket and its pointer file (default: the HPC socket's, `HPC_SOCKET_FILES`). */
  files?: HpcSocketFiles
  /** Tests (default: this computer's). */
  platform?: NodeJS.Platform
  /** Tests: where the folder of the short path is made (default: `XDG_RUNTIME_DIR`, else the temp directory). */
  runtimeDir?: string
}

/** The user's own folder for the short path, made or checked; throws when it is not safe to listen in. */
function privateRuntimeFolder(base: string): string {
  const { uid } = userInfo()
  const folder = path.join(base, `athena-${uid}`)

  mkdirSync(folder, { mode: 0o700, recursive: true })

  // `lstat`: a link someone planted is not a folder of ours.
  if (!lstatSync(folder).isDirectory() || lstatSync(folder).uid !== uid) {
    throw new Error(`${folder} is not a folder of this user`)
  }

  // A folder of ours from an earlier run, or one made under a wide umask.
  chmodSync(folder, 0o700)

  if ((lstatSync(folder).mode & 0o077) !== 0) {
    throw new Error(`${folder} is open to other users`)
  }

  return folder
}

/** Where main listens for this Profile. Throws (with a reason for the log) when there is no safe place. */
export function chooseHpcSocketEndpoint(options: HpcSocketEndpointOptions): HpcSocketEndpoint {
  const files = options.files ?? HPC_SOCKET_FILES

  if ((options.platform ?? process.platform) === 'win32') {
    return { path: `\\\\.\\pipe\\athena-${files.stem}-${randomBytes(8).toString('hex')}`, transport: 'pipe' }
  }

  const inProfile = path.join(options.athenaDir, files.socket)

  if (Buffer.byteLength(inProfile) <= MAX_SOCKET_PATH_BYTES) {
    return { path: inProfile, transport: 'unix' }
  }

  const folder = privateRuntimeFolder(options.runtimeDir ?? (process.env.XDG_RUNTIME_DIR || tmpdir()))
  // Named after the Profile, so two Profiles of one user do not meet.
  const tag = createHash('sha256').update(options.athenaDir).digest('hex').slice(0, 12)
  const short = path.join(folder, `${files.stem}-${tag}.sock`)

  if (Buffer.byteLength(short) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`no socket path of ${MAX_SOCKET_PATH_BYTES} bytes or less (${short})`)
  }

  return { path: short, transport: 'unix' }
}

/** Whether somebody listens on a Unix socket path. Only a refusal says nobody does. */
function listenerAnswers(socketPath: string, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = connect(socketPath)

    const done = (answers: boolean) => {
      clearTimeout(timer)
      probe.destroy()
      resolve(answers)
    }

    // A listener that takes this long is alive and busy.
    const timer = setTimeout(() => done(true), timeoutMs)

    probe.once('connect', () => done(true))
    probe.once('error', (error: NodeJS.ErrnoException) => done(error.code !== 'ECONNREFUSED'))
  })
}

/**
 * Make a Unix socket path free to bind: a socket file nobody listens on (a crash left it) is removed. Answers false
 * when the path is taken: by a listener, or by something that is not a socket of this user.
 */
export async function clearStaleSocket(socketPath: string, probeTimeoutMs: number): Promise<boolean> {
  let found

  try {
    found = lstatSync(socketPath)
  } catch {
    return true
  }

  if (!found.isSocket() || found.uid !== userInfo().uid || (await listenerAnswers(socketPath, probeTimeoutMs))) {
    return false
  }

  rmSync(socketPath, { force: true })

  return true
}

/** Write the pointer file, `name` in `athenaDir` (default: the HPC socket's, `hpc-socket.json`). */
export function writeHpcSocketPointer(
  athenaDir: string,
  pointer: HpcSocketPointer,
  name: string = HPC_SOCKET_FILES.pointer
): void {
  const file = path.join(athenaDir, name)
  const tmp = `${file}.${process.pid}.tmp`

  writeFileSync(tmp, `${JSON.stringify(pointer)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows: the Profile folder's own access list applies
  }

  renameSync(tmp, file)
}

/** Remove the pointer file of this launch. One another Athena wrote since (another token) is not ours to remove. */
export function removeHpcSocketPointer(athenaDir: string, token: string, name: string = HPC_SOCKET_FILES.pointer): void {
  const file = path.join(athenaDir, name)

  try {
    if ((JSON.parse(readFileSync(file, 'utf8')) as Partial<HpcSocketPointer>).token === token) {
      rmSync(file, { force: true })
    }
  } catch {
    // no file, or not one of ours
  }
}
