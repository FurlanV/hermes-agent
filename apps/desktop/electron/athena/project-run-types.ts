// Athena's Project section (F39 slices 01 and 02): the runs of the projects' work, as main and the renderer both name them. No
// runtime imports, so the renderer and the sandboxed preload can use these. What main does with them is in
// project-runs.ts.

import type { ExpeditionCallFailure } from './expedition-call'
import type { HpcSessionProblems } from './hpc-agent-session-types'
import type { ProjectRunFile, ProjectScriptRefusal, SliceMost, SliceOver } from './project-slice-types'
import type { SmallJobWhy } from './project-small-job-types'

/** The feature row that gates the Project section: with it off no channel here answers and main keeps no record. */
export const PROJECTS_FEATURE = 'F39'

/** The row of the plans and their slices, and of the pause of a project. It needs F39. */
export const PLANS_FEATURE = 'F39c'

/** The channels (mirrored in preload-bridge.ts). Row F39's wildcard (`athena:projects:*`) registers them. */
export const PROJECT_RUN_CHANNELS = Object.freeze({
  /** main → every window, no payload: the record of the runs changed. */
  changed: 'athena:projects:changed',
  /** renderer → main: cancel a run's job. */
  cancel: 'athena:projects:run-cancel',
  /** renderer → main: the jobs one of which may be a run main cannot settle. */
  candidates: 'athena:projects:run-candidates',
  /** renderer → main: the end of a run's output file. */
  log: 'athena:projects:run-log',
  /** renderer → main: every run main knows. */
  runs: 'athena:projects:runs',
  /** renderer → main: the user says what became of a run main cannot settle. */
  settle: 'athena:projects:run-settle',
  /** renderer → main: the user's Submit on a ticket. */
  submit: 'athena:projects:run-submit'
} as const)

/** A job's values as they are kept, sent and shown: `cpus_per_task`, `memory` (`16G`), `time` (`02:00:00`)… */
export type ProjectRunValues = Record<string, null | number | string>

/**
 * Where a run stands: `intended`, `unknown`, `submitted` and `running` are active; `ended` and `not_submitted` are over.
 * `intended`: written down before it was sent; main has no answer yet, or asks the cluster whether it was submitted.
 * `unknown`: the cluster cannot say, so the user does (`settle`).
 */
export type ProjectRunState = 'ended' | 'intended' | 'not_submitted' | 'running' | 'submitted' | 'unknown'

/** Where a run's job is. */
export type ProjectRunPlace = 'expedition' | 'hpc'

/**
 * How a run ended, in Slurm's words. A job on Expedition ends in the same ones where they fit, and else as `NO_RUNTIME`,
 * `QUOTA`, `SKIPPED` or `NOT_STARTED` (it was created, and its run never began).
 */
export interface ProjectRunEnd {
  /** When main saw it. */
  at: string
  /** When Slurm says the job ended, by the clock of this computer. Absent when it did not say. */
  endedAt?: string
  /** `0:0`; empty when the accounting did not say. */
  exitCode: string
  /** The workbench's own words of why a run failed. For the user's eyes: they are given to no model. */
  reason?: string
  /** `COMPLETED`, `OUT_OF_MEMORY`, `TIMEOUT`…; for an array, the count of its tasks by state. Empty: not known. */
  state: string
}

/** What a run used: its longest task, and the most memory one task held. Null for what Slurm did not say. */
export interface ProjectRunUsage {
  elapsedSeconds: null | number
  maxRssMb: null | number
}

/**
 * The job `sbatch` had after the user said that nothing was submitted for the run. `how`: `cancelled` before it could do
 * much, by the command that submitted it or by main; `ended`: it was over when main found it; `runs`: Slurm did not take
 * the cancel yet, and main tries again.
 */
export interface ProjectRunLate {
  how: 'cancelled' | 'ended' | 'runs'
  jobId: string
}

