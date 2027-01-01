// Athena HPC cluster (F19 slices 19, 20, 22 and 48): the agent's session on the cluster, as main and the renderer both see
// it, and the rules its values must pass. No runtime imports beyond the settings' own rules, so the renderer and the
// sandboxed preload can use these. Main is the authority: the dialog checks with the same rules only to say sooner
// what main would refuse.
//
// "Session" here is what the user agrees the agent works with in one chat: a working directory, the folders it may
// write to (slice 22), a default Slurm account and partition, and an environment setup. It is not the SSH session of
// hpc-session.ts.
//
// The folders. The agent's file tool (`hpc_files`, hpc-files.ts) writes only inside the write folders: the working
// directory, always, and `writeFolders`. It reads and lists anywhere the user's account on the cluster may (slice 48:
// the cluster controls access, so Athena does not limit what the agent reads; the read folders of slice 22 are
// gone). Only the folders the administrator denies (`hpc.denied_paths`) are refused to every operation. The folders
// do not fence the shell (`hpc_run`): see hpc-files.ts for what they are worth.
//
// A session object is these values and nothing else. A new value is a new field here, a new rule in
// `checkHpcSessionValues`, and a new row in the dialog. It holds no resource numbers: each job's are approved when it
// is submitted (slice 27, hpc-job-types.ts).

import { folderList, type HpcSettingsProblem, projectFolder, slurmName } from './hpc-cluster-types'
import type { ChatProjectShown } from './project-rule-types'

export const HPC_SESSION_CHANNELS = Object.freeze({
  /** renderer → main: the user's answer to one open request. The only thing that can accept a session. */
  answer: 'athena:hpc:session:answer',
  /** main → every window: the open requests, after each change. */
  changed: 'athena:hpc:session:changed',
  /** renderer → main: the open requests (a window that opened, or reloaded, after one was made). */
  pending: 'athena:hpc:session:pending'
} as const)

export type HpcSessionField = 'account' | 'environmentSetup' | 'partition' | 'workingDirectory' | 'writeFolders'

export const HPC_SESSION_FIELDS: readonly HpcSessionField[] = [
  'workingDirectory',
  'writeFolders',
  'account',
  'partition',
  'environmentSetup'
]

/** What a session is made of. None of it is a secret. */
export interface HpcSessionValues {
  /** The default Slurm account (null: none is set). */
  account: null | string
  /** Shell commands run once when the chat's shell starts (module loads, an environment); empty for none. */
  environmentSetup: string
  /** The default Slurm partition (null: none is set). */
  partition: null | string
  /** Where the chat's shell starts: an absolute path on the cluster, under the rules of the project folder. */
  workingDirectory: string
  /** More folders the agent may write to, beside the working directory: each under the working directory's rules. */
  writeFolders: string[]
}

/** The folders the agent may write to in a session: the working directory first. */
export const hpcWriteFolders = (values: HpcSessionValues): string[] => [values.workingDirectory, ...values.writeFolders]

/**
 * Why a value is refused: the words of the settings form (a list of folders has the word of its first folder that
 * does not pass, or `too_many`; `denied_path` for a folder the signed client config keeps the agent out of, which
 * only main says), and for the environment setup `too_long` and `not_allowed` (it holds a command main refuses to
 * run on the cluster, hpc-deny-list.ts).
 */
export type HpcSessionProblem = 'not_allowed' | 'too_long' | HpcSettingsProblem

export type HpcSessionProblems = Partial<Record<HpcSessionField, HpcSessionProblem>>

/** The longest environment setup, in bytes: a few lines of `module load` and an activation. */
export const HPC_SESSION_MAX_SETUP_BYTES = 4096

/**
 * One proposed session waiting for the user in the Athena window. With row F39 on it names the project the chat is in,
 * and Accept ties the session to that project (F39 slice 05).
 */
export interface HpcSessionRequest extends ChatProjectShown {
  /** Made by main for this request; an answer names it. */
  id: string
  /**
   * Whether these are the values last accepted in this working directory, proposed again in a chat that has no
   * session yet (slice 20): the dialog then opens as one line, "Same as last time", with Use and Edit.
   */
  sameAsLast: boolean
  values: HpcSessionValues
  /**
   * True when the user asked for the dialog themselves, to change the chat's session (F20 slice 08,
   * `athena:hpc:view:edit`): the values are the session's as it is. No tool call waits on the answer.
   */
  edit?: boolean
  /** With `edit`: whether the session's box "Let the agent go on when a job ends" is ticked now. */
  jobNotices?: boolean
  /**
   * The chat's project is at "Runs small jobs" (F39 slice 17): the dialog says that Athena starts small jobs of this
   * project without asking, and only a session that was accepted in such a dialog lets one go.
   */
  smallJobs?: true
}

