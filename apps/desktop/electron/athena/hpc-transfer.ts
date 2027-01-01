// Athena HPC cluster (F19 slices 38 and 48): the `transfer` operation of the local socket (hpc-socket.ts), which is what the
// agent's `hpc_transfer` tool does: copy one file from this computer to the cluster (`upload`) or from the cluster
// to this computer (`download`), over the connection main already holds.
//
// - **One file, within a size limit.** `HPC_TRANSFER_MAX_BYTES` (100 MB, the plan's open question 9). An upload
//   over the limit is refused when the file on this computer is measured, a download when the login node says
//   its size: before any byte of the file is sent either way. Folders are not copied.
// - **The cluster side**, checked as the file tool checks (hpc-files.ts `hpcResolve`): on the path the login node
//   resolves, every link followed. An upload must end inside a write folder of the session and outside its
//   `.athena` folder; a download may come from anywhere the user's account may read (slice 48: the cluster controls
//   that, not Athena); neither may be under a folder of `hpc.denied_paths`. The check is here in main, and needs an
//   accepted session.
// - **The side on this computer is inside the chat's working folder.** The request names that folder
//   (`local_folder`) and the file in it (`local_path`, from the folder, or a full path inside it). Main works out
//   where both really are (`realpath`, every link followed) and refuses a file that is not inside the folder
//   (`outside_local_folder`). Whatever the folder is, main also refuses (`protected_local_path`):
//     - a path with a part that starts with a dot below the folder (`.ssh`, `.env`, `.git`, `.config`);
//     - anything inside the Profile (`$HERMES_HOME`, where Athena keeps its token and settings), `~/Library`
//       (macOS: the Keychain and every app's data, Athena's own install too), `~/Applications`, `~/AppData`
//       (Windows) or `~/.ssh`;
//   and it does not take as the folder (`local_folder_too_wide`) the file system's root, the user's home folder
//   or a folder above it, or a folder inside one of the protected ones.
// - **Who says which folder is the chat's.** The plugin does: it reads the chat's working folder from hermes, not
//   from the model's arguments, and sends it. Main cannot check that it is the chat's: like every request on the
//   socket, any program of the user's can send another folder (such a program can read the user's files itself).
//   So the folder keeps the model to the chat's own files, and the rules above are what main holds whatever
//   folder it is told.
// - **Nothing is replaced unless asked.** Without `overwrite` an upload does not replace a file on the cluster
//   (`exists`) and a download does not replace one on this computer (`local_exists`). With it, only a plain file
//   is replaced, never a link, a folder or anything else. The plugin shows the user a card before a call with
//   `overwrite`, and before every download (it takes data off the cluster); main cannot tell whether the card was
//   shown (slice 06), so a request written straight to the socket transfers with no card.
// - **No half file.** An upload is written beside its target on the cluster and moved into place when every byte
//   arrived (hpc-files-node.ts `put`). A download is written to `<name>.athena-part-<random>` beside its target
//   and put in place when every byte arrived; what is cut off is removed.
// - The bytes are a file's own: they are not text, not scrubbed and not returned. The answer carries the two
//   paths, the size and whether a file was replaced. Nothing in it is a credential.
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records
//   it as a policy decision (hpc-refusal-record.ts): the rule and the direction, never a path.
// - Each request is told to `HpcTransferOptions.record`, with the paths and how it went: where the list of what
//   the agent did is written from (slices 37 and 44).
//
// Why not SFTP: the plan names it, but the login node's `sftp-server` would resolve paths by itself, apart from
// the one script that resolves and checks every other file request, and the stand-in login node of the tests has
// no SFTP. The same connection carries the bytes on an `exec` channel instead.

import { randomBytes } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  constants as fsConstants,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync
} from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'

import type { Client, ClientChannel } from 'ssh2'

import { isNetworkShare } from '../network-share'

import type { HpcSessionFolders } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { HPC_FILES_MAX_PATH_BYTES, hpcFilePath, hpcResolve } from './hpc-files'
import { HPC_ATHENA_FOLDER, hpcFilesCommandLine } from './hpc-files-node'
import { hpcChatKey } from './hpc-run'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'

