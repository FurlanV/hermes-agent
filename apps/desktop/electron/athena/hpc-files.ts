// Athena HPC cluster (F19 slices 22, 23, 25 and 48): the `files` operation of the local socket (hpc-socket.ts), which
// is what the agent's `hpc_files` tool does: list and read files on the cluster, write and delete them inside the
// folders of the chat's session, and restore what it deleted.
//
// - **Changes only inside the session's folders.** A write, a delete and a restore must end inside a write folder of
//   the session the user accepted for the chat (the working directory and its write folders);
//   hpc-agent-session-types.ts. The check is here in main, so a request written straight to the socket is held to
//   it too, and every action needs an accepted session, as `run` does.
// - **Reads anywhere the account may** (slice 48). A read and a listing are not held to the session's folders: the
//   cluster controls what the user's account may read, so it is not Athena's job to limit it. What is read goes to
//   the model, which is why the settings page and the session dialog tell the user to use a local model. Only the
//   denied folders below, and `..` in a path, still refuse a read or a listing.
// - **On the path the cluster resolves.** The login node works out where the path really is, every link followed
//   (hpc-files-node.ts `phys`), and where each write folder of the session and each denied folder really is, in one
//   step; main compares them. So a link inside a write folder that points outside is outside. `..` in a path is refused, not worked
//   out. A delete does not follow the last name: it moves a link, not what the link points at.
// - **Never under a denied folder** (slice 25). The signed client config names folders the agent is kept out of
//   (`hpc.denied_paths`, hpc-cluster-config.ts). Whatever the chat's session says, a path that ends in one, or
//   inside one, is refused (`denied_path`): to read, list, write, delete and restore. The check is on the resolved
//   path, and each denied folder is resolved by the node in the same step, so a link that leads into a denied
//   folder is refused, and so is a denied folder that is itself reached through a link. The list is read for every
//   request, so a config sync takes effect at once, also for a session that was accepted before. A folder above a
//   denied one may be a session's folder: what is under the denied one is still refused.
// - **The race main cannot close.** Between main's check and the step that acts, something on the cluster (the
//   agent's own shell, another program of the user's, a colleague with access to the folder) can swap a folder of
//   the path for a link. The step resolves the path again and does nothing when the answer changed, and a new file
//   is made so that a link put in its place is not written through; that narrows the gap to the moment between
//   the step's own check and its act. Closing it needs a file opened relative to a held folder, which a shell
//   script cannot do.
// - **What the folders are worth.** They fence this tool's changes, and slice 38's uploads. They do not fence the
//   shell: `hpc_run` can read and write whatever the user's own account can, and only a few of its commands are
//   checked by their text (hpc-deny-list.ts). The plan says so in "What the limits are worth".
// - Sizes are bounded. A read answers at most `HPC_FILES_MAX_READ_BYTES` from `offset` and says the file's size, so
//   the agent reads on; a file that is not text (a NUL byte, or not UTF-8) is said to be binary and not returned.
//   A write takes at most `HPC_FILES_MAX_WRITE_BYTES`, and does not replace a file unless asked (`overwrite`).
//   A listing is `ls -lA`, cut at `HPC_FILES_MAX_LIST_BYTES`.
// - The HPC password is taken out of what is returned (the content and the listing), as for a command's output.
// - **Delete moves to the trash** (slice 23): `<write folder>/.athena/trash/<time>-<random>/<name>`, in the write
//   folder the item is in, so it stays on its file system, is instant and can be restored. The folder also holds
//   `.athena-origin`, the path the item was deleted from. A delete that would have to copy (the item is on
//   another file system than its write folder: a mount inside it) is not done, and neither is one where a link
//   stands in place of the `.athena` folder or of the trash. `restore` puts an item back where
//   it was, when that is still inside the same write folder, and never over something that is there. `trash`
//   lists what is in the trash; `empty_trash` removes it for good, for every write folder of the session. The
//   agent's `empty_trash` shows the user a card first: that is the plugin's `pre_tool_call` hook, a guard against
//   mistakes that main cannot check (slice 06), so nothing here knows whether the card was shown. Nothing is
//   removed from the trash by age: it counts against the quota until it is emptied.
// - The file tool changes nothing inside a write folder's `.athena` folder (`athena_folder`): the trash is only
//   changed by `delete`, `restore` and `empty_trash`. It can be listed and read.
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records
//   it as a policy decision (hpc-refusal-record.ts): the rule and the action, never the path.
// - Each request is told to `HpcFilesOptions.record`, with the path and how it went and never with content: where
//   the list of what the agent did is written from (slices 37 and 44).

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcSessionFolders } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import {
  HPC_ATHENA_FOLDER,
  HPC_TRASH_FOLDER,
  HPC_TRASH_MAX_ITEMS,
  type HpcFilesAnswer,
  type HpcFilesFailure,
  hpcFilesStep,
  lineValue,
  pathValue
} from './hpc-files-node'
import { hpcChatKey } from './hpc-run'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'

