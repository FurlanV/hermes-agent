// Athena's Project section (F39 slice 13): bringing a project's files where they are needed, as main and the renderer both
// name it: Pull and clone, a copy of a file on this computer, a move out of the scratch space. No runtime imports, so the
// renderer and the sandboxed preload can use these. What main does is in project-git.ts, project-copies.ts and
// project-move.ts; project-bring.ts has the channels.

/** The channels (mirrored in preload-bridge.ts), of row F39e. */
export const PROJECT_BRING_CHANNELS = Object.freeze({
  /** main → renderer: files of a project (its id) were copied or moved. */
  changed: 'athena:projects:files-changed',
  /** renderer → main: clone a repository into a folder of this computer. */
  clone: 'athena:projects:files-clone',
  cloneStop: 'athena:projects:files-clone-stop',
  /** renderer → main: copy one file from the HPC to this computer. */
  copy: 'athena:projects:files-copy',
  /** renderer → main: what files the user dropped are. */
  measure: 'athena:projects:files-measure',
  /** renderer → main: move a file or a folder to another folder of the project on the HPC. */
  move: 'athena:projects:files-move',
  /** renderer → main: the moves of a project that run or ended. */
  moves: 'athena:projects:files-moves',
  pull: 'athena:projects:files-pull',
  /** renderer → main: what was copied after the project's runs, and the rule for it. */
  results: 'athena:projects:files-results',
  resultsRule: 'athena:projects:files-results-rule',
  /** renderer → main: copy one small file from this computer to the HPC. */
  send: 'athena:projects:files-send'
} as const)

const MB = 1024 * 1024

/** The largest result that is copied by itself, and the most one run copies. */
export const RESULT_MAX_BYTES = 50 * MB
export const RUN_RESULTS_MAX_BYTES = 200 * MB

/** The largest single file Athena copies to or from the HPC when the user asks (`HPC_TRANSFER_MAX_BYTES`). */
export const COPY_MAX_BYTES = 100 * MB

/** A file over this is never copied by Athena: it stays, and the work goes to it. */
export const STAYS_BYTES = 1024 * MB

/** The user may set the size of a result that is copied by itself to one of these, in MB. */
export const RESULT_LIMITS_MB = [10, 25, 50] as const

/** In the project's main folder on this computer: the copies of what is on the HPC. */
export const RESULTS_FOLDER = 'hpc-results'

// ── git ─────────────────────────────────────────────────────────────────────

/** Why a Pull did nothing. */
export type PullStop =
  /** The remote's address is not `https://` or `ssh://`. */
  | 'address'
  /** This copy has commits the server does not have, and the server has nothing newer. */
  | 'ahead'
  /** Git has something unfinished in this folder, or another git runs there. */
  | 'busy'
  /** Files were changed here (`files`). */
  | 'changed_files'
  | 'disk_full'
  /** Both have commits the other lacks. */
  | 'diverged'
  | 'failed'
  | 'host_key'
  /** Files that are here and not in git have the names of new ones (`files`). */
  | 'in_the_way'
  | 'missing'
  /** The server does not have this branch. */
  | 'no_branch'
  | 'no_git'
  | 'no_remote'
  | 'not_a_repository'
  /** The HPC is not connected. */
  | 'not_connected'
  /** The server does not know the repository, or this user may not see it. */
  | 'not_found'
  /** The folder belongs to another user. */
  | 'not_yours'
  /** No branch is checked out. */
  | 'on_no_branch'
  /** The repository's own settings name programs git would run (`files`: these settings). */
  | 'programs'
  /** Nothing can be written in the folder. */
  | 'read_only'
  | 'refused'
  /** The server asks who this is: no key, or one that needs a password. */
  | 'sign_in'
  | 'timed_out'
  | 'unreachable'

/**
 * The Pull stopped while git wrote. `some`: the files in `files` are not as they were: each is the new version, or what the
 * user saved meanwhile. `unknown`: Athena could not see. Left out of an answer: nothing was changed.
 */
export type PullChanged = 'some' | 'unknown'

export type PullResult =
  /** `commits`: how many came. */
  | { commits: number; status: 'pulled' }
  /** The server has nothing this copy lacks. */
  | { status: 'nothing_newer' }
  /** `more`: how many names are not in `files`. */
  | { changed?: PullChanged; files?: string[]; more?: number; status: 'stopped'; why: PullStop }
  | { status: 'bad_request' }

export interface PullAsk {
  /** The id of the copy, one of the project's places. */
  location: string
  project: string
}

export interface CloneAsk {
  address: string
  /** The new folder's name. Left out: the repository's. */
  name?: string
  /** The folder it is put in: a full path on this computer. */
  parent: string
}

export type CloneStop =
  | 'address'
  /** The address holds a password or a token. */
  | 'address_password'
  | 'disk_full'
  | 'exists'
  | 'failed'
  | 'host_key'
  | 'name'
  | 'no_git'
  | 'no_parent'
  | 'not_found'
  | 'protected'
  | 'read_only'
  | 'sign_in'
  | 'stopped'
  | 'timed_out'
  | 'unreachable'

export type CloneResult =
  /** `path`: the new folder. */
  | { path: string; status: 'cloned' }
  /** `path`: with `exists`, what is there. */
  | { path?: string; status: 'stopped'; why: CloneStop }
  | { status: 'bad_request' | 'busy' }

// ── one file ────────────────────────────────────────────────────────────────