/** The largest file one transfer takes, in bytes: 100 MB until the owner decides the plan's open question 9. */
export const HPC_TRANSFER_MAX_BYTES = 100 * 1024 * 1024

const MAX_CHAT_LENGTH = 256
const RESOLVE_TIMEOUT_MS = 30_000

/** How long the bytes may take. With the resolve step it stays under the socket's 360 s for a request. */
const TRANSFER_TIMEOUT_MS = 300_000
const DEADLINE_MS = 345_000

/** How much of the node's answer is read before the file's bytes begin (a login profile may print first). */
const MAX_HEAD_BYTES = 256 * 1024

export type HpcTransferDirection = 'download' | 'upload'

/**
 * The rule a transfer was refused under:
 * - `outside_write_folders`, `athena_folder`: an upload that ends outside the session's write folders, or inside a
 *   write folder's `.athena` folder;
 * - `denied_path`: the cluster path is under a folder of `hpc.denied_paths`;
 * - `outside_local_folder`: the file on this computer is not inside the chat's working folder;
 * - `protected_local_path`: it is in a place main never reads or writes for the agent (a dot folder, the
 *   Profile, `~/Library`…);
 * - `local_folder_too_wide`: the chat's working folder is the home folder, a folder above it, the file system's
 *   root or a protected folder.
 */
export type HpcTransferRefusalCode =
  | 'athena_folder'
  | 'denied_path'
  | 'local_folder_too_wide'
  | 'outside_local_folder'
  | 'outside_write_folders'
  | 'protected_local_path'

const AGAIN = 'Asking again, or giving the path another way, will not help.'

export const HPC_TRANSFER_REFUSALS: Readonly<Record<HpcTransferRefusalCode, string>> = {
  athena_folder: `Athena did not copy this: the cluster path is inside ".athena", the folder Athena keeps its own things in. ${AGAIN}`,
  denied_path: `Athena did not copy this: the cluster path is in a folder that your lab's administrator keeps Athena out of, also when a link leads there. ${AGAIN} Tell the user.`,
  local_folder_too_wide: `Athena did not copy this: this chat's working folder on this computer is the home folder, a folder above it, or a folder Athena keeps to itself, and Athena only copies files in and out of a project folder. ${AGAIN} Tell the user to open the chat in a project folder.`,
  outside_local_folder: `Athena did not copy this: the file on this computer is outside this chat's working folder, also when a link leads there. Athena only copies files in and out of that folder. ${AGAIN} Tell the user; they can move the file into the working folder themselves.`,
  outside_write_folders: `Athena did not copy this: the cluster path is outside this session's write folders, also when a link leads there. ${AGAIN} If the user wants files copied to this folder, propose a session that names it as a write folder.`,
  protected_local_path: `Athena did not copy this: the file on this computer is in a place Athena never reads or writes for the agent (a folder or file whose name starts with a dot, Athena's own folders, the system's app data). ${AGAIN} Tell the user.`
}

/**
 * Why a transfer did nothing, when no rule refused it:
 * - `bad_path`: the cluster path is not one the tool takes (empty, too long, a control character, `..`);
 * - `bad_local_path`: the path on this computer is not one (empty, too long, a NUL);
 * - `no_local_folder`: the chat's working folder is not a folder on this computer;
 * - `local_not_found`, `local_not_a_file` (a folder, a link to nothing, a device): the file to upload;
 * - `local_exists`: a download found something at its place on this computer and was not told to replace it, or
 *   what is there is not a plain file;
 * - `local_failed`: this computer refused to read or write the file (permissions, a full disk);
 * - `too_large`: the file is over the limit (`size`, `limit_bytes`). Nothing of it was sent;
 * - `not_found`, `is_folder`, `not_a_file`, `unreadable`, `exists` (an upload without `overwrite` found a file),
 *   `unresolvable`, `changed`, `failed`: as for the file tool (hpc-files.ts), about the cluster path;
 * - `incomplete`: fewer bytes arrived than the file has (it changed while it was read). Nothing was kept;
 * - `timed_out`, `connection_lost`: the transfer was cut off. Nothing was kept on the side written to;
 * - `session_required`: the user accepted no session for this chat.
 */
