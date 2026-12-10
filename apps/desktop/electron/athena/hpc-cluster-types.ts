// Athena HPC cluster (F19 slices 13, 14, 22, 23, 25, 36 and 48): the user's cluster settings and the connection test, as main
// and the renderer both see them, and the rules a value must pass. No runtime imports, so the renderer and the sandboxed
// preload can use these. Main is the authority: the form checks with the same rules only to say sooner what main
// would refuse.

import { type HpcPasswordSaving, hpcUsername } from './hpc-bridge-types'

/** The feature row that gates the "HPC cluster" settings and the `athena:hpc:*` channels. */
export const HPC_CLUSTER_FEATURE = 'F19'

/** The form's entry in the feature registry (row F19). */
export const HPC_CLUSTER_SETTINGS_ENTRY = 'settings-control:hpc-cluster'

export const HPC_CLUSTER_CHANNELS = Object.freeze({
  /** main → every window: the state after each change. */
  changed: 'athena:hpc:changed',
  delete: 'athena:hpc:delete',
  /** renderer → main: `{ paused }`, the "Pause cluster access" switch (slice 36). */
  pause: 'athena:hpc:pause',
  save: 'athena:hpc:save',
  signOut: 'athena:hpc:sign-out',
  status: 'athena:hpc:status',
  test: 'athena:hpc:test',
  /**
   * renderer → main: `{ action: 'size' | 'empty' }`, the trash of the agent's deletes (slice 23). With row F20 on
   * also `{ action: 'list' }` and `{ action: 'restore', item }` (F20 slice 11).
   */
  trash: 'athena:hpc:trash',
  /** renderer → main: `{ action: 'count' | 'cancel' }`, "Cancel all Athena jobs" (slice 30). */
  jobs: 'athena:hpc:jobs'
} as const)

export type HpcSettingsField = 'account' | 'partition' | 'projectFolder' | 'username' | 'writeFolders'

/**
 * The setting that is a list of folders. The form and the state carry it as text, one folder per line. (Slice 48
 * took the read folders away: what the agent reads is limited by the user's account on the cluster, not by Athena.)
 */
export type HpcFolderListField = 'writeFolders'

/** What the user saves. None of it is a secret. */
export interface HpcClusterSettings {
  /** The default Slurm account (null: none). */
  account: null | string
  /** The default Slurm partition (null: none). */
  partition: null | string
  /** The preferred project folder on the cluster: an absolute path, never `/` or a shared parent. */
  projectFolder: string
  /** The HPC user name: the one the local-models sign-in remembers too. */
  username: string
  /**
   * More folders the agent may write to (slice 22), beside the working directory: proposed in every new session.
   * The cluster has no per-user scratch folder to add to them (F23): scratch is local to a job.
   */
  writeFolders: string[]
}

/**
 * Why a value is refused, as a stable word: `required` (empty), `invalid` (not a user name, a Slurm name or a path
 * Athena can use), and for a folder `not_absolute`, `root` (`/`) and `shared_parent` (a folder other people's
 * folders are in). A list of folders is refused with the word of its first folder that does not pass, or with
 * `too_many`. `denied_path` (slice 25): the folder is one the signed client config keeps the agent out of
 * (`hpc.denied_paths`), or is inside one. Only main says it: the form and the dialog do not hold the list.
 */
export type HpcSettingsProblem =
  'denied_path' | 'invalid' | 'not_absolute' | 'required' | 'root' | 'shared_parent' | 'too_many'

export type HpcSettingsProblems = Partial<Record<HpcSettingsField, HpcSettingsProblem>>

export interface HpcClusterState {
  /** The login host the signed client config names (`hpc.login_host`). The form shows it and never asks for it. */
  host: string
  /**
   * Present, and true, while the user has paused the agent's cluster access (slice 36): main answers every request
   * of the agent's tools with `paused`. Absent while access is not paused.
   */
  paused?: true
  /** Whether the password can be, and is, saved on this computer (slice 15). Absent while that is not offered. */
  passwordSaving?: HpcPasswordSaving
  /** Whether the settings were saved (`hpc.json` exists and holds a project folder). */
  saved: boolean
  /**
   * What is saved; the user name is there as soon as either sign-in or the form remembered one. The write folders
   * are text, one folder per line, and left out when the user gave none.
   */
  settings: { [Field in Exclude<HpcSettingsField, HpcFolderListField>]: null | string } & {
    [Field in HpcFolderListField]?: string
  }
  /** Whether main is signed in to the cluster's login host now (after a connection test that got that far). */
  signedIn: boolean
}

