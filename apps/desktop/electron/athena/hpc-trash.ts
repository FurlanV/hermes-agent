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

import type { HpcCluster } from './hpc-cluster'
import { defaultScratchFolder, type HpcClusterState, hpcFolderLines, type HpcTrashResult } from './hpc-cluster-types'
import { hpcFilesStep } from './hpc-files-node'
import { readHpcSavedSessions } from './hpc-saved-sessions'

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
  /** How long the step on the login node may take, in ms. */
  stepTimeoutMs?: number
}

/** The size of the trash (`{ action: 'size' }`), or empty it and answer what is left (`{ action: 'empty' }`). */
export async function hpcTrash(
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly' | 'state'>,
  input: unknown,
  options: HpcTrashOptions
): Promise<HpcTrashResult> {
  const action = (input as { action?: unknown } | null | undefined)?.action

  if (action !== 'size' && action !== 'empty') {
    return { failure: 'failed', ok: false }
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
  const answer = await hpcFilesStep(client, action, folders, { timeoutMs: options.stepTimeoutMs ?? STEP_TIMEOUT_MS })

  if ('failure' in answer || !answer.lines.includes('done')) {
    return { failure: 'failed', ok: false }
  }

  const sizes = answer.lines
    .filter(line => line.startsWith('size:'))
    .map(line => Number(line.slice('size:'.length)))
    .filter(size => Number.isSafeInteger(size) && size >= 0)

  return {
    emptied: action === 'empty',
    folders: sizes.length,
    kilobytes: sizes.reduce((sum, size) => sum + size, 0),
    ok: true
  }
}
