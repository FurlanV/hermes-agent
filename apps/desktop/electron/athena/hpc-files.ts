// Athena HPC cluster (F19 slice 22): the `files` operation of the local socket (hpc-socket.ts), which is what the
// agent's `hpc_files` tool does: list, read and write files on the cluster, inside the folders of the chat's
// session.
//
// - **Only inside the session's folders.** A write must end inside a write folder of the
//   session the user accepted for the chat (the working directory and its write folders), a read and a listing
//   inside a read folder (the write folders and its read folders); hpc-agent-session-types.ts. The read limit is a
//   data-privacy rule: what is read goes to the model and the capture queue. The check is here in main, so a
//   request written straight to the socket is held to it too, and it needs an accepted session, as `run` does.
// - **On the path the cluster resolves.** The login node works out where the path really is, every link followed
//   (hpc-files-node.ts `phys`), and where each folder of the session really is, in one step; main compares the
//   two. So a link inside a write folder that points outside is outside. `..` in a path is refused, not worked
//   out.
// - **The race main cannot close.** Between main's check and the step that acts, something on the cluster (the
//   agent's own shell, another program of the user's, a colleague with access to the folder) can swap a folder of
//   the path for a link. The step resolves the path again and does nothing when the answer changed, and a new file
//   is made so that a link put in its place is not written through; that narrows the gap to the moment between
//   the step's own check and its act. Closing it needs a file opened relative to a held folder, which a shell
//   script cannot do.
// - **What the folders are worth.** They fence this tool, and slice 38's file transfer. They do not fence the
//   shell: `hpc_run` can read and write whatever the user's own account can, and only a few of its commands are
//   checked by their text (hpc-deny-list.ts). The plan says so in "What the limits are worth".
// - Sizes are bounded. A read answers at most `HPC_FILES_MAX_READ_BYTES` from `offset` and says the file's size, so
//   the agent reads on; a file that is not text (a NUL byte, or not UTF-8) is said to be binary and not returned.
//   A write takes at most `HPC_FILES_MAX_WRITE_BYTES`, and does not replace a file unless asked (`overwrite`).
//   A listing is `ls -lA`, cut at `HPC_FILES_MAX_LIST_BYTES`.
// - The HPC password is taken out of what is returned (the content and the listing), as for a command's output.
// - The file tool writes nothing inside a write folder's `.athena` folder (`athena_folder`), where Athena keeps its
//   own things on the cluster. It can be listed and read.
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records
//   it as a policy decision (hpc-refusal-record.ts): the rule and the action, never the path.
// - Each request is told to `HpcFilesOptions.record`, with the path and how it went and never with content: where
//   the list of what the agent did is written from (slices 37 and 44).

import type { Client } from 'ssh2'