/**
 * The first thing a connection test found wrong, as a stable word, in the order the test looks:
 * - `not_configured`: the settings are not saved;
 * - `host_key_unknown` (the build pins no key for the login host: it is never contacted), `host_key_mismatch` (it
 *   answered with another key: nothing was sent to it);
 * - `sign_in_needed` (main holds nothing to sign in with: the dialog must ask), `wrong_password`, `second_factor`
 *   (the login host asked for more than one password: not supported yet), `key_refused` and `key_unreadable` (a
 *   configured SSH key), `unreachable`, `ssh_unavailable` (a broken build);
 * - `folder_missing`, `folder_not_writable`;
 * - `slurm_unavailable` (`sinfo` did not answer), `accounts_unavailable` (the cluster did not list the user's
 *   accounts), `unknown_account`, `unknown_partition`;
 * - `no_answer`: a command on the login host ran out of time.
 */
export type HpcTestFailure =
  | 'accounts_unavailable'
  | 'folder_missing'
  | 'folder_not_writable'
  | 'host_key_mismatch'
  | 'host_key_unknown'
  | 'key_refused'
  | 'key_unreadable'
  | 'no_answer'
  | 'not_configured'
  | 'second_factor'
  | 'sign_in_needed'
  | 'slurm_unavailable'
  | 'ssh_unavailable'
  | 'unknown_account'
  | 'unknown_partition'
  | 'unreachable'
  | 'wrong_password'

/** How a connection test ended. It never carries what was signed in with. */
export interface HpcTestResult {
  /** Absent when every check passed. */
  failure?: HpcTestFailure
  ok: boolean
  state: HpcClusterState
}

/** Where the cluster can be reached from, as the HPC team's FAQ says (F23 slice 12). */
export const HPC_NETWORK_SENTENCE = 'The cluster is reached only from the hospital network or its VPN (GlobalProtect).'

/** Why a password the user is sure of may be refused, as the HPC team's FAQ says (F23 slice 12). */
export const HPC_PASSWORD_EXPIRY_SENTENCE =
  'If the password is right, it may have expired (the cluster asks for a new one every year). The Research Help Desk resets it.'

/** What the user reads for each outcome of a connection test. */
export const HPC_TEST_PASSED =
  'The connection works: Athena signed in, can write to your project folder, and Slurm answers.'

export const HPC_TEST_FAILURES: Readonly<Record<HpcTestFailure, string>> = {
  accounts_unavailable: 'Athena could not check your default account: the cluster did not list your Slurm accounts.',
  folder_missing: 'Your project folder does not exist on the cluster. Check the path, or create the folder first.',
  folder_not_writable: 'Your project folder is on the cluster, but your account cannot write to it.',
  host_key_mismatch:
    'Athena could not confirm it was talking to the cluster (host key mismatch), so nothing was sent. Contact your administrator.',
  host_key_unknown:
    "This version of Athena does not know the cluster's login node (unknown host key), so it did not connect. Contact your administrator.",
  key_refused: 'The cluster did not accept the SSH key on this computer.',
  key_unreadable: 'The SSH key on this computer could not be read.',
  no_answer: 'The cluster did not answer in time. Try again.',
  not_configured: 'Save your HPC username and project folder first.',
  second_factor: 'The cluster asked for a second sign-in step. Athena does not support that yet.',
  sign_in_needed: 'Sign in to test the connection.',
  slurm_unavailable: 'Athena signed in, but Slurm did not answer (sinfo). Try again later.',
  ssh_unavailable: 'Athena could not open the connection on this computer.',
  unknown_account: 'Your default account is not one of your Slurm accounts on the cluster.',
  unknown_partition: 'Your default partition is not a partition on the cluster.',
  unreachable: `Athena could not reach the cluster. ${HPC_NETWORK_SENTENCE} Check your connection and try again.`,
  wrong_password: `The cluster did not accept that username and password. Check them and try again. ${HPC_PASSWORD_EXPIRY_SENTENCE}`
}