/** Why a file was not copied. */
export type CopyProblem =
  | 'changed'
  | 'connection_lost'
  | 'disk_full'
  | 'failed'
  | 'missing'
  /** This computer cannot have a file with this name. */
  | 'name'
  /** The project has no folder on this computer. */
  | 'no_folder'
  | 'not_a_file'
  | 'not_connected'
  | 'protected'
  | 'refused'
  /** It may hold a password or a key. */
  | 'secret'
  | 'timed_out'
  | 'too_large'
  | 'unreadable'

export interface CopyAsk {
  /** There is another file with this name: keep both. */
  keepBoth?: boolean
  /** The place it is in, or with `send` goes to. */
  location: string
  /** From the place's folder, with `/`. */
  path: string
  project: string
  /** The user was told the folder is synced and wants the copy. */
  synced?: boolean
}

export type CopyResult =
  /** `path`: the full path of the copy; `already`: this file was there already. */
  | { already?: true; path: string; status: 'copied' }
  /** Another file has this name (`path`). Nothing was replaced. */
  | { path: string; status: 'exists' }
  /** The folder on this computer is synced by `service`: the user is asked first. */
  | { service: string; status: 'synced' }
  | { status: 'problem'; why: CopyProblem }
  | { status: 'bad_request' }

export interface SendAsk {
  keepBoth?: boolean
  /** The place on the HPC it goes to. */
  location: string
  /** A full path on this computer. */
  path: string
  project: string
}

/** What one dropped file or folder is. */
export interface MeasuredFile {
  /** Files in it; null for a file, or when it was not counted to the end. */
  count: null | number
  kind: 'file' | 'folder' | 'repository'
  /** It was not counted to the end: `size` is the least it has. */
  more: boolean
  name: string
  path: string
  /** It may hold a password or a key: Athena does not copy it. */
  secret: boolean
  size: number
}

export interface MeasureResult {
  files: MeasuredFile[]
  /** How many of the paths are nothing Athena can read. */
  left: number
  status: 'measured'
}

// ── results after a run ─────────────────────────────────────────────────────

/** Why a result was not copied by itself. */
export type ResultWait =
  /** Another file has its name here. */
  | 'exists'
  | CopyProblem
  /** It is in no folder of the project: `path` is the name the plan has. */
  | 'no_place'
  /** The run's results together are over the limit. */
  | 'run_too_large'
  /** The folder on this computer is synced, and the user has not said yes. */
  | 'synced'
  /** The rule is off. */
  | 'off'

export interface RunResultFile {
  /** From the place's folder. */
  path: string
  size: null | number
  /** Null: it is on this computer. */
  wait: null | ResultWait
}

export interface RunResults {
  at: string
  files: RunResultFile[]
  item: null | string
  location: string
  token: string
}

/** The rule for copying results by itself, of one project. */
export interface ResultsRule {
  copy: boolean
  maxMb: (typeof RESULT_LIMITS_MB)[number]
  /** The user said yes to copies in a folder that is synced. */
  synced: boolean
}

export type ResultsView =
  | {
      /** The folder the copies go to; null when the project has none on this computer. */
      folder: null | string
      rule: ResultsRule
      runs: RunResults[]
      status: 'ok'
      /** The service that syncs the folder; null when none does. */
      sync: null | string
    }
  | { status: 'bad_request' | 'not_saved' }

export interface ResultsRuleAsk {
  project: string
  rule: Partial<ResultsRule>
}

// ── moves on the HPC ────────────────────────────────────────────────────────

export interface MoveAsk {
  from: { location: string; path: string }
  project: string
  /** The place it goes to: its folder, under the same name. */
  to: string
}

/** Why a move did not happen, or stopped. In each case the files are where they were. */
export type MoveProblem =
  /** The files changed while they were copied. */
  | 'changed'
  /** The copy is not the size of the original. */
  | 'different'
  | 'disk_full'
  | 'exists'
  | 'failed'
  | 'missing'
  | 'not_connected'
  | 'not_yours'
  /** It was cut off: the computer it ran on stopped it. */
  | 'cut_off'
  | 'refused'

export interface ProjectMove {
  at: string
  /** Bytes copied so far, and all of them; null when they are not known yet. */
  done: null | number
  from: string
  id: string
  /** Where the original is now: in the trash of its folder (`trash`), or still in its place (`kept`). Null: moved. */
  original: 'kept' | 'trash' | null
  problem: MoveProblem | null
  size: null | number
  state: 'moved' | 'moving' | 'stopped'
  to: string
}

export type MoveResult = { move: ProjectMove; status: 'started' } | { status: 'bad_request' } | { status: 'problem'; why: MoveProblem }

export type MovesResult = { moves: ProjectMove[]; status: 'ok' } | { status: 'bad_request' | 'not_connected' }

/** Part of `window.athenaDesktop.projects` (preload-bridge.ts). A call rejects while its row is off. */
export interface AthenaProjectBringApi {
  clone: (ask: CloneAsk) => Promise<CloneResult>
  cloneStop: () => Promise<void>
  copyHere: (ask: CopyAsk) => Promise<CopyResult>
  measure: (ask: { paths: string[]; project: string }) => Promise<MeasureResult | { status: 'bad_request' }>
  move: (ask: MoveAsk) => Promise<MoveResult>
  moves: (ask: { project: string }) => Promise<MovesResult>
  /** Files of a project were copied or moved. Returns the unsubscribe. */
  onFilesChanged: (callback: (project: string) => void) => () => void
  pull: (ask: PullAsk) => Promise<PullResult>
  results: (ask: { project: string }) => Promise<ResultsView>
  sendToHpc: (ask: SendAsk) => Promise<CopyResult>
  setResultsRule: (ask: ResultsRuleAsk) => Promise<ResultsView>
}