import type { HpcSessionFolders } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { insideFolder } from './hpc-cluster-types'
import {
  HPC_ATHENA_FOLDER,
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

export type HpcFilesAction = 'list' | 'read' | 'write'

const ACTIONS: readonly string[] = ['list', 'read', 'write']

/**
 * The rule a request was refused under:
 * - `outside_write_folders`: a write that ends outside the session's write folders;
 * - `outside_read_folders`: a read or a listing outside its read folders;
 * - `athena_folder`: a write inside a write folder's `.athena` folder.
 */
export type HpcFilesRefusalCode = 'athena_folder' | 'outside_read_folders' | 'outside_write_folders'

const AGAIN = 'Asking again, or giving the path another way, will not help.'

export const HPC_FILES_REFUSALS: Readonly<Record<HpcFilesRefusalCode, string>> = {
  athena_folder: `Athena did not do this: the path is inside ".athena", the folder Athena keeps its own things in. The file tool does not write there. ${AGAIN}`,
  outside_read_folders: `Athena did not do this: the path is outside this session's read folders, also when a link leads there. Athena reads files only inside them, because what is read goes to the model. ${AGAIN} If the user wants this folder read, propose a session that names it as a read folder.`,
  outside_write_folders: `Athena did not do this: the path is outside this session's write folders, also when a link leads there. Athena writes files only inside them. ${AGAIN} If the user wants this folder changed, propose a session that names it as a write folder.`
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
  | { listing: string; path: string; status: 'listed'; truncated: boolean }
  | { path?: string; status: HpcFilesProblem }
  | { status: Exclude<HpcStatusWord, 'connected'> }

/**
 * Why a request did nothing, when no rule refused it:
 * - `bad_path`: not a path the tool takes (empty, too long, a control character, or `..` in it);
 * - `unresolvable`: the cluster could not work out where the path is (a folder that cannot be entered, a loop of
 *   links);
 * - `changed`: the path led somewhere else when the step ran than when main checked it. Nothing was done;
 * - `not_found`, `is_folder` (a read or a write named a folder), `not_a_file` (neither a file nor a folder: a
 *   device, a pipe), `exists` (a write without `overwrite` found something there), `unreadable`;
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
  /** The path as it was asked for; null when the request named none. */
  path: null | string
}

/** The sessions the user accepted (hpc-agent-session.ts), as the `files` operation asks them. */
export interface HpcFilesSessions {
  /** The folders of the chat's session (by the key of its shell); null when it has none. */
  folders: (key: string) => HpcSessionFolders | null
}

export interface HpcFilesOptions {
  /** `$HERMES_HOME/athena`: names the Profile, for the session of requests with no chat id. */
  athenaDir: string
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

const athenaFolder = (root: string): string => `${root}/${HPC_ATHENA_FOLDER}`

/** Where a path and the session's folders really are, as the node resolved them in one step. */
interface Resolved {
  /** What is at the path: `missing` when nothing is. */
  kind: string
  /** Null: the node could not work it out. */
  path: null | string
  /** The session's read folders that could be resolved: the write folders among them. */
  read: string[]
  write: string[]
}

async function resolve(
  client: Client,
  mode: 'follow' | 'nofollow',
  path: string,
  folders: HpcSessionFolders,
  timeoutMs: number
): Promise<{ failure: HpcFilesFailure } | Resolved> {
  const answer = await hpcFilesStep(client, 'resolve', [mode, path, ...folders.read], { timeoutMs })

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

  if (resolved.length !== folders.read.length) {
    return { failure: 'connection_lost' }
  }

  const known = (folder: null | string): folder is string => folder !== null

  return {
    kind: lineValue(answer, 'kind') ?? 'missing',
    path: answer.lines.includes('unresolvable') ? null : physical(lineValue(answer, 'path')),
    read: resolved.filter(known),
    // The read folders start with the write folders, in their order (`hpcReadFolders`).
    write: resolved.slice(0, folders.write.length).filter(known)
  }
}

/** A word the script answered with instead of doing the step, as the answer's status. */
function stepProblem(answer: HpcFilesAnswer): HpcFilesProblem | null {
  const words: Readonly<Record<string, HpcFilesProblem>> = {
    changed: 'changed',
    exists: 'exists',
    failed: 'failed',
    folder: 'is_folder',
    missing: 'not_found',
    notfile: 'not_a_file',
    unreadable: 'unreadable'
  }

  return answer.lines.map(line => words[line]).find(Boolean) ?? null
}

/** The start of bytes that is whole UTF-8 text, for bytes that may be cut inside a character at either end. */
function wholeText(bytes: Buffer, cutAtStart: boolean, cutAtEnd: boolean): { skipped: number; text: string } | null {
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

export function hpcFilesOp(
  cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>,
  options: HpcFilesOptions
): HpcSocketOp {
  const timeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS

  const refused = (code: HpcFilesRefusalCode, action: HpcFilesAction): HpcFilesResult => {
    options.onRefused?.({ code, subject: action })

    return { code, message: HPC_FILES_REFUSALS[code], status: 'refused' }
  }

  /** What stands in the way of changing `path`, by the rules; null when nothing does. */
  const writeRefusal = (path: string, resolved: Resolved): HpcFilesRefusalCode | null => {
    if (!resolved.write.some(root => insideFolder(path, root))) {
      return 'outside_write_folders'
    }

    return resolved.write.some(root => insideFolder(path, athenaFolder(root))) ? 'athena_folder' : null
  }

  const list = async (client: Client, path: string, folders: HpcSessionFolders): Promise<HpcFilesResult> => {
    const resolved = await resolve(client, 'follow', path, folders, timeoutMs)

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    if (!resolved.read.some(root => insideFolder(resolved.path!, root))) {
      return refused('outside_read_folders', 'list')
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
    const resolved = await resolve(client, 'follow', path, folders, timeoutMs)

    if ('failure' in resolved) {
      return { status: resolved.failure }
    }

    if (!resolved.path) {
      return { status: 'unresolvable' }
    }

    if (!resolved.read.some(root => insideFolder(resolved.path!, root))) {
      return refused('outside_read_folders', 'read')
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

    const resolved = await resolve(client, 'follow', path, folders, timeoutMs)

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

    // A listing with no path is of the working directory; every other action names its path.
    const path = hpcFilePath(
      request.path ?? (request.action === 'list' ? folders.workingDirectory : ''),
      folders.workingDirectory
    )

    if (!path) {
      return { status: 'bad_path' }
    }

    switch (request.action) {
      case 'list':
        return list(client, path, folders)

      case 'read':
        return read(client, path, folders, request)

      case 'write':
        return write(client, path, folders, request)
    }
  }

  return {
    deadlineMs: DEADLINE_MS,
    run: async args => {
      const request = readArgs(args)

      const told = (outcome: string) =>
        options.record?.({ action: request.action, chat: request.chat, outcome, path: request.path })

      try {
        const result = await act(request)

        told(result.status === 'refused' ? `refused:${result.code}` : result.status)

        return result
      } catch (error) {
        told('failed')
        throw error
      }
    }
  }
}
