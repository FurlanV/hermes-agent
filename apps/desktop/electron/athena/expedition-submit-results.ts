// Athena Expedition (F28 slices 30 to 33, 46; F39 slice 18): what became of a job the agent, or a ticket, asked for, and the
// record of the projects' runs as expedition-submit.ts writes in it. Types, and what they mean for a call that failed.

import type { ExpeditionCallFailure } from './expedition-call'
import type { ExpeditionRuntime } from './expedition-session-types'
import type { ExpeditionJobChoice, ExpeditionJobField, ExpeditionJobValues, ExpeditionSubmitRequest } from './expedition-submit-types'
import type { ProjectRecordProblem } from './project-run-types'

/** A job's values on the socket: the agent's names. */
export type ExpeditionWireJobValues = {
  [Field in ExpeditionJobField]: ExpeditionJobValues[Field]
}

/** Why a script is not run: it leaves the project, it is in `.athena`, or there is no file there. */
export type ExpeditionScriptProblem = 'athena_folder' | 'not_a_file' | 'outside_project'

/**
 * Slice 46: whether the job's runs keep their output for Athena to read (`kept`: it runs Athena's wrapper, under
 * `wrapper`), or not (`not_kept`: its runtime is not one the wrapper serves, so it runs the script directly).
 */
export type ExpeditionSubmitOutput = { output: 'kept'; wrapper: string } | { output: 'not_kept' }

