/**
 * F18, project folders: a managed folder's files, as the backend answers them (slices 08, 09, 30).
 *
 * The backend copies, lists and removes (`folders.files.*`, `hermes_cli/athena_folder_files.py` in the fork); this
 * file asks and caches. The backend runs on this machine (the Desktop's local gateway), so a file the user picks or
 * drops is sent as its absolute path and the backend reads it there. A remote gateway cannot read this machine's
 * files, so adding is not offered there (`canAddFiles`).
 *
 * - `$folderFiles`: by project id, the last answer: `{ folder, status, files }`. `status` is `missing` when the disk
 *   folder is gone (moved or deleted outside Athena); the backend then makes nothing at its path.
 * - `loadFolderFiles(id)`: ask again (the page opens, the window gets focus, "Check again", before a new chat).
 * - `addFilesToFolder(id, paths)`, `pickFilesForFolder(id)`, `removeFolderFile(id, path)`: change and re-cache;
 *   failures are told to the user by file name.
 */

import { jsonRpcErrorReason } from '@hermes/shared'
import { atom } from 'nanostores'

import { isDesktopFsRemoteMode, selectDesktopPaths } from '@/lib/desktop-fs'
import { notify } from '@/store/notifications'

import {
  FOLDERS_FILES_ADD_RPC,
  FOLDERS_FILES_LIST_RPC,
  FOLDERS_FILES_REMOVE_RPC
} from '../../../electron/athena/project-folders-types'

import { foldersRequest, type ManagedFolderInfo } from './store'

/**
 * A document's markdown copy (slice 15, `hermes_cli/athena_folder_texts.py::text_info`): `converting` (in the
 * background), `ready` (`markdown`: its path from the disk folder), `failed` (`reason`) or `waiting`.
 */
export interface FolderTextInfo {
  markdown?: null | string
  no_text_pages?: null | number[]
  reason?: null | string
  status: 'converting' | 'failed' | 'ready' | 'waiting'
}

/** `hermes_cli/athena_folder_files.py::FolderFile.to_dict`: one file, with its path from `files/`. */
export interface FolderFileInfo {
  /** Modified time, seconds since the epoch. */
  modified: number
  name: string
  /** From `files/`, `/`-separated: `2026/spring/a.pdf`. */
  path: string
  size: number
  /** Only for a document, and only from a backend with Athena's folders on (slice 15). */
  text?: FolderTextInfo | null
}

/** `folders.files.list`'s answer. */
export interface FolderFilesView {
  files: FolderFileInfo[]
  folder: ManagedFolderInfo
  /** Only the first files are listed: a folder that had files before the project may hold very many (F37 slice 32). */
  more?: boolean
  status: 'missing' | 'ok'
}

interface FailedCopy {
  name: string
  reason: string
  source: string
}

interface AddAnswer extends FolderFilesView {
  added: FolderFileInfo[]
  failed: FailedCopy[]
}

export const FILES_TEXT = {
  addFiles: 'Add files',
  addFailed: (name: string, reason: string) => `${name} was not added: ${reason}.`,
  added: (count: number) => (count === 1 ? '1 file added' : `${count} files added`),
  noRemote: 'Files can be added only on the computer the project’s folder is on.',
  pickTitle: 'Add files to the project',
  removeFailed: 'The file could not be removed'
} as const

/** The last answer for each managed folder, by project id. */
export const $folderFiles = atom<Readonly<Record<string, FolderFilesView>>>({})

function keep(projectId: string, view: FolderFilesView): FolderFilesView {
  const next: FolderFilesView = { files: view.files, folder: view.folder, more: view.more, status: view.status }

  $folderFiles.set({ ...$folderFiles.get(), [projectId]: next })

  return next
}

function markMissing(projectId: string): void {
  const last = $folderFiles.get()[projectId]

  if (last) {
    keep(projectId, { ...last, files: [], status: 'missing' })
  }
}

/** Ask the backend for the folder's files (and whether its disk folder is there), and cache the answer. */
export async function loadFolderFiles(projectId: string): Promise<FolderFilesView> {
  return keep(projectId, await foldersRequest<FolderFilesView>(FOLDERS_FILES_LIST_RPC, { id: projectId }))
}

/** Whether "Add files" can work here: the backend is on this computer. */
export function canAddFiles(): boolean {
  return !isDesktopFsRemoteMode()
}

/**
 * Copy `paths` (absolute, on this computer: files or directories) into the folder's `files/`. Each file that was not
 * added is told by its name; a gone disk folder is told with its path. Returns the files added.
 */
export async function addFilesToFolder(projectId: string, paths: readonly string[]): Promise<FolderFileInfo[]> {
  if (!paths.length) {
    return []
  }

  if (!canAddFiles()) {
    notify({ kind: 'error', message: FILES_TEXT.noRemote })

    return []
  }

  let answer: AddAnswer

  try {
    answer = await foldersRequest<AddAnswer>(FOLDERS_FILES_ADD_RPC, { id: projectId, paths: [...paths] })
  } catch (error) {
    if (jsonRpcErrorReason(error) === 'folder_missing') {
      markMissing(projectId)
    }

    notify({ kind: 'error', message: error instanceof Error ? error.message : String(error) })

    return []
  }

  keep(projectId, answer)

  for (const failed of answer.failed) {
    notify({ kind: 'error', message: FILES_TEXT.addFailed(failed.name, failed.reason) })
  }

  if (answer.added.length) {
    notify({ kind: 'success', message: FILES_TEXT.added(answer.added.length) })
  }

  return answer.added
}

/** The files the user chooses in the system's own dialog. */
export const pickPaths = (): Promise<string[]> => selectDesktopPaths({ multiple: true, title: FILES_TEXT.pickTitle })

/** "Add files": the system file picker, then `addFilesToFolder`. */
export async function pickFilesForFolder(projectId: string): Promise<FolderFileInfo[]> {
  if (!canAddFiles()) {
    notify({ kind: 'error', message: FILES_TEXT.noRemote })

    return []
  }

  return addFilesToFolder(projectId, await pickPaths())
}

/** Delete one file of the folder (its path from `files/`). The user's original, wherever it was, is not touched. */
export async function removeFolderFile(projectId: string, path: string): Promise<void> {
  keep(projectId, await foldersRequest<FolderFilesView>(FOLDERS_FILES_REMOVE_RPC, { id: projectId, path }))
}