/** The most bytes of a file one read answers, and how many it answers when the request does not say. */
export const HPC_FILES_MAX_READ_BYTES = 256 * 1024
export const HPC_FILES_READ_BYTES = 64 * 1024

/** The fewest bytes a read may ask for: a character is at most four, so a read always gets on. */
export const HPC_FILES_MIN_READ_BYTES = 4

/** The largest content one write takes, in bytes. */
export const HPC_FILES_MAX_WRITE_BYTES = 1024 * 1024

/** The most bytes of a listing that are answered. */
export const HPC_FILES_MAX_LIST_BYTES = 64 * 1024

/** The longest path taken, in bytes. */
export const HPC_FILES_MAX_PATH_BYTES = 4096

const MAX_CHAT_LENGTH = 256
const STEP_TIMEOUT_MS = 30_000
const DEADLINE_MS = 150_000

export type HpcFilesAction = 'delete' | 'empty_trash' | 'list' | 'read' | 'restore' | 'trash' | 'write'

const ACTIONS: readonly string[] = ['delete', 'empty_trash', 'list', 'read', 'restore', 'trash', 'write']

/**
 * The rule a request was refused under (slice 48 took away `outside_read_folders`: a read or a listing has no
 * folders to be outside of):
 * - `outside_write_folders`: a write, a delete or a restore that ends outside the session's write folders;
 * - `athena_folder`: a write or a delete inside a write folder's `.athena` folder;
 * - `session_folder`: a delete of one of the session's folders itself;
 * - `denied_path`: the path is a folder the signed client config keeps the agent out of, or is under one.
 */
export type HpcFilesRefusalCode = 'athena_folder' | 'denied_path' | 'outside_write_folders' | 'session_folder'

const AGAIN = 'Asking again, or giving the path another way, will not help.'

export const HPC_FILES_REFUSALS: Readonly<Record<HpcFilesRefusalCode, string>> = {
  denied_path: `Athena did not do this: the path is in a folder that your lab's administrator keeps Athena out of on the HPC cluster, also when a link leads there. ${AGAIN} Tell the user; naming the folder in a session will not help either.`,
  athena_folder: `Athena did not do this: the path is inside ".athena", the folder Athena keeps its own things in (the trash is there). The file tool only changes it with "delete", "restore" and "empty_trash". ${AGAIN}`,
  outside_write_folders: `Athena did not do this: the path is outside this session's write folders, also when a link leads there. Athena writes and deletes files only inside them. ${AGAIN} If the user wants this folder changed, propose a session that names it as a write folder.`,
  session_folder: `Athena did not do this: the path is one of this session's own folders, which the file tool does not delete. ${AGAIN}`
}

/** One item of the trash: where it is now, and where it was deleted from (null: the trash does not say). */
export interface HpcTrashItem {
  original_path: null | string
  trash_path: string
}

