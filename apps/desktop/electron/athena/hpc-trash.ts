// Athena HPC cluster (F19 slice 23): the trash of the agent's deletes, as the settings page sees it.
//
// The agent's file tool moves what it deletes to `<write folder>/.athena/trash/` on the cluster (hpc-files.ts).
// The trash counts against the user's quota until it is emptied, and Athena removes nothing from it by age. The
// "HPC cluster" section of the settings shows its size and has "Empty trash": that is this, over
// `athena:hpc:trash` (hpc-cluster.ts).
//
// - Which trash. The settings page belongs to no chat, so it covers every folder the agent may have deleted in
//   that this computer knows of: the project folder, the user's `/scratch` folder and the extra write folders of
//   the settings, and the working directory and write folders of each remembered session
//   (hpc-saved-sessions.ts). A session in a working directory that is no longer remembered is not covered: its
//   trash is emptied from a chat there, or by hand.
// - It is the user's own act, in the Athena window: it works while the agent's cluster access is paused, and it
//   shows no card. Main signs in with what it holds and never asks from here; not signed in, the page says so.
// - Emptying removes each trash folder for good (`rm -rf`). Nothing else in `.athena` is touched.
// - With the HPC page (F20 slice 11, row F20 on) the same channel also lists the items of those trash folders
//   (`list`) and puts one back (`restore`). With the row off both are unknown actions, as before.
//   - `list` is the `trash` step of the file tool (hpc-files-node.ts) over those folders: each item with where it
//     was, when it was deleted, its size and what it is, newest first.
//   - `restore` is the file tool's restore (hpc-files.ts `hpcRestoreFromTrash`) with those folders as the write
//     folders, so every check is the same: the window names an item, never a place. The item must be an entry of
//     one of those trash folders once the node followed every link, and it goes back to the place the trash
//     itself recorded, inside the same folder, under no denied folder, not into `.athena`, never over something.
//   - Nothing of an item is logged, and a refusal here is the user's own, so it is not recorded as a policy
//     decision.
//   - A path passes the password scrubber before it is answered (F20 slice 12): a file named after the HPC
//     password is listed with the fixed word in its place. `restore` takes such a path back: it stands for the one
//     item of the trash whose path reads so.

import type { HpcCluster } from './hpc-cluster'
import {
  defaultScratchFolder,
  type HpcClusterState,
  hpcFolderLines,
  type HpcTrashListResult,
  type HpcTrashRestoreFailure,
  type HpcTrashRestoreResult,
  type HpcTrashResult
} from './hpc-cluster-types'
import { hpcFilePath, type HpcFilesResult, hpcResolve, hpcRestoreFromTrash, hpcTrashListing } from './hpc-files'
import { HPC_TRASH_MAX_ITEMS, hpcFilesStep } from './hpc-files-node'
import { readHpcSavedSessions } from './hpc-saved-sessions'
import { HPC_SCRUBBED, type HpcScrubber } from './hpc-scrub'

const STEP_TIMEOUT_MS = 60_000

/** The folders whose trash the settings page covers. */
export function hpcTrashFolders(athenaDir: string, settings: HpcClusterState['settings']): string[] {
  const folders = [
    ...(settings.projectFolder ? [settings.projectFolder] : []),
    ...(settings.username ? [defaultScratchFolder(settings.username)] : []),
    ...hpcFolderLines(settings.writeFolders),
    ...readHpcSavedSessions(athenaDir).flatMap(({ values }) => [values.workingDirectory, ...values.writeFolders])
  ]

  return [...new Set(folders)]
}

export interface HpcTrashOptions {
  athenaDir: string
  /** `hpc.denied_paths` as the signed client config says now: a restore never ends under one (default: none). */
  deniedPaths?: () => readonly string[]
  /** How long the step on the login node may take, in ms. */
  stepTimeoutMs?: number
  /** Whether feature row F20 is on now: `list` and `restore` are only answered then (default: it is not). */
  viewOn?: () => boolean
}

type TrashCluster = Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly' | 'state'>
type TrashAnswer = HpcTrashListResult | HpcTrashRestoreResult | HpcTrashResult

const FAILED = { failure: 'failed', ok: false } as const

/**
 * The size of the trash (`{ action: 'size' }`), or empty it and answer what is left (`{ action: 'empty' }`). With
 * row F20 on also its items (`{ action: 'list' }`) and one of them put back (`{ action: 'restore', item }`).
 */