export type HpcTransferProblem =
  | 'bad_local_path'
  | 'bad_path'
  | 'changed'
  | 'connection_lost'
  | 'exists'
  | 'failed'
  | 'incomplete'
  | 'is_folder'
  | 'local_exists'
  | 'local_failed'
  | 'local_not_a_file'
  | 'local_not_found'
  | 'no_local_folder'
  | 'not_a_file'
  | 'not_found'
  | 'session_required'
  | 'timed_out'
  | 'too_large'
  | 'unreadable'
  | 'unresolvable'

/** The `result` of a `transfer` request. The paths are where each side really is. */
export type HpcTransferResult =
  | {
      bytes: number
      cluster_path: string
      local_path: string
      /** Whether a file that was there was replaced. */
      replaced: boolean
      status: 'downloaded' | 'uploaded'
    }
  | { code: HpcTransferRefusalCode; message: string; status: 'refused' }
  | { limit_bytes: number; size: number; status: 'too_large' }
  | { status: Exclude<HpcStatusWord, 'connected'> }
  | { status: Exclude<HpcTransferProblem, 'too_large'> }

/** What is said of one request: what was asked and how it went. Never content. */
export interface HpcTransferRecord {
  bytes: null | number
  chat: null | string
  /** The cluster path as it was asked for. */
  clusterPath: string
  direction: HpcTransferDirection
  /** The path on this computer as it was asked for. */
  localPath: string
  /** The answer's status, or `refused:<code>`. */
  outcome: string
}

export interface HpcTransferOptions {
  /** `$HERMES_HOME/athena`: names the Profile, which is protected, and the session of requests with no chat id. */
  athenaDir: string
  /** `hpc.denied_paths` as the signed client config says now: read for every request (default: none). */
  deniedPaths?: () => readonly string[]
  /** The user's home folder on this computer (default: the system's). */
  homeDir?: string
  /** The largest file taken, in bytes (tests). */
  maxBytes?: number
  /** Told of each refusal: where it is recorded as a policy decision. Never given a path. */
  onRefused?: (refusal: { code: HpcTransferRefusalCode; subject: HpcTransferDirection }) => void
  platform?: NodeJS.Platform
  /** More folders on this computer main never reads or writes for the agent. */
  protectedFolders?: readonly string[]
  /** Told of each request once it is answered. */
  record?: (entry: HpcTransferRecord) => void
  sessions: { folders: (key: string) => HpcSessionFolders | null }
  /** How long the bytes may take, in ms (tests). */
  transferTimeoutMs?: number
}

interface Request {
  chat: null | string
  clusterPath: string
  direction: HpcTransferDirection
  localFolder: string
  localPath: string
  overwrite: boolean
}

const ARGUMENTS: readonly string[] = ['chat', 'cluster_path', 'direction', 'local_folder', 'local_path', 'overwrite']

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(args: Record<string, unknown>): Request {
  const { cluster_path, direction, local_folder, local_path, overwrite } = args
  const chat = args.chat ?? null
  const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0')

  const usable =
    Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
    (direction === 'upload' || direction === 'download') &&
    (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    text(cluster_path) &&
    text(local_folder) &&
    text(local_path) &&
    (overwrite === undefined || typeof overwrite === 'boolean')

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    chat: typeof chat === 'string' && chat !== '' ? chat : null,
    clusterPath: cluster_path as string,
    direction: direction as HpcTransferDirection,
    localFolder: local_folder as string,
    localPath: local_path as string,
    overwrite: overwrite === true
  }
}

// ── The side on this computer ───────────────────────────────────────────────

type Path = typeof nodePath.posix

