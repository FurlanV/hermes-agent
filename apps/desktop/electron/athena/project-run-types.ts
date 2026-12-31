// Athena's Project section (F39 slices 01 and 02): the runs of the projects' work, as main and the renderer both name them. No
// runtime imports, so the renderer and the sandboxed preload can use these. What main does with them is in
// project-runs.ts.

import type { HpcSessionProblems } from './hpc-agent-session-types'

/** The feature row that gates the Project section: with it off no channel here answers and main keeps no record. */
export const PROJECTS_FEATURE = 'F39'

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

/** How a run ended, in Slurm's words. */
export interface ProjectRunEnd {
  /** When main saw it. */
  at: string
  /** `0:0`; empty when the accounting did not say. */
  exitCode: string
  /** `COMPLETED`, `OUT_OF_MEMORY`, `TIMEOUT`…; for an array, the count of its tasks by state. Empty: not known. */
  state: string
}

/** What a run used: its longest task, and the most memory one task held. Null for what Slurm did not say. */
export interface ProjectRunUsage {
  elapsedSeconds: null | number
  maxRssMb: null | number
}

/** One job Athena submitted, from a chat or from a ticket, as `project-runs.json` keeps it. */
export interface ProjectRun {
  /** Whether the user was asked: false when "Do not ask again" covered a chat's job. */
  asked: boolean
  end: null | ProjectRunEnd
  /** The folder on the cluster the job ran in; null when it is not known (a job of an older Athena). */
  folder: null | string
  intendedAt: string
  /** The ticket; null for a chat's job. */
  item: null | string
  jobId: null | string
  /** Whether the chat is told when the job ends (hpc-jobs.ts `HpcKeptJob.notify`), for a job that is found later. */
  notify?: boolean
  origin: 'chat' | 'ticket'
  /** The job's log on the cluster; null when Slurm did not name it. */
  output: null | string
  place: 'hpc'
  /** The token of the run this one repeats. */
  previous: null | string
  /** The project; null for a chat's job, whose project the plugin works out from `session`. */
  project: null | string
  script: string
  /** The script's SHA-256 as it was read just before `sbatch`; null when it is not known. */
  scriptSha256: null | string
  /** Hermes's id of the chat that submitted it; null for a ticket's. Not sent to the windows. */
  session: null | string
  slice: null | string
  state: ProjectRunState
  submittedAt: null | string
  /** 16 hex characters, made by main. */
  token: string
  usage: null | ProjectRunUsage
  values: ProjectRunValues
}

/** A run as the windows are told it. */
export type ProjectRunView = Omit<ProjectRun, 'notify' | 'session'>

/** The user's Submit on a ticket. The script and the folder are those of the run it repeats, never the window's. */
export interface ProjectRunSubmit {
  item: string
  /** The token of the run to repeat. */
  previous: string
  project: string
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

export type ProjectRunSubmitResult =
  | ProjectRunNotConnected
  /** The ticket has a run that is not over. `since`: when it was submitted (ISO); `jobId`: null while it is sent. */
  | { jobId: null | string; since: string; status: 'already_running' }
  /** The ticket has a run main does not know the outcome of: whether it was submitted is asked, or is the user's to say. */
  | { since: string; status: 'checking' }
  /**
   * The run could not be written down before it was sent, on this computer or in the user's home on the cluster, so it
   * was not sent. `message`: the system's words, such as "No space left on device".
   */
  | { message: string; status: 'not_recorded'; where: 'cluster' | 'computer' }
  /** The cluster's own check, or `sbatch`, refused the job: its words. */
  | { exit_code: null | number; message: string; status: 'refused_by_cluster' | 'submit_failed' }
  /** The environment setup of the saved session failed: what it printed. */
  | { exit_code: null | number; output: string; status: 'session_setup_failed' }
  | { jobId: string; status: 'submitted'; token: string }
  | {
      /** With `sbatch_lines`: the options of the script's `#SBATCH` lines the values do not cover. */
      options?: string[]
      problem:
        'denied_path' | 'not_a_file' | 'outside_write_folders' | 'sbatch_lines' | 'unreadable' | 'unresolvable'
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
        | 'scratch_unavailable'
        /** Whether the job was submitted is not known yet: the run is kept, and main asks the cluster again. */
        | 'submit_unknown'
        | 'too_many'
        | 'unknown_run'
    }

export type ProjectRunCancelResult =
  | ProjectRunNotConnected
  | { state: string; status: 'already_ended' }
  /** `message`: Slurm's words when it refused. */
  | { message?: string; status: 'failed' }
  | { status: 'bad_request' | 'cancelled' | 'not_found' | 'other_user' | 'slurm_unavailable' | 'unknown_run' }

export type ProjectRunLogResult =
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
  | ProjectRunNotConnected
  /** Settled: as the user said, or main found the job after all when it looked once more. */
  | { jobId: string; status: 'submitted' }
  | { status: 'not_submitted' }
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