/** The `result` of a `files` request. A path in it is the physical one: where the cluster says the file is. */
export type HpcFilesResult =
  | {
      binary: boolean
      bytes: number
      content: string
      offset: number
      path: string
      size: number
      status: 'read'
      truncated: boolean
    }
  | { bytes: number; created: boolean; path: string; status: 'written' }
  | { code: HpcFilesRefusalCode; message: string; status: 'refused' }
  | { folders: number; kilobytes: number; status: 'emptied' }
  | { items: HpcTrashItem[]; kilobytes: number; more: boolean; status: 'trash' }
  | { listing: string; path: string; status: 'listed'; truncated: boolean }
  | { path: string; status: 'deleted' | 'restored'; trash_path: string }
  | { path?: string; status: HpcFilesProblem }
  | { status: Exclude<HpcStatusWord, 'connected'> }

/**
 * Why a request did nothing, when no rule refused it:
 * - `bad_path`: not a path the tool takes (empty, too long, a control character, or `..` in it);
 * - `unresolvable`: the cluster could not work out where the path is (a folder that cannot be entered, a loop of
 *   links);
 * - `changed`: the path led somewhere else when the step ran than when main checked it. Nothing was done;
 * - `not_found`, `is_folder` (a read or a write named a folder), `not_a_file` (neither a file nor a folder: a
 *   device, a pipe), `exists` (a write without `overwrite`, or a restore, found something there), `unreadable`;
 * - `other_filesystem`: the item is on another file system than its write folder, so the trash would have to copy;
 * - `not_in_trash`: a restore named a path that is not an item of the trash of a write folder, or the trash does
 *   not say where it came from;
 * - `too_large`: the content of a write is over the limit;
 * - `failed`: the cluster refused the step (permissions, a full quota);
 * - `timed_out`, `connection_lost`: the step gave no answer. It may or may not have been done;
 * - `session_required`: the user accepted no session for this chat.
 */
export type HpcFilesProblem =
  | 'bad_path'
  | 'changed'
  | 'connection_lost'
  | 'exists'
  | 'failed'
  | 'is_folder'
  | 'not_a_file'
  | 'not_found'
  | 'not_in_trash'
  | 'other_filesystem'
  | 'session_required'
  | 'timed_out'
  | 'too_large'
  | 'unreadable'
  | 'unresolvable'

/** What is said of one request: what was asked and how it went. Never content. */
export interface HpcFilesRecord {
  action: HpcFilesAction
  chat: null | string
  /** The answer's status, or `refused:<code>`. */
  outcome: string
  /** The path as it was asked for; null for an action that names none. */
  path: null | string
  /** Where a deleted item went, and where a restored one came from; else null. */
  trashPath: null | string
}

/** The sessions the user accepted (hpc-agent-session.ts), as the `files` operation asks them. */
export interface HpcFilesSessions {
  /** The folders of the chat's session (by the key of its shell); null when it has none. */
  folders: (key: string) => HpcSessionFolders | null
}

export interface HpcFilesOptions {
  /** `$HERMES_HOME/athena`: names the Profile, for the session of requests with no chat id. */
  athenaDir: string
  /** `hpc.denied_paths` as the signed client config says now: read for every request (default: none). */
  deniedPaths?: () => readonly string[]
  /** The time, for the name of a delete's folder in the trash (tests). */
  now?: () => Date
  /** Told of each refusal: where it is recorded as a policy decision. Never given the path. */
  onRefused?: (refusal: { code: HpcFilesRefusalCode; subject: HpcFilesAction }) => void
  /** Told of each request once it is answered. */
  record?: (entry: HpcFilesRecord) => void
  sessions: HpcFilesSessions
  /** How long each step on the login node may take, in ms. */
  stepTimeoutMs?: number
}