/** Whether `inner` is `outer` or inside it. Both absolute and normalised. Windows names are compared without case. */
function within(path: Path, inner: string, outer: string, windows: boolean): boolean {
  const fold = (value: string) => (windows ? value.toLowerCase() : value)
  const relative = path.relative(fold(outer), fold(inner))

  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** Where a path on this computer really is, every link followed; null when nothing is there. */
function real(file: string): null | string {
  try {
    return realpathSync(file)
  } catch {
    return null
  }
}

/** The file on this computer a request is about, checked; or what stands in the way. */
type LocalFile =
  | { code: HpcTransferRefusalCode }
  /** `path`: where the file really is, or will be. `size`: of the file to upload. `exists`: at a download's place. */
  | { exists: boolean; path: string; size: number }
  | { problem: Exclude<HpcTransferProblem, 'too_large'> }

export interface HpcLocalRules {
  homeDir: string
  platform: NodeJS.Platform
  /** The folders main never reads or writes for the agent, as given (they are resolved here). */
  protectedFolders: readonly string[]
}

/** The folders on this computer main never reads or writes for the agent, beside what starts with a dot. */
export function hpcProtectedLocalFolders(athenaDir: string, homeDir: string): string[] {
  return [
    // The Profile: Athena's token, its settings, the socket's pointer file.
    nodePath.dirname(athenaDir),
    nodePath.join(homeDir, '.ssh'),
    // macOS: the Keychain, and every app's data, Athena's install among them.
    nodePath.join(homeDir, 'Library'),
    nodePath.join(homeDir, 'Applications'),
    // Windows: every app's data.
    nodePath.join(homeDir, 'AppData')
  ]
}

/**
 * Check the side of a transfer that is on this computer: `file` inside `folder`, the chat's working folder, to
 * read (`upload`) or to write (`download`). Reads the file system, changes nothing.
 */
export function hpcLocalFile(
  folder: string,
  file: string,
  direction: HpcTransferDirection,
  rules: HpcLocalRules
): LocalFile {
  const windows = rules.platform === 'win32'
  const path = (windows ? nodePath.win32 : nodePath.posix) as Path

  if (
    file.trim() === '' ||
    Buffer.byteLength(file) > HPC_FILES_MAX_PATH_BYTES ||
    Buffer.byteLength(folder) > HPC_FILES_MAX_PATH_BYTES
  ) {
    return { problem: 'bad_local_path' }
  }

  const root = path.isAbsolute(folder) ? real(folder) : null

  try {
    if (!root || !lstatSync(root).isDirectory()) {
      return { problem: 'no_local_folder' }
    }
  } catch {
    return { problem: 'no_local_folder' }
  }

  // A protected folder that is not there protects nothing; one that is, is compared where it really is.
  const guarded = rules.protectedFolders.flatMap(entry => real(entry) ?? [])
  const home = real(rules.homeDir) ?? rules.homeDir

  // The folder itself: never the root, the home folder or a folder above it, or a protected folder.
  if (
    path.parse(root).root === root ||
    within(path, home, root, windows) ||
    guarded.some(entry => within(path, root, entry, windows))
  ) {
    return { code: 'local_folder_too_wide' }
  }

  const asked = path.resolve(root, file)
  const name = path.basename(asked)

  // Looking at a network share signs the user in to its server, and the agent names this path.
  // Only a chat folder that is itself on a share may reach one.
  if (isNetworkShare(asked) && ![root, path.resolve(folder)].some(inside => within(path, asked, inside, windows))) {
    return { code: 'outside_local_folder' }
  }

  // An upload reads what is there, every link followed. A download writes a name in a folder that is there: the
  // folder is resolved, and the name is taken as it is (a link under that name is not written through).
  const parent = direction === 'upload' ? null : real(path.dirname(asked))
  const target = direction === 'upload' ? real(asked) : parent && path.join(parent, name)

  if (!target) {
    // What is not there cannot be judged by where it really is: judged by where it was asked for, then missing.
    return within(path, asked, root, windows)
      ? { problem: direction === 'upload' ? 'local_not_found' : 'no_local_folder' }
      : { code: 'outside_local_folder' }
  }

  if (!within(path, target, root, windows) || target === root) {
    return { code: 'outside_local_folder' }
  }

  const below = path.relative(root, target).split(path.sep)

  if (below.some(part => part.startsWith('.')) || guarded.some(entry => within(path, target, entry, windows))) {
    return { code: 'protected_local_path' }
  }

  try {
    if (direction === 'upload') {
      const stat = lstatSync(target)

      return stat.isFile() ? { exists: true, path: target, size: stat.size } : { problem: 'local_not_a_file' }
    }

    const stat = lstatSync(target, { throwIfNoEntry: false })

    if (stat && !stat.isFile()) {
      // A folder, a link or anything else under that name is never replaced.
      return { problem: 'local_exists' }
    }

    return { exists: Boolean(stat), path: target, size: 0 }
  } catch {
    return { problem: 'local_failed' }
  }
}

// ── The bytes ───────────────────────────────────────────────────────────────

interface Exchange {
  /** The node's answer lines, without the mark. */
  lines: string[]
  /** How the exchange ended when it did not run to its end. */
  stopped: 'connection_lost' | 'left' | 'timed_out' | null
}

interface ExchangeOptions {
  /** Run once every byte of a download is here, in `part`, and before it has its name. One that rejects ends it. */
  beforeName?: (part: string) => Promise<void> | void
  /** Told why this computer could not read or write its file (`ENOSPC`). */
  onLocalError?: (code: string | undefined) => void
  signal: AbortSignal
  timeoutMs: number
}

/** Open the `exec` channel of one step, with its time limit and the signal of whoever waits. Never rejects. */
function open(
  client: Client,
  command: string,
  options: ExchangeOptions,
  opened: (channel: ClientChannel, stop: (how: Exchange['stopped']) => void) => void
): Promise<Exchange['stopped']> {
  return new Promise(resolve => {
    let channel: ClientChannel | null = null
    let settled = false

    const finish = (how: Exchange['stopped']) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        options.signal.removeEventListener('abort', left)

        if (how !== null) {
          // Closing the channel hangs the step up on the login node.
          channel?.close()
        }

        resolve(how)
      }
    }

    const left = () => finish('left')
    const timer = setTimeout(() => finish('timed_out'), options.timeoutMs)

    timer.unref?.()
    options.signal.addEventListener('abort', left, { once: true })

    if (options.signal.aborted) {
      finish('left')

      return
    }

    try {
      client.exec(command, (error, made) => {
        if (error || settled) {
          made?.close()
          finish('connection_lost')

          return
        }

        channel = made
        made.on('close', () => finish(null))
        made.on('error', () => finish('connection_lost'))
        made.stderr.resume()
        opened(made, finish)
      })
    } catch {
      finish('connection_lost')
    }
  })
}