/** What main keeps of a run on Expedition beside its job's id. */
export interface ProjectRunOnExpedition {
  /** What the files its slice names were before it, by their names (expedition-run-files.ts). Not sent to the windows. */
  before?: Record<string, string>
  /** Since when the workbench refuses to show the job; absent while it does not. */
  hiddenSince?: string
  /** The workbench's project the job is in. */
  projectId: string
  projectName: string
  /** When main asked for the job's run, written down before it asked: it asks once. Absent: it did not ask yet. */
  runAskedAt?: string
  runId?: string
}

/** One job Athena submitted, from a chat or from a ticket, as `project-runs.json` keeps it. */
export interface ProjectRun {
  /** Whether the user was asked: false when "Do not ask again" covered a chat's job. */
  asked: boolean
  end: null | ProjectRunEnd
  /** For a job on Expedition only. */
  expedition?: ProjectRunOnExpedition
  /** The folder on the cluster the job ran in; null when it is not known (a job of an older Athena), or is none. */
  folder: null | string
  intendedAt: string
  /** The ticket; null for a chat's job, unless the chat works on a slice of one. */
  item: null | string
  jobId: null | string
  /** Absent for a run that had no such job. */
  late?: ProjectRunLate
  /** Whether the chat is told when the job ends (hpc-jobs.ts `HpcKeptJob.notify`), for a job that is found later. */
  notify?: boolean
  origin: 'chat' | 'ticket'
  /** The job's log on the cluster; null when Slurm did not name it. */
  output: null | string
  place: ProjectRunPlace
  /** The token of the run this one repeats. */
  previous: null | string
  /**
   * When the user said what became of the run (ISO): for a day the cluster is still asked whether `sbatch` had a job for
   * it after that. Not sent to the windows.
   */
  saidAt?: string
  /** The project; null for a chat's job, whose project the plugin works out from `session`. */
  project: null | string
  /**
   * The files its slice names, as main found them on the HPC once the job had ended (F39 slice 11, project-results.ts).
   * Absent: they were not looked for yet, or it is no slice's.
   */
  results?: ProjectRunFile[]
  /** Its full path on the HPC, or its path in the workbench's project. */
  script: string
  /** The script's SHA-256 as it was read just before `sbatch`; null when it is not known. */
  scriptSha256: null | string
  /** Hermes's id of the chat that submitted it; null for a ticket's. Not sent to the windows. */
  session: null | string
  /** The slice of a plan it is a job of (F39 slice 11). */
  slice: null | string
  state: ProjectRunState
  submittedAt: null | string
  /** 16 hex characters, made by main. */
  token: string
  usage: null | ProjectRunUsage
  values: ProjectRunValues
}

/** A run as the windows are told it. */
export type ProjectRunView = Omit<ProjectRun, 'notify' | 'saidAt' | 'session'>

/**
 * The user's Submit on a ticket. The script and the folder are those of the run it repeats, of the slice it starts or of
 * the script Athena offered: ids main looks up, never a path of the window's.
 */
export interface ProjectRunSubmit {
  /** The user was told that the values are more than the slice's worst case (`over_plan`), and wants them. */
  above?: true
  item: string
  /** The script Athena wrote and offered on the ticket (F39 slice 11), in place of the one of `previous`. */
  offer?: string
  /** The token of the run to repeat. Left out only for the first job of a slice. */
  previous?: string
  project: string
  /**
   * The SHA-256 of a script the user was told had changed (`script_changed`), and submits all the same. Main compares it:
   * a script that changed once more is told again. Left out, the script must be that of the run it repeats.
   */
  scriptSha256?: string
  /** The slice whose first job it is (F39 slice 11). It was started before, by the plugin. */
  slice?: string
  /** The values the user saw, by the names a run keeps them under; one left out is as the previous run had it. */
  values: ProjectRunValues
}

/** Main could not reach the cluster, and nothing was done. `reason`: the settings' or the connection's word. */
export interface ProjectRunNotConnected {
  reason:
    | 'connection_lost'
    | 'host_key_mismatch'
    | 'host_key_unknown'
    | 'not_configured'
    | 'not_signed_in'
    | 'unreachable'
  status: 'not_connected'
}

