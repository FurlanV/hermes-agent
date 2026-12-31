// Athena's Project section (F39 slice 12): what is in a project's folder on the HPC or on Expedition, as main and the
// renderer both name it. No runtime imports, so the renderer and the sandboxed preload can use these. What main does is in
// project-files.ts. The window hands an answer on to the plugin `athena_projects` as it is (`files.keep`), so the names
// here are the plugin's.

/** The channels (mirrored in preload-bridge.ts), of row F39e. */
export const PROJECT_FILE_CHANNELS = Object.freeze({
  /** renderer → main: what is in a project on Expedition. */
  expedition: 'athena:projects:files-expedition',
  /** renderer → main: what is in a folder on the cluster, and where its repository stands. */
  hpc: 'athena:projects:files-hpc'
} as const)

/** What one look at a place lists at most. */
export const PROJECT_FILES_MAX_NAMES = 5000
export const PROJECT_FILES_MAX_DEPTH = 4

/** A place is not listed again sooner than this, unless the user asks. */
export const PROJECT_FILES_AGAIN_MS = 5 * 60_000

/** The most commits one look compares a repository with. */
export const PROJECT_FILES_MAX_COMMITS = 20

export interface ProjectFileEntry {
  /** Whether `path` is the name there: one that is not text is written with its odd bytes spelled out (`\xE9`). */
  exact: boolean
  /** `repository`: a folder with a git repository. `link`: it is not followed. */
  kind: 'file' | 'folder' | 'link' | 'repository'
  /** Unix seconds; null when it is not known. */
  modified: null | number
  /** A folder that was not read whole. */
  more: boolean
  /** From the place's folder, with `/`. */
  path: string
  /** Bytes, for a file. */
  size: null | number
}

export interface ProjectFilesGit {
  /** By each commit asked: how many commits this copy has that it lacks, and the other way round; null when this copy
   *  does not have that commit. A commit git did not answer about is not there. */
  beside: Record<string, [number, number] | null>
  branch: string
  committed_at: null | number
  head: string
  /** Its address, without a name, password or token. */
  remote: string
  /** Old commits are missing here, so a commit it does not have may only be old. */
  shallow: boolean
}

/** Why a place could not be listed. `unsupported`: the login node has no `perl`. */
export type ProjectFilesTrouble =
  | 'failed'
  | 'missing'
  | 'not_connected'
  | 'refused'
  | 'signed_out'
  | 'timed_out'
  | 'unavailable'
  | 'unreadable'
  | 'unresolvable'
  | 'unsupported'

export type ProjectFilesResult =
  | {
      files: ProjectFileEntry[]
      git: null | ProjectFilesGit
      /** Why these are not all: there are too many names, or it took too long. */
      more: '' | 'names' | 'time'
      status: 'listed'
    }
  /** It was listed less than five minutes ago. Nothing ran. */
  | { status: 'recent' }
  | { status: 'trouble'; trouble: ProjectFilesTrouble }
  | { status: 'bad_request' }

export interface ProjectFilesAsk {
  /** The user asked: list it now. */
  again?: boolean
  /** The commits the repository's other copies are at. */
  commits?: string[]
  /** The folder on the cluster, or the project's id on Expedition. */
  path: string
}

/** Part of `window.athenaDesktop.projects` (preload-bridge.ts). A call rejects while its row is off. */
export interface AthenaProjectFilesApi {
  /** Rows F39e, F39 and F28. */
  listExpeditionFiles: (ask: ProjectFilesAsk) => Promise<ProjectFilesResult>
  /** Rows F39e, F39 and F19. */
  listHpcFiles: (ask: ProjectFilesAsk) => Promise<ProjectFilesResult>
}