export type HpcClusterSaveResult = { ok: false; problems: HpcSettingsProblems } | { ok: true; state: HpcClusterState }

/**
 * What main says of the trash (slice 23): how many trash folders it found and their size together, after emptying
 * them when that was asked. Or why it could not look: `not_configured` (no settings saved), `not_signed_in` (main
 * is not signed in to the cluster: the user tests the connection first), `failed` (the cluster did not answer).
 */
export type HpcTrashResult =
  | { emptied: boolean; folders: number; kilobytes: number; ok: true }
  | { failure: 'failed' | 'not_configured' | 'not_signed_in'; ok: false }

/** One item of the trash, as the HPC page lists it (F20 slice 11). */
export interface HpcTrashListItem {
  /** When it was deleted, in ms; null when the trash does not say. */
  deletedAt: null | number
  /** Names the item to main for a restore. The page sends it back as it is and shows nothing of it. */
  item: string
  /** Its size on the cluster's disk; null when the cluster did not say. */
  kilobytes: null | number
  kind: 'file' | 'folder' | 'other'
  /** Where it was deleted from; null when the trash does not say (it cannot be restored then). */
  originalPath: null | string
}

/**
 * The trash as the HPC page lists it (F20 slice 11, `{ action: 'list' }`): the items of every trash folder the
 * settings row covers, newest first, and their size together. `more`: there are more items than one list names.
 * The failures are the trash row's.
 */
export type HpcTrashListResult =
  | { items: HpcTrashListItem[]; kilobytes: number; more: boolean; ok: true }
  | { failure: 'failed' | 'not_configured' | 'not_signed_in'; ok: false }

/**
 * Why an item was not put back (F20 slice 11):
 * - `exists`: something is at its place now, and nothing was overwritten;
 * - `denied_path`: its place is in a folder the administrator keeps Athena out of;
 * - `outside_write_folders`: its place is not inside the folder whose trash it is in;
 * - `athena_folder`: its place is inside a `.athena` folder;
 * - `not_in_trash`: it is not an item of a trash the page covers, or is no longer there;
 * - `failed`, `not_configured`, `not_signed_in`: as for the trash row.
 */
export type HpcTrashRestoreFailure =
  | 'athena_folder'
  | 'denied_path'
  | 'exists'
  | 'failed'
  | 'not_configured'
  | 'not_in_trash'
  | 'not_signed_in'
  | 'outside_write_folders'

/** What main says of a restore (`{ action: 'restore', item }`): where the item is again, or why it is not. */
export type HpcTrashRestoreResult = { failure: HpcTrashRestoreFailure; ok: false } | { ok: true; path: string }

/**
 * What main says of Athena's jobs in the user's queue (slice 30): how many there are (after cancelling them, when
 * that was asked: those left), and how many it cancelled. Or why it could not look, as for the trash.
 */
export type HpcAthenaJobsResult =
  { cancelled: number; count: number; ok: true } | { failure: 'failed' | 'not_configured' | 'not_signed_in'; ok: false }

