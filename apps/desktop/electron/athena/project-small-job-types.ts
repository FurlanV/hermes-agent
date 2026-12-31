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
 * Why Athena asks before a job. `not_allowed`: the user has not allowed the script of this slice, or it ran since;
 * `script`: the script is not the one they allowed, or not where the plan says; `lines`: it has lines for Slurm that
 * main does not read as harmless; `submits`: it names a program that submits jobs; `cluster`: the cluster did not say
 * that the job gets what was asked for; `record`: main's record of these jobs cannot be read or written; `clock`: this
 * computer's clock was set back; `level`: the project does not let Athena start small jobs.
 */
export type SmallJobWhy =
  | 'at_once'
  | 'clock'
  | 'cluster'
  | 'level'
  | 'lines'
  | 'not_allowed'
  | 'partition'
  | 'per_day'
  | 'record'
  | 'script'
  | 'session'
  | 'size'
  | 'submits'

/** The channels (mirrored in preload-bridge.ts), of row F39d. */
export const SMALL_JOB_CHANNELS = Object.freeze({
  /** renderer → main: the user approves or starts a plan with these scripts on the screen. */
  allow: 'athena:projects:small-allow',
  /** renderer → main: what ran without asking in a project, and what is left. */
  list: 'athena:projects:small-jobs',
  /** main → every window: a job was sent without asking. */
  ran: 'athena:projects:small-ran',
  /** renderer → main: the user started a slice. Main sends its job, or says why the user has to be asked. */
  run: 'athena:projects:small-run'
} as const)

/** What the user allows: the scripts that were on the screen, by the slices of one plan, each by its SHA-256. */
export interface SmallJobsAllow {
  item: string
  project: string
  scripts: Readonly<Record<string, string>>
}

/** `allowed`: the slices whose script main wrote down. One it did not show, or that is another by now, is left out. */
export type SmallJobsAllowResult = { allowed: string[]; status: 'ok' } | { status: 'bad_request' | 'not_saved' | 'off' }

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
  values: ProjectRunValues
}

export type SmallJobsResult =
  | { status: 'bad_request' | 'off' }
  | {
      /** The slices of the project whose script the user allowed and that did not run since. */
      allowed: string[]
      /** What ran in this project, the newest first. */
      jobs: SmallJobRan[]
      left: SmallJobsLeft
      limits: SmallJobLimits
      status: 'ok'
      /** Every job is asked for until the user chooses the level again. */
      stopped?: 'clock' | 'record'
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

export interface SmallJobStart {
  item: string
  project: string
  slice: string
}

/** What `window.athenaDesktop.projects` has for them (preload-bridge.ts). Refused while row F39d is off. */
export interface SmallJobsApi {
  allowSmallJobs: (ask: SmallJobsAllow) => Promise<SmallJobsAllowResult>
  /** Returns the unsubscribe. */
  onSmallJob: (callback: (notice: SmallJobNotice) => void) => () => void
  /** The slice was started before, by the plugin. `asks`: nothing was sent, and the user submits it. */
  runSmallJob: (start: SmallJobStart) => Promise<ProjectRunSubmitResult>
  smallJobs: (ask: { project: string }) => Promise<SmallJobsResult>
}
