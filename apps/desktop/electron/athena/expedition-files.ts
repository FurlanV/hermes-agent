// Athena Expedition (F28 slice 23, design E): the file operations of the Expedition socket, which are what the agent's
// `expedition_files` tool does in the project of the chat's session (athena `client/athena_expedition`,
// `tools.files`). The twin of the HPC's `files` operation (hpc-files.ts), over the workbench's file calls instead of a
// shell on the login node.
//
// - **One operation per action**, each with its own level and session need (expedition-socket.ts): `files_list` and
//   `files_read` need level `read` and a session the user may read; `files_write` (slice 24), `files_delete` and
//   `files_restore` (slice 25) need level `full` and a session the user may write. The tool is one, `expedition_files`,
//   as `hpc_files` is.
// - **Only inside the session's project.** The agent never names the project: main builds every request from the
//   project the user accepted for the chat (`call.session`, expedition-agent-session.ts) and the path the agent gave,
//   relative to the project's own folder (`/home/cdsw` on the workbench). A path that leaves the project is refused
//   before anything is sent (`outside_project`): an absolute path, `..` anywhere in it, a home (`~`) or a drive.
//   So is a request that names another project than the session's (`other_project`): the tool takes the session's
//   id at most, to make sure. A path the workbench's paths cannot carry (a control character, `\`, `?`, `#`, `%`, `:`,
//   too long) is `bad_path`. The closed list checks every value again (expedition-http.ts `EXPEDITION_PARAMETERS`).
// - **`.athena` is closed.** `<project>/.athena` is where Athena keeps its own things (the trash, a run's output). The
//   file tool neither lists nor reads anything in it (`athena_folder`); a listing of the project's folder names it
//   with `closed: true`.
// - **A listing** is one folder, never a tree (`GET .../files/{path}`; the project's folder is `listRootFiles`): each
//   item's name, its path in the project, whether it is a file or a folder, and a file's size. Nothing else of an
//   item is passed on. At most `EXPEDITION_FILES_MAX_LIST_ITEMS` items, sorted by path; `truncated` says there were
//   more.
// - **A read** is `POST .../files/{path}:download`, cut at `max_bytes` (at most `EXPEDITION_FILES_MAX_READ_BYTES`)
//   while the bytes arrive (expedition-http.ts `expeditionDownload`): the answer says so (`truncated`), with the size
//   the workbench announced when it did. The workbench gives no range, so a read always starts at the file's start.
//   A file that is not text (a NUL byte, or not UTF-8) is said to be binary and not returned, as the HPC's.
// - **The key is taken out** of what is read and of the names of a listing (`Expedition.scrubber`, the HPC's
//   `HpcScrubber`): a file that holds the key comes back with `[removed by Athena]` in its place. The cut is made
//   first, and an end of the bytes that could be the start of the key is dropped, so a key cut in two by the cap is
//   not passed on in part either.
// - **A write** (slice 24) is the multipart upload (`POST .../files`, the part's name the path), of text, at most
//   `EXPEDITION_FILES_MAX_WRITE_BYTES`. The specification does not say what an upload over a file that exists does,
//   so main lists the folder first: a folder at the path is `is_folder`, and the answer says whether the file is new
//   (`created`). A file that exists is written over: **the user is asked first on a hermes approval card**, which the
//   plugin's `pre_tool_call` hook shows when `files_ask` answers `ask` (main lists the folder for it too). The card
//   is hermes's: main never hears of it and cannot tell a write the user accepted from one that never had a card (a
//   request written straight to the socket, hermes set to skip cards). It guards against the model's mistakes; it is
//   not a boundary. The level, the session's permission, the project and `.athena` are, and main checks those.
// - **Delete moves to the trash** (slice 25, decision 8), as `hpc_files` does: `<project>/.athena/trash/<time>-<random>/
//   <name>`, a delete's own folder named as the HPC's (`hpcTrashStamp`), which also holds `.athena-origin`, the path
//   the item was deleted from in the project, one line. The record is uploaded first (which makes the folder), then
//   the item is moved there with `renameFile` (`PATCH .../files/{path}` with the new `path`). The agent's delete never
//   sends `DELETE`: nothing is removed by the agent. The user is asked first on a hermes approval card, each time
//   (`files_ask` says what is at the path); as for a write, the card is not a boundary. A move that fails after the
//   record was written leaves a delete's folder with only its record, which the trash (slice 26) shows as nothing and
//   "Empty trash" removes.
// - **Restore** (`files_restore`, `trash_path`) puts an item of the trash back where its record says, never where the
//   request says: `trash_path` must be `.athena/trash/<a delete's folder>/<name>`, the record is read and checked
//   like any path the agent gave (inside the project, not in `.athena`), and nothing is moved over something that is
//   there again (`exists`): main looks first, and the stand-in's rename refuses a place that is taken. The record
//   stays (Athena sends no delete but "Empty trash"'s): the folder then shows as nothing.
// - **No tool call and no socket message empties the trash.** The one `DELETE` on the closed list (a path under
//   `.athena/trash/`) is the user's "Empty trash" in the window (slice 26), and no operation here sends it.
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records it
//   as a policy decision with surface `expedition` (expedition-level.ts): the rule and the action, never the path.
// - A call that got no answer the tool can use is one word of expedition-call.ts (`not_configured`, `no_key`,
//   `key_refused`, `unreachable`, `not_permitted`, `not_found`, `workbench_error`); nothing the workbench said is
//   passed on.

