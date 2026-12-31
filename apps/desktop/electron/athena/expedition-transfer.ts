// Athena Expedition (F28 slice 27, design E): the `transfer` operation of the Expedition socket, which is what the
// agent's `expedition_transfer` tool does: copy one file from this computer into the project of the chat's session
// (`upload`), or from that project to this computer (`download`). The twin of the HPC's (hpc-transfer.ts): the side on
// this computer is the HPC's own, the workbench side is the file tool's (expedition-files.ts).
//
// - **Level `full`, session `write`** (expedition-socket.ts). One file per call, at most
//   `EXPEDITION_TRANSFER_MAX_BYTES` (100 MB, the HPC's). An upload over the limit is refused when the file on this
//   computer is measured, a download when the project's listing says its size, and again while it arrives: before any
//   byte is sent, or with nothing kept. Folders are not copied.
// - **The side on this computer is inside the chat's working folder**, with the HPC's rules (`hpcLocalFile`): the
//   request names that folder (`local_folder`, which the plugin reads from hermes, never from the model) and the file
//   in it (`local_path`). Main works out where both really are, every link followed, and refuses a file outside the
//   folder (`outside_local_folder`), anything below a name that starts with a dot or in Athena's own and the system's
//   folders (`protected_local_path`), and a folder that is the home folder, above it, or the root
//   (`local_folder_too_wide`). As for the HPC, main cannot check that the folder is the chat's: the rules hold
//   whatever folder it is told.
// - **The workbench side is inside the accepted project**, built from the session's project and checked as the file
//   tool checks (`expeditionFilePath`): a path that leaves the project is refused (`outside_project`), another
//   project's id too (`other_project`), and `<project>/.athena` is closed both ways (`athena_folder`).
// - **Over a file that exists, the user is asked first**, with the mechanism of a write (slice 24): the plugin's
//   `pre_tool_call` hook asks `transfer_ask`, which looks (the project's folder for an upload, this computer for a
//   download) and answers `ask` when a file is there, and the hook shows a hermes approval card. As for a write, the
//   card is hermes's: main never hears of it, so it guards against a mistake and is not a boundary. A file is then
//   replaced: on the workbench by the upload, on this computer only a plain file, never a link or a folder.
// - **Streamed both ways**, as the HPC's: an upload reads the file while it is sent (expedition-http.ts
//   `ExpeditionStreamedFile`), a download is written while it arrives into `<name>.athena-part-<random>` beside its
//   place, put there when every byte arrived, removed otherwise. Nothing holds the file in memory.
// - The bytes are the file's own: not text, not scrubbed and never returned. The answer carries the two paths, the
//   size and whether a file was replaced.
// - A refusal is answered `refused` with the rule's word and one sentence, and told to `onRefused`, which records it
//   as a policy decision with surface `expedition`: the rule and the direction, never a path.

import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  constants as fsConstants,
  linkSync,
  lstatSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import os from 'node:os'
import { Readable } from 'node:stream'

import type { Expedition } from './expedition'
import type { ExpeditionAcceptedSession, ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, expeditionOpDownloadTo } from './expedition-call'
import {
  EXPEDITION_FILES_REFUSALS,
  expeditionFilePath,
  type ExpeditionFilesRefusalCode,
  expeditionWhatIsAt,
  insideAthenaFolder
} from './expedition-files'
import type { ExpeditionQuestion } from './expedition-socket'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import {
  HPC_TRANSFER_MAX_BYTES,
  HPC_TRANSFER_REFUSALS,
  hpcLocalFile,
  type HpcLocalRules,
  hpcProtectedLocalFolders,
  type HpcTransferDirection
} from './hpc-transfer'

/** The largest file one transfer takes, in bytes: the HPC's 100 MB. */
export const EXPEDITION_TRANSFER_MAX_BYTES = HPC_TRANSFER_MAX_BYTES

/** How long the bytes may take (the HPC's). With the listing first it stays under the socket's 360 s for a request. */
const TRANSFER_TIMEOUT_MS = 300_000
const DEADLINE_MS = 345_000

/** The question of the plugin's hook answers within the hook's own wait (5 s, athena `ASK_TIMEOUTS`). */
const ASK_DEADLINE_MS = 5000
const ASK_CALL_MS = 4000

