// Athena Expedition (F28 slice 23, design E): the file operations of the Expedition socket, which are what the agent's
// `expedition_files` tool does in the project of the chat's session (athena `client/athena_expedition`,
// `tools.files`). The twin of the HPC's `files` operation (hpc-files.ts), over the workbench's file calls instead of a
// shell on the login node.
//
// - **One operation per action**, each with its own level and session need (expedition-socket.ts): `files_list` and
//   `files_read` need level `read` and a session the user may read. The tool is one, `expedition_files`, as `hpc_files`
//   is.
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
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records it
//   as a policy decision with surface `expedition` (expedition-level.ts): the rule and the action, never the path.
// - A call that got no answer the tool can use is one word of expedition-call.ts (`not_configured`, `no_key`,
//   `key_refused`, `unreachable`, `not_permitted`, `not_found`, `workbench_error`); nothing the workbench said is
//   passed on.

import type { Expedition } from './expedition'
import type { ExpeditionAcceptedSession, ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, expeditionOpDownload, isRecord } from './expedition-call'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { HPC_FILES_MAX_READ_BYTES, HPC_FILES_MIN_READ_BYTES, HPC_FILES_READ_BYTES, wholeText } from './hpc-files'
import { HPC_ATHENA_FOLDER } from './hpc-files-node'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'

/** The folder of a project where Athena keeps its own things: closed to the file tool. */
export const EXPEDITION_ATHENA_FOLDER = HPC_ATHENA_FOLDER

/** The most bytes of a file one read answers, how many it answers when the request does not say, and the fewest. */
export const EXPEDITION_FILES_MAX_READ_BYTES = HPC_FILES_MAX_READ_BYTES
export const EXPEDITION_FILES_READ_BYTES = HPC_FILES_READ_BYTES
export const EXPEDITION_FILES_MIN_READ_BYTES = HPC_FILES_MIN_READ_BYTES

/** The most items of a folder one listing answers. */
export const EXPEDITION_FILES_MAX_LIST_ITEMS = 500

/** The longest path taken, in bytes (the closed list's own limit). */
export const EXPEDITION_FILES_MAX_PATH_BYTES = 4096

/** How long a listing or a read may take: one call of 30 s at most (expedition-http.ts), with room. */
const ONE_CALL_DEADLINE_MS = 60_000

const MAX_CHAT_LENGTH = 256

export type ExpeditionFilesAction = 'list' | 'read'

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
 *   workbench's paths cannot carry, too long);
 * - `session_required`: no session was given (the socket's gate answers it first; this is the operation's own).
 */
export type ExpeditionFilesProblem = 'bad_path' | 'session_required'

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
  | { items: ExpeditionFileItem[]; path: string; status: 'listed'; truncated: boolean }
  | { path?: string; status: ExpeditionCallFailure | ExpeditionFilesProblem }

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

/** What every file request may carry, and what each action adds. */
const ARGUMENTS: Readonly<Record<ExpeditionFilesAction, readonly string[]>> = {
  list: ['chat', 'path', 'project_id'],
  read: ['chat', 'max_bytes', 'path', 'project_id']
}

interface Request {
  maxBytes: number
  /** The path as the agent gave it; '' when it gave none. */
  path: string
  /** The project the request names, to make sure; null when it names none. */
  projectId: null | string
}

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(action: ExpeditionFilesAction, args: Record<string, unknown>): Request {
  const { chat, path, project_id: projectId } = args
  const maxBytes = args.max_bytes ?? EXPEDITION_FILES_READ_BYTES

  const usable =
    Object.keys(args).every(name => ARGUMENTS[action].includes(name)) &&
    (chat === undefined || chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    (path === undefined || path === null || typeof path === 'string') &&
    (projectId === undefined || projectId === null || typeof projectId === 'string') &&
    Number.isSafeInteger(maxBytes) &&
    (maxBytes as number) >= EXPEDITION_FILES_MIN_READ_BYTES &&
    (maxBytes as number) <= EXPEDITION_FILES_MAX_READ_BYTES

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    maxBytes: maxBytes as number,
    path: typeof path === 'string' ? path : '',
    projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null
  }
}

export interface ExpeditionFilesOptions {
  /** Told of each refusal: where it is recorded as a policy decision. Never given the path. */
  onRefused?: (refusal: { code: ExpeditionFilesRefusalCode; subject: ExpeditionFilesAction }) => void
}

/** The file operations over `expedition`, each an `HpcSocketOp` that the socket puts behind the session's gate. */
export function expeditionFilesOps(
  expedition: Pick<Expedition, 'call' | 'download' | 'scrubber'>,
  options: ExpeditionFilesOptions = {}
): Record<ExpeditionFilesAction, HpcSocketOp & { run: ExpeditionFilesRun }> {
  const refused = (code: ExpeditionFilesRefusalCode, action: ExpeditionFilesAction): ExpeditionFilesResult => {
    options.onRefused?.({ code, subject: action })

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
    rules: { root: boolean }
  ): { path: string; projectId: string } | { result: ExpeditionFilesResult } => {
    if (!session) {
      return { result: { status: 'session_required' } }
    }

    const projectId = session.values.projectId

    if (request.projectId !== null && request.projectId !== projectId) {
      return { result: refused('other_project', action) }
    }

    const checked = expeditionFilePath(request.path)

    if ('refused' in checked) {
      return { result: refused(checked.refused, action) }
    }

    if ('problem' in checked || (checked.path === '' && !rules.root)) {
      return { result: { status: 'bad_path' } }
    }

    if (insideAthenaFolder(checked.path)) {
      return { result: refused('athena_folder', action) }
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
    action: ExpeditionFilesAction,
    act: (request: Request, call: ExpeditionSocketCall) => Promise<ExpeditionFilesResult>
  ): HpcSocketOp & { run: ExpeditionFilesRun } => ({
    deadlineMs: ONE_CALL_DEADLINE_MS,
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
    })
  }
}

type ExpeditionFilesRun = (
  args: Record<string, unknown>,
  call: ExpeditionSocketCall
) => Promise<Record<string, unknown>>