interface Request {
  action: HpcFilesAction
  chat: null | string
  content: Buffer | null
  maxBytes: number
  offset: number
  overwrite: boolean
  path: null | string
}

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(args: Record<string, unknown>): Request {
  const { action, content, overwrite, path } = args
  const chat = args.chat ?? null
  const offset = args.offset ?? 0
  const maxBytes = args.max_bytes ?? HPC_FILES_READ_BYTES

  const usable =
    typeof action === 'string' &&
    ACTIONS.includes(action) &&
    (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    (path === undefined || path === null || typeof path === 'string') &&
    (content === undefined || content === null || typeof content === 'string') &&
    (overwrite === undefined || typeof overwrite === 'boolean') &&
    Number.isSafeInteger(offset) &&
    (offset as number) >= 0 &&
    Number.isSafeInteger(maxBytes) &&
    (maxBytes as number) >= HPC_FILES_MIN_READ_BYTES &&
    (maxBytes as number) <= HPC_FILES_MAX_READ_BYTES &&
    // A write says what to write, and nothing else carries content.
    (action === 'write' ? typeof content === 'string' : content === undefined || content === null)

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    action: action as HpcFilesAction,
    chat: typeof chat === 'string' && chat !== '' ? chat : null,
    content: typeof content === 'string' ? Buffer.from(content, 'utf8') : null,
    maxBytes: maxBytes as number,
    offset: offset as number,
    overwrite: overwrite === true,
    path: typeof path === 'string' ? path : null
  }
}

/**
 * A path as the tool takes it: absolute (one that is not starts at the working directory), no doubled or trailing
 * `/`, `.` left out. Null for what it does not take: empty, too long, a control character, or `..`, which is
 * refused and not worked out.
 */
export function hpcFilePath(given: string, workingDirectory: string): null | string {
  const text = given.trim()

  // eslint-disable-next-line no-control-regex
  if (text === '' || Buffer.byteLength(text) > HPC_FILES_MAX_PATH_BYTES || /[\u0000-\u001f\u007f]/.test(text)) {
    return null
  }

  const parts = (text.startsWith('/') ? text : `${workingDirectory}/${text}`).split('/').filter(part => part !== '')

  if (parts.includes('..')) {
    return null
  }

  return `/${parts.filter(part => part !== '.').join('/')}`
}

/** A physical path as the node answered it, tidied; null when it is not one main works with. */
function physical(value: string | undefined): null | string {
  const text = value === undefined ? null : pathValue(value)

  // eslint-disable-next-line no-control-regex
  if (!text || !text.startsWith('/') || /[\u0000-\u001f\u007f]/.test(text)) {
    return null
  }

  return `/${text.split('/').filter(Boolean).join('/')}`
}

/** A delete's folder name in the trash: the time (UTC) and a random end, so two deletes never share one. */
const TRASH_STAMP = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/

const trashStamp = (now: Date): string =>
  `${now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`

const athenaFolder = (root: string): string => `${root}/${HPC_ATHENA_FOLDER}`
const trashFolder = (root: string): string => `${athenaFolder(root)}/${HPC_TRASH_FOLDER}`

/** Where a path, the session's write folders and the denied folders really are, as the node resolved them. */
export interface HpcResolved {
  /**
   * The folders the agent is kept out of: each as the config names it, and where the node says it really is when
   * that is somewhere else.
   */
  denied: string[]
  /** What is at the path: `missing` when nothing is. */
  kind: string
  /** Null: the node could not work it out. */
  path: null | string
  /** Each of the given write folders as it really is, in their order; null for one that could not be resolved. */
  placed: (null | string)[]
  /** The session's write folders that could be resolved. */
  write: string[]
}

/**
 * Ask the node where `path`, the session's write folders and the denied folders really are, every link followed
 * (with `nofollow`, all but the path's last name). One step, so the answers are of one moment.
 */
export async function hpcResolve(
  client: Client,
  mode: 'follow' | 'nofollow',
  path: string,
  folders: HpcSessionFolders,
  timeoutMs: number,
  denied: readonly string[] = []
): Promise<{ failure: HpcFilesFailure } | HpcResolved> {
  const answer = await hpcFilesStep(client, 'resolve', [mode, path, ...folders.write, ...denied], { timeoutMs })

  if ('failure' in answer) {
    return answer
  }

  // Cut short: nothing is decided on half an answer.
  if (!answer.lines.includes('done')) {
    return { failure: 'connection_lost' }
  }

  const resolved = answer.lines
    .filter(line => line.startsWith('folder:'))
    .map(line => physical(line.slice('folder:'.length)))

  if (resolved.length !== folders.write.length + denied.length) {
    return { failure: 'connection_lost' }
  }

  const known = (folder: null | string): folder is string => folder !== null

  return {
    // A denied folder the node could not resolve is still denied as the config names it.
    denied: [...new Set([...denied, ...resolved.slice(folders.write.length).filter(known)])],
    kind: lineValue(answer, 'kind') ?? 'missing',
    path: answer.lines.includes('unresolvable') ? null : physical(lineValue(answer, 'path')),
    placed: resolved.slice(0, folders.write.length),
    write: resolved.slice(0, folders.write.length).filter(known)
  }
}