import type { Expedition } from './expedition'
import type { ExpeditionAcceptedSession, ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, expeditionOpDownload, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import type { ExpeditionQuestion } from './expedition-socket'
import {
  HPC_FILES_MAX_READ_BYTES,
  HPC_FILES_MAX_WRITE_BYTES,
  HPC_FILES_MIN_READ_BYTES,
  HPC_FILES_READ_BYTES,
  HPC_TRASH_STAMP,
  hpcTrashStamp,
  wholeText
} from './hpc-files'
import { HPC_ATHENA_FOLDER, HPC_TRASH_FOLDER, HPC_TRASH_ORIGIN_FILE } from './hpc-files-node'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import type { ProjectQuestion } from './project-ask-types'

/** The folder of a project where Athena keeps its own things: closed to the file tool. */
export const EXPEDITION_ATHENA_FOLDER = HPC_ATHENA_FOLDER

/** The most bytes of a file one read answers, how many it answers when the request does not say, and the fewest. */
export const EXPEDITION_FILES_MAX_READ_BYTES = HPC_FILES_MAX_READ_BYTES
export const EXPEDITION_FILES_READ_BYTES = HPC_FILES_READ_BYTES
export const EXPEDITION_FILES_MIN_READ_BYTES = HPC_FILES_MIN_READ_BYTES

/** The project's trash (slice 25): one folder per delete, named as the HPC's, the only place a delete moves to. */
export const EXPEDITION_TRASH_FOLDER = `${HPC_ATHENA_FOLDER}/${HPC_TRASH_FOLDER}`

/** In a delete's folder of the trash: where the item was in the project, one line (the HPC's name). */
export const EXPEDITION_TRASH_ORIGIN_FILE = HPC_TRASH_ORIGIN_FILE

/** The most bytes of a trash record that are read: a path and its line's end. */
const ORIGIN_MAX_BYTES = 4097

/** The largest content one write takes, in bytes (the HPC's). */
export const EXPEDITION_FILES_MAX_WRITE_BYTES = HPC_FILES_MAX_WRITE_BYTES

/** The most items of a folder one listing answers. */
export const EXPEDITION_FILES_MAX_LIST_ITEMS = 500

/** The longest path taken, in bytes (the closed list's own limit). */
export const EXPEDITION_FILES_MAX_PATH_BYTES = 4096

/** How long a listing or a read may take: one call of 30 s at most (expedition-http.ts), with room. */
const ONE_CALL_DEADLINE_MS = 60_000

/** How long a write may take: the folder's listing, then the upload. */
const TWO_CALLS_DEADLINE_MS = 90_000

/** How long a delete or a restore may take: three or four calls (30 s at most each), with room. */
const MOVE_DEADLINE_MS = 150_000

/**
 * The question of the plugin's hook (`files_ask`) answers well within the hook's own wait for the Desktop (5 s
 * without a word, athena `ASK_TIMEOUTS`): its one listing gets `ASK_CALL_MS`.
 */
const ASK_DEADLINE_MS = 5000
const ASK_CALL_MS = 4000

const MAX_CHAT_LENGTH = 256

/** How much of a text is given to the question before it is written: it shows less (project-asks.ts). */
const SHOWN_BYTES = 8192

export type ExpeditionFilesAction = 'delete' | 'list' | 'read' | 'restore' | 'write'

/** The actions the plugin's hook asks about before it lets a call run (`files_ask`). */
export type ExpeditionFilesAsked = 'delete' | 'write'

/**
 * The rule a request was refused under:
 * - `outside_project`: the path leaves the session's project (absolute, `..`, a home, a drive);
 * - `other_project`: the request names a project that is not the session's;
 * - `athena_folder`: the path is in the project's `.athena` folder.
 */
export type ExpeditionFilesRefusalCode = 'athena_folder' | 'other_project' | 'outside_project'

const AGAIN = 'Asking again, or giving the path another way, will not help.'

export const EXPEDITION_FILES_REFUSALS: Readonly<Record<ExpeditionFilesRefusalCode, string>> = {
  athena_folder: `Athena did not do this: the path is inside ".athena", the folder of the project where Athena keeps its own things (the trash is there). The file tool does not list, read, write or delete anything in it. ${AGAIN}`,
  other_project: `Athena did not do this: the request names another project than this chat's Expedition session. The file tool works only in the session's project. ${AGAIN} If the user wants another project, propose a session there.`,
  outside_project: `Athena did not do this: the path leaves the session's project. Give a path relative to the project's own folder, such as "scripts/run.py", with no "/" at the start and no "..". ${AGAIN}`
}

/** One item of a folder, as the agent is told it. */
export interface ExpeditionFileItem {
  /** True for the project's `.athena` folder: the file tool does not go into it. */
  closed?: true
  kind: 'file' | 'folder'
  name: string
  /** The item's path in the project, as the file tool takes it. */
  path: string
  /** A file's size in bytes; null for a folder, or when the workbench did not say. */
  size: null | number
}

/**
 * Why a request did nothing, when no rule refused it and no call failed:
 * - `bad_path`: not a path the tool takes (empty where one is needed, a control character, a character the
 *   workbench's paths cannot carry, too long; for a write also `"`, which an upload's part cannot name);
 * - `is_folder`: a write named a folder;
 * - `too_large`: the content of a write is over the limit;
 * - `exists` (slice 25): a restore found something at the place the item came from: nothing was moved;
 * - `not_in_trash`: a restore named a path that is not an item of the trash, or whose record does not say where it
 *   came from (or says a place the file tool does not take);
 * - `session_required`: no session was given (the socket's gate answers it first; this is the operation's own).
 */
export type ExpeditionFilesProblem =
  'bad_path' | 'exists' | 'is_folder' | 'not_in_trash' | 'session_required' | 'too_large'

/** The `result` of a file request. */
export type ExpeditionFilesResult =
  | {
      binary: boolean
      bytes: number
      content: string
      path: string
      size: null | number
      status: 'read'
      truncated: boolean
    }
  | { code: ExpeditionFilesRefusalCode; message: string; status: 'refused' }
  | { bytes: number; created: boolean; path: string; status: 'written' }
  | { path: string; status: 'deleted' | 'restored'; trash_path: string }
  | { items: ExpeditionFileItem[]; path: string; status: 'listed'; truncated: boolean }
  | { path?: string; status: ExpeditionCallFailure | ExpeditionFilesProblem }

/**
 * The `result` of a `files_ask` request, the question of the plugin's hook before a call runs:
 * - `ask`: the user is asked first on a card (a write over a file that exists; a delete of what is there, with its
 *   `kind`), naming the project;
 * - `go`: nothing to ask (a new file; or the call will be refused or fail by itself, and nothing will be done);
 * - `unchecked`: main could not find out (the workbench did not answer in time): the hook asks, to be safe.
 */
export type ExpeditionFilesAskResult =
  { kind?: 'file' | 'folder'; project_name: string; status: 'ask' } | { status: 'go' } | { status: 'unchecked' }

// eslint-disable-next-line no-control-regex -- the point: a control character is refused.
const CONTROL = /[\u0000-\u001f\u007f]/

/** What a path the agent gave is: the path in the project, or why it is not one. */
export type ExpeditionPathCheck = { path: string } | { problem: 'bad_path' } | { refused: 'outside_project' }

/**
 * A path as the file tool takes it: relative to the project's own folder, no doubled or trailing `/`, `.` left out;
 * `''` is the project's folder. Refused (`outside_project`) when it leaves the project: absolute, `..` anywhere, a
 * home (`~`, `~/…`) or a drive (`C:`); never worked out. `bad_path` for a control character, a character the
 * closed list does not put in a path (`\`, `?`, `#`, `%`, `:`), or one that is too long.
 */
export function expeditionFilePath(given: string): ExpeditionPathCheck {
  const text = given.trim()

  if (CONTROL.test(text) || Buffer.byteLength(text) > EXPEDITION_FILES_MAX_PATH_BYTES) {
    return { problem: 'bad_path' }
  }

  if (/^[/\\]/.test(text) || /^~(\/|$)/.test(text) || /^[A-Za-z]:/.test(text)) {
    return { refused: 'outside_project' }
  }

  const parts = text.split('/').filter(part => part !== '' && part !== '.')

  if (parts.includes('..')) {
    return { refused: 'outside_project' }
  }

  const path = parts.join('/')

  return path === '' || EXPEDITION_PARAMETERS.path(path) ? { path } : { problem: 'bad_path' }
}

/** Whether a path of the project is its `.athena` folder or in it. */
export const insideAthenaFolder = (path: string): boolean =>
  path === EXPEDITION_ATHENA_FOLDER || path.startsWith(`${EXPEDITION_ATHENA_FOLDER}/`)

/** A path's folder in the project (`''` for the project's own). */
export const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/** The last name of a path. */
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * A path as the workbench writes one in a `FileInfo`, made relative to the project's folder: a leading `/home/cdsw/`
 * or `/`, and a trailing `/`, taken off. Null when nothing is left, or it holds a control character.
 */
function workbenchPath(value: unknown): null | string {
  if (typeof value !== 'string' || CONTROL.test(value)) {
    return null
  }

  const tidy = value
    .replace(/^\/home\/cdsw(\/|$)/, '')
    .split('/')
    .filter(part => part !== '' && part !== '.')
    .join('/')

  return tidy === '' ? null : tidy
}

/**
 * The items of a `{files: [FileInfo]}` answer for the folder `folder`, as the agent is told them: each item's path is
 * the one the workbench wrote when it is in `folder`, else the folder and the name. Null when the answer is not one.
 */
export function expeditionFileItems(body: unknown, folder: string): ExpeditionFileItem[] | null {
  if (!isRecord(body) || (body.files !== undefined && !Array.isArray(body.files))) {
    return null
  }

  const items: ExpeditionFileItem[] = []

  for (const info of (body.files ?? []) as unknown[]) {
    const written = isRecord(info) ? workbenchPath(info.path) : null

    if (!written || !isRecord(info)) {
      continue
    }

    // The workbench writes a path from the project's folder or just a name: the item is in `folder` either way.
    const path =
      folder === '' || written === folder || written.startsWith(`${folder}/`) ? written : `${folder}/${nameOf(written)}`

    const size = Number(info.file_size)
    const folderItem = info.is_dir === true

    items.push({
      ...(path === EXPEDITION_ATHENA_FOLDER ? { closed: true as const } : {}),
      kind: folderItem ? 'folder' : 'file',
      name: nameOf(path),
      path,
      size: !folderItem && info.file_size !== undefined && Number.isSafeInteger(size) && size >= 0 ? size : null
    })
  }

  return items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** An item of the trash, as the agent names it: its delete's folder and where the record is; null when not one. */
export function expeditionTrashItemOf(path: string): null | { folder: string; record: string; stamp: string } {
  const [stamp, name, ...more] = path.startsWith(`${EXPEDITION_TRASH_FOLDER}/`)
    ? path.slice(EXPEDITION_TRASH_FOLDER.length + 1).split('/')
    : []

  if (!stamp || !HPC_TRASH_STAMP.test(stamp) || !name || name === EXPEDITION_TRASH_ORIGIN_FILE || more.length > 0) {
    return null
  }

  const folder = `${EXPEDITION_TRASH_FOLDER}/${stamp}`

  return { folder, record: `${folder}/${EXPEDITION_TRASH_ORIGIN_FILE}`, stamp }
}

/** What a delete writes in its folder of the trash: the path the item was at, one line. */
export const expeditionTrashRecord = (origin: string): Buffer => Buffer.from(`${origin}\n`, 'utf8')

/** The place a trash record names, read as any path the agent gives; null when it names none the tool takes. */
export function expeditionTrashOrigin(record: Buffer): null | string {
  const text = record.includes(0) ? null : wholeText(record, false, false)?.text.replace(/\n$/, '')
  const checked = text ? expeditionFilePath(text) : null

  return checked && 'path' in checked && checked.path !== '' && !insideAthenaFolder(checked.path) ? checked.path : null
}

type FilesExpedition = Pick<Expedition, 'call' | 'download' | 'scrubber'>

/**
 * What is at `path` in a project now, from a listing of its folder: a file (with its size, when the workbench says
 * it), a folder or nothing (a folder that is not there holds nothing), or why the workbench did not say. A request
 * Athena refused to build is `bad_request` for the socket (expedition-call.ts).
 */
export async function expeditionWhatIsAt(
  expedition: Pick<Expedition, 'call'>,
  path: string,
  projectId: string,
  limits: { timeoutMs?: number } = {}
): Promise<{ failure: ExpeditionCallFailure } | { kind: 'file' | 'folder' | null; size: null | number }> {
  const folder = parentOf(path)

  const answer =
    folder === ''
      ? await expeditionOpCall(expedition, 'listRootFiles', { limits, params: { project_id: projectId } })
      : await expeditionOpCall(expedition, 'listFiles', { limits, params: { path: folder, project_id: projectId } })

  if ('failure' in answer) {
    return answer.failure === 'not_found' ? { kind: null, size: null } : answer
  }

  const items = expeditionFileItems(answer.body, folder)

  if (!items) {
    return { failure: 'workbench_error' }
  }

  const item = items.find(entry => entry.path === path)

  return { kind: item?.kind ?? null, size: item?.size ?? null }
}

/** Move an item of a project to another place in it: the closed list's rename. */
const moveItem = (expedition: Pick<Expedition, 'call'>, from: string, to: string, projectId: string) =>
  expeditionOpCall(expedition, 'renameFile', { body: { path: to }, params: { path: from, project_id: projectId } })

/**
 * Put an item of a project's trash back where its record says (slice 25), never where the request says: `trashPath`
 * must be `.athena/trash/<a delete's folder>/<name>` (checked like any path the agent gives), the record is read and
 * checked as a path the tool takes, and nothing is moved over something that is there again (`exists`). Shared by
 * the agent's `files_restore` and the window's Restore (slice 26, expedition-trash.ts).
 */
export async function expeditionRestoreTrashItem(
  expedition: FilesExpedition,
  projectId: string,
  given: string
): Promise<ExpeditionFilesResult> {
  const checked = expeditionFilePath(given)

  if ('refused' in checked) {
    return { code: checked.refused, message: EXPEDITION_FILES_REFUSALS[checked.refused], status: 'refused' }
  }

  if ('problem' in checked || checked.path === '') {
    return { status: 'bad_path' }
  }

  // Only an item of the trash, named as a delete names it; the place is the record's, never the request's.
  const item = expeditionTrashItemOf(checked.path)
  const trashPath = checked.path

  if (!item) {
    return { path: trashPath, status: 'not_in_trash' }
  }

  const record = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: ORIGIN_MAX_BYTES },
    params: { path: item.record, project_id: projectId }
  })

  if ('failure' in record) {
    return { path: trashPath, status: record.failure === 'not_found' ? 'not_in_trash' : record.failure }
  }

  const origin = record.truncated ? null : expeditionTrashOrigin(record.bytes)

  if (!origin) {
    return { path: trashPath, status: 'not_in_trash' }
  }

  const inTrash = await expeditionWhatIsAt(expedition, trashPath, projectId)

  if ('failure' in inTrash) {
    return { path: trashPath, status: inTrash.failure }
  }

  if (!inTrash.kind) {
    return { path: trashPath, status: 'not_in_trash' }
  }

  // Never over something: what is at the place again stays, and the item stays in the trash.
  const there = await expeditionWhatIsAt(expedition, origin, projectId)

  if ('failure' in there) {
    return { path: origin, status: there.failure }
  }

  if (there.kind) {
    return { path: origin, status: 'exists' }
  }

  const moved = await moveItem(expedition, trashPath, origin, projectId)

  if ('failure' in moved) {
    return { path: origin, status: moved.failure }
  }

  return { path: origin, status: 'restored', trash_path: trashPath }
}