/**
 * What the window sends back. On `accept`, the values as the user left them: a list of folders as a list, or as
 * the text of the dialog's field, one folder per line; and `jobNotices`, the dialog's box "Let the agent go on when a
 * job ends" (F19 slice 31, off unless ticked). It is the user's alone: the agent's proposal cannot set it.
 */
export type HpcSessionAnswer =
  | {
      action: 'accept'
      id: string
      jobNotices?: boolean
      values: { [Field in HpcSessionField]?: null | string | string[] }
    }
  | { action: 'cancel'; id: string }

/**
 * What main says of an answer: taken; refused with what is wrong with each field (the request stays open); or
 * `gone` (the request was answered in another window, or closed).
 */
export type HpcSessionAnswerResult =
  { ok: false; problems: HpcSessionProblems } | { ok: false; reason: 'gone' } | { ok: true }

/** `window.athenaDesktop.hpcSession` (preload-bridge.ts). Every call is refused while feature row F19 is off. */
export interface AthenaHpcSessionApi {
  answer: (answer: HpcSessionAnswer) => Promise<HpcSessionAnswerResult>
  onChanged: (callback: (requests: HpcSessionRequest[]) => void) => () => void
  pending: () => Promise<HpcSessionRequest[]>
}

// ── The rules ───────────────────────────────────────────────────────────────

/** An environment setup as it is kept (trimmed, `\n` line ends), or why it is refused. */
export function environmentSetup(value: unknown): { problem: HpcSessionProblem } | { setup: string } {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    return { problem: 'invalid' }
  }

  const text = (typeof value === 'string' ? value : '').replace(/\r\n?/g, '\n').trim()

  // Lines and tabs are text; any other control character is not something a person typed.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) {
    return { problem: 'invalid' }
  }

  return new TextEncoder().encode(text).length > HPC_SESSION_MAX_SETUP_BYTES ? { problem: 'too_long' } : { setup: text }
}

/**
 * A session's values as they take effect, or what is wrong with each field. The working directory passes the rules
 * of the project folder (absolute, no control character, no `.` or `..`, never `/` or a folder other people's
 * folders are in), and so does every write folder; the account and the partition pass those of the settings form (a
 * short Slurm name). A write folder that is the working directory is left out: it says nothing new. Anything else
 * the input holds (`readFolders` from a session saved before slice 48) is ignored.
 */
export function checkHpcSessionValues(input: unknown): { problems: HpcSessionProblems } | { values: HpcSessionValues } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in HpcSessionField]?: unknown }
  const problems: HpcSessionProblems = {}
  const folder = projectFolder(given.workingDirectory)
  const account = slurmName(given.account)
  const partition = slurmName(given.partition)
  const setup = environmentSetup(given.environmentSetup)
  const writeFolders = folderList(given.writeFolders)

  if ('problem' in folder) {
    problems.workingDirectory = folder.problem
  }

  if ('problem' in writeFolders) {
    problems.writeFolders = writeFolders.problem
  }

  if (account === undefined) {
    problems.account = 'invalid'
  }

  if (partition === undefined) {
    problems.partition = 'invalid'
  }

  if ('problem' in setup) {
    problems.environmentSetup = setup.problem
  }

  if (
    'problem' in folder ||
    account === undefined ||
    partition === undefined ||
    'problem' in setup ||
    'problem' in writeFolders
  ) {
    return { problems }
  }

  const write = writeFolders.folders.filter(entry => entry !== folder.folder)

  return {
    values: {
      account,
      environmentSetup: setup.setup,
      partition,
      workingDirectory: folder.folder,
      writeFolders: write
    }
  }
}

/** Whether two values of a session are the same: a list of folders by its folders, in their order. */
export const sameHpcSessionValue = (a: null | string | string[], b: null | string | string[]): boolean =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((entry, at) => entry === b[at]) : a === b

/** Whether two sessions are the same in every value. */
export const sameHpcSession = (a: HpcSessionValues, b: HpcSessionValues): boolean =>
  HPC_SESSION_FIELDS.every(field => sameHpcSessionValue(a[field], b[field]))
