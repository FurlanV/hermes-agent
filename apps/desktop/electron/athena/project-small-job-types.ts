// Athena's Project section (F39 slice 17): the small jobs Athena starts without asking, as main and the renderer both name
// them. No runtime imports, so the renderer and the sandboxed preload can use these. What main does with them is in
// project-small-jobs.ts.

import type { ProjectRunState, ProjectRunSubmitResult, ProjectRunValues } from './project-run-types'

/** The row of the small jobs. It needs F39c (the plans) and F19 (the HPC). */
export const SMALL_JOBS_FEATURE = 'F39d'

/** What one small job may ask for at most, and how many there may be. */
export interface SmallJobLimits {
  /** How many may wait or run at a time. */
  atOnce: number
  cpus: number
  memoryMb: number
  minutes: number
  /** How many may start in 24 hours. */
  perDay: number
}

/**
 * The limits of every project; an admin can only set lower ones (`hpc.small_jobs`). The two counts are over all the
 * user's projects together, so that ten projects are not ten times the limit.
 */
export const SMALL_JOB_LIMITS: Readonly<SmallJobLimits> = Object.freeze({
  atOnce: 2,
  cpus: 16,
  memoryMb: 64 * 1024,
  minutes: 120,
  perDay: 20
})

/** How many more may start now. */
export interface SmallJobsLeft {
  /** Beside those that wait or run. */
  now: number
  /** In the 24 hours up to now. */
  today: number
}

/**
 * Why Athena asks before a job. `not_allowed`: the user did not press Start with this script on the screen, or that Start
 * was answered already; `script`: the script is not the one they saw, or not where the plan says; `session`: no session of
 * the project was accepted in a dialog that says that small jobs start by themselves; `setup`: the session, or the script,
 * has a setup that a small job does not get; `lines`: the script has lines for Slurm, or letters, that main does not read
 * as harmless; `submits`: it names a program that submits jobs; `cluster`: the cluster did not say that the job gets what
 * was asked for; `record`: main's record of these jobs cannot be read or written; `counting`: it was lost less than a day
 * ago; `clock`: this computer's clock was set back; `level`: the project does not let Athena start small jobs.
 */
export type SmallJobWhy =
  | 'at_once'
  | 'clock'
  | 'cluster'
  | 'counting'
  | 'level'
  | 'lines'
  | 'not_allowed'
  | 'partition'
  | 'per_day'
  | 'record'
  | 'script'
  | 'session'
  | 'setup'
  | 'size'
  | 'submits'

/** The channels (mirrored in preload-bridge.ts), of row F39d. */
export const SMALL_JOB_CHANNELS = Object.freeze({
  /** renderer → main: what ran without asking in a project, and what is left. */
  list: 'athena:projects:small-jobs',
  /** main → every window: a job was sent without asking. */
  ran: 'athena:projects:small-ran',
  /** renderer → main: the user pressed Start with this script on the screen. Main sends the job, or says why it asks. */
  run: 'athena:projects:small-run'
} as const)

/** A job that was started without asking. */
export interface SmallJobRan {
  /** When it was sent (ISO). */
  at: string
  /** Slurm's word when it ended; empty when Slurm no longer knows. Null before. */
  end: null | string
  item: string
  jobId: null | string
  slice: string
  state: ProjectRunState
  token: string
  /** Empty when main no longer knows them. */
  values: ProjectRunValues
}

export type SmallJobsResult =
  | { status: 'bad_request' | 'off' }
  | {
      /** What ran in this project, the newest first. */
      jobs: SmallJobRan[]
      left: SmallJobsLeft
      limits: SmallJobLimits
      status: 'ok'
      /**
       * Why every job is asked for: until the user chooses the level again, or (`counting`) until the time `from` (ISO),
       * since main lost its record and cannot say what ran before.
       */
      from?: string
      stopped?: 'clock' | 'counting' | 'record'
    }

/** What every window is told of one. */
export interface SmallJobNotice {
  item: string
  /** Null: the HPC has not said yet whether it has it. */
  jobId: null | string
  left: SmallJobsLeft
  project: { id: string; name: string }
  token: string
}

/** The user's Start of a slice. `sha256`: of the script that was on the screen, as main had shown it. */
export interface SmallJobStart {
  item: string
  project: string
  sha256: string
  slice: string
}

/** What `window.athenaDesktop.projects` has for them (preload-bridge.ts). Refused while row F39d is off. */
export interface SmallJobsApi {
  /** Returns the unsubscribe. */
  onSmallJob: (callback: (notice: SmallJobNotice) => void) => () => void
  /**
   * The slice was started before, by the plugin. One Start is one try: whatever is answered, another job needs another
   * Start. `asks`: nothing was sent, and the user submits it.
   */
  runSmallJob: (start: SmallJobStart) => Promise<ProjectRunSubmitResult>
  smallJobs: (ask: { project: string }) => Promise<SmallJobsResult>
}
