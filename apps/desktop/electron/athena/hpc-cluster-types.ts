// Athena HPC cluster (F19 slice 13): the user's cluster settings, as main and the renderer both see them, and the
// rules a value must pass. No runtime imports, so the renderer and the sandboxed preload can use these. Main is the
// authority: the form checks with the same rules only to say sooner what main would refuse.

import { hpcUsername } from './hpc-bridge-types'

/** The feature row that gates the "HPC cluster" settings and the `athena:hpc:*` channels. */
export const HPC_CLUSTER_FEATURE = 'F19'

/** The form's entry in the feature registry (row F19). */
export const HPC_CLUSTER_SETTINGS_ENTRY = 'settings-control:hpc-cluster'

export const HPC_CLUSTER_CHANNELS = Object.freeze({
  /** main → every window: the state after each change. */
  changed: 'athena:hpc:changed',
  delete: 'athena:hpc:delete',
  save: 'athena:hpc:save',
  status: 'athena:hpc:status'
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
  /** Whether the settings were saved (`hpc.json` exists and holds a project folder). */
  saved: boolean
  /** What is saved; the user name is there as soon as either sign-in or the form remembered one. */
  settings: { [Field in HpcSettingsField]: null | string }
}

export type HpcClusterSaveResult = { ok: false; problems: HpcSettingsProblems } | { ok: true; state: HpcClusterState }

/** `window.athenaDesktop.hpcCluster` (preload-bridge.ts). Every call is refused while feature row F19 is off. */
export interface AthenaHpcClusterApi {
  /** Remove the saved settings, and forget the user name and the sign-in with them. */
  delete: () => Promise<HpcClusterState>
  onChanged: (callback: (state: HpcClusterState) => void) => () => void
  save: (settings: { [Field in HpcSettingsField]?: null | string }) => Promise<HpcClusterSaveResult>
  status: () => Promise<HpcClusterState>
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