/** What every file request may carry, and what each action adds. */
const ARGUMENTS: Readonly<Record<'ask' | ExpeditionFilesAction, readonly string[]>> = {
  ask: ['action', 'chat', 'path', 'project_id'],
  delete: ['chat', 'path', 'project_id'],
  list: ['chat', 'path', 'project_id'],
  read: ['chat', 'max_bytes', 'path', 'project_id'],
  restore: ['chat', 'project_id', 'trash_path'],
  write: ['chat', 'content', 'path', 'project_id']
}

const ASKED: readonly string[] = ['delete', 'write']

interface Request {
  /** For `files_ask`: the action the hook asks about. */
  asked: ExpeditionFilesAsked | null
  /** For a write: what to write. */
  content: Buffer | null
  maxBytes: number
  /** The path as the agent gave it; '' when it gave none. */
  path: string
  /** The project the request names, to make sure; null when it names none. */
  projectId: null | string
  /** For a restore: the item of the trash, as the agent gave it. */
  trashPath: string
}

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(action: 'ask' | ExpeditionFilesAction, args: Record<string, unknown>): Request {
  const { action: asked, chat, content, path, project_id: projectId, trash_path: trashPath } = args
  const maxBytes = args.max_bytes ?? EXPEDITION_FILES_READ_BYTES

  const usable =
    Object.keys(args).every(name => ARGUMENTS[action].includes(name)) &&
    (chat === undefined || chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    (path === undefined || path === null || typeof path === 'string') &&
    (projectId === undefined || projectId === null || typeof projectId === 'string') &&
    (action === 'restore' ? typeof trashPath === 'string' : true) &&
    Number.isSafeInteger(maxBytes) &&
    (maxBytes as number) >= EXPEDITION_FILES_MIN_READ_BYTES &&
    (maxBytes as number) <= EXPEDITION_FILES_MAX_READ_BYTES &&
    // A write says what to write, as text; the hook names what it asks about.
    (action === 'write' ? typeof content === 'string' : true) &&
    (action === 'ask' ? typeof asked === 'string' && ASKED.includes(asked) : true)

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    asked: action === 'ask' ? (asked as ExpeditionFilesAsked) : null,
    content: typeof content === 'string' ? Buffer.from(content, 'utf8') : null,
    maxBytes: maxBytes as number,
    path: typeof path === 'string' ? path : '',
    projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null,
    trashPath: typeof trashPath === 'string' ? trashPath : ''
  }
}