/** The `result` of a `submit` request. */
export type ExpeditionSubmitResult =
  | ({
      /** Whether the user was asked: false when "Do not ask again" covered the job. */
      asked: boolean
      /** The values the user changed in the dialog. */
      changed: string[]
      job_id: string
      project_id: string
      /** Slice 31: whether the job runs again by itself, in words (its schedule with the time zone, or its parent). */
      repeats: null | string
      run_id: string
      /** The user's script, which the job runs (through the wrapper when `output` is `kept`). */
      script: string
      status: 'submitted'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  /** The job was created (and kept), but its run did not start. */
  | ({
      asked: boolean
      failure: ExpeditionCallFailure
      job_id: string
      project_id: string
      repeats: null | string
      script: string
      status: 'run_not_started'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  /** Slice 32: a new run of a job of the project started, with the sizes the user approved. */
  | ({
      asked: boolean
      /** Whether Athena created the job. */
      athena: boolean
      changed: string[]
      job_id: string
      kind: 'run'
      project_id: string
      repeats: null | string
      /** The sizes saved to the job before the run, because the user changed them: its later runs take them too. */
      resized: string[]
      run_id: string
      script: string
      status: 'run_started'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  /** Slice 32: the run did not start (the sizes in `resized` were saved to the job already). */
  | ({
      asked: boolean
      athena: boolean
      failure: ExpeditionCallFailure
      job_id: string
      kind: 'run'
      project_id: string
      repeats: null | string
      resized: string[]
      script: string
      status: 'run_not_started'
      values: ExpeditionWireJobValues
    } & ExpeditionSubmitOutput)
  /** Slice 33: the job was changed, with the fields in `fields` and no other. */
  | {
      asked: true
      athena: boolean
      /** The values the user changed in the dialog. */
      changed: string[]
      /** The fields changed on the job. */
      fields: string[]
      job_id: string
      project_id: string
      repeats: null | string
      /** The user's script the job runs after the change. */
      script: string
      status: 'changed'
      values: ExpeditionWireJobValues
    }
  /** Slice 33: the change changes nothing: nothing was shown or sent. */
  | { job_id: string; status: 'no_changes' }
  | { fields: string[]; status: 'fields_refused' | 'wrong_fields' }
  /** The agent asked for more time than the plan gives its slice (F39 slice 18). Nobody was asked. */
  | { minutes: number; status: 'slice_over_plan' }
  /** Slice 32: the job is another user's (recorded), or Athena cannot tell whose it is. Nothing was done. */
  | { job_id: string; status: 'other_user' | 'owner_unknown' }
  | { problem: ExpeditionScriptProblem; script: string; status: 'script_refused' }
  /** Slice 31: the job to run after is not a job of the session's project (another project's, or none). */
  | { problem: 'not_in_project'; runs_after: string; status: 'parent_refused' }
  | { problems: Record<string, string>; status: 'invalid' }
  /** The level of the chat's Athena project went down while the dialog was open (F39 slice 05): nothing was done. */
  | { project: string; status: 'project_level' | 'project_paused' }
  | ExpeditionRunRefusal
  | { status: 'closed' | 'declined' | 'no_window' | 'session_required' | 'timed_out' | 'too_many_dialogs' }
  | { status: ExpeditionCallFailure }

/**
 * What the record of the projects' runs says in the way of a job, or of what became of it (F39 slice 18). Nothing was
 * created, but for `submit_unknown`: the workbench did not answer, and main asks it until it knows.
 */
export type ExpeditionRunRefusal =
  /** A run of the same work is not over; `checking`: nobody knows yet whether it was submitted. */
  | { job_id: null | string; since: string; status: 'already_running' | 'checking' }
  /** The run could not be written down on this computer (project-runs.ts). */
  | { message: string; record?: ProjectRecordProblem; status: 'not_recorded' }
  | { project: string; status: 'project_paused' }
  /** The chat works on a slice that is not started, is over, or runs in another place. */
  | { position: number; status: 'slice_not_open' }
  /** The chat works on a slice, whose job is a new one that runs once. */
  | { status: 'slice_new_job' }
  /** Of a chat's project, whose level went down. */
  | { project: string; status: 'project_level' }
  /** The role's level for Expedition is `read` by now, or the user paused Athena's access. */
  | { status: 'expedition_level' | 'paused' }
  /** The script is not the one the user was asked about, or cannot be compared with it. `sha256`: of the one there now. */
  | { script: string; sha256?: string; status: 'script_changed' }
  | { problem: ExpeditionScriptProblem; script: string; status: 'script_refused' }
  | { status: 'submit_unknown' }
  /** What the slice's files are now could not be read, so what the job makes could not be told from them. */
  | { status: ExpeditionCallFailure }

/** A job that is about to be created. */
export interface ExpeditionRunStart {
  asked: boolean
  chat: null | string
  projectId: string
  projectName: string
  script: string
  /** Of the script as it was when the user was asked; null for one too long to compare. */
  scriptSha256: null | string
  /** The ticket it is for, when the user submits it there. */
  ticket?: {
    before?: Record<string, string>
    item: string
    previous: null | string
    project: string
    slice: null | string
  }
  values: ExpeditionJobValues
}

/**
 * The record of the projects' runs, as a job is created with it (expedition-project-runs.ts): it is written down before
 * the workbench is asked, and what the workbench did not answer is looked for, never sent again.
 */
export interface ExpeditionRunRecord {
  /** Write the run down. Null: row F39 is off, and nothing is kept. */
  begin: (start: ExpeditionRunStart) => Promise<{ token: string } | ExpeditionRunRefusal | null>
  /** The job is there. False: that could not be written down, so its run is not started now. */
  created: (token: string, jobId: string) => boolean
  /** What became of the creation is open: its job, when it is there already. */
  lost: (token: string) => Promise<'unknown' | { jobId: string }>
  notSubmitted: (token: string) => void
  on: () => boolean
  /** The submission is answered: from here on the record looks after the run. */
  over: (token: string) => void
  /** A job the chat asked for before, of which it never heard what became; asked of the workbench first. */
  repeated: (chat: null | string, projectId: string, script: string) => Promise<ExpeditionRunRefusal | null>
  /** The script as it is now, before the user is asked about it. */
  script: (projectId: string, script: string) => Promise<ExpeditionRunRefusal | { sha256: null | string }>
  /** Start the job's one run, when nothing is in the way by now. */
  start: (token: string) => Promise<'unknown' | { failure: ExpeditionCallFailure } | { refused: ExpeditionRunRefusal } | { runId: string }>
  /** What a chat's plan says of a job it asks for. */
  work: (
    chat: null | string
  ) =>
    | { refused: ExpeditionRunRefusal }
    /** `approved`: the SHA-256 of the script the user approved; empty when main cannot confirm it; null when the plan names none. */
    | { approved: null | string; slice: NonNullable<ExpeditionSubmitRequest['slice']> }
    | null
}

/** A job the user approved, and what it was proposed with. */
export interface ExpeditionNewJob extends Omit<ExpeditionRunStart, 'asked' | 'values'> {
  jobs?: readonly ExpeditionJobChoice[]
  proposed: ExpeditionJobValues
  runtimes: readonly ExpeditionRuntime[]
}
