// Athena HPC cluster (F19 slice 27, F39): what a submission takes and answers, between hpc-jobs.ts, which makes it, the
// agent, a ticket's Submit and main's record of the runs (project-runs.ts). When each one is answered is in hpc-jobs.ts.

import type { HpcSessionValues } from './hpc-agent-session-types'
import type { HpcJobValues } from './hpc-job-types'
import type { HpcKeptJob } from './hpc-kept-jobs'
import type { HpcStatusWord } from './hpc-status'
import type { ProjectRecordProblem } from './project-run-types'
import type { SliceOver } from './project-slice-types'
import type { SliceWork } from './project-slices'
import type { SmallJobWhy } from './project-small-job-types'
import type { SmallJobAsk } from './project-small-jobs'

/** A job's values on the socket: as the dialog shows them. */
export type HpcWireJob = Record<string, null | number | string>

/**
 * Why a script is not submitted: where it is; or its `#SBATCH` lines set what main's flags would not cover
 * (`sbatch_lines`, with the options), or main could not read them (`unreadable`: not text, or too long); or it was
 * another script each time main had checked it (`changing`).
 */
export type HpcJobScriptProblem =
  | 'changing'
  | 'denied_path'
  | 'not_a_file'
  | 'outside_write_folders'
  | 'sbatch_lines'
  | 'unreadable'
  | 'unresolvable'

/** The `result` of a `submit` request. */
export type HpcSubmitResult =
  | {
      /** Whether the user was asked: false when "Do not ask again" covered the job (slice 33). */
      asked: boolean
      changed: string[]
      job_id: string
      script: string
      status: 'submitted'
      totals: string
      values: HpcWireJob
      /** Whether this chat is told when the job ends (slice 31). */
      notify: boolean
    }
  | { exit_code: null | number; message: string; status: 'refused_by_cluster' | 'submit_failed' }
  | { exit_code: null | number; output: string; status: 'session_setup_failed' }
  | { options?: string[]; problem: HpcJobScriptProblem; script: string; status: 'script_refused' }
  | { problems: Record<string, string>; status: 'invalid' }
  | {
      status:
        | 'busy'
        | 'closed'
        | 'connection_lost'
        | 'declined'
        | 'failed_to_start'
        | 'no_window'
        // The proposal asks for local scratch while row F23 is off (F23 slice 04): nothing was asked or submitted.
        | 'scratch_unavailable'
        | 'session_required'
        // In a project, where the cluster has no `sbatch` that only root may change (F39 slice 05): nothing was submitted.
        | 'slurm_not_trusted'
        | 'submit_unknown'
        | 'timed_out'
        | 'too_many'
        | 'too_many_dialogs'
    }
  | { status: 'start_folder_missing'; working_directory: string }
  /**
   * A run of the same work is not over (F39 slice 02): `since` when (ISO); `job_id` null while it is being sent.
   * `checking`: main does not know yet whether that one was submitted.
   */
  | { job_id: null | string; since: string; status: 'already_running' | 'checking' }
  /**
   * The submission could not be written down, on this computer or on the cluster, so it was not made: the system's words.
   * `record`: main's own record is there and cannot be read whole.
   */
  | { message: string; record?: ProjectRecordProblem; status: 'not_recorded'; where: 'cluster' | 'computer' }
  /**
   * The script is not the one the user was shown: for a ticket, the one of the run it repeats or the one they confirmed;
   * for a chat, the one that was there when the dialog opened (F39 slice 05).
   */
  | { script: string; sha256: string; status: 'script_changed' }
  /**
   * The chat's project does not let Athena start jobs (F39 slice 05): no dialog, and nothing submitted. `project`: its
   * name. `proposed`: the job is on the project's page, where the user can submit it.
   */
  | { project: string; proposed: boolean; status: 'project_level' }
  /** The same in a chat that works on a slice (F39 slice 11): the agent offers its script with `project_start`. */
  | { offer: true; project: string; proposed: false; status: 'project_level' }
  /** The user paused the project (F39 slice 11): nothing new starts in it. */
  | { project: string; status: 'project_paused' }
  /** The plan this chat works on has no slice that waits for a job: the user starts the next, or this one again. */
  | { position: number; status: 'slice_not_open' }
  /** A slice has one job script. */
  | { status: 'slice_no_workflow' }
  /** The job asks for more than the slice may use, by these. `most`: what it may, in a job's words. */
  | { most: Record<SliceOver, string>; over: SliceOver[]; status: 'slice_over_plan' }
  | { status: Exclude<HpcStatusWord, 'connected'> }
  // A workflow run (slice 28): refused by the deny list; started and still running; or already over.
  | { code: string; message: string; program: null | string; status: 'refused' }
  | { elapsed_seconds: number; output: string; status: 'workflow_running' }
  | { exit_code: null | number; output: string; status: 'workflow_ended' }