/** The write folder a path is in: the deepest one. */
const rootOf = (path: string, roots: readonly string[]): null | string =>
  roots.filter(root => insideFolder(path, root)).sort((a, b) => b.length - a.length)[0] ?? null

/** A word the script answered with instead of doing the step, as the answer's status. */
function stepProblem(answer: HpcFilesAnswer): HpcFilesProblem | null {
  const words: Readonly<Record<string, HpcFilesProblem>> = {
    changed: 'changed',
    exists: 'exists',
    failed: 'failed',
    folder: 'is_folder',
    missing: 'not_found',
    notfile: 'not_a_file',
    otherfs: 'other_filesystem',
    unreadable: 'unreadable'
  }

  return answer.lines.map(line => words[line]).find(Boolean) ?? null
}

/** The start of bytes that is whole UTF-8 text, for bytes that may be cut inside a character at either end. */
export function wholeText(
  bytes: Buffer,
  cutAtStart: boolean,
  cutAtEnd: boolean
): { skipped: number; text: string } | null {
  let from = 0

  // A read that starts inside a character starts after it.
  while (cutAtStart && from < 3 && from < bytes.length && (bytes[from]! & 0xc0) === 0x80) {
    from += 1
  }

  for (let drop = 0; drop <= (cutAtEnd ? 3 : 0) && drop <= bytes.length - from; drop += 1) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(from, bytes.length - drop))

      return { skipped: from, text }
    } catch {
      // not text up to here: try without the last byte, which may be the start of a character that was cut
    }
  }

  return null
}

/** One item as the `trash` step names it: with what it is and its size on disk (null: the node did not say). */
export interface HpcTrashListed extends HpcTrashItem {
  /** When it was deleted, in ms: the time in the name of its delete's folder. Null when that is not one. */
  deleted_at: null | number
  kilobytes: null | number
  kind: 'file' | 'folder' | 'other'
}

/** When a delete's folder of the trash was made, from its name; null when the name is not one. */
function trashStampTime(stamp: string): null | number {
  const at = TRASH_STAMP.test(stamp)
    ? Date.parse(stamp.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z.*$/, '$1-$2-$3T$4:$5:$6Z'))
    : NaN

  return Number.isFinite(at) ? at : null
}

/** The items the `trash` step answered with, in its order. */
export function hpcTrashListing(answer: HpcFilesAnswer): HpcTrashListed[] {
  const items: HpcTrashListed[] = []

  for (const line of answer.lines) {
    const [word, item, origin, kind, size] = line.split(':')
    const trashPath = word === 'item' ? physical(item) : null

    if (trashPath) {
      const recorded = pathValue(origin ?? '')?.replace(/\n$/, '')
      const kilobytes = size ? Number(size) : NaN

      items.push({
        deleted_at: trashStampTime(trashPath.split('/').at(-2) ?? ''),
        kilobytes: Number.isSafeInteger(kilobytes) && kilobytes >= 0 ? kilobytes : null,
        kind: kind === 'file' || kind === 'folder' ? kind : 'other',
        original_path: recorded?.startsWith('/') ? hpcFilePath(recorded, '/') : null,
        trash_path: trashPath
      })
    }
  }

  return items
}

/** How a restore is run: how long each step may take, the denied folders now, and what a refusal answers. */
export interface HpcRestoreOptions {
  denied: readonly string[]
  refused: (code: HpcFilesRefusalCode) => HpcFilesResult
  timeoutMs: number
}

