// Athena HPC cluster (F19 slices 13, 14 and 36): the user's cluster settings and the connection test, as main and the
// renderer both see them, and the rules a value must pass. No runtime imports, so the renderer and the sandboxed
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
  test: 'athena:hpc:test'
} as const)

export type HpcSettingsField = 'account' | 'partition' | 'projectFolder' | 'username'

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
}

/**
 * Why a value is refused, as a stable word: `required` (empty), `invalid` (not a user name, a Slurm name or a path
 * Athena can use), and for the project folder `not_absolute`, `root` (`/`) and `shared_parent` (a folder other
 * people's folders are in).
 */
export type HpcSettingsProblem = 'invalid' | 'not_absolute' | 'required' | 'root' | 'shared_parent'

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
  /** What is saved; the user name is there as soon as either sign-in or the form remembered one. */
  settings: { [Field in HpcSettingsField]: null | string }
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
  unreachable: 'Athena could not reach the cluster. Check your network connection and try again.',
  wrong_password: 'The cluster did not accept that username and password. Check them and try again.'
}

export type HpcClusterSaveResult = { ok: false; problems: HpcSettingsProblems } | { ok: true; state: HpcClusterState }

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

/** The settings as they are saved, or what is wrong with each field. */
export function checkHpcSettings(input: unknown): { problems: HpcSettingsProblems } | { settings: HpcClusterSettings } {
  const given = (input && typeof input === 'object' ? input : {}) as { [Field in HpcSettingsField]?: unknown }
  const problems: HpcSettingsProblems = {}
  const username = hpcUsername(given.username)
  const folder = projectFolder(given.projectFolder)
  const account = slurmName(given.account)
  const partition = slurmName(given.partition)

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

  if (!username || 'problem' in folder || account === undefined || partition === undefined) {
    return { problems }
  }

  return { settings: { account, partition, projectFolder: folder.folder, username } }
}