/** The lines of a step's answer that are ours: those that start with the mark. */
const answerLines = (text: string, mark: string): string[] =>
  text
    .split('\n')
    .filter(line => line.startsWith(`${mark}:`))
    .map(line => line.slice(mark.length + 1))

/** Send a file's first `size` bytes to the `put` step and read what it answers. */
async function put(
  client: Client,
  args: readonly string[],
  file: string,
  size: number,
  options: ExchangeOptions
): Promise<Exchange & { localFailed: boolean }> {
  const mark = randomBytes(8).toString('hex')
  const chunks: Buffer[] = []
  let kept = 0
  let localFailed = false

  const stopped = await open(client, hpcFilesCommandLine(mark, 'put', args), options, (channel, stop) => {
    channel.on('data', (chunk: Buffer) => {
      if (kept < MAX_HEAD_BYTES) {
        chunks.push(chunk)
        kept += chunk.length
      }
    })

    if (size === 0) {
      channel.end()

      return
    }

    // No more than was measured: a file that grows meanwhile is cut where it was.
    const source = createReadStream(file, { end: size - 1, start: 0 })

    source.on('error', (error: NodeJS.ErrnoException) => {
      localFailed = true
      options.onLocalError?.(error.code)
      stop('connection_lost')
    })
    channel.on('close', () => source.destroy())
    source.pipe(channel)
  })

  return { lines: answerLines(Buffer.concat(chunks).toString('utf8'), mark), localFailed, stopped }
}

/**
 * Read the `get` step's answer: its lines, and after the line `raw` the file's bytes, which go to `file` (a new
 * file, made here). Answers how many bytes were written.
 */
