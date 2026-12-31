// Athena's Project section (F39 slice 05): how far Athena may go in a project, as main and the renderer both name it. No
// runtime imports, so the renderer and the sandboxed preload can use these. What main does with them is in
// project-rules.ts.

/**
 * How far Athena may go in a project: `suggests` ("Only suggests"), `asks` ("Prepares, then asks", what a project has
 * until the user says otherwise) and `small` ("Runs small jobs", which this version does not have yet).
 */
export type ProjectLevel = 'asks' | 'small' | 'suggests'

/** From the least to the most. */
export const PROJECT_LEVELS: readonly ProjectLevel[] = Object.freeze(['suggests', 'asks', 'small'])

/** The level of a project nobody set one for. */
export const PROJECT_DEFAULT_LEVEL: ProjectLevel = 'asks'

/** What Athena does by itself, asks for, or never does. */
export type ProjectAnswer = 'asks' | 'never' | 'own'

export type ProjectAction = 'cancel' | 'expedition' | 'large_job' | 'move' | 'outside' | 'read' | 'script' | 'small_job'

/**
 * The rules, in the order they are shown. The one place they are written down: main asks it before a job and before a
 * write to Expedition, and the Compute tab shows it. The plugin (athena_projects) asks about a move, and the Guard
 * about a job script, by the level alone. A cancel asks at every level (project-stops.ts).
 */
export const PROJECT_RULES: readonly { action: ProjectAction; answers: Readonly<Record<ProjectLevel, ProjectAnswer>> }[] =
  Object.freeze([
    { action: 'read', answers: { asks: 'own', small: 'own', suggests: 'own' } },
    { action: 'move', answers: { asks: 'own', small: 'own', suggests: 'asks' } },
    { action: 'script', answers: { asks: 'own', small: 'own', suggests: 'asks' } },
    { action: 'small_job', answers: { asks: 'asks', small: 'own', suggests: 'never' } },
    { action: 'large_job', answers: { asks: 'asks', small: 'asks', suggests: 'never' } },
    { action: 'cancel', answers: { asks: 'asks', small: 'asks', suggests: 'asks' } },
    { action: 'expedition', answers: { asks: 'asks', small: 'asks', suggests: 'never' } },
    { action: 'outside', answers: { asks: 'never', small: 'never', suggests: 'never' } }
  ])

export const projectAnswer = (level: ProjectLevel, action: ProjectAction): ProjectAnswer =>
  PROJECT_RULES.find(rule => rule.action === action)!.answers[level]

/** The channels (mirrored in preload-bridge.ts). Row F39's wildcard (`athena:projects:*`) registers them. */
export const PROJECT_RULE_CHANNELS = Object.freeze({
  /** renderer → main: the user opened a chat. */
  chatOpened: 'athena:projects:chat-opened',
  /** main → every window, no payload: the level of a project changed, or the highest an admin allows. */
  changed: 'athena:projects:level-changed',
  /** renderer → main: the user's jobs that run in these folders on the HPC (project-folder-jobs.ts). It only reads. */
  folderJobs: 'athena:projects:folder-jobs',
  /** renderer → main: the user removed a project, and hermes has it no more. */
  forget: 'athena:projects:forget',
  /** renderer → main: the user pauses a project, or lets it go on (slice 11). The only way it is done. */
  pause: 'athena:projects:slice-pause',
  /** renderer → main: a project's level. */
  read: 'athena:projects:level',
  /** renderer → main: the user sets a project's level. The only way it is set. */
  set: 'athena:projects:level-set'
} as const)

/** Why a level cannot be chosen: this version does not have it, or an admin set a lower highest one. */
export type ProjectLevelOff = 'admin' | 'not_yet'

/** Why a project is at `asks`: the user cancelled this job, which was not started from here (F39 slice 22). */
export interface ProjectLevelBack {
  /** When (ISO). */
  at: string
  /** The Slurm job's id. */
  job: string
}

/**
 * Why the level that counts may not be the one the user chose: what is written down was changed by something else, and the
 * lower one counts (`changed`); or it cannot be read, or is not what main wrote (`unreadable`). Until the user sets one.
 */
export type ProjectLevelProblem = 'changed' | 'unreadable'

export interface ProjectLevelView {
  /** Only at `asks`, and until the user next sets a level. */
  back?: ProjectLevelBack
  /** The level that counts: the user's choice, or the highest the admin allows when that is lower. */
  level: ProjectLevel
  /** The levels that cannot be chosen now, with why. */
  off: Partial<Record<ProjectLevel, ProjectLevelOff>>
  /** The user paused the project (F39 slice 11): nothing new starts in it. `at`: since when (ISO), where it is known. */
  paused?: { at?: string }
  problem?: ProjectLevelProblem
}

export type ProjectLevelResult =
  | { status: 'bad_request' | 'not_saved' | 'unknown_project' }
  | { status: 'off'; why: ProjectLevelOff }
  | ({ status: 'ok' } & ProjectLevelView)

/** The ids of the user's jobs that wait or run in some folders on the HPC. */
export type ProjectFolderJobsResult =
  | { jobs: string[]; status: 'ok' }
  | { status: 'bad_request' | 'no_answer' | 'not_connected' }

/** What a session dialog says of the project the chat is in (hpc-agent-session.ts, expedition-agent-session.ts). */
export interface ChatProjectShown {
  /** The chat's project, by its name, as main worked it out. Accept ties the session to it. */
  project?: string
  /** The chat was in this project when its last session was accepted, and is not any more. */
  projectBefore?: string
  /** Athena may do more here than where the chat was. Accept allows it. */
  projectMore?: true
  /** The working directory was taken from the project's folders. */
  projectFolder?: true
  /** Main could not tell whether the chat is in a project. */
  projectUnknown?: true
}

/** Which chat a dialog of the agent's is for. Absent with row F39 off. */
export interface ChatShown {
  /** `known`: false when main found no such chat, or it is over. `title`: null when it has none yet. */
  chat?: { known: boolean; title: null | string }
  /** The project the chat is in, by its name. */
  chatProject?: string
}

/** What `window.athenaDesktop.projects` has for the level (preload-bridge.ts). Refused while row F39 is off. */
export interface ProjectRulesApi {
  /** The user opened a chat: main writes down which project it is in. */
  chatOpened: (opened: { chat: string }) => Promise<void>
  /** The jobs in these folders on the HPC, whoever started them. Row F19 too. */
  folderJobs: (ask: { folders: string[] }) => Promise<ProjectFolderJobsResult>
  /** The user removed a project: main forgets its level and its chats, when hermes has it no more. */
  forget: (gone: { project: string }) => Promise<{ status: 'bad_request' | 'not_saved' | 'ok' }>
  level: (ask: { project: string }) => Promise<ProjectLevelResult>
  /** A project's level changed, here or in another window. Returns the unsubscribe. */
  onLevelChanged: (callback: () => void) => () => void
  /** Row F39c too. The answer has the pause as it is now. */
  pause: (choice: { paused: boolean; project: string }) => Promise<ProjectLevelResult>
  setLevel: (choice: { level: ProjectLevel; project: string }) => Promise<ProjectLevelResult>
}