/**
 * A job that would have gone without asking was not sent (F39 slice 17): the user has to be asked after all, and the
 * window shows the ticket's form. No agent is told this.
 */
export interface HpcAsksFirst {
  status: 'asks_first'
  why: SmallJobWhy
}

/** A job that was submitted, with what `hpc-jobs.json` does not keep of it (F39 slice 01). */
export interface HpcSubmittedJob {
  /** The folder it runs in: Slurm's word, else the folder of the session. */
  folder: null | string
  job: HpcKeptJob
  /** The script's SHA-256, as main read it just before `sbatch`. */
  scriptSha256: string
  /** The token the run was written down under; null when no record was kept as it began. */
  token: null | string
}

/** A submission that is about to be made (F39 slice 02). */
export interface HpcRunStart {
  asked: boolean
  /** The folder the shell starts in: Slurm says later where the job runs. */
  folder: string
  notify: boolean
  script: string
  scriptSha256: string
  /** Hermes's id of the chat; null for a ticket's job. */
  session: null | string
  /** The slice a chat's job is of (F39 slice 11); a ticket's job has it in `ticket`. */
  slice: null | Pick<SliceWork, 'id' | 'item' | 'project'>
  ticket: HpcTicketRun | null
  values: HpcWireJob
}

/** The record of the runs, as a submission uses it (F39 slice 02, project-runs.ts). */
export interface HpcRunRecord {
  /**
   * Write the run down as intended, unless a run of the same work is not over: one step. Answers its token, or why
   * nothing may be submitted. Until `over` nobody looks for it.
   */
  begin: (start: HpcRunStart) => HpcSubmitResult | { token: string }
  /** Whether a submission is written down: row F39 is on, or it is a ticket's. */
  keeps: (ticket: HpcTicketRun | null) => boolean
  /** Look for the job of a run whose answer was lost, for `ms` at most. A job that is found is kept already. */
  lost: (token: string, ms: number) => Promise<'not_submitted' | 'unknown' | { jobId: string }>
  /** Nothing was submitted for this run. */
  notSubmitted: (token: string) => unknown
  /** The submission is answered. What is not known of its run by now is looked for from here on. */
  over: (token: string) => void
  /**
   * Before the user is asked: why a chat's job is not submitted, when a run of the same work is not over (`refused`); or,
   * when nobody can say whether the chat's earlier tries of it were submitted, the time of the last one and their tokens
   * (`earlier`). `known`: such tries the user knows of and goes on; they are not answered again.
   */
  repeated: (job: {
    /** The ticket whose slice the chat works on (F39 slice 11). */
    item?: null | string
    known?: readonly string[]
    script: string
    session: null | string
  }) => Promise<null | { earlier: { since: string; tokens: string[] } } | { refused: HpcSubmitResult }>
  /** A job was submitted, and is kept. */
  submitted: (submitted: HpcSubmittedJob) => void
  /** The tokens of the runs main does not know the outcome of. */
  unsettled: () => string[]
}

/** The run of a ticket whose job is submitted (project-runs.ts): passed through to the record. */
export interface HpcTicketRun {
  intendedAt: string
  item: string
  /** Null for the first job of a slice. */
  previous: null | string
  project: string
  slice: null | string
  token: string
}

/** The user's Submit on a ticket. Its session is open under `key` (`HpcAgentSessions.openForTicket`), but for a small job. */
export interface HpcTicketSubmit {
  key: string
  run: HpcTicketRun
  /** The script of the run it repeats, a full path. */
  script: string
  /** The SHA-256 the script must have; null when it is not known; empty: whatever it is, the user confirms it first. */
  scriptSha256: null | string
  /**
   * The user started this slice, and was not asked about its job (F39 slice 17): it goes only if it is a small one, and
   * in `folder`, with no shell. `session`: the one its values and its folders are of. `accepted`: whether that is still
   * accepted for small jobs in this run of the app, asked again as it is sent.
   */
  small?: { folder: string; session: HpcSessionValues } & Pick<SmallJobAsk, 'accepted' | 'slice' | 'start'>
  /** As `ticketValues` answered them. */
  values: HpcJobValues
}