async function get(
  client: Client,
  args: readonly string[],
  file: string,
  limit: number,
  options: ExchangeOptions
): Promise<Exchange & { localFailed: boolean; size: null | number; written: number }> {
  const mark = randomBytes(8).toString('hex')
  const raw = Buffer.from(`${mark}:raw\n`)
  const lines: string[] = []
  let head = Buffer.alloc(0)
  let size: null | number = null
  let written = 0
  let localFailed = false
  let sink: ReturnType<typeof createWriteStream> | null = null
  let done: Promise<void> = Promise.resolve()

  const stopped = await open(client, hpcFilesCommandLine(mark, 'get', args), options, (channel, stop) => {
    // The step reads nothing.
    channel.end()

    const body = (chunk: Buffer) => {
      const part = chunk.subarray(0, Math.max(0, (size ?? 0) - written))

      if (part.length === 0 || !sink) {
        return
      }

      written += part.length

      if (!sink.write(part)) {
        channel.pause()
        sink.once('drain', () => channel.resume())
      }
    }

    channel.on('data', (chunk: Buffer) => {
      if (sink) {
        body(chunk)

        return
      }

      head = Buffer.concat([head, chunk])

      const at = head.indexOf(raw)
      // The line `raw` is ours only at the start of a line.
      const found = at === 0 || (at > 0 && head[at - 1] === 0x0a)

      if (!found) {
        if (head.length > MAX_HEAD_BYTES) {
          stop('connection_lost')
        }

        return
      }

      lines.push(...answerLines(head.subarray(0, at).toString('utf8'), mark))

      const said = Number(lines.find(line => line.startsWith('size:'))?.slice('size:'.length))

      if (!Number.isSafeInteger(said) || said < 0 || said > limit) {
        stop('connection_lost')

        return
      }

      size = said

      try {
        // A new file, the user's alone: it is not there yet, and a link put in its place is not written through.
        sink = createWriteStream(file, { flags: 'wx', mode: 0o600 })
      } catch {
        localFailed = true
        stop('connection_lost')

        return
      }

      done = new Promise(resolve => {
        sink!.once('close', () => resolve())
      })
      sink.on('error', (error: NodeJS.ErrnoException) => {
        localFailed = true
        options.onLocalError?.(error.code)
        stop('connection_lost')
      })
      body(head.subarray(at + raw.length))
      head = Buffer.alloc(0)
    })
  })

  if (sink) {
    ;(sink as ReturnType<typeof createWriteStream>).end()
    await done
  } else {
    // The step answered without sending the file: its lines say why.
    lines.push(...answerLines(head.toString('utf8'), mark))

    const said = Number(lines.find(line => line.startsWith('size:'))?.slice('size:'.length))

    size = Number.isSafeInteger(said) && said >= 0 ? said : null
  }

  return { lines, localFailed, size, stopped, written }
}

/** A word the script answered with instead of doing the step, as the answer's status. */
function stepProblem(lines: readonly string[]): Exclude<HpcTransferProblem, 'too_large'> | null {
  const words: Readonly<Record<string, Exclude<HpcTransferProblem, 'too_large'>>> = {
    changed: 'changed',
    exists: 'exists',
    failed: 'failed',
    folder: 'is_folder',
    missing: 'not_found',
    notfile: 'not_a_file',
    unreadable: 'unreadable'
  }

  return lines.map(line => words[line]).find(Boolean) ?? null
}

const remove = (file: string): void => {
  try {
    rmSync(file, { force: true })
  } catch {
    // nothing more can be done about a part that will not go
  }
}

const stoppedAs = (how: 'connection_lost' | 'left' | 'timed_out'): HpcTransferResult => {
  if (how === 'left') {
    throw new HpcSocketError('timeout')
  }

  return { status: how }
}

/** What is written is on the disk before the file takes its name. */
function onDisk(file: string): void {
  const handle = openSync(file, 'r+')

  try {
    fsyncSync(handle)
  } catch (error) {
    // A disk that has no such step, such as some network shares.
    if (!/^(?:EINVAL|ENOTSUP|EOPNOTSUPP|ENOSYS)$/.test((error as NodeJS.ErrnoException).code ?? '')) {
      throw error
    }
  } finally {
    closeSync(handle)
  }
}

/**
 * Copy one file of this computer to the cluster. Every check is the caller's: `target` is the physical path the login node
 * gave for `path`, and may be written. `size`: as the file was measured. Rejects only when `signal` ends it.
 */