export async function hpcTrash(cluster: TrashCluster, input: unknown, options: HpcTrashOptions): Promise<TrashAnswer> {
  const request = (input ?? {}) as { action?: unknown; item?: unknown }
  const { action } = request
  const page = (action === 'list' || action === 'restore') && options.viewOn?.() === true

  if (action !== 'size' && action !== 'empty' && !page) {
    return FAILED
  }

  const failure = await cluster.signInQuietly()
  const client = cluster.client

  if (failure === 'not_configured') {
    return { failure: 'not_configured', ok: false }
  }

  if (failure || !client) {
    return { failure: 'not_signed_in', ok: false }
  }

  const folders = hpcTrashFolders(options.athenaDir, cluster.state().settings)
  const timeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS

  if (action === 'restore') {
    return restoreItem(client, request.item, folders, timeoutMs, options.deniedPaths?.() ?? [], cluster.scrubber())
  }

  if (action === 'list') {
    return listItems(client, folders, timeoutMs, cluster.scrubber())
  }

  const answer = await hpcFilesStep(client, action as 'empty' | 'size', folders, { timeoutMs })

  if ('failure' in answer || !answer.lines.includes('done')) {
    return FAILED
  }

  const sizes = trashSizes(answer.lines)

  return {
    emptied: action === 'empty',
    folders: sizes.length,
    kilobytes: sizes.reduce((sum, size) => sum + size, 0),
    ok: true
  }
}

type SignedInClient = NonNullable<HpcCluster['client']>

const trashSizes = (lines: readonly string[]): number[] =>
  lines
    .filter(line => line.startsWith('size:'))
    .map(line => Number(line.slice('size:'.length)))
    .filter(size => Number.isSafeInteger(size) && size >= 0)

/** What the trash of each folder holds, as the login node says it; null when it could not be read. */
async function readItems(client: SignedInClient, folders: readonly string[], timeoutMs: number) {
  // Where each folder really is, so a folder named twice (once through a link) is listed and counted once.
  const resolved = await hpcResolve(client, 'follow', '/', { workingDirectory: '/', write: [...folders] }, timeoutMs)

  if ('failure' in resolved) {
    return null
  }

  const answer = await hpcFilesStep(client, 'trash', [String(HPC_TRASH_MAX_ITEMS), ...new Set(resolved.write)], {
    maxBytes: 4 * 1024 * 1024,
    timeoutMs
  })

  return 'failure' in answer || !answer.lines.includes('done') ? null : answer
}

/** The items of the trash of each folder, newest first. */
async function listItems(
  client: SignedInClient,
  folders: readonly string[],
  timeoutMs: number,
  scrubber: HpcScrubber
): Promise<HpcTrashListResult> {
  const answer = await readItems(client, folders, timeoutMs)

  if (!answer) {
    return FAILED
  }

  const items = hpcTrashListing(answer)
    .map(listed => ({
      deletedAt: listed.deleted_at,
      // A file can be named after the HPC password: no path leaves main with it.
      item: scrubber.text(listed.trash_path),
      kilobytes: listed.kilobytes,
      kind: listed.kind,
      originalPath: listed.original_path === null ? null : scrubber.text(listed.original_path)
    }))
    // Newest first; what the trash gives no time for comes last. The sort keeps the node's order among equals.
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))

  return {
    items,
    kilobytes: trashSizes(answer.lines).reduce((sum, size) => sum + size, 0),
    more: answer.lines.includes('more'),
    ok: true
  }
}

/** What the page is told of a restore that did not happen. */
function restoreFailure(result: HpcFilesResult): HpcTrashRestoreFailure {
  if (result.status === 'refused') {
    return result.code === 'session_folder' ? 'failed' : result.code
  }

  switch (result.status) {
    case 'exists':
      return 'exists'

    // Not an item of a covered trash, or one that is no longer there (restored or emptied in the meantime).
    case 'not_found':

    case 'not_in_trash':

    case 'unresolvable':
      return 'not_in_trash'

    default:
      return 'failed'
  }
}

/** Put the item the window named back where the trash says it was. */
async function restoreItem(
  client: SignedInClient,
  item: unknown,
  folders: readonly string[],
  timeoutMs: number,
  denied: readonly string[],
  scrubber: HpcScrubber
): Promise<HpcTrashRestoreResult> {
  // A full path with no `..`, as the list gave it; anything else names no item.
  let path = typeof item === 'string' && item.startsWith('/') ? hpcFilePath(item, '/') : null

  if (!path) {
    return { failure: 'not_in_trash', ok: false }
  }

  if (path.includes(HPC_SCRUBBED)) {
    // The list took the HPC password out of this path: it stands for the one item whose path reads so.
    const answer = await readItems(client, folders, timeoutMs)
    const named = answer ? hpcTrashListing(answer).filter(listed => scrubber.text(listed.trash_path) === path) : []

    if (named.length > 1) {
      return { failure: 'not_in_trash', ok: false }
    }

    path = named[0]?.trash_path ?? path
  }

  const result = await hpcRestoreFromTrash(
    client,
    path,
    { workingDirectory: '/', write: [...folders] },
    { denied, refused: code => ({ code, message: '', status: 'refused' }), timeoutMs }
  )

  return result.status === 'restored'
    ? { ok: true, path: scrubber.text(result.path) }
    : { failure: restoreFailure(result), ok: false }
}