/**
 * Put an item of the trash back where it was deleted from. `path` names the item, and `folders.write` the folders
 * whose trash it may be in: the item must be `<one of them>/.athena/trash/<a delete's folder>/<name>` once every
 * link is followed, and the place the trash recorded must be inside that same folder, under no denied folder and
 * not in its `.athena` folder. Never over something that is there. The file tool's `restore`, and the HPC page's
 * (hpc-trash.ts), are both this.
 */
export async function hpcRestoreFromTrash(
  client: Client,
  path: string,
  folders: HpcSessionFolders,
  options: HpcRestoreOptions
): Promise<HpcFilesResult> {
  const { denied, refused, timeoutMs } = options

  const item = await hpcResolve(client, 'nofollow', path, folders, timeoutMs, denied)

  if ('failure' in item) {
    return { status: item.failure }
  }

  if (!item.path) {
    return { status: 'unresolvable' }
  }

  if (deniedFolderOf(item.path, item.denied)) {
    return refused('denied_path')
  }

  // An item of the trash is `<write folder>/.athena/trash/<a delete's folder>/<name>`, and nothing else is.
  const root = item.write.find(candidate => {
    const [stamp, name, ...more] = item.path!.startsWith(`${trashFolder(candidate)}/`)
      ? item.path!.slice(trashFolder(candidate).length + 1).split('/')
      : []

    return stamp !== undefined && TRASH_STAMP.test(stamp) && Boolean(name) && more.length === 0
  })

  if (!root) {
    // A path outside the write folders is refused as one; a path inside them that is no item is just not one.
    return item.write.some(candidate => insideFolder(item.path!, candidate))
      ? { path: item.path, status: 'not_in_trash' }
      : refused('outside_write_folders')
  }

  const told = await hpcFilesStep(client, 'origin', [item.path, path], { timeoutMs })

  if ('failure' in told) {
    return { status: told.failure }
  }

  const problem = stepProblem(told)

  if (problem) {
    return { path: item.path, status: problem }
  }

  // What the trash says is a file on the cluster, which anything there can write: it is a path to check like any
  // other, and no more.
  const recorded = pathValue(lineValue(told, 'origin') ?? '')?.replace(/\n$/, '')
  const origin = recorded?.startsWith('/') ? hpcFilePath(recorded, '/') : null

  if (!origin) {
    return { path: item.path, status: 'not_in_trash' }
  }

  const target = await hpcResolve(client, 'nofollow', origin, folders, timeoutMs, denied)

  if ('failure' in target) {
    return { status: target.failure }
  }

  if (!target.path) {
    return { status: 'unresolvable' }
  }

  if (deniedFolderOf(target.path, target.denied)) {
    return refused('denied_path')
  }

  // Back into the write folder it came from: the trash and the place are then on one file system.
  if (!insideFolder(target.path, root) || target.path === root) {
    return refused('outside_write_folders')
  }

  if (insideFolder(target.path, athenaFolder(root))) {
    return refused('athena_folder')
  }

  const answer = await hpcFilesStep(client, 'restore', [item.path, path, target.path, origin], { timeoutMs })

  if ('failure' in answer) {
    return { status: answer.failure }
  }

  if (!answer.lines.includes('restored')) {
    return { path: target.path, status: stepProblem(answer) ?? 'failed' }
  }

  return { path: target.path, status: 'restored', trash_path: item.path }
}