export async function hpcUpload(
  client: Client,
  { file, overwrite, path, size, target }: { file: string; overwrite: boolean; path: string; size: number; target: string },
  options: ExchangeOptions
): Promise<HpcTransferResult> {
  const sent = await put(
    client,
    [target, path, overwrite ? '1' : '0', String(size)],
    file,
    size,
    options
  )

  const written = sent.lines.find(line => line.startsWith('written:'))

  if (written) {
    return {
      bytes: size,
      cluster_path: target,
      local_path: file,
      replaced: written === 'written:1',
      status: 'uploaded'
    }
  }

  if (sent.localFailed) {
    return { status: 'local_failed' }
  }

  // What the step said comes first: it may have answered and gone while the file was still being sent.
  const problem = sent.stopped === 'left' ? null : stepProblem(sent.lines)

  if (problem) {
    return { status: problem }
  }

  return sent.stopped ? stoppedAs(sent.stopped) : { status: 'connection_lost' }
}

/**
 * Copy one file of the cluster to this computer. Every check is the caller's: `source` is the physical path the login node
 * gave for `path`, and `file` may be written. The bytes go to `part`, beside `file`, first. Rejects only when `signal` ends
 * it.
 */
export async function hpcDownload(
  client: Client,
  ask: { file: string; limit: number; overwrite: boolean; part?: string; path: string; source: string },
  options: ExchangeOptions
): Promise<HpcTransferResult> {
  const { file, limit, overwrite, path, source } = ask

  // Beside its place, under a name that is the file's own with an end made for this transfer.
  const part = ask.part ?? `${file}.athena-part-${randomBytes(6).toString('hex')}`

  const got = await get(client, [source, path, String(limit)], part, limit, options)

  const whole = got.size !== null && got.lines.includes('size:' + got.size) && got.written === got.size

  if (got.stopped || got.localFailed || !whole || got.lines.includes('toolarge')) {
    remove(part)
  }

  if (got.lines.includes('toolarge') && got.size !== null) {
    // The node measured it and sent none of it.
    return { limit_bytes: limit, size: got.size, status: 'too_large' }
  }

  if (got.localFailed) {
    return { status: 'local_failed' }
  }

  if (got.stopped === 'left') {
    return stoppedAs(got.stopped)
  }

  if (!whole) {
    const problem = stepProblem(got.lines)

    if (problem) {
      return { status: problem }
    }

    if (got.stopped) {
      return stoppedAs(got.stopped)
    }

    return { status: got.size === null ? 'connection_lost' : 'incomplete' }
  }

  try {
    onDisk(part)
    await options.beforeName?.(part)

    if (overwrite) {
      const there = lstatSync(file, { throwIfNoEntry: false })

      // Only a plain file is replaced: what came to stand there meanwhile is left alone.
      if (there && !there.isFile()) {
        remove(part)

        return { status: 'local_exists' }
      }

      renameSync(part, file)

      return {
        bytes: got.written,
        cluster_path: source,
        local_path: file,
        replaced: Boolean(there),
        status: 'downloaded'
      }
    }

    // Never over something: a link to the part under the file's name is made only when the name is free.
    try {
      linkSync(part, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        remove(part)

        return { status: 'local_exists' }
      }

      // A file system with no hard links: a copy that does not replace.
      copyFileSync(part, file, fsConstants.COPYFILE_EXCL)
    }

    remove(part)

    return { bytes: got.written, cluster_path: source, local_path: file, replaced: false, status: 'downloaded' }
  } catch (error) {
    remove(part)
    options.onLocalError?.((error as NodeJS.ErrnoException).code)

    return { status: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'local_exists' : 'local_failed' }
  }
}