/** `window.athenaDesktop.hpcCluster` (preload-bridge.ts). Every call is refused while feature row F19 is off. */
export interface AthenaHpcClusterApi {
  /** Remove the saved settings, and forget the user name and the sign-in with them, a saved password too. */
  delete: () => Promise<HpcClusterState>
  onChanged: (callback: (state: HpcClusterState) => void) => () => void
  /**
   * Pause the agent's cluster access, or turn it back on. Paused, main refuses every request of the agent's tools,
   * cuts off the commands it is running and closes its session dialogs. The user's jobs, the sign-in and local
   * models are not touched, and the connection test still works.
   */
  pause: (paused: boolean) => Promise<HpcClusterState>
  save: (settings: { [Field in HpcSettingsField]?: null | string }) => Promise<HpcClusterSaveResult>
  /** Sign out of the HPC as a whole: the password is forgotten, for local models too, and so is a saved one. */
  signOut: () => Promise<HpcClusterState>
  status: () => Promise<HpcClusterState>
  /**
   * The trash of the agent's deletes on the cluster (slice 23): its size (`size`), or empty it (`empty`) and
   * answer what is left. It covers the trash of every folder the settings and the remembered sessions name.
   */
  trash: (action: 'empty' | 'size') => Promise<HpcTrashResult>
  /**
   * The items of that trash, newest first (F20 slice 11). With feature row F20 off main answers `failed`.
   */
  trashList: () => Promise<HpcTrashListResult>
  /** Put one item of that list back where it was deleted from, never over something (F20 slice 11). */
  trashRestore: (item: string) => Promise<HpcTrashRestoreResult>
  /**
   * The jobs Athena submitted that are in the user's queue (slice 30): how many (`count`), or cancel them all
   * (`cancel`) and answer how many it cancelled and how many are left. No other job of the user's is touched.
   */
  jobs: (action: 'cancel' | 'count') => Promise<HpcAthenaJobsResult>
  /**
   * Test the connection with the saved settings. With a sign-in (the dialog's password, sent once): main keeps it
   * in memory and signs in with it, and with `save` saves it on this computer once the cluster has accepted it.
   * Answers once the test is over.
   */
  test: (signIn?: { password: string; save?: boolean }) => Promise<HpcTestResult>
}

// ── The rules ───────────────────────────────────────────────────────────────

/** Where every user's own project folder is. The folder itself and everything above it is shared. */
const PROJECT_ROOT = ['hpf', 'largeprojects', 'tcagstor', 'users']

/** The project folder the form proposes for a user. */
export const defaultProjectFolder = (username: string): string => `/${[...PROJECT_ROOT, username].join('/')}`

const MAX_PATH_LENGTH = 1024

/**
 * A project folder as it is saved (no doubled or trailing `/`), or why it is refused. `.` and `..` are refused
 * rather than resolved, so what is saved is what the rules were checked on.
 */
export function projectFolder(value: unknown): { folder: string } | { problem: HpcSettingsProblem } {
  const text = typeof value === 'string' ? value.trim() : ''

  if (!text) {
    return { problem: 'required' }
  }

  if (!text.startsWith('/')) {
    return { problem: 'not_absolute' }
  }

  const parts = text.split('/').filter(Boolean)

  // eslint-disable-next-line no-control-regex
  if (text.length > MAX_PATH_LENGTH || /[\u0000-\u001f\u007f]/.test(text) || parts.some(part => /^\.\.?$/.test(part))) {
    return { problem: 'invalid' }
  }

  if (parts.length === 0) {
    return { problem: 'root' }
  }

  // A folder at the top (`/hpf`, `/scratch`, `/home`) and every folder above the users' own ones.
  if (
    parts.length === 1 ||
    (parts.length <= PROJECT_ROOT.length && parts.every((part, at) => part === PROJECT_ROOT[at]))
  ) {
    return { problem: 'shared_parent' }
  }

  return { folder: `/${parts.join('/')}` }
}

/** The most folders one list holds: a few lab data folders, not a file system. */
export const HPC_MAX_FOLDERS = 16

/** The lines of a list of folders kept as text. */
export const hpcFolderLines = (text: null | string | undefined): string[] =>
  (text ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

/**
 * A list of folders as it is kept (each under the rules of the project folder, none twice), or why it is refused:
 * the word of the first folder that does not pass, or `too_many`. Taken as an array of paths, or as text with one
 * path per line, which is how a form holds it. Empty lines are left out.
 */
export function folderList(value: unknown): { folders: string[] } | { problem: HpcSettingsProblem } {
  if (value !== undefined && value !== null && typeof value !== 'string' && !Array.isArray(value)) {
    return { problem: 'invalid' }
  }

  const given: unknown[] = Array.isArray(value) ? value : hpcFolderLines(typeof value === 'string' ? value : '')
  const folders: string[] = []

  for (const entry of given) {
    if (typeof entry !== 'string') {
      return { problem: 'invalid' }
    }

    if (entry.trim() === '') {
      continue
    }

    const checked = projectFolder(entry)

    if ('problem' in checked) {
      return checked
    }

    if (!folders.includes(checked.folder)) {
      folders.push(checked.folder)
    }
  }

  return folders.length > HPC_MAX_FOLDERS ? { problem: 'too_many' } : { folders }
}

/** Whether a path is a folder or inside it. Both as they are kept: absolute, no doubled or trailing `/`. */
export const insideFolder = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)