export interface ExpeditionFilesOptions {
  /** The time, for the name of a delete's folder in the trash (tests). */
  now?: () => Date
  /** Told of each refusal: where it is recorded as a policy decision. Never given the path. */
  onRefused?: (refusal: { code: ExpeditionFilesRefusalCode; subject: ExpeditionFilesAction }) => void
}

/** The file operations over `expedition`, each an `HpcSocketOp` that the socket puts behind the session's gate. */
export function expeditionFilesOps(
  expedition: FilesExpedition,
  options: ExpeditionFilesOptions = {}
): Record<'ask' | ExpeditionFilesAction, HpcSocketOp & { question?: ExpeditionQuestion; run: ExpeditionFilesRun }> {
  /** A refusal, told to `onRefused`; not for the hook's question (`quiet`): the call it asks about tells its own. */
  const refused = (
    code: ExpeditionFilesRefusalCode,
    action: ExpeditionFilesAction,
    quiet = false
  ): ExpeditionFilesResult => {
    if (!quiet) {
      options.onRefused?.({ code, subject: action })
    }

    return { code, message: EXPEDITION_FILES_REFUSALS[code], status: 'refused' }
  }

  /**
   * The session's project and the path in it, or the answer that ends the request first: no session (the gate
   * answers before this), another project, a path that leaves the project or is not one, `.athena`.
   */
  const place = (
    action: ExpeditionFilesAction,
    request: Request,
    session: ExpeditionAcceptedSession | undefined,
    rules: { quiet?: boolean; root: boolean }
  ): { path: string; projectId: string } | { result: ExpeditionFilesResult } => {
    if (!session) {
      return { result: { status: 'session_required' } }
    }

    const projectId = session.values.projectId

    if (request.projectId !== null && request.projectId !== projectId) {
      return { result: refused('other_project', action, rules.quiet) }
    }

    const checked = expeditionFilePath(request.path)

    if ('refused' in checked) {
      return { result: refused(checked.refused, action, rules.quiet) }
    }

    if ('problem' in checked || (checked.path === '' && !rules.root)) {
      return { result: { status: 'bad_path' } }
    }

    if (insideAthenaFolder(checked.path)) {
      return { result: refused('athena_folder', action, rules.quiet) }
    }

    return { path: checked.path, projectId }
  }

  const list = async (path: string, projectId: string): Promise<ExpeditionFilesResult> => {
    const answer =
      path === ''
        ? await expeditionOpCall(expedition, 'listRootFiles', { params: { project_id: projectId } })
        : await expeditionOpCall(expedition, 'listFiles', { params: { path, project_id: projectId } })

    if ('failure' in answer) {
      return { path, status: answer.failure }
    }

    const items = expeditionFileItems(answer.body, path)

    if (!items) {
      return { path, status: 'workbench_error' }
    }

    const scrubber = expedition.scrubber()

    return {
      items: items.slice(0, EXPEDITION_FILES_MAX_LIST_ITEMS).map(item => ({
        ...item,
        name: scrubber.text(item.name),
        path: scrubber.text(item.path)
      })),
      path,
      status: 'listed',
      truncated: items.length > EXPEDITION_FILES_MAX_LIST_ITEMS
    }
  }

  const what = (path: string, projectId: string, limits: { timeoutMs?: number } = {}) =>
    expeditionWhatIsAt(expedition, path, projectId, limits)

  const write = async (path: string, projectId: string, content: Buffer): Promise<ExpeditionFilesResult> => {
    if (content.length > EXPEDITION_FILES_MAX_WRITE_BYTES) {
      return { path, status: 'too_large' }
    }

    // The specification does not say what an upload over a file does: main looks first.
    const there = await what(path, projectId)

    if ('failure' in there) {
      return { path, status: there.failure }
    }

    if (there.kind === 'folder') {
      return { path, status: 'is_folder' }
    }

    const answer = await expeditionOpCall(expedition, 'uploadFile', {
      file: { content, path },
      params: { project_id: projectId }
    })

    if ('failure' in answer) {
      return { path, status: answer.failure }
    }

    return { bytes: content.length, created: there.kind === null, path, status: 'written' }
  }

  /** What is at the path before the user is asked: null when nothing is; `refused`: the call will do nothing. */
  const before = async (
    action: ExpeditionFilesAsked,
    request: Request,
    session: ExpeditionAcceptedSession | undefined
  ): Promise<'file' | 'folder' | 'refused' | 'unknown' | null> => {
    const where = place(action, request, session, { quiet: true, root: false })

    // A call that will be refused, or that names no file, does nothing: no card.
    if ('result' in where || !session || where.path.includes('"')) {
      return 'refused'
    }

    const there = await what(where.path, where.projectId, { timeoutMs: ASK_CALL_MS })

    if ('failure' in there) {
      // With no workbench or no key the call will do nothing; otherwise the user is asked, to be safe.
      return ['key_refused', 'no_key', 'not_configured'].includes(there.failure) ? 'refused' : 'unknown'
    }

    return there.kind
  }

  /** The hook's question: is the user asked first before this call runs? */
  const ask = async (
    request: Request,
    session: ExpeditionAcceptedSession | undefined
  ): Promise<ExpeditionFilesAskResult> => {
    const asked = request.asked ?? 'write'
    const there = await before(asked, request, session)

    if (there === 'unknown') {
      return { status: 'unchecked' }
    }

    // A delete asks for whatever is there; a write only over a file.
    return !session || !there || there === 'refused' || (asked === 'write' && there === 'folder')
      ? { status: 'go' }
      : { ...(asked === 'delete' ? { kind: there } : {}), project_name: session.projectName, status: 'ask' }
  }

  const written = (content: Buffer): Pick<ProjectQuestion, 'begins' | 'size'> => ({
    size: content.length,
    ...(content.length === 0 || content.includes(0) ? {} : { begins: content.toString('utf8', 0, SHOWN_BYTES) })
  })

  /** What main asks the user itself, while there is an Athena project (F39 slice 05). */
  const question =
    (action: ExpeditionFilesAsked): ExpeditionQuestion =>
    async (args, { session }) => {
      const request = readArgs(action, args)
      const there = await before(action, request, session)

      return !session || there === 'refused' || (action === 'delete' ? !there : there === 'folder')
        ? null
        : {
            kind: action,
            name: session.projectName,
            subject: request.path,
            ...(there ? { there } : {}),
            ...(action === 'write' ? written(request.content ?? Buffer.alloc(0)) : {})
          }
    }

  const questionOfRestore: ExpeditionQuestion = async (args, { session }) => {
    const { projectId, trashPath } = readArgs('restore', args)

    return !session || (projectId !== null && projectId !== session.values.projectId)
      ? null
      : { kind: 'restore', name: session.projectName, subject: trashPath }
  }

  const now = options.now ?? (() => new Date())

  const move = (from: string, to: string, projectId: string) => moveItem(expedition, from, to, projectId)

  const remove = async (path: string, projectId: string): Promise<ExpeditionFilesResult> => {
    const there = await what(path, projectId)

    if ('failure' in there) {
      return { path, status: there.failure }
    }

    if (!there.kind) {
      return { path, status: 'not_found' }
    }

    const folder = `${EXPEDITION_TRASH_FOLDER}/${hpcTrashStamp(now())}`
    const trashPath = `${folder}/${path.slice(path.lastIndexOf('/') + 1)}`

    // The record first: it makes the delete's folder, and the item is never in the trash without it.
    const recorded = await expeditionOpCall(expedition, 'uploadFile', {
      file: { content: expeditionTrashRecord(path), path: `${folder}/${EXPEDITION_TRASH_ORIGIN_FILE}` },
      params: { project_id: projectId }
    })

    if ('failure' in recorded) {
      return { path, status: recorded.failure }
    }

    const moved = await move(path, trashPath, projectId)

    if ('failure' in moved) {
      return { path, status: moved.failure }
    }

    return { path, status: 'deleted', trash_path: trashPath }
  }

  const restore = async (
    request: Request,
    session: ExpeditionAcceptedSession | undefined
  ): Promise<ExpeditionFilesResult> => {
    if (!session) {
      return { status: 'session_required' }
    }

    const projectId = session.values.projectId

    if (request.projectId !== null && request.projectId !== projectId) {
      return refused('other_project', 'restore')
    }

    const restored = await expeditionRestoreTrashItem(expedition, projectId, request.trashPath)

    // A refusal of the path's rules is told, as the other actions' are.
    if (restored.status === 'refused') {
      return refused(restored.code, 'restore')
    }

    return restored
  }

  const read = async (path: string, projectId: string, maxBytes: number): Promise<ExpeditionFilesResult> => {
    const answer = await expeditionOpDownload(expedition, 'downloadFile', {
      limits: { maxBytes },
      params: { path, project_id: projectId }
    })

    if ('failure' in answer) {
      return { path, status: answer.failure }
    }

    // The key out first. At a cut, an end that could be the start of the key is dropped: it is not passed on in part.
    const scrubber = expedition.scrubber()
    const pushed = scrubber.push(answer.bytes)
    const bytes = answer.truncated ? pushed : Buffer.concat([pushed, scrubber.end()])
    const whole = bytes.includes(0) ? null : wholeText(bytes, false, answer.truncated)
    const common = { path, size: answer.size, status: 'read' as const, truncated: answer.truncated }

    if (!whole) {
      // Not text: nothing of it is returned, and the agent is told so.
      return { ...common, binary: true, bytes: 0, content: '' }
    }

    return { ...common, binary: false, bytes: Buffer.byteLength(whole.text), content: whole.text }
  }

  const op = (
    action: 'ask' | ExpeditionFilesAction,
    act: (request: Request, call: ExpeditionSocketCall) => Promise<ExpeditionFilesAskResult | ExpeditionFilesResult>,
    deadlineMs = ONE_CALL_DEADLINE_MS
  ): HpcSocketOp & { run: ExpeditionFilesRun } => ({
    deadlineMs,
    run: async (args, call) => {
      const request = readArgs(action, args)

      return (await act(request, call)) as Record<string, unknown>
    }
  })

  return {
    list: op('list', async (request, call) => {
      const where = place('list', request, call.session, { root: true })

      return 'result' in where ? where.result : list(where.path, where.projectId)
    }),
    read: op('read', async (request, call) => {
      const where = place('read', request, call.session, { root: false })

      return 'result' in where ? where.result : read(where.path, where.projectId, request.maxBytes)
    }),
    write: { ...op(
      'write',
      async (request, call) => {
        const where = place('write', request, call.session, { root: false })

        if ('result' in where) {
          return where.result
        }

        // An upload's part names the path between quotes.
        return where.path.includes('"')
          ? { path: where.path, status: 'bad_path' }
          : write(where.path, where.projectId, request.content ?? Buffer.alloc(0))
      },
      TWO_CALLS_DEADLINE_MS
    ), question: question('write') },
    // Slice 25: a delete moves to the trash, a restore moves back where the record says. Neither sends a delete.
    delete: { ...op(
      'delete',
      async (request, call) => {
        const where = place('delete', request, call.session, { root: false })

        return 'result' in where ? where.result : remove(where.path, where.projectId)
      },
      MOVE_DEADLINE_MS
    ), question: question('delete') },
    restore: {
      ...op('restore', async (request, call) => restore(request, call.session), MOVE_DEADLINE_MS),
      question: questionOfRestore
    },
    ask: op('ask', async (request, call) => ask(request, call.session), ASK_DEADLINE_MS)
  }
}

type ExpeditionFilesRun = (
  args: Record<string, unknown>,
  call: ExpeditionSocketCall
) => Promise<Record<string, unknown>>
