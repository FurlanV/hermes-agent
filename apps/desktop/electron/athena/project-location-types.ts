// Athena's Project section (F39 slice 04): the folders of a project on the HPC and on Expedition, as main and the
// renderer both name them. No runtime imports, so the renderer and the sandboxed preload can use these. What main does
// with them is in project-locations.ts. The plugin `athena_projects` keeps what the user adds (`location.*`).

import type { ExpeditionCallFailure } from './expedition-call'
import type { ExpeditionProject } from './expedition-projects'
import type { HpcSettingsProblem } from './hpc-cluster-types'
import type { ProjectRunNotConnected } from './project-run-types'

/** The channels (mirrored in preload-bridge.ts). Row F39's wildcard (`athena:projects:*`) registers them. */
export const PROJECT_LOCATION_CHANNELS = Object.freeze({
  /** renderer → main: what a folder on the cluster is. Reads, and changes nothing there. */
  check: 'athena:projects:location-check',
  /** renderer → main: the projects on Expedition the user's key can open. */
  expedition: 'athena:projects:location-expedition'
} as const)

/** The most names of what is in a folder that are answered. */
export const PROJECT_LOCATION_MAX_NAMES = 200

/** The most other folders one check compares with. */
export const PROJECT_LOCATION_MAX_OTHERS = 32

export interface ProjectLocationCheck {
  /** The project's other folders there: one that is the same folder under another path is named in the answer. */
  others?: string[]
  /** As typed: a full path, or one that starts with `~`, the user's home there. */
  path: string
}

/** The repository whose top folder a folder is. Each is empty when there is none, or git did not say. */
export interface ProjectLocationGit {
  branch: string
  head: string
  /** Its address, without a name, password or token. */
  remote: string
}

/**
 * What a folder on the cluster is:
 * - `ok`: it is there, and Athena may read it. `path` is the one to keep, `writable` whether the user may write there.
 * - `refused`: Athena does not use such a folder. `denied_path`: the lab's administrator keeps Athena out of it.
 * - `not_found`, `not_a_folder`, `unreadable`, `unresolvable` (a loop of links, a folder that cannot be entered).
 * - `not_connected`, `timed_out`: nothing is known.
 */
export type ProjectLocationCheckResult =
  | ProjectRunNotConnected
  | {
      git: null | ProjectLocationGit
      /** Names in the folder, a folder's with `/` at its end. Files are not opened. */
      names: string[]
      path: string
      /** The one of `others` that is this folder; null for none. */
      sameAs: null | string
      status: 'ok'
      writable: boolean
    }
  | { problem: HpcSettingsProblem; status: 'refused' }
  | {
      status: 'bad_request' | 'not_a_folder' | 'not_found' | 'timed_out' | 'unreadable' | 'unresolvable'
    }

export type ProjectExpeditionListResult =
  | { projects: ExpeditionProject[]; status: 'listed'; truncated: boolean }
  | { status: 'bad_request' | ExpeditionCallFailure }

/** Part of `window.athenaDesktop.projects` (preload-bridge.ts). A call rejects while its row is off. */
export interface AthenaProjectLocationsApi {
  /** Rows F39 and F19. */
  checkLocation: (location: ProjectLocationCheck) => Promise<ProjectLocationCheckResult>
  /** Rows F39 and F28. `search`: a part of the name. */
  expeditionProjects: (ask?: { search?: string }) => Promise<ProjectExpeditionListResult>
}