const MAX_CHAT_LENGTH = 256

export type ExpeditionTransferDirection = HpcTransferDirection

/** The rules on this computer (the HPC's words). */
type LocalRefusalCode = 'local_folder_too_wide' | 'outside_local_folder' | 'protected_local_path'

/**
 * The rule a transfer was refused under: on this computer, the HPC's (`outside_local_folder`, `protected_local_path`,
 * `local_folder_too_wide`); on the workbench, the file tool's (`outside_project`, `other_project`, `athena_folder`).
 */
export type ExpeditionTransferRefusalCode = ExpeditionFilesRefusalCode | LocalRefusalCode

const AGAIN = 'Asking again, or giving the path another way, will not help.'

export const EXPEDITION_TRANSFER_REFUSALS: Readonly<Record<ExpeditionTransferRefusalCode, string>> = {
  athena_folder: `Athena did not copy this: the project path is inside ".athena", the folder of the project where Athena keeps its own things. ${AGAIN}`,
  local_folder_too_wide: HPC_TRANSFER_REFUSALS.local_folder_too_wide,
  other_project: EXPEDITION_FILES_REFUSALS.other_project.replace('Athena did not do this', 'Athena did not copy this'),
  outside_local_folder: HPC_TRANSFER_REFUSALS.outside_local_folder,
  outside_project: `Athena did not copy this: the project path leaves the session's project. Give a path relative to the project's own folder, such as "data/input.csv", with no "/" at the start and no "..". ${AGAIN}`,
  protected_local_path: HPC_TRANSFER_REFUSALS.protected_local_path
}

/**
 * Why a transfer did nothing, when no rule refused it:
 * - `bad_path`: the project path is not one the tool takes (empty, a control character, a character the workbench's
 *   paths cannot carry, `"`, too long);
 * - `bad_local_path`, `no_local_folder`, `local_not_found`, `local_not_a_file`, `local_failed`: the HPC's, about the
 *   side on this computer; `local_exists`: what came to stand at a download's place meanwhile, or what is there is not
 *   a plain file, so nothing was replaced;
 * - `is_folder`: the project path is a folder; `not_found`: a download found nothing at the project path;
 * - `too_large`: over the limit (`size` when known, `limit_bytes`); nothing of it was sent or kept;
 * - `incomplete`: the file changed while it was copied; nothing was kept;
 * - `session_required`: no session was given (the socket's gate answers it first).
 */
export type ExpeditionTransferProblem =
  | 'bad_local_path'
  | 'bad_path'
  | 'incomplete'
  | 'is_folder'
  | 'local_exists'
  | 'local_failed'
  | 'local_not_a_file'
  | 'local_not_found'
  | 'no_local_folder'
  | 'not_found'
  | 'session_required'
  | 'too_large'

/** The `result` of a `transfer` request. */
export type ExpeditionTransferResult =
  | {
      bytes: number
      /** Where the file on this computer really is. */
      local_path: string
      /** The file's path in the project. */
      path: string
      /** Whether a file that was there was replaced. */
      replaced: boolean
      status: 'downloaded' | 'uploaded'
    }
  | { code: ExpeditionTransferRefusalCode; message: string; status: 'refused' }
  | { limit_bytes: number; size: null | number; status: 'too_large' }
  | { status: Exclude<ExpeditionTransferProblem, 'too_large'> | ExpeditionCallFailure }

/**
 * The `result` of a `transfer_ask` request, the plugin's hook's question before a transfer runs:
 * - `ask`: a file is at the place the copy goes to (in the project for an upload, on this computer for a download):
 *   the user is asked first on a card, which names the project and where the file really is on this computer;
 * - `go`: nothing to ask (the place is free, or the call will be refused or fail by itself and do nothing);
 * - `unchecked`: main could not find out (the workbench did not answer in time): the hook asks, to be safe.
 */
export type ExpeditionTransferAskResult =
  { local_path: string; project_name: string; status: 'ask' } | { status: 'go' } | { status: 'unchecked' }

