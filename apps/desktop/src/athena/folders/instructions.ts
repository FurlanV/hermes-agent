/**
 * F18, project folders: a managed folder's instructions (slice 11), as the backend keeps them.
 *
 * The backend stores them in the project store and writes them into the folder's context file (`.hermes.md`), which
 * new chats in the folder read (`folders.instructions.*`, `hermes_cli/athena_folder_instructions.py` in the fork). The
 * file is never read back, so this always shows the stored text. A chat that is already open keeps the system prompt
 * it started with.
 *
 * - `$folderInstructions`: by project id, the last answer `{ instructions, refused }`.
 * - `loadFolderInstructions(id)`, `saveFolderInstructions(id, text)`: ask and store. A save the backend refuses throws
 *   `InstructionsRefusal` with the reason and, for text hermes would refuse, the line to change.
 */

import { JsonRpcGatewayError } from '@hermes/shared'
import { atom } from 'nanostores'

import {
  FOLDERS_INSTRUCTIONS_GET_RPC,
  FOLDERS_INSTRUCTIONS_SET_RPC
} from '../../../electron/athena/project-folders-types'

import { foldersRequest, type ManagedFolderInfo } from './store'

/** Most characters the backend stores (`MAX_INSTRUCTIONS_CHARS`). */
export const MAX_INSTRUCTIONS_CHARS = 4000

/** `folders.instructions.get|set`'s answer. `refused`: what hermes's scan matches in stored text now (normally none). */
export interface FolderInstructionsView {
  folder: ManagedFolderInfo
  instructions: string
  refused: string[]
}

/** A save the backend refused: `instructions_blocked` (with `line`, when one line is the cause) or too long. */
export class InstructionsRefusal extends Error {
  constructor(
    message: string,
    readonly reason: string,
    readonly line: string
  ) {
    super(message)
    this.name = 'InstructionsRefusal'
  }
}

export const $folderInstructions = atom<Readonly<Record<string, FolderInstructionsView>>>({})

/** Cache an answer, read defensively: an older backend (or another answer) may leave a field out. */
function keep(projectId: string, view: Partial<FolderInstructionsView>): FolderInstructionsView {
  const next: FolderInstructionsView = {
    folder: view.folder as ManagedFolderInfo,
    instructions: typeof view.instructions === 'string' ? view.instructions : '',
    refused: Array.isArray(view.refused) ? view.refused : []
  }

  $folderInstructions.set({ ...$folderInstructions.get(), [projectId]: next })

  return next
}

export async function loadFolderInstructions(projectId: string): Promise<FolderInstructionsView> {
  return keep(projectId, await foldersRequest<FolderInstructionsView>(FOLDERS_INSTRUCTIONS_GET_RPC, { id: projectId }))
}

export async function saveFolderInstructions(projectId: string, text: string): Promise<FolderInstructionsView> {
  try {
    return keep(
      projectId,
      await foldersRequest<FolderInstructionsView>(FOLDERS_INSTRUCTIONS_SET_RPC, { id: projectId, instructions: text })
    )
  } catch (error) {
    const data = error instanceof JsonRpcGatewayError ? (error.data as { line?: unknown; reason?: unknown }) : null

    if (data && typeof data.reason === 'string' && data.reason.startsWith('instructions_')) {
      throw new InstructionsRefusal(error instanceof Error ? error.message : String(error), data.reason, String(data.line ?? ''))
    }

    throw error
  }
}