export function hpcFilesOp(
  cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>,
  options: HpcFilesOptions
): HpcSocketOp {
  const timeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS
  const now = options.now ?? (() => new Date())
  const denied = () => options.deniedPaths?.() ?? []

  const refused = (code: HpcFilesRefusalCode, action: HpcFilesAction): HpcFilesResult => {
    options.onRefused?.({ code, subject: action })

    return { code, message: HPC_FILES_REFUSALS[code], status: 'refused' }
  }

  /** What stands in the way of changing `path`, by the rules; null when nothing does. */
  const writeRefusal = (path: string, resolved: HpcResolved): HpcFilesRefusalCode | null => {
    if (deniedFolderOf(path, resolved.denied)) {
      return 'denied_path'
    }

    if (!resolved.write.some(root => insideFolder(path, root))) {
      return 'outside_write_folders'
    }

    return resolved.write.some(root => insideFolder(path, athenaFolder(root))) ? 'athena_folder' : null
  }

  const list = async (client: Client, path: string, folders: HpcSessionFolders): Promise<HpcFilesResult> => {
    const resolved = await hpcResolve(client, 'follow', path, folders, timeoutMs, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    // Anywhere the user's account may list (slice 48), but never under a denied folder.
    if (deniedFolderOf(resolved.path, resolved.denied)) {
      return refused('denied_path', 'list')
    }

    const limit = HPC_FILES_MAX_LIST_BYTES

    const answer = await hpcFilesStep(client, 'list', [resolved.path, path, String(limit + 1)], {
      maxBytes: 2 * limit,
      timeoutMs
    })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const problem = stepProblem(answer)

    if (problem || !answer.payload) {
      return { path: resolved.path, status: problem ?? 'failed' }
    }

    const truncated = answer.payload.length > limit
    const text = answer.payload.subarray(0, limit).toString('utf8')

    return { listing: cluster.scrubber().text(text), path: resolved.path, status: 'listed', truncated }
  }

  const read = async (
    client: Client,
    path: string,
    folders: HpcSessionFolders,
    request: Request
  ): Promise<HpcFilesResult> => {
    const resolved = await hpcResolve(client, 'follow', path, folders, timeoutMs, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    // Anywhere the user's account may read (slice 48), but never under a denied folder.
    if (deniedFolderOf(resolved.path, resolved.denied)) {
      return refused('denied_path', 'read')
    }

    const answer = await hpcFilesStep(
      client,
      'read',
      [resolved.path, path, String(request.offset), String(request.maxBytes)],
      { maxBytes: 2 * request.maxBytes + 4096, timeoutMs }
    )

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const problem = stepProblem(answer)
    const size = Number(lineValue(answer, 'size'))

    if (problem || !answer.payload || !Number.isSafeInteger(size)) {
      return { path: resolved.path, status: problem ?? 'failed' }
    }

    const bytes = answer.payload.subarray(0, request.maxBytes)
    const cutAtEnd = request.offset + bytes.length < size
    const whole = bytes.includes(0) ? null : wholeText(bytes, request.offset > 0, cutAtEnd)
    const common = { path: resolved.path, size, status: 'read' as const }

    if (!whole) {
      // Not text: nothing of it is returned, and the agent is told so.
      return { ...common, binary: true, bytes: 0, content: '', offset: request.offset, truncated: false }
    }

    const offset = request.offset + whole.skipped
    const length = Buffer.byteLength(whole.text)

    return {
      ...common,
      binary: false,
      bytes: length,
      content: cluster.scrubber().text(whole.text),
      offset,
      truncated: offset + length < size
    }
  }

  const write = async (
    client: Client,
    path: string,
    folders: HpcSessionFolders,
    request: Request
  ): Promise<HpcFilesResult> => {
    const content = request.content ?? Buffer.alloc(0)

    if (content.length > HPC_FILES_MAX_WRITE_BYTES) {
      return { status: 'too_large' }
    }

    const resolved = await hpcResolve(client, 'follow', path, folders, timeoutMs, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    const refusal = writeRefusal(resolved.path, resolved)

    if (refusal) {
      return refused(refusal, 'write')
    }

    const answer = await hpcFilesStep(client, 'write', [resolved.path, path, request.overwrite ? '1' : '0'], {
      input: content,
      timeoutMs
    })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const written = lineValue(answer, 'written')

    if (written === undefined) {
      return { path: resolved.path, status: stepProblem(answer) ?? 'failed' }
    }

    return { bytes: content.length, created: written === '0', path: resolved.path, status: 'written' }
  }

  const remove = async (client: Client, path: string, folders: HpcSessionFolders): Promise<HpcFilesResult> => {
    const resolved = await hpcResolve(client, 'nofollow', path, folders, timeoutMs, denied())

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    const refusal = writeRefusal(resolved.path, resolved)

    if (refusal) {
      return refused(refusal, 'delete')
    }

    if (resolved.write.includes(resolved.path)) {
      return refused('session_folder', 'delete')
    }

    const root = rootOf(resolved.path, resolved.write)!
    const answer = await hpcFilesStep(client, 'delete', [resolved.path, path, root, trashStamp(now())], { timeoutMs })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    const trashed = physical(lineValue(answer, 'trashed'))

    if (!trashed) {
      return { path: resolved.path, status: stepProblem(answer) ?? 'failed' }
    }

    return { path: resolved.path, status: 'deleted', trash_path: trashed }
  }

  /** The session's write folders, where the cluster says they are: the trash is in each. */
  const writeRoots = async (
    client: Client,
    folders: HpcSessionFolders
  ): Promise<{ failure: HpcFilesFailure } | string[]> => {
    const resolved = await hpcResolve(client, 'follow', folders.workingDirectory, folders, timeoutMs)

    return 'failure' in resolved ? resolved : [...new Set(resolved.write)]
  }

  const trash = async (client: Client, folders: HpcSessionFolders, empty: boolean): Promise<HpcFilesResult> => {
    const roots = await writeRoots(client, folders)

    if ('failure' in roots) {
      return { status: roots.failure }
    }

    const answer = empty
      ? await hpcFilesStep(client, 'empty', roots, { timeoutMs })
      : await hpcFilesStep(client, 'trash', [String(HPC_TRASH_MAX_ITEMS), ...roots], {
          maxBytes: 4 * 1024 * 1024,
          timeoutMs
        })

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    if (!answer.lines.includes('done')) {
      return { status: 'connection_lost' }
    }

    const sizes = answer.lines
      .filter(line => line.startsWith('size:'))
      .map(line => Number(line.slice('size:'.length)))
      .filter(size => Number.isSafeInteger(size) && size >= 0)

    const kilobytes = sizes.reduce((sum, size) => sum + size, 0)

    if (empty) {
      return { folders: sizes.length, kilobytes, status: 'emptied' }
    }

    const items = hpcTrashListing(answer).map(({ original_path, trash_path }) => ({ original_path, trash_path }))

    return { items, kilobytes, more: answer.lines.includes('more'), status: 'trash' }
  }

  const act = async (request: Request): Promise<HpcFilesResult> => {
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

    if (request.action === 'trash' || request.action === 'empty_trash') {
      return trash(client, folders, request.action === 'empty_trash')
    }

    // A listing with no path is of the working directory; every other action names its path.
    const path = hpcFilePath(
      request.path ?? (request.action === 'list' ? folders.workingDirectory : ''),
      folders.workingDirectory
    )

    if (!path) {
      return { status: 'bad_path' }
    }

    switch (request.action) {
      case 'delete':
        return remove(client, path, folders)

      case 'list':
        return list(client, path, folders)

      case 'read':
        return read(client, path, folders, request)

      case 'restore':
        return hpcRestoreFromTrash(client, path, folders, {
          denied: denied(),
          refused: code => refused(code, 'restore'),
          timeoutMs
        })

      case 'write':
        return write(client, path, folders, request)
    }
  }

  return {
    deadlineMs: DEADLINE_MS,
    run: async args => {
      const request = readArgs(args)

      const told = (outcome: string, trashPath: null | string = null) =>
        options.record?.({ action: request.action, chat: request.chat, outcome, path: request.path, trashPath })

      try {
        const result = await act(request)

        told(
          result.status === 'refused' ? `refused:${result.code}` : result.status,
          'trash_path' in result ? result.trash_path : null
        )

        return result
      } catch (error) {
        told('failed')
        throw error
      }
    }
  }
}

// F28 slice 25: the Expedition trash names a delete's folder as this one does (expedition-files.ts).
export { TRASH_STAMP as HPC_TRASH_STAMP, trashStamp as hpcTrashStamp, trashStampTime as hpcTrashStampTime }