/** The workbench did not do it, and nothing was done. `failure`: why, as for the agent's tools (expedition-call.ts). */
export interface ProjectRunNoExpedition {
  failure: ExpeditionCallFailure
  status: 'expedition'
}

/** The role's level for Expedition is `read` (expedition-level.ts). */
export interface ProjectRunExpeditionLevel {
  status: 'expedition_level'
}

/** Why the record of the runs is not written: it is no record (`damaged`), or one of a newer Athena (`newer`). */
export type ProjectRecordProblem = 'damaged' | 'newer'

export type ProjectRunSubmitResult =
  | ProjectRunExpeditionLevel
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  /** A job on Expedition: the user did not press Submit in Athena's dialog, or it could not be shown. */
  | { status: 'not_confirmed'; why: 'closed' | 'declined' | 'no_window' | 'timed_out' | 'too_many_dialogs' }
  | ProjectScriptRefusal
  /** The values are more than the slice's worst case, by these. Nothing was sent: the user says whether they want it. */
  | { most: SliceMost; over: SliceOver[]; status: 'over_plan' }
  /** The ticket has a run that is not over. `since`: when it was submitted (ISO); `jobId`: null while it is sent. */
  | { jobId: null | string; since: string; status: 'already_running' }
  /**
   * A run of the ticket's work main does not know the outcome of: whether it was submitted is asked, or is the user's to
   * say. `token`: that run; it is not always one of the ticket's own, when a chat submitted the script again.
   */
  | { since: string; status: 'checking'; token: string }
  /**
   * The run could not be written down before it was sent, on this computer or in the user's home on the cluster, so it
   * was not sent. `message`: the system's words, such as "No space left on device". `record`: main's own record of the
   * runs is there and cannot be read whole, so it is not written over; `message` says which file it is.
   */
  | { message: string; record?: ProjectRecordProblem; status: 'not_recorded'; where: 'cluster' | 'computer' }
  /** The job script is not the one of the run it repeats. Submitted with `sha256` as `scriptSha256`, it is this one. */
  | { script: string; sha256: string; status: 'script_changed' }
  /** The cluster's own check, or `sbatch`, refused the job: its words. */
  | { exit_code: null | number; message: string; status: 'refused_by_cluster' | 'submit_failed' }
  /** The environment setup of the saved session failed: what it printed. */
  | { exit_code: null | number; output: string; status: 'session_setup_failed' }
  | { jobId: string; status: 'submitted'; token: string }
  /** Expedition has the job and refused to start it: nothing runs. */
  | { failure: ExpeditionCallFailure; jobId: string; status: 'not_started' }
  /** Nothing was sent (F39 slice 17): the job of a slice does not go without asking, so the user submits it or does not. */
  | { status: 'asks'; why: SmallJobWhy }
  | {
      /** With `sbatch_lines`: the options of the script's `#SBATCH` lines the values do not cover. */
      options?: string[]
      problem:
        | 'changing'
        | 'denied_path'
        | 'not_a_file'
        | 'outside_write_folders'
        | 'sbatch_lines'
        | 'unreadable'
        | 'unresolvable'
      script: string
      status: 'script_refused'
    }
  /** Values main does not take, by their names: `invalid`, `required` or `too_large`. */
  | { problems: Record<string, string>; status: 'invalid' }
  /** The saved session of the script's folder is not allowed any more: a chat must have a new one accepted. */
  | { problems: HpcSessionProblems; status: 'session_refused' }
  | { status: 'start_folder_missing'; working_directory: string }
  | {
      status:
        | 'bad_request'
        | 'busy'
        | 'failed_to_start'
        /** No session the user accepted has a folder that holds the script. */
        | 'no_folder'
        | 'paused'
        /** The user paused the project (F39 slice 11). */
        | 'project_paused'
        | 'scratch_unavailable'
        /** The cluster has no Slurm programs that only root may change (F39 slice 05, hpc-slurm-programs.ts). */
        | 'slurm_not_trusted'
        /** The slice was not started, or is over, or its plan is another one by now (F39 slice 11). */
        | 'slice_not_open'
        /** Whether the job was submitted is not known yet: the run is kept, and main asks the cluster again. */
        | 'submit_unknown'
        | 'too_many'
        | 'unknown_run'
    }