export function hpcTransferOp(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>,
  options: HpcTransferOptions
): HpcSocketOp {
  const limit = options.maxBytes ?? HPC_TRANSFER_MAX_BYTES
  const homeDir = options.homeDir ?? os.homedir()

  const rules: HpcLocalRules = {
    homeDir,
    platform: options.platform ?? process.platform,
    protectedFolders: [...hpcProtectedLocalFolders(options.athenaDir, homeDir), ...(options.protectedFolders ?? [])]
  }

  const denied = () => options.deniedPaths?.() ?? []

  const refused = (code: HpcTransferRefusalCode, direction: HpcTransferDirection): HpcTransferResult => {
    options.onRefused?.({ code, subject: direction })

    return { code, message: HPC_TRANSFER_REFUSALS[code], status: 'refused' }
  }

  const upload = async (
    client: Client,
    request: Request,
    folders: HpcSessionFolders,
    signal: AbortSignal
  ): Promise<HpcTransferResult> => {
    const local = hpcLocalFile(request.localFolder, request.localPath, 'upload', rules)

    if ('code' in local) {
      return refused(local.code, 'upload')
    }

    if ('problem' in local) {
      return { status: local.problem }
    }

    // Measured before anything is sent: a file over the limit never leaves this computer.
    if (local.size > limit) {
      return { limit_bytes: limit, size: local.size, status: 'too_large' }
    }

    const path = hpcFilePath(request.clusterPath, folders.workingDirectory)

    if (!path) {
      return { status: 'bad_path' }
    }

    const resolved = await hpcResolve(client, 'follow', path, folders, RESOLVE_TIMEOUT_MS, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    const target = resolved.path

    if (deniedFolderOf(target, resolved.denied)) {
      return refused('denied_path', 'upload')
    }

    if (!resolved.write.some(root => insideFolder(target, root))) {
      return refused('outside_write_folders', 'upload')
    }

    if (resolved.write.some(root => insideFolder(target, `${root}/${HPC_ATHENA_FOLDER}`))) {
      return refused('athena_folder', 'upload')
    }

    return hpcUpload(
      client,
      { file: local.path, overwrite: request.overwrite, path, size: local.size, target },
      { signal, timeoutMs: options.transferTimeoutMs ?? TRANSFER_TIMEOUT_MS }
    )
  }

  const download = async (
    client: Client,
    request: Request,
    folders: HpcSessionFolders,
    signal: AbortSignal
  ): Promise<HpcTransferResult> => {
    const local = hpcLocalFile(request.localFolder, request.localPath, 'download', rules)

    if ('code' in local) {
      return refused(local.code, 'download')
    }

    if ('problem' in local) {
      return { status: local.problem }
    }

    if (local.exists && !request.overwrite) {
      return { status: 'local_exists' }
    }

    const path = hpcFilePath(request.clusterPath, folders.workingDirectory)

    if (!path) {
      return { status: 'bad_path' }
    }

    const resolved = await hpcResolve(client, 'follow', path, folders, RESOLVE_TIMEOUT_MS, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    const source = resolved.path

    // From anywhere the user's account may read (slice 48), but never from under a denied folder.
    if (deniedFolderOf(source, resolved.denied)) {
      return refused('denied_path', 'download')
    }

    return hpcDownload(
      client,
      { file: local.path, limit, overwrite: request.overwrite, path, source },
      { signal, timeoutMs: options.transferTimeoutMs ?? TRANSFER_TIMEOUT_MS }
    )
  }

  const act = async (request: Request, signal: AbortSignal): Promise<HpcTransferResult> => {
    const failure = await cluster.signInQuietly()
    const client = cluster.client

    if (failure === 'not_configured') {
      return { status: 'not_configured' }
    }

    // Asked before the connection: a chat with no session is told to propose one, whatever else is wrong.
    const folders = options.sessions.folders(hpcChatKey(options.athenaDir, request.chat))

    if (!folders) {
      return { status: 'session_required' }
    }

    if (failure || !client) {
      return { status: statusOf(failure ?? 'unreachable') }
    }

    return request.direction === 'upload'
      ? upload(client, request, folders, signal)
      : download(client, request, folders, signal)
  }

  return {
    deadlineMs: DEADLINE_MS,
    run: async (args, { signal }) => {
      const request = readArgs(args)

      const told = (outcome: string, bytes: null | number = null) =>
        options.record?.({
          bytes,
          chat: request.chat,
          clusterPath: request.clusterPath,
          direction: request.direction,
          localPath: request.localPath,
          outcome
        })

      try {
        const result = await act(request, signal)

        told(
          result.status === 'refused' ? `refused:${result.code}` : result.status,
          'bytes' in result ? result.bytes : null
        )

        return result
      } catch (error) {
        told('left')
        throw error
      }
    }
  }
}