/** The most folders `hpc.denied_paths` may name, and the longest one (athena_schemas `HPC_MAX_DENIED_PATHS`). */
export const HPC_MAX_DENIED_PATHS = 32
export const HPC_MAX_DENIED_PATH_LENGTH = 512

/**
 * A folder as `hpc.denied_paths` names one (athena_schemas `ClusterFolder`): a full path with no `.` or `..` part,
 * no doubled or trailing `/` and no control character, never `/`. Null for anything else.
 */
export function deniedPath(value: unknown): null | string {
  if (
    typeof value !== 'string' ||
    value.length > HPC_MAX_DENIED_PATH_LENGTH ||
    !value.startsWith('/') ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return null
  }

  const parts = value.slice(1).split('/')

  return parts.some(part => part === '' || part === '.' || part === '..') ? null : value
}

/**
 * The denied folder a path is, or is inside; null when it is in none. Both as they are kept (`insideFolder`). A
 * folder above a denied one is in none: it can be a session's folder, and the file tool still refuses what is
 * under the denied one (hpc-files.ts).
 */
export const deniedFolderOf = (path: string, denied: readonly string[]): null | string =>
  denied.find(folder => insideFolder(path, folder)) ?? null

/** A Slurm account or partition name: letters, digits and `_ . + @ -`, never starting with `-`. */
const SLURM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+@-]{0,63}$/

/** An optional Slurm name: null when left empty, undefined when it is not one. */
export function slurmName(value: unknown): null | string | undefined {
  const text = typeof value === 'string' ? value.trim() : ''

  if (!text) {
    return value === undefined || value === null || typeof value === 'string' ? null : undefined
  }

  return SLURM_NAME.test(text) ? text : undefined
}

/**
 * The settings as they are saved, or what is wrong with each field. `denied` is `hpc.denied_paths` of the signed
 * client config, which main passes: the project folder and every write folder must be outside them (`denied_path`).
 * A `readFolders` value saved by an older Desktop is not a setting any more (slice 48): it is ignored.
 */
export function checkHpcSettings(
  input: unknown,
  denied: readonly string[] = []
): { problems: HpcSettingsProblems } | { settings: HpcClusterSettings } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in HpcSettingsField]?: unknown }
  const problems: HpcSettingsProblems = {}
  const username = hpcUsername(given.username)
  const folder = projectFolder(given.projectFolder)
  const account = slurmName(given.account)
  const partition = slurmName(given.partition)
  const writeFolders = folderList(given.writeFolders)

  if ('problem' in writeFolders) {
    problems.writeFolders = writeFolders.problem
  }

  if (!username) {
    problems.username = typeof given.username === 'string' && given.username.trim() ? 'invalid' : 'required'
  }

  if ('problem' in folder) {
    problems.projectFolder = folder.problem
  }

  if (account === undefined) {
    problems.account = 'invalid'
  }

  if (partition === undefined) {
    problems.partition = 'invalid'
  }

  if (
    !username ||
    'problem' in folder ||
    account === undefined ||
    partition === undefined ||
    'problem' in writeFolders
  ) {
    return { problems }
  }

  if (deniedFolderOf(folder.folder, denied)) {
    problems.projectFolder = 'denied_path'
  }

  if (writeFolders.folders.some(entry => deniedFolderOf(entry, denied))) {
    problems.writeFolders = 'denied_path'
  }

  if (Object.keys(problems).length > 0) {
    return { problems }
  }

  return {
    settings: {
      account,
      partition,
      projectFolder: folder.folder,
      username,
      writeFolders: writeFolders.folders
    }
  }
}