export type ProjectRunCancelResult =
  | ProjectRunExpeditionLevel
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  | { state: string; status: 'already_ended' }
  /** `message`: Slurm's words when it refused. */
  | { message?: string; status: 'failed' }
  | { status: 'bad_request' | 'cancelled' | 'not_found' | 'other_user' | 'slurm_unavailable' | 'unknown_run' }

export type ProjectRunLogResult =
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  /** The file's end; `truncated`: the file is longer than that. */
  | { status: 'ok'; text: string; truncated: boolean }
  | {
      status:
        | 'bad_request'
        | 'denied_path'
        | 'failed'
        | 'file_missing'
        | 'no_output_file'
        | 'not_found'
        /** A job on Expedition with a runtime whose output Athena cannot keep (expedition-runs.ts). */
        | 'not_kept'
        | 'not_text'
        | 'other_user'
        | 'slurm_unavailable'
        | 'unknown_run'
        | 'unreadable'
    }

/** A job of the user's that may be a run main cannot settle. The texts are Slurm's. */
export interface ProjectRunCandidate {
  elapsed: string
  jobId: string
  name: string
  partition: string
  state: string
}

export type ProjectRunCandidatesResult =
  | ProjectRunNotConnected
  /** The newest first. Without the jobs Athena knows. */
  | { jobs: ProjectRunCandidate[]; status: 'ok' }
  | { status: 'bad_request' | 'not_unknown' | 'slurm_unavailable' | 'unknown_run' }

/** The user's answer for a run that is `unknown`: it was not submitted, or it is this job. */
export type ProjectRunSettle = { jobId: string; token: string } | { notSubmitted: true; token: string }

export type ProjectRunSettleResult =
  | ProjectRunNoExpedition
  | ProjectRunNotConnected
  /** Settled: as the user said, or main found the job after all when it looked once more. */
  | { jobId: string; status: 'submitted' }
  | { status: 'not_submitted' }
  /** The user's word could not be written down on the cluster, so nothing changed: the system's words. */
  | { message: string; status: 'not_recorded'; where: 'cluster' }
  | {
      status:
        | 'bad_request'
        /** The record could not be written: nothing changed. */
        | 'failed'
        /** The job is another run's. */
        | 'known_job'
        | 'not_found'
        /** The run is not `unknown` (any more). */
        | 'not_unknown'
        | 'other_user'
        | 'slurm_unavailable'
        | 'unknown_run'
    }

/** `window.athenaDesktop.projects` (preload-bridge.ts). Every call is refused while row F39 is off. */
export interface AthenaProjectsApi {
  /** Cancel a run's job. The window asks the user first. */
  cancel: (run: { token: string }) => Promise<ProjectRunCancelResult>
  /** The jobs one of which may be a run that is `unknown`. */
  candidates: (run: { token: string }) => Promise<ProjectRunCandidatesResult>
  /** The end of a run's output file. */
  log: (run: { token: string }) => Promise<ProjectRunLogResult>
  /** The record of the runs changed: ask again. Returns the unsubscribe. */
  onChanged: (callback: () => void) => () => void
  /** Every run main knows, the newest first. */
  runs: () => Promise<ProjectRunView[]>
  /** Say what became of a run that is `unknown`. Main looks once more first. */
  settle: (answer: ProjectRunSettle) => Promise<ProjectRunSettleResult>
  /** Submit a ticket's job again. The press is the approval: main opens no dialog. */
  submit: (request: ProjectRunSubmit) => Promise<ProjectRunSubmitResult>
}