interface Request {
  chat: null | string
  direction: ExpeditionTransferDirection
  localFolder: string
  localPath: string
  path: string
  projectId: null | string
}

const ARGUMENTS: readonly string[] = ['chat', 'direction', 'local_folder', 'local_path', 'path', 'project_id']

/** What a request asks for, or the refusal of arguments that do not say. */
function readArgs(args: Record<string, unknown>): Request {
  const { direction, local_folder, local_path, path, project_id: projectId } = args
  const chat = args.chat ?? null
  const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0')

  const usable =
    Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
    (direction === 'upload' || direction === 'download') &&
    (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
    text(local_folder) &&
    text(local_path) &&
    text(path) &&
    (projectId === undefined || projectId === null || typeof projectId === 'string')

  if (!usable) {
    throw new HpcSocketError('bad_request')
  }

  return {
    chat: typeof chat === 'string' && chat !== '' ? chat : null,
    direction: direction as ExpeditionTransferDirection,
    localFolder: local_folder as string,
    localPath: local_path as string,
    path: path as string,
    projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null
  }
}

const remove = (file: string): void => {
  try {
    rmSync(file, { force: true })
  } catch {
    // nothing more can be done about a part that will not go
  }
}

/** The size of a file on this computer now; null when it is not a plain file any more. */
const sizeNow = (file: string): null | number => {
  try {
    const stat = lstatSync(file)

    return stat.isFile() ? stat.size : null
  } catch {
    return null
  }
}

export interface ExpeditionTransferOptions {
  /** `$HERMES_HOME/athena`: names the Profile, which is protected. */
  athenaDir: string
  /** The user's home folder on this computer (default: the system's). */
  homeDir?: string
  /** The largest file taken, in bytes (tests). */
  maxBytes?: number
  /** Told of each refusal: where it is recorded as a policy decision. Never given a path. */
  onRefused?: (refusal: { code: ExpeditionTransferRefusalCode; subject: ExpeditionTransferDirection }) => void
  platform?: NodeJS.Platform
  /** How long the bytes may take, in ms (tests). */
  transferTimeoutMs?: number
}

type TransferRun = (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>

/** The `transfer` operation and the hook's `transfer_ask`, each an `HpcSocketOp` behind the session's gate. */
export function expeditionTransferOps(
  expedition: Pick<Expedition, 'call' | 'downloadTo'>,
  options: ExpeditionTransferOptions
): Record<'ask' | 'transfer', HpcSocketOp & { question?: ExpeditionQuestion; run: TransferRun }> {
  const limit = options.maxBytes ?? EXPEDITION_TRANSFER_MAX_BYTES
  const homeDir = options.homeDir ?? os.homedir()
  const timeoutMs = options.transferTimeoutMs ?? TRANSFER_TIMEOUT_MS

  const rules: HpcLocalRules = {
    homeDir,
    platform: options.platform ?? process.platform,
    protectedFolders: hpcProtectedLocalFolders(options.athenaDir, homeDir)
  }

  const refused = (
    code: ExpeditionTransferRefusalCode,
    direction: ExpeditionTransferDirection,
    quiet = false
  ): ExpeditionTransferResult => {
    if (!quiet) {
      options.onRefused?.({ code, subject: direction })
    }

    return { code, message: EXPEDITION_TRANSFER_REFUSALS[code], status: 'refused' }
  }

  /** The project path in the session's project, or the answer that ends the request first. */
  const place = (
    request: Request,
    session: ExpeditionAcceptedSession,
    quiet = false
  ): { path: string; projectId: string } | { result: ExpeditionTransferResult } => {
    const projectId = session.values.projectId

    if (request.projectId !== null && request.projectId !== projectId) {
      return { result: refused('other_project', request.direction, quiet) }
    }

    const checked = expeditionFilePath(request.path)

    if ('refused' in checked) {
      return { result: refused(checked.refused, request.direction, quiet) }
    }

    // An upload's part names the path between quotes.
    if ('problem' in checked || checked.path === '' || checked.path.includes('"')) {
      return { result: { status: 'bad_path' } }
    }

    if (insideAthenaFolder(checked.path)) {
      return { result: refused('athena_folder', request.direction, quiet) }
    }

    return { path: checked.path, projectId }
  }

  const upload = async (request: Request, session: ExpeditionAcceptedSession): Promise<ExpeditionTransferResult> => {
    const local = hpcLocalFile(request.localFolder, request.localPath, 'upload', rules)

    if ('code' in local) {
      return refused(local.code as LocalRefusalCode, 'upload')
    }

    if ('problem' in local) {
      return { status: local.problem as ExpeditionTransferProblem as Exclude<ExpeditionTransferProblem, 'too_large'> }
    }

    // Measured before anything is sent: a file over the limit never leaves this computer.
    if (local.size > limit) {
      return { limit_bytes: limit, size: local.size, status: 'too_large' }
    }

    const where = place(request, session)

    if ('result' in where) {
      return where.result
    }

    const there = await expeditionWhatIsAt(expedition, where.path, where.projectId)

    if ('failure' in there) {
      return { status: there.failure }
    }

    if (there.kind === 'folder') {
      return { status: 'is_folder' }
    }

    let localFailed = false
    const size = local.size

    const answer = await expeditionOpCall(expedition, 'uploadFile', {
      file: {
        open: () => {
          // No more than was measured: a file that grows meanwhile is cut where it was, one that shrinks fails.
          const source = size === 0 ? Readable.from([]) : createReadStream(local.path, { end: size - 1, start: 0 })

          source.once('error', () => {
            localFailed = true
          })

          return source
        },
        path: where.path,
        size
      },
      limits: { timeoutMs },
      params: { project_id: where.projectId }
    })

    if ('failure' in answer) {
      if (localFailed) {
        return { status: 'local_failed' }
      }

      // Fewer bytes than were measured: the file changed while it was read.
      if (answer.failure === 'unreachable' && sizeNow(local.path) !== size) {
        return { status: 'incomplete' }
      }

      return { status: answer.failure }
    }

    return {
      bytes: size,
      local_path: local.path,
      path: where.path,
      replaced: there.kind === 'file',
      status: 'uploaded'
    }
  }

  const download = async (request: Request, session: ExpeditionAcceptedSession): Promise<ExpeditionTransferResult> => {
    const local = hpcLocalFile(request.localFolder, request.localPath, 'download', rules)

    if ('code' in local) {
      return refused(local.code as LocalRefusalCode, 'download')
    }

    if ('problem' in local) {
      return { status: local.problem as Exclude<ExpeditionTransferProblem, 'too_large'> }
    }

    const where = place(request, session)

    if ('result' in where) {
      return where.result
    }

    const there = await expeditionWhatIsAt(expedition, where.path, where.projectId)

    if ('failure' in there) {
      return { status: there.failure }
    }

    if (there.kind === null) {
      return { status: 'not_found' }
    }

    if (there.kind === 'folder') {
      return { status: 'is_folder' }
    }

    // The listing's size, before any byte: a file over the limit is not fetched.
    if (there.size !== null && there.size > limit) {
      return { limit_bytes: limit, size: there.size, status: 'too_large' }
    }

    // Beside its place, under a name that is the file's own with an end made for this transfer.
    const part = `${local.path}.athena-part-${randomBytes(6).toString('hex')}`
    let sink: ReturnType<typeof createWriteStream>

    try {
      // A new file, the user's alone: it is not there yet, and a link put in its place is not written through.
      sink = createWriteStream(part, { flags: 'wx', mode: 0o600 })
    } catch {
      return { status: 'local_failed' }
    }

    let localFailed = false
    const closed = new Promise<void>(resolve => sink.once('close', () => resolve()))

    sink.on('error', () => {
      localFailed = true
    })

    let answer: Awaited<ReturnType<typeof expeditionOpDownloadTo>>

    try {
      answer = await expeditionOpDownloadTo(expedition, 'downloadFile', {
        limits: { maxBytes: limit, timeoutMs },
        params: { path: where.path, project_id: where.projectId },
        sink
      })
    } catch (error) {
      sink.destroy()
      await closed
      remove(part)
      throw error
    }

    sink.end()
    await closed

    const whole =
      !('failure' in answer) &&
      !answer.truncated &&
      !localFailed &&
      (answer.size === null || answer.written === answer.size)

    if (!whole) {
      remove(part)
    }

    if (localFailed) {
      return { status: 'local_failed' }
    }

    if ('failure' in answer) {
      return { status: answer.failure }
    }

    if (answer.truncated) {
      return { limit_bytes: limit, size: answer.size, status: 'too_large' }
    }

    if (!whole) {
      return { status: 'incomplete' }
    }

    try {
      const standing = lstatSync(local.path, { throwIfNoEntry: false })

      if (standing) {
        // Only a plain file is replaced (the user agreed on the card): what came to stand there otherwise is left.
        if (!standing.isFile()) {
          remove(part)

          return { status: 'local_exists' }
        }

        renameSync(part, local.path)

        return { bytes: answer.written, local_path: local.path, path: where.path, replaced: true, status: 'downloaded' }
      }

      // Never over something that came meanwhile: a link to the part under the file's name only while it is free.
      try {
        linkSync(part, local.path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          remove(part)

          return { status: 'local_exists' }
        }

        // A file system with no hard links: a copy that does not replace.
        copyFileSync(part, local.path, fsConstants.COPYFILE_EXCL)
      }

      remove(part)

      return { bytes: answer.written, local_path: local.path, path: where.path, replaced: false, status: 'downloaded' }
    } catch (error) {
      remove(part)

      return { status: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'local_exists' : 'local_failed' }
    }
  }

  /** The hook's question: is a file at the place the copy goes to? */
  const ask = async (request: Request, session: ExpeditionAcceptedSession): Promise<ExpeditionTransferAskResult> => {
    const local = hpcLocalFile(request.localFolder, request.localPath, request.direction, rules)
    const where = place(request, session, true)

    // A call that will be refused, or that cannot be done, does nothing: no card.
    if ('code' in local || 'problem' in local || 'result' in where) {
      return { status: 'go' }
    }

    if (request.direction === 'download') {
      return local.exists
        ? { local_path: local.path, project_name: session.projectName, status: 'ask' }
        : { status: 'go' }
    }

    const there = await expeditionWhatIsAt(expedition, where.path, where.projectId, { timeoutMs: ASK_CALL_MS })

    if ('failure' in there) {
      // With no workbench or no key the call will do nothing; otherwise the user is asked, to be safe.
      return ['key_refused', 'no_key', 'not_configured'].includes(there.failure)
        ? { status: 'go' }
        : { status: 'unchecked' }
    }

    return there.kind === 'file'
      ? { local_path: local.path, project_name: session.projectName, status: 'ask' }
      : { status: 'go' }
  }

  /** What main asks the user itself before an upload, while there is an Athena project (F39 slice 05). */
  const question: ExpeditionQuestion = async (args, { session }) => {
    const request = readArgs(args)
    const local = hpcLocalFile(request.localFolder, request.localPath, request.direction, rules)

    if (!session || request.direction === 'download' || 'code' in local || 'problem' in local) {
      return null
    }

    const where = place(request, session, true)

    if ('result' in where) {
      return null
    }

    const found = await expeditionWhatIsAt(expedition, where.path, where.projectId, { timeoutMs: ASK_CALL_MS })
    const there = 'failure' in found ? ('unknown' as const) : found.kind
    const size = statSync(local.path, { throwIfNoEntry: false })?.size

    // A folder there is refused.
    return there === 'folder'
      ? null
      : {
          from: local.path,
          kind: 'upload',
          name: session.projectName,
          ...(size === undefined ? {} : { size }),
          subject: request.path,
          ...(there ? { there } : {})
        }
  }

  return {
    ask: {
      deadlineMs: ASK_DEADLINE_MS,
      run: async (args, call) => {
        const request = readArgs(args)

        return (call.session ? await ask(request, call.session) : { status: 'go' }) as Record<string, unknown>
      }
    },
    transfer: {
      deadlineMs: DEADLINE_MS,
      question,
      run: async (args, call) => {
        const request = readArgs(args)

        if (!call.session) {
          return { status: 'session_required' }
        }

        return (
          request.direction === 'upload' ? await upload(request, call.session) : await download(request, call.session)
        ) as Record<string, unknown>
      }
    }
  }
}
