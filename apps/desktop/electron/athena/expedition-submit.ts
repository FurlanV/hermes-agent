// Athena Expedition (F28 slice 30, design E): the jobs the agent proposes on the workbench, each created only by the
// user's Submit in the Athena window. The twin of the HPC's `hpc_submit` (hpc-jobs.ts), over the workbench's job calls
// instead of `sbatch`.
//
// The agent asks with the `expedition_submit` tool, which is the `submit` operation of the Expedition socket
// (expedition-socket.ts, level `full`, session `write`): a script in the session's project, the job's values
// (expedition-submit-types.ts) and a reason. Then:
//
// 1. **Only the fields on the list.** A proposal names the script, the reason and the job's values, and nothing else.
//    One that names any other field (`run_as`, `recipients`, `attachments`, `environment`, …) is refused
//    (`fields_refused`, with the names), not dropped in silence, and no dialog opens.
// 1b. Slice 31: a job may run on a schedule (`schedule`, a cron line, with its `timezone`) or after another job of the
//    project (`runs_after`), never both: a proposal with both is refused (`invalid`, `both`) before any call, and one
//    whose job to run after is not a job of the session's project (another project's, or none) is refused
//    (`parent_refused`) before any dialog. Main always sends the time zone, `America/Toronto` unless the user changes
//    it in the dialog: the workbench's own default is Los Angeles. The dialog says the schedule in words with its time
//    zone, or the job it runs after by name, and that the job runs again by itself.
// 1c. Slice 32: with a job's id (`job_id`) and no script, the proposal is a new run of that job, which may take other
//    sizes (`cpu`, `memory`, `gpu`) and nothing else (`wrong_fields`). The job must be one of the session's project
//    and the user's own: main confirms on the workbench whose it is (expedition-owner.ts, its creator) and refuses
//    another user's (`other_user`, recorded with surface `expedition`), or one it cannot tell (`owner_unknown`). The
//    dialog shows the job, its last run's state and the new run's values; for a job Athena did not create it always
//    opens. On Submit, sizes the user changed are saved to the job first (`updateJob`, only those fields): the
//    workbench's `CreateJobRunRequest` takes no sizes, a run takes its job's, so the job's later runs take them too,
//    as the dialog says. Then the run starts (`createJobRun`, empty body).
// 1d. Slice 33: with a job's id and `changes` (any of the script and the job's values: `EXPEDITION_CHANGE_FIELDS`),
//    the proposal is a change to that job, the user's own (as for 1c). A name in `changes` off that list is refused
//    (`fields_refused`): never `run_as`, `recipients`, `attachments` or the environment. A change to a job Athena did
//    not create may be someone's pipeline: it always opens the dialog, which shows each changed field's old and new
//    value, and the job's environment variables by name only; no card and no "Do not ask again" covers a change.
//    Nothing changes until Submit; then main sends `updateJob` (`PATCH .../jobs/{job_id}`) with the fields that
//    differ from the job's and no other (`expeditionJobChangeBody`); a changed schedule carries its time zone. A job
//    Athena runs through its wrapper gets a new wrapper for a new script.
// 2. The chat must have an accepted session in a project the user may write (the socket's gate). The script must be a
//    file inside that project (`expeditionFilePath`, then a listing of its folder), never in `.athena`; one that leaves
//    the project, or is not a file, is refused (`script_refused`) before any dialog.
// 3. Main reads what the dialog offers from the workbench, as for the session dialog (expedition-session-options.ts):
//    its CPU and memory profiles, GPU profiles, runtimes and the user's quota. The values the agent leaves out are the
//    smallest profile within the session's largest job, no GPU, the session's runtime, no arguments and no timeout.
//    A proposal larger than the session's largest job is refused (`invalid`, `over_session`) before any dialog.
// 4. Main asks every Athena window to show a dialog: the script, the reason, each value in a field the user can
//    change, with the session's largest job and the quota beside them. The wait is inside the tool call; a dialog
//    nobody answers in `waitMs` is closed and the answer is `timed_out`: nothing is created then.
// 5. **Only the Athena window creates a job.** On Submit, which comes over Electron IPC
//    (`athena:expedition:submit:answer`) from the main frame of one of the app's own windows and names the id main
//    made, main checks the values again with the options the dialog offered, and creates the job with the values the
//    user approved, not the ones the agent sent: the request is built from a short list of fields
//    (`expeditionJobRequestBody`, `EXPEDITION_JOB_REQUEST_FIELDS`), which the closed list's `createJob` also holds
//    (expedition-http.ts refuses any other field before anything is sent). It then starts the job's first run
//    (`createJobRun`, with an empty body). The socket has no operation and no argument that approves a job.
// 6. Main keeps the job's id in `expedition-jobs.json` (`keepExpeditionJob`, mode 0600): a job has no tag, so that is
//    how Athena's jobs are known (`expedition_jobs` marks them, slice 34 stops their runs with no card).
// 6b. Slice 46: on a runtime the run wrapper serves (expedition-runs.ts: a Python kernel, a `.py` or `.sh` script),
//    main first writes the wrapper into `.athena/runs/<stamp>/athena-run.py` and makes it the job's script, so each
//    run's output is kept in `<run id>.log` beside it; the dialog names the user's script and says Athena starts it
//    through a wrapper. On any other runtime the job runs the script directly, and its output cannot be read.
// 7. "Do not ask again in this chat for jobs of this size or smaller" (the dialog's box, not ticked): later jobs of
//    the chat in the same project, with the same runtime and no larger, are created with no dialog, until the app
//    quits (in memory only), the key is removed or row F28 goes off. It never covers a job with a schedule or a job to
//    run after (slice 31): the dialog opens for such a job every time, and ticking the box on one allows nothing.
//
// - "Pause Expedition access" closes the open dialogs (`closed`) and no answer is taken while it is on; removing the
//   key and row F28 going off close them and forget what "Do not ask again" allowed (`drop`).
// - With an Athena project (F39 slice 05, project-rules.ts) "Do not ask again" is neither offered nor counts, in any chat:
//   the dialog opens each time, and says which chat it is for. Where the project of the chat does not let
//   Athena write to Expedition no dialog opens: the socket answers `project_level` before this is asked
//   (expedition-socket.ts), and an answer given after the level went down creates nothing.
// - The log says that a job was proposed, created or declined, with its id once created; never a value.
// - The key is in none of this: a reason, a script, a name or arguments that hold it are refused.

import { randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { type Expedition, type ExpeditionChannelLevels, expeditionWindowChannel } from './expedition'
import { type ExpeditionAcceptedSession, expeditionChatOf, type ExpeditionSocketCall } from './expedition-agent-session'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import { expeditionFilePath, expeditionWhatIsAt, insideAthenaFolder } from './expedition-files'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { expeditionEnvironmentNames, expeditionJobReader } from './expedition-jobs'
import { type ExpeditionKeptJob, keepExpeditionJob, readExpeditionKeptJobs } from './expedition-kept-jobs'
import { expeditionRefusalRecorder, type ExpeditionRefusedId } from './expedition-level'
import { expeditionJobUser, expeditionKeyUser } from './expedition-owner'
import { type ExpeditionRunTimings, installExpeditionRuns } from './expedition-project-runs'
import { expeditionRunName } from './expedition-run-name'
import { expeditionRunsFolder, expeditionRunWrapper, expeditionWrapperPath } from './expedition-runs'
import { readExpeditionSessionOptions } from './expedition-session-options'
import type { ExpeditionRuntime } from './expedition-session-types'
import {
  checkExpeditionJobValues,
  checkExpeditionRunSizes,
  EXPEDITION_CHANGE_FIELDS,
  EXPEDITION_DEFAULT_TIMEZONE,
  EXPEDITION_JOB_FIELDS,
  EXPEDITION_RUN_FIELDS,
  EXPEDITION_SUBMIT_CHANNELS,
  expeditionJobChanges,
  type ExpeditionJobChoice,
  type ExpeditionJobField,
  expeditionJobRepeats,
  type ExpeditionJobValues,
  expeditionJobWithin,
  expeditionRepeatText,
  type ExpeditionSubmitAnswerResult,
  type ExpeditionSubmitJob,
  type ExpeditionSubmitOptions,
  type ExpeditionSubmitRequest,
  expeditionWrapperKind,
  sameExpeditionJobField
} from './expedition-submit-types'
import { EXPEDITION_FEATURE } from './expedition-types'
import { featureStates } from './feature-registry'
import { hpcTrashStamp } from './hpc-files'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { onMainPoliciesChanged } from './main-policy'
import { projectAnswer } from './project-rule-types'
import { projectRules, type ProjectRules } from './project-rules'
import type { ProjectRecordProblem } from './project-run-types'

export interface ExpeditionSubmitTimings {
  /** How long the operation waits for the user's answer before it closes the dialog. */
  waitMs: number
}

// The wait and the room after it stay under the socket's 360 s for a request, which is under hermes's 420 s.
export const EXPEDITION_SUBMIT_TIMINGS: ExpeditionSubmitTimings = Object.freeze({ waitMs: 240_000 })

/** Room in the request's deadline beside the wait: the listing, the options, the creation and the run. */
const DEADLINE_ROOM_MS = 110_000

/** More dialogs than any use opens at once: past it a job is not shown. */
const MAX_OPEN_REQUESTS = 8

/** The longest reason taken: a few sentences. */
export const EXPEDITION_SUBMIT_MAX_REASON_CHARS = 2000

/** The key of the Profile's chat: a request with no chat id. */
const PROFILE = ''

/**
 * What main sends to create a job, and nothing else: the closed list's `createJob` holds the same names
 * (expedition-http.ts), so a field off this list is refused there too. Never `run_as`, `recipients`, `attachments`,
 * `environment`, a kernel or a retry. Slice 31 adds the schedule, its time zone and the parent job (`parent_id`, the
 * specification's name that says "cannot be used alongside schedule"; never its `parent_job_id`).
 */
export const EXPEDITION_JOB_REQUEST_FIELDS = Object.freeze([
  'name',
  'script',
  'cpu',
  'memory',
  'nvidia_gpu',
  'runtime_identifier',
  'arguments',
  'timeout',
  'schedule',
  'timezone',
  'parent_id'
] as const)

export type ExpeditionJobRequestField = (typeof EXPEDITION_JOB_REQUEST_FIELDS)[number]

/**
 * The request that creates a job: the script and the values the user approved, on the list's fields only. The time
 * zone is always sent (slice 31): the workbench would take Los Angeles for a schedule without one.
 */
export function expeditionJobRequestBody(
  script: string,
  values: ExpeditionJobValues
): Partial<Record<ExpeditionJobRequestField, number | string>> {
  return {
    name: values.name,
    script,
    cpu: values.cpu,
    memory: values.memory,
    nvidia_gpu: values.gpu,
    ...(values.runtime === null ? {} : { runtime_identifier: values.runtime }),
    ...(values.arguments === '' ? {} : { arguments: values.arguments }),
    // The workbench takes seconds; the dialog says minutes.
    ...(values.timeout === null ? {} : { timeout: values.timeout * 60 }),
    ...(values.schedule === null ? {} : { schedule: values.schedule }),
    timezone: values.timezone,
    ...(values.runs_after === null ? {} : { parent_id: values.runs_after })
  }
}

/**
 * Everything a `submit` request may carry: the chat, the script, the reason and a job's values; slice 32: a job's id,
 * to run that job again; slice 33: with `changes`, to change it.
 */
const ARGUMENTS: readonly string[] = ['chat', 'script', 'reason', 'job_id', 'changes', ...EXPEDITION_JOB_FIELDS]

/** Slice 32: everything a request to run a job again may carry: the job, the reason, and the new run's sizes. */
const RUN_ARGUMENTS: readonly string[] = ['chat', 'reason', 'job_id', ...EXPEDITION_RUN_FIELDS]

/** Slice 33: everything a request to change a job may carry: the job, the reason and the changes. */
const CHANGE_ARGUMENTS: readonly string[] = ['chat', 'reason', 'job_id', 'changes']

/** The PATCH names of a job's values (the specification's `Job`), as `expeditionJobRequestBody` sends them. */
const REQUEST_NAMES: Readonly<Record<'script' | ExpeditionJobField, ExpeditionJobRequestField>> = {
  arguments: 'arguments',
  cpu: 'cpu',
  gpu: 'nvidia_gpu',
  memory: 'memory',
  name: 'name',
  runs_after: 'parent_id',
  runtime: 'runtime_identifier',
  schedule: 'schedule',
  script: 'script',
  timeout: 'timeout',
  timezone: 'timezone'
}

/**
 * Slice 33: what main sends to change a job: the fields of `fields` (those that differ from the job's) and no other,
 * on the same short list as a new job (`EXPEDITION_JOB_REQUEST_FIELDS`, the closed list's `updateJob.fields`). A
 * value taken away is sent empty (a schedule, a job to run after, the arguments) or 0 (the timeout), as the
 * specification's `Job` has no way to say none. A changed schedule always carries its time zone. `script`: the path
 * the job is to run, when it changes.
 */
export function expeditionJobChangeBody(
  after: ExpeditionJobValues,
  fields: readonly ('script' | ExpeditionJobField)[],
  script: null | string
): Partial<Record<ExpeditionJobRequestField, number | string>> {
  const body: Partial<Record<ExpeditionJobRequestField, number | string>> = {}

  for (const field of fields) {
    if (field === 'script') {
      if (script !== null) {
        body.script = script
      }

      continue
    }

    const value = after[field]

    body[REQUEST_NAMES[field]] =
      field === 'timeout' ? (value === null ? 0 : (value as number) * 60) : value === null ? '' : value
  }

  if (fields.includes('schedule') && after.schedule !== null) {
    body.timezone = after.timezone
  }

  return body
}

/** The most jobs of the project the dialog offers to run after (slice 31): the latest changed. */
export const EXPEDITION_SUBMIT_MAX_JOB_CHOICES = 50

/** The most refused names an answer names. */
const MAX_NAMED_FIELDS = 20

/** A name as the answer may repeat it: a short word, nothing the agent could hide text in. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/

/** A job's values on the socket: the agent's names. */
export type ExpeditionWireJobValues = {
  [Field in ExpeditionJobField]: ExpeditionJobValues[Field]
}

const wire = (values: ExpeditionJobValues): ExpeditionWireJobValues => ({ ...values })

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
  /** The ticket it is for, when the user submits it there. */
  ticket?: {
    before?: Record<string, string>
    item: string
    previous: null | string
    project: string
    scriptSha256: string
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
  /** The workbench gave no answer to the creation: what became of it. */
  lost: (token: string, failure: ExpeditionCallFailure) => Promise<'not_submitted' | 'unknown' | { jobId: string }>
  notSubmitted: (token: string) => void
  on: () => boolean
  /** The submission is answered: from here on the record looks after the run. */
  over: (token: string) => void
  /** A job the chat asked for before, of which it never heard what became; asked of the workbench first. */
  repeated: (chat: null | string, projectId: string, script: string) => Promise<ExpeditionRunRefusal | null>
  /** Start the job's one run. */
  start: (token: string) => Promise<'unknown' | { failure: ExpeditionCallFailure } | { runId: string }>
  /** What a chat's plan says of a job it asks for. */
  work: (
    chat: null | string
  ) => { refused: ExpeditionRunRefusal } | { slice: NonNullable<ExpeditionSubmitRequest['slice']> } | null
}

/** Whether a call that failed so may have been carried out. */
export const expeditionMayHave = (failure: ExpeditionCallFailure): boolean =>
  failure === 'unreachable' || failure === 'workbench_error'

type Settled = { closed: 'closed' | 'declined' } | { dontAskAgain: boolean; values: ExpeditionJobValues }

interface Open extends Omit<ExpeditionSubmitRequest, 'chat'> {
  chat: null | string
  /** The chat as the user knows it. */
  chatShown: ExpeditionSubmitRequest['chat']
  key: string
  /** The Athena project the chat was in when the dialog opened (F39 slice 05); null for none. */
  project: null | string
  settle: (how: Settled) => void
  settled: Promise<Settled>
}

interface Proposal {
  chat: null | string
  given: { [Field in ExpeditionJobField]?: number | string }
  /** Slice 33: the changes to the job `jobId`; null for a new job or a new run. */
  changes: null | Partial<Record<'script' | ExpeditionJobField, null | number | string>>
  /** Slice 32: the job to run again; null for a new job. */
  jobId: null | string
  reason: string
  script: string
}

/** A job the user approved, and what it was proposed with. */
export interface ExpeditionNewJob extends Pick<ExpeditionRunStart, 'chat' | 'projectId' | 'projectName' | 'script' | 'ticket'> {
  jobs?: readonly ExpeditionJobChoice[]
  proposed: ExpeditionJobValues
  runtimes: readonly ExpeditionRuntime[]
}

export interface ExpeditionSubmitsOptions {
  /** `$HERMES_HOME/athena`: where the ids of Athena's jobs are kept. */
  athenaDir: string
  /** Draw the user's eye to the Athena window without taking the focus (a new request opened). */
  attention?: () => void
  /** Expedition in main: the workbench's calls, the connection (the user's name, for the quota), the pause. */
  expedition: Pick<Expedition, 'call' | 'paused' | 'scrubber' | 'state'>
  /** Whether an Athena window is there to show a dialog in. */
  hasWindow: () => boolean
  log?: (line: string) => void
  /** Called with the open requests after each change: main sends them to every window. */
  onChange?: (requests: ExpeditionSubmitRequest[]) => void
  /** Slice 32: a refusal of the rules, recorded as a policy decision (another user's job). */
  onRefused?: (tool: 'expedition_submit', refusal: { code: string; subject: string }) => void
  /** The record of the projects' runs (F39 slice 18). Default: none, and a job is created with nothing written down. */
  record?: ExpeditionRunRecord
  /** The projects' rules (F39 slice 05). Default: none, and every chat is as one in no project. */
  rules?: Pick<ProjectRules, 'any' | 'forChat' | 'pausedIn' | 'shown'>
  timings?: Partial<ExpeditionSubmitTimings>
}

/** Resolves after `ms`, or at once when the signal aborts. Answers whether the time passed. */
const pause = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', left)
      resolve(true)
    }, ms)

    const left = () => {
      clearTimeout(timer)
      resolve(false)
    }

    signal.addEventListener('abort', left, { once: true })

    if (signal.aborted) {
      left()
    }
  })

const text = (value: unknown): null | string => (typeof value === 'string' && value !== '' ? value : null)

const emptyValue = (value: unknown) => value === undefined || value === null || value === ''

const ID = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && EXPEDITION_PARAMETERS.job_id(value)

const MAX_NAME = 200

/**
 * Slice 32: a workbench `Job`'s values as a job's values (`ExpeditionJobValues`), each text scrubbed: the timeout from
 * seconds (an int64 the workbench may write as text) to whole minutes, an empty time zone the default, an empty
 * schedule or parent none. Never its environment, who it runs as, who is mailed or attachments.
 */
export function expeditionJobCurrentValues(
  body: Record<string, unknown>,
  scrub: (value: string) => string
): ExpeditionJobValues {
  const number = (value: unknown) => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN

    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  }

  const seconds = number(body.timeout)
  const parent = text(body.parent_id)

  return {
    arguments: scrub(text(body.arguments) ?? ''),
    cpu: number(body.cpu),
    gpu: Math.trunc(number(body.nvidia_gpu)),
    memory: number(body.memory),
    name: scrub(text(body.name) ?? '').slice(0, MAX_NAME),
    runs_after: parent && ID(parent) ? parent : null,
    runtime: text(body.runtime_identifier),
    schedule: text(body.schedule) === null ? null : scrub(text(body.schedule)!),
    timeout: seconds > 0 ? Math.ceil(seconds / 60) : null,
    timezone: text(body.timezone) ?? EXPEDITION_DEFAULT_TIMEZONE
  }
}

/**
 * Slice 33: a changed job's values, checked as a new job's are, but a job that has no runtime (one of the workbench's
 * older engines) may keep none.
 */
export function checkExpeditionChangeValues(
  input: unknown,
  options: ExpeditionSubmitOptions,
  current: Pick<ExpeditionJobValues, 'runtime'>
): ReturnType<typeof checkExpeditionJobValues> {
  const runtime = isRecord(input) ? input.runtime : undefined
  const none = runtime === undefined || runtime === null || runtime === ''

  return checkExpeditionJobValues(input, none && current.runtime === null ? { ...options, runtimes: [] } : options)
}

export class ExpeditionSubmits {
  private readonly log: (line: string) => void
  private readonly timings: ExpeditionSubmitTimings
  /** The requests waiting for the user, by their id. */
  private readonly open = new Map<string, Open>()
  /** What the user allowed with "Do not ask again", by the chat's key. In memory only. */
  private readonly allowed = new Map<string, { projectId: string; values: ExpeditionJobValues }>()

  constructor(private readonly options: ExpeditionSubmitsOptions) {
    this.log = options.log ?? (() => {})
    this.timings = { ...EXPEDITION_SUBMIT_TIMINGS, ...options.timings }
  }

  /** The `submit` operation of the socket: propose a job, wait for the user's answer, and create it on Submit. */
  op(): HpcSocketOp & {
    run: (args: Record<string, unknown>, call: ExpeditionSocketCall) => Promise<Record<string, unknown>>
  } {
    return {
      deadlineMs: this.timings.waitMs + DEADLINE_ROOM_MS,
      run: async (args, call) => (await this.propose(args, call)) as Record<string, unknown>
    }
  }

  /** The requests waiting for the user, as the windows are told them. */
  requests(): ExpeditionSubmitRequest[] {
    return [...this.open.values()].map(
      ({ alwaysAsk, chat: _, chatProject, chatShown, id, job, kind, options, projectId, projectName, reason, script, session, slice, ticket, values }) => ({
        id,
        ...(alwaysAsk ? { alwaysAsk } : {}),
        ...(chatShown ? { chat: chatShown } : {}),
        ...(chatProject ? { chatProject } : {}),
        ...(kind ? { kind } : {}),
        ...(job ? { job } : {}),
        options,
        projectId,
        projectName,
        reason,
        script,
        session,
        ...(slice ? { slice } : {}),
        ...(ticket === undefined ? {} : { ticket }),
        values
      })
    )
  }

  /**
   * The user's answer to an open request, from the Athena window. The one place a job is approved. The values are
   * checked again, with the options the dialog offered: what the dialog sent is not trusted more than the proposal.
   */
  answer(input: unknown): ExpeditionSubmitAnswerResult {
    const given = (input && typeof input === 'object' ? input : {}) as {
      action?: unknown
      dontAskAgain?: unknown
      id?: unknown
      values?: unknown
    }

    // While access is paused no answer is taken: the dialogs were closed.
    const request = this.options.expedition.paused || typeof given.id !== 'string' ? undefined : this.open.get(given.id)

    if (!request || (given.action !== 'submit' && given.action !== 'decline')) {
      return { ok: false, reason: 'gone' }
    }

    if (given.action === 'decline') {
      this.close(request, { closed: 'declined' })
      this.log('[athena] expedition job: declined in the Athena window')

      return { ok: true }
    }

    // Slice 32: a new run takes the job's values but the sizes, which are all the user may change.
    const checked =
      request.kind === 'run' && request.job
        ? this.runValues(given.values, request.job, request.options)
        : request.kind === 'change' && request.job
          ? checkExpeditionChangeValues(given.values, request.options, request.job.current)
          : checkExpeditionJobValues(given.values, request.options)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    // F39 slice 18: the job of a ticket, or of a plan's slice, runs once. Its dialog offers no schedule.
    if ((request.ticket !== undefined || request.slice !== undefined) && expeditionJobRepeats(checked.values)) {
      return { ok: false, problems: { schedule: 'invalid' } }
    }

    const scrubber = this.options.expedition.scrubber()

    // The key typed into a field would go to the workbench in the job: refused as it is in a proposal.
    for (const field of ['name', 'arguments'] as const) {
      if (scrubber.text(checked.values[field]) !== checked.values[field]) {
        return { ok: false, problems: { [field]: 'invalid' } }
      }
    }

    // Slice 31: "Do not ask again" never covers a job that runs again by itself; ticked on one, it allows nothing.
    // Slice 32: nor a job Athena did not create.
    // Slice 33: nor a change to a job, ever.
    // F39 slice 05: nor anything in a chat of an Athena project.
    const dontAskAgain =
      given.dontAskAgain === true &&
      !request.alwaysAsk &&
      request.kind !== 'change' &&
      !expeditionJobRepeats(checked.values) &&
      (!request.job || request.job.athena)

    if (dontAskAgain) {
      this.allowed.set(request.key, { projectId: request.projectId, values: checked.values })
    }

    this.close(request, { dontAskAgain, values: checked.values })

    return { ok: true }
  }

  /**
   * Show the job of a ticket, which the user submits there (F39 slice 18), and wait for their Submit in the dialog: it
   * always opens, and what they leave in it is what counts.
   */
  async confirm(
    shown: { ticket: string } & Omit<ExpeditionSubmitRequest, 'alwaysAsk' | 'id'>
  ): Promise<{ status: 'closed' | 'declined' | 'no_window' | 'timed_out' | 'too_many_dialogs' } | { values: ExpeditionJobValues }> {
    const request = this.ask(null, { ...shown, alwaysAsk: true })

    if ('status' in request) {
      return request as { status: 'no_window' | 'too_many_dialogs' }
    }

    return (await this.wait(request, new AbortController().signal)) as { status: 'closed' } | { values: ExpeditionJobValues }
  }

  /**
   * What the agent asked for, as a job to propose where its project lets Athena start none (F39 slice 18): the script and
   * the values as it gave them, which main checks when the user submits it. Null for a change, a new run of a job, and
   * for what is no proposal.
   */
  suggested(args: Record<string, unknown>): null | { reason: string; script: string; values: Record<string, null | number | string> } {
    let proposal: ExpeditionSubmitResult | Proposal

    try {
      proposal = this.readArgs(args)
    } catch {
      return null
    }

    if ('status' in proposal || proposal.jobId !== null || !emptyValue(proposal.given.schedule) || !emptyValue(proposal.given.runs_after)) {
      return null
    }

    const checked = expeditionFilePath(proposal.script)
    const usable = 'path' in checked && checked.path !== '' && !insideAthenaFolder(checked.path)
    const clean = this.options.expedition.scrubber().text(JSON.stringify(proposal)) === JSON.stringify(proposal)

    return usable && clean && this.reasonProblem(proposal.reason) === null
      ? { reason: proposal.reason, script: checked.path, values: proposal.given }
      : null
  }

  /** The key was removed, or row F28 went off: the open dialogs close, and "Do not ask again" is forgotten. */
  drop(): void {
    this.closeDialogs()
    this.allowed.clear()
  }

  /** Close the open dialogs, each answered `closed`. Nothing is created. */
  closeDialogs(): void {
    const had = this.open.size > 0

    for (const request of [...this.open.values()]) {
      this.open.delete(request.id)
      request.settle({ closed: 'closed' })
    }

    if (had) {
      this.changed()
    }
  }

  private changed(): void {
    this.options.onChange?.(this.requests())
  }

  private close(request: Open, how: Settled): void {
    if (this.open.delete(request.id)) {
      request.settle(how)
      this.changed()
    }
  }

  /** What a request proposes; the names it may not carry; or the refusal of arguments that are not a proposal. */
  private readArgs(args: Record<string, unknown>): ExpeditionSubmitResult | Proposal {
    const names = Object.keys(args)
    const changes = args.changes
    // Slice 33: a name in `changes` off the list is refused as a name of the request is.
    const changeNames = isRecord(changes) ? Object.keys(changes) : []

    const others = [
      ...names.filter(name => !ARGUMENTS.includes(name)),
      ...changeNames.filter(name => !(EXPEDITION_CHANGE_FIELDS as readonly string[]).includes(name))
    ]

    // Refused, never dropped: the agent is told which names, so it knows nothing was done with them.
    if (others.length > 0) {
      const shown = others.filter(name => FIELD_NAME.test(name)).slice(0, MAX_NAMED_FIELDS)

      return { fields: shown.length > 0 ? shown : ['(a field Athena does not take)'], status: 'fields_refused' }
    }

    const { chat = null, job_id: jobId = null, reason, script } = args

    // Slice 32: a new run of a job takes the job, the reason and the run's sizes; any other value is the job's own.
    // Slice 33: a change takes the job, the reason and the changes.
    if (jobId !== null || changes !== undefined) {
      const extra = names.filter(name => !(changes === undefined ? RUN_ARGUMENTS : CHANGE_ARGUMENTS).includes(name))

      if (extra.length > 0) {
        return { fields: extra, status: 'wrong_fields' }
      }
    }

    let usable =
      (chat === null || (typeof chat === 'string' && chat.length <= 256)) &&
      (jobId === null ? typeof script === 'string' && script.length <= 8192 : ID(jobId)) &&
      (changes === undefined || (jobId !== null && isRecord(changes))) &&
      typeof reason === 'string' &&
      reason.length <= 4 * EXPEDITION_SUBMIT_MAX_REASON_CHARS

    const given: Proposal['given'] = {}

    for (const field of EXPEDITION_JOB_FIELDS) {
      const value = args[field]

      if (typeof value === 'string' ? value.length <= 8192 : typeof value === 'number' && Number.isFinite(value)) {
        given[field] = value as number | string
      } else if (value !== undefined && value !== null) {
        usable = false
      }
    }

    const changed: NonNullable<Proposal['changes']> = {}

    for (const [field, value] of Object.entries(isRecord(changes) ? changes : {})) {
      if (value === null || (typeof value === 'string' ? value.length <= 8192 : Number.isFinite(value))) {
        changed[field as 'script' | ExpeditionJobField] = value as null | number | string
      } else {
        usable = false
      }
    }

    if (!usable) {
      throw new HpcSocketError('bad_request')
    }

    return {
      changes: isRecord(changes) ? changed : null,
      chat: expeditionChatOf(args),
      given,
      jobId: jobId as null | string,
      reason: (reason as string).replace(/\r\n?/g, '\n').trim(),
      script: jobId === null ? (script as string) : ''
    }
  }

  /** The script as a path in the project, once it passed the rules; or why it does not. */
  private async script(given: string, projectId: string): Promise<ExpeditionSubmitResult | { path: string }> {
    if (given.trim() === '') {
      return { problems: { script: 'required' }, status: 'invalid' }
    }

    const checked = expeditionFilePath(given)

    if ('refused' in checked) {
      return { problem: 'outside_project', script: given.slice(0, 1024), status: 'script_refused' }
    }

    if ('problem' in checked || checked.path === '' || this.options.expedition.scrubber().text(given) !== given) {
      return { problems: { script: 'invalid' }, status: 'invalid' }
    }

    if (insideAthenaFolder(checked.path)) {
      return { problem: 'athena_folder', script: checked.path, status: 'script_refused' }
    }

    const found = await expeditionWhatIsAt(this.options.expedition, checked.path, projectId)

    if ('failure' in found) {
      return { status: found.failure }
    }

    return found.kind === 'file'
      ? { path: checked.path }
      : { problem: 'not_a_file', script: checked.path, status: 'script_refused' }
  }

  /** What is wrong with the reason; null when nothing is. */
  private reasonProblem(reason: string): null | string {
    if (reason === '') {
      return 'required'
    }

    return reason.length > EXPEDITION_SUBMIT_MAX_REASON_CHARS ||
      // eslint-disable-next-line no-control-regex -- one line or several, never a control character.
      /[\u0000-\u0009\u000b-\u001f\u007f]/.test(reason) ||
      this.options.expedition.scrubber().text(reason) !== reason
      ? 'invalid'
      : null
  }

  /**
   * The values the job is proposed with: the agent's, and for what it left out the smallest profile within the
   * session's largest job, no GPU and the session's runtime; or what is wrong with them. Larger than the session's
   * largest job is `over_session`: the agent proposes within what the user accepted; the user may go further.
   */
  private values(
    proposal: Proposal,
    script: string,
    session: ExpeditionAcceptedSession,
    options: ExpeditionSubmitOptions
  ): { problems: Record<string, string> } | { values: ExpeditionJobValues } {
    const largest = session.values
    const fits = options.cpuProfiles.find(profile => profile.cpu <= largest.cpu && profile.memory <= largest.memory)
    const size = fits ?? { cpu: largest.cpu, memory: largest.memory }
    const { given } = proposal

    const checked = checkExpeditionJobValues(
      {
        arguments: given.arguments ?? '',
        cpu: given.cpu ?? size.cpu,
        gpu: given.gpu ?? 0,
        memory: given.memory ?? size.memory,
        name: given.name ?? script.slice(script.lastIndexOf('/') + 1),
        runtime: given.runtime ?? largest.runtime ?? (options.runtimes.length === 1 ? options.runtimes[0]!.id : null),
        timeout: given.timeout ?? null,
        schedule: given.schedule ?? null,
        timezone: given.timezone ?? EXPEDITION_DEFAULT_TIMEZONE,
        runs_after: given.runs_after ?? null
      },
      options
    )

    const problems: Record<string, string> = 'problems' in checked ? { ...checked.problems } : {}

    if ('values' in checked) {
      const scrubber = this.options.expedition.scrubber()

      for (const field of ['name', 'arguments'] as const) {
        if (scrubber.text(checked.values[field]) !== checked.values[field]) {
          problems[field] = 'invalid'
        }
      }

      for (const field of ['cpu', 'memory', 'gpu'] as const) {
        if (checked.values[field] > largest[field]) {
          problems[field] = 'over_session'
        }
      }
    }

    return Object.keys(problems).length > 0 || 'problems' in checked ? { problems } : checked
  }

  /**
   * Slice 31: the jobs of the project the dialog offers to run after: the latest changed, at most
   * `EXPEDITION_SUBMIT_MAX_JOB_CHOICES`, and the one the agent named, which must be a job of this project (the
   * workbench answers it under the project's own path, and names the project); or the refusal when it is not.
   */
  private async jobChoices(
    projectId: string,
    parent: number | string | undefined
  ): Promise<{ jobs: ExpeditionJobChoice[] } | Extract<ExpeditionSubmitResult, { status: string }>> {
    const scrub = (value: string) => this.options.expedition.scrubber().text(value)
    const choices: ExpeditionJobChoice[] = []

    if (typeof parent === 'string' && parent.trim() !== '') {
      const id = parent.trim()

      if (!ID(id)) {
        return { problems: { runs_after: 'invalid' }, status: 'invalid' }
      }

      const found = await expeditionOpCall(this.options.expedition, 'getJob', {
        params: { job_id: id, project_id: projectId }
      })

      if ('failure' in found && found.failure !== 'not_found') {
        return { status: found.failure }
      }

      const body = 'failure' in found || !isRecord(found.body) ? null : found.body
      const project = body && isRecord(body.project) ? text(body.project.public_identifier) : null

      if (!body || text(body.id) !== id || (project !== null && project !== projectId)) {
        this.log('[athena] expedition job: the job to run after is not one of the project`s; refused')

        return { problem: 'not_in_project', runs_after: id.slice(0, 128), status: 'parent_refused' }
      }

      choices.push({ id, name: scrub(text(body.name) ?? id) })
    }

    const listed = await expeditionOpCall(this.options.expedition, 'listJobs', {
      params: { project_id: projectId },
      query: { page_size: EXPEDITION_SUBMIT_MAX_JOB_CHOICES, sort: '-updated_at' }
    })

    // Without the list the dialog offers only the job the agent named.
    const items =
      'failure' in listed || !isRecord(listed.body) || !Array.isArray(listed.body.jobs) ? [] : listed.body.jobs

    for (const item of items as unknown[]) {
      const id = isRecord(item) ? text(item.id) : null

      if (isRecord(item) && ID(id) && !choices.some(choice => choice.id === id)) {
        choices.push({ id, name: scrub(text(item.name) ?? id) })
      }
    }

    return { jobs: choices.slice(0, EXPEDITION_SUBMIT_MAX_JOB_CHOICES + 1) }
  }

  /**
   * Slices 32 and 33: the job `jobId` of the project, once main confirmed on the workbench that it is the key's user's
   * own (expedition-owner.ts), with what Athena kept of it; or the refusal: another user's job (recorded), one whose
   * user the workbench does not name, or the call's failure.
   */
  private async ownJob(
    projectId: string,
    jobId: string
  ): Promise<
    | Extract<ExpeditionSubmitResult, { status: string }>
    | { body: Record<string, unknown>; kept: ExpeditionKeptJob | undefined; user: { username: string } }
  > {
    const { expedition } = this.options
    const user = await expeditionKeyUser(expedition)

    if ('failure' in user) {
      return { status: user.failure }
    }

    const found = await expeditionOpCall(expedition, 'getJob', { params: { job_id: jobId, project_id: projectId } })

    if ('failure' in found) {
      return { status: found.failure }
    }

    if (!isRecord(found.body) || text(found.body.id) !== jobId) {
      return { status: 'workbench_error' }
    }

    const owner = expeditionJobUser(found.body)

    if (owner === null) {
      return { job_id: jobId, status: 'owner_unknown' }
    }

    if (owner !== user.username) {
      this.options.onRefused?.('expedition_submit', { code: 'other_user', subject: 'job' })
      this.log('[athena] expedition job: another user`s job; refused')

      return { job_id: jobId, status: 'other_user' }
    }

    const kept = readExpeditionKeptJobs(this.options.athenaDir).find(
      entry => entry.id === jobId && entry.projectId === projectId
    )

    return { body: found.body, kept, user }
  }

  /**
   * Slice 33: propose a change to the job `jobId` of the session's project, the user's own: the dialog always opens,
   * with each changed field's old and new value; nothing changes until Submit.
   */
  private async change(
    proposal: Proposal,
    jobId: string,
    changes: NonNullable<Proposal['changes']>,
    session: ExpeditionAcceptedSession,
    call: ExpeditionSocketCall
  ): Promise<ExpeditionSubmitResult> {
    const { expedition } = this.options
    const projectId = session.values.projectId
    const reason = this.reasonProblem(proposal.reason)

    if (reason) {
      return { problems: { reason }, status: 'invalid' }
    }

    if (Object.keys(changes).length === 0) {
      return { job_id: jobId, status: 'no_changes' }
    }

    if (changes.runs_after === jobId) {
      return { problems: { runs_after: 'invalid' }, status: 'invalid' }
    }

    const own = await this.ownJob(projectId, jobId)

    if ('status' in own) {
      return own
    }

    const { body, kept, user } = own
    const scrub = (value: string) => expedition.scrubber().text(value)
    const current = expeditionJobCurrentValues(body, scrub)
    // The user's script, when Athena kept it (the workbench lists its wrapper for a job that keeps its output).
    const before = kept?.script ?? scrub(text(body.script) ?? '')

    // A value taken away is none: a schedule, a job to run after, a timeout; the arguments are empty.
    const merged: Record<string, unknown> = { ...current }

    for (const field of EXPEDITION_JOB_FIELDS) {
      if (Object.hasOwn(changes, field)) {
        merged[field] = changes[field] === null && field === 'arguments' ? '' : changes[field]
      }
    }

    // A schedule and a job to run after together are refused before the dialog, as for a new job.
    if (!emptyValue(merged.schedule) && !emptyValue(merged.runs_after)) {
      return { problems: { runs_after: 'both' }, status: 'invalid' }
    }

    let script = before

    if (Object.hasOwn(changes, 'script')) {
      const checked = typeof changes.script === 'string' ? await this.script(changes.script, projectId) : null

      if (checked === null) {
        return { problems: { script: 'invalid' }, status: 'invalid' }
      }

      if (!('path' in checked)) {
        return checked
      }

      script = checked.path
    }

    const parent = Object.hasOwn(changes, 'runs_after') && changes.runs_after !== current.runs_after

    const jobs = await this.jobChoices(
      projectId,
      parent ? (changes.runs_after ?? undefined) : (current.runs_after ?? undefined)
    )

    if ('status' in jobs) {
      return jobs
    }

    const read = await readExpeditionSessionOptions(expedition, projectId, user.username)

    if ('failure' in read) {
      return { status: read.failure }
    }

    const { cpuProfiles, gpuProfiles, quota, runtimes } = read.options

    // The job's own runtime stays a choice, offered or not; a job runs after another job, never after itself.
    const options: ExpeditionSubmitOptions = {
      cpuProfiles,
      gpuProfiles,
      jobs: jobs.jobs.filter(choice => choice.id !== jobId),
      quota,
      runtimes:
        current.runtime === null || runtimes.some(runtime => runtime.id === current.runtime)
          ? runtimes
          : [...runtimes, { id: current.runtime, label: current.runtime }]
    }

    const checked = checkExpeditionChangeValues(merged, options, current)
    const problems: Record<string, string> = 'problems' in checked ? { ...checked.problems } : {}

    if ('values' in checked) {
      for (const field of ['name', 'arguments'] as const) {
        if (scrub(checked.values[field]) !== checked.values[field]) {
          problems[field] = 'invalid'
        }
      }

      // The agent proposes sizes within the session's largest job; the user may go further.
      for (const field of EXPEDITION_RUN_FIELDS) {
        if (Object.hasOwn(changes, field) && checked.values[field] > session.values[field]) {
          problems[field] = 'over_session'
        }
      }
    }

    if ('problems' in checked || Object.keys(problems).length > 0) {
      return { problems, status: 'invalid' }
    }

    if (expeditionJobChanges(current, checked.values, { after: script, before }).length === 0) {
      return { job_id: jobId, status: 'no_changes' }
    }

    if (expedition.paused) {
      throw new HpcSocketError('paused')
    }

    const job: ExpeditionSubmitJob = {
      athena: kept !== undefined,
      current,
      environment: expeditionEnvironmentNames(body.environment).map(scrub),
      id: jobId,
      lastRun: null,
      name: current.name,
      script: before
    }

    // No card and no "Do not ask again": a change always asks.
    const request = this.ask(proposal.chat ?? PROFILE, {
      job,
      kind: 'change',
      options,
      projectId,
      projectName: session.projectName,
      reason: proposal.reason,
      script,
      session: { cpu: session.values.cpu, gpu: session.values.gpu, memory: session.values.memory },
      values: checked.values
    })

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, call.signal)

    if ('status' in settled) {
      return settled
    }

    return this.applyChange(
      projectId,
      job,
      kept,
      { proposed: checked.values, runtimes: options.runtimes, script },
      settled.values
    )
  }

  /**
   * Slice 33: change the job with the values the user approved: the fields that differ from the job's, and no other.
   * A job Athena runs through its wrapper gets a new wrapper for a new script on a runtime the wrapper serves, and runs
   * the script directly on any other (its output is then no longer kept).
   */
  private async applyChange(
    projectId: string,
    job: ExpeditionSubmitJob,
    kept: ExpeditionKeptJob | undefined,
    proposal: { proposed: ExpeditionJobValues; runtimes: readonly ExpeditionRuntime[]; script: string },
    values: ExpeditionJobValues
  ): Promise<ExpeditionSubmitResult> {
    const fields = expeditionJobChanges(job.current, values, { after: proposal.script, before: job.script })

    if (fields.length === 0) {
      return { job_id: job.id, status: 'no_changes' }
    }

    const kind = expeditionWrapperKind(
      proposal.runtimes.find(runtime => runtime.id === values.runtime),
      proposal.script
    )

    const wrapped = kept?.output === 'wrapper'
    let send: null | string = fields.includes('script') ? proposal.script : null
    let output = kept?.output
    const sent = [...fields]

    if (wrapped && (fields.includes('script') || fields.includes('runtime'))) {
      if (kind && fields.includes('script')) {
        // A new script: a new wrapper for it, as a new job has.
        const folder = expeditionRunsFolder(hpcTrashStamp(new Date()))
        const wrapper = expeditionWrapperPath(folder)

        const written = await expeditionOpCall(this.options.expedition, 'uploadFile', {
          file: { content: Buffer.from(expeditionRunWrapper(proposal.script, kind, folder), 'utf8'), path: wrapper },
          params: { project_id: projectId }
        })

        if ('failure' in written) {
          return { status: written.failure }
        }

        send = wrapper
      } else if (!kind) {
        // A runtime the wrapper does not serve: the job runs the user's script directly, which Athena must know.
        if (!kept?.script && !fields.includes('script')) {
          return { problems: { script: 'required' }, status: 'invalid' }
        }

        send = proposal.script
        output = 'none'

        if (!sent.includes('script')) {
          sent.unshift('script')
        }
      }
    }

    const patched = await expeditionOpCall(this.options.expedition, 'updateJob', {
      body: expeditionJobChangeBody(values, sent, send),
      params: { job_id: job.id, project_id: projectId }
    })

    if ('failure' in patched) {
      this.log(`[athena] expedition job: ${job.id} was not changed (${patched.failure})`)

      return { status: patched.failure }
    }

    if (kept) {
      try {
        keepExpeditionJob(this.options.athenaDir, { ...kept, output, script: proposal.script })
      } catch (error) {
        this.log(
          `[athena] expedition job: ${job.id} not kept: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    this.log(`[athena] expedition job: changed ${job.id} (${fields.join(', ')})`)

    return {
      asked: true,
      athena: job.athena,
      changed: EXPEDITION_JOB_FIELDS.filter(field => !sameExpeditionJobField(values, proposal.proposed, field)),
      fields,
      job_id: job.id,
      project_id: projectId,
      repeats: expeditionRepeatText(values),
      script: proposal.script,
      status: 'changed',
      values: wire(values)
    }
  }

  /** Slice 32: a new run's values: the job's own, with the sizes given; or what is wrong with the sizes. */
  private runValues(
    input: unknown,
    job: Pick<ExpeditionSubmitJob, 'current'>,
    options: Pick<ExpeditionSubmitOptions, 'gpuProfiles'>
  ): { problems: Record<string, string> } | { values: ExpeditionJobValues } {
    const given = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const pick = (field: 'cpu' | 'gpu' | 'memory') => given[field] ?? job.current[field]
    const checked = checkExpeditionRunSizes({ cpu: pick('cpu'), gpu: pick('gpu'), memory: pick('memory') }, options)

    return 'problems' in checked ? checked : { values: { ...job.current, ...checked.sizes } }
  }

  /**
   * Slice 32: propose a new run of the job `jobId` of the session's project: the user's own job only, confirmed on the
   * workbench; the dialog always opens for a job Athena did not create.
   */
  private async again(
    proposal: Proposal,
    jobId: string,
    session: ExpeditionAcceptedSession,
    call: ExpeditionSocketCall
  ): Promise<ExpeditionSubmitResult> {
    const { expedition } = this.options
    const projectId = session.values.projectId
    const reason = this.reasonProblem(proposal.reason)

    if (reason) {
      return { problems: { reason }, status: 'invalid' }
    }

    const own = await this.ownJob(projectId, jobId)

    if ('status' in own) {
      return own
    }

    const { body, kept, user } = own
    const scrub = (value: string) => expedition.scrubber().text(value)
    const current = expeditionJobCurrentValues(body, scrub)

    const [runs, read] = await Promise.all([
      expeditionJobReader(expedition).runsOf(projectId, jobId, 1),
      readExpeditionSessionOptions(expedition, projectId, user.username)
    ])

    if ('failure' in read) {
      return { status: read.failure }
    }

    const { cpuProfiles, gpuProfiles, quota, runtimes } = read.options
    const options: ExpeditionSubmitOptions = { cpuProfiles, gpuProfiles, jobs: [], quota, runtimes }
    const values = this.runValues(proposal.given, { current }, options)

    // The agent proposes within the session's largest job; the user may go further.
    const problems: Record<string, string> = 'problems' in values ? { ...values.problems } : {}

    if ('values' in values) {
      for (const field of EXPEDITION_RUN_FIELDS) {
        if (proposal.given[field] !== undefined && values.values[field] > session.values[field]) {
          problems[field] = 'over_session'
        }
      }
    }

    if ('problems' in values || Object.keys(problems).length > 0) {
      return { problems, status: 'invalid' }
    }

    if (expedition.paused) {
      throw new HpcSocketError('paused')
    }

    const last = 'failure' in runs ? null : (runs.runs[0] ?? null)

    const job: ExpeditionSubmitJob = {
      athena: kept !== undefined,
      current,
      id: jobId,
      lastRun: last ? { endedAt: last.ended_at, id: last.id, state: last.state } : null,
      name: current.name,
      script: scrub(text(body.script) ?? '')
    }

    const allowed = this.allowedIn(proposal.chat)

    // "Do not ask again" covers a new run of Athena's own job only, as it does a new job (never one that repeats).
    if (
      job.athena &&
      allowed &&
      allowed.projectId === projectId &&
      expeditionJobWithin(values.values, allowed.values)
    ) {
      this.log('[athena] expedition job: a new run within what the user allowed in this chat; no dialog')

      return this.runAgain(projectId, job, kept, values.values, values.values, false)
    }

    const request = this.ask(proposal.chat, {
      job,
      kind: 'run',
      options,
      projectId,
      projectName: session.projectName,
      reason: proposal.reason,
      script: job.script,
      session: { cpu: session.values.cpu, gpu: session.values.gpu, memory: session.values.memory },
      values: values.values
    })

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, call.signal)

    if ('status' in settled) {
      return settled
    }

    return this.runAgain(projectId, job, kept, values.values, settled.values, true)
  }

  /**
   * Slice 32: start a new run of `job` with the values the user approved. Sizes that differ from the job's are saved
   * to it first (`updateJob`, those fields only): the workbench's run takes its job's sizes and nothing else.
   */
  private async runAgain(
    projectId: string,
    job: ExpeditionSubmitJob,
    kept: ExpeditionKeptJob | undefined,
    proposed: ExpeditionJobValues,
    values: ExpeditionJobValues,
    asked: boolean
  ): Promise<ExpeditionSubmitResult> {
    const resized = EXPEDITION_RUN_FIELDS.filter(field => values[field] !== job.current[field])
    const names = { cpu: 'cpu', gpu: 'nvidia_gpu', memory: 'memory' } as const

    if (resized.length > 0) {
      const patched = await expeditionOpCall(this.options.expedition, 'updateJob', {
        body: Object.fromEntries(resized.map(field => [names[field], values[field]])),
        params: { job_id: job.id, project_id: projectId }
      })

      if ('failure' in patched) {
        this.log(`[athena] expedition job: ${job.id}'s sizes were not saved (${patched.failure}); no run`)

        return { status: patched.failure }
      }
    }

    const output: ExpeditionSubmitOutput =
      kept?.output === 'wrapper' ? { output: 'kept', wrapper: job.script } : { output: 'not_kept' }

    const common = {
      asked,
      athena: job.athena,
      job_id: job.id,
      kind: 'run' as const,
      project_id: projectId,
      repeats: expeditionRepeatText(values),
      resized: [...resized],
      script: job.script,
      values: wire(values),
      ...output
    }

    const run = await expeditionOpCall(this.options.expedition, 'createJobRun', {
      body: {},
      params: { job_id: job.id, project_id: projectId }
    })

    const runId = 'failure' in run || !isRecord(run.body) ? null : text(run.body.id)

    if ('failure' in run || !ID(runId)) {
      this.log(`[athena] expedition job: ${job.id}'s new run did not start`)

      // F39 slice 18: it may have started all the same, and nobody runs it twice.
      const failure = 'failure' in run ? run.failure : 'workbench_error'
      const since = this.options.record?.on() && expeditionMayHave(failure) ? await this.runSince(projectId, job) : null

      if (since === null) {
        return { ...common, failure, status: 'run_not_started' }
      }

      return since === 'unknown'
        ? { status: 'submit_unknown' }
        : {
            ...common,
            changed: EXPEDITION_RUN_FIELDS.filter(field => values[field] !== proposed[field]),
            run_id: since,
            status: 'run_started'
          }
    }

    this.log(`[athena] expedition job: started run ${runId} of ${job.id}${asked ? '' : ' with no dialog'}`)

    return {
      ...common,
      changed: EXPEDITION_RUN_FIELDS.filter(field => values[field] !== proposed[field]),
      run_id: runId,
      status: 'run_started'
    }
  }

  /** The run of a job that is newer than the last one main saw; `unknown` when there is none to see. */
  private async runSince(projectId: string, job: ExpeditionSubmitJob): Promise<string> {
    const read = await expeditionJobReader(this.options.expedition).runsOf(projectId, job.id, 1)
    const newest = 'failure' in read ? undefined : read.runs[0]?.id

    return newest === undefined || newest === job.lastRun?.id ? 'unknown' : newest
  }

  private async propose(args: Record<string, unknown>, call: ExpeditionSocketCall): Promise<ExpeditionSubmitResult> {
    const proposal = this.readArgs(args)

    if ('status' in proposal) {
      this.log('[athena] expedition job: the proposal names fields Athena does not send; refused')

      return proposal
    }

    // The socket's gate gave the session; without one nothing is done.
    const session = call.session

    if (!session) {
      return { status: 'session_required' }
    }

    // F39 slice 18: a chat that works on a slice of a plan submits the job of that slice, and no other.
    const work = proposal.changes ? null : (this.options.record?.work(proposal.chat) ?? null)

    if (work && 'refused' in work) {
      return work.refused
    }

    if (work && (proposal.jobId !== null || !emptyValue(proposal.given.schedule) || !emptyValue(proposal.given.runs_after))) {
      return { status: 'slice_new_job' }
    }

    // Slice 33: a change to a job of the project; slice 32: a new run of one.
    if (proposal.jobId !== null) {
      return proposal.changes
        ? this.change(proposal, proposal.jobId, proposal.changes, session, call)
        : this.again(proposal, proposal.jobId, session, call)
    }

    const projectId = session.values.projectId

    // Slice 31: a schedule and a job to run after together are refused before anything is asked of the workbench.
    if (!emptyValue(proposal.given.schedule) && !emptyValue(proposal.given.runs_after)) {
      return { problems: { runs_after: 'both' }, status: 'invalid' }
    }

    const reason = this.reasonProblem(proposal.reason)
    const script = await this.script(proposal.script, projectId)

    if (!('path' in script)) {
      return script.status === 'invalid' && reason
        ? { problems: { ...script.problems, reason }, status: 'invalid' }
        : script
    }

    const earlier = await this.options.record?.repeated(proposal.chat, projectId, script.path)

    if (earlier) {
      return earlier
    }

    const connection = this.options.expedition.state().connection
    const username = connection?.state === 'connected' ? (connection.username ?? null) : null
    const read = await readExpeditionSessionOptions(this.options.expedition, projectId, username)

    if ('failure' in read) {
      return { status: read.failure }
    }

    // Slice 31: the job to run after must be a job of the session's project; the dialog offers the project's latest.
    const jobs = await this.jobChoices(projectId, proposal.given.runs_after)

    if ('status' in jobs) {
      return jobs
    }

    const { cpuProfiles, gpuProfiles, quota, runtimes } = read.options
    const options: ExpeditionSubmitOptions = { cpuProfiles, gpuProfiles, jobs: jobs.jobs, quota, runtimes }
    const values = this.values(proposal, script.path, session, options)

    if ('problems' in values || reason) {
      return {
        problems: { ...('problems' in values ? values.problems : {}), ...(reason ? { reason } : {}) },
        status: 'invalid'
      }
    }

    // The switch was turned while main read the workbench: no dialog opens while access is paused.
    if (this.options.expedition.paused) {
      throw new HpcSocketError('paused')
    }

    const job = {
      chat: proposal.chat,
      jobs: options.jobs,
      projectId,
      projectName: session.projectName,
      proposed: values.values,
      runtimes: options.runtimes,
      script: script.path
    }

    // "Do not ask again": a job at or under what the user allowed in this chat and project goes without a dialog.
    const allowed = this.allowedIn(proposal.chat)

    // Slice 31: never for a job that runs again by itself (`expeditionJobWithin` says no for one).
    if (allowed && allowed.projectId === projectId && expeditionJobWithin(values.values, allowed.values)) {
      this.log('[athena] expedition job: within what the user allowed in this chat; no dialog')

      return this.create(job, values.values, false)
    }

    const request = this.ask(proposal.chat, {
      options,
      projectId,
      projectName: session.projectName,
      reason: proposal.reason,
      script: script.path,
      session: { cpu: session.values.cpu, gpu: session.values.gpu, memory: session.values.memory },
      slice: work && 'slice' in work ? work.slice : undefined,
      values: values.values
    })

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, call.signal)

    if ('status' in settled) {
      return settled
    }

    return this.create(job, settled.values, true)
  }

  /** The user's answer to an open request, or the answer when there is none: declined, closed, or not in time. */
  private async wait(
    request: Open,
    signal: AbortSignal
  ): Promise<{ values: ExpeditionJobValues } | Extract<ExpeditionSubmitResult, { status: string }>> {
    const settled = await Promise.race([
      request.settled,
      pause(this.timings.waitMs, signal).then(passed => (passed ? ('timed_out' as const) : ('left' as const)))
    ])

    if (settled === 'left' || settled === 'timed_out') {
      // Nothing is created for a job nobody will hear of.
      this.close(request, { closed: 'closed' })
      this.log(`[athena] expedition job: ${settled === 'left' ? 'the agent left' : 'not answered in time'}; closed`)

      if (settled === 'left') {
        throw new HpcSocketError('timeout')
      }

      return { status: 'timed_out' }
    }

    if ('closed' in settled) {
      return { status: settled.closed }
    }

    return this.changedMeanwhile(request) ?? settled
  }

  /** While the dialog was open the chat came to another Athena project, or its project's level went down or was paused. */
  private changedMeanwhile(request: Open): null | { project: string; status: 'project_level' | 'project_paused' } | { status: 'session_required' } {
    // A ticket's job is no chat's: who asked for it looks at its project again.
    if (request.ticket !== undefined) {
      return null
    }

    const rule = this.options.rules?.forChat(request.chat) ?? null

    if (rule?.moved || (rule?.project?.id ?? null) !== request.project) {
      return { status: 'session_required' }
    }

    const paused = this.options.rules?.pausedIn(request.chat)

    if (paused) {
      return { project: paused.name, status: 'project_paused' }
    }

    return rule && projectAnswer(rule.level, 'expedition') === 'never'
      ? { project: rule.project?.name ?? '', status: 'project_level' }
      : null
  }

  /** What the user allowed in the chat with "Do not ask again". Nothing while there is an Athena project (F39 slice 05). */
  private allowedIn(chat: null | string): undefined | { projectId: string; values: ExpeditionJobValues } {
    return this.options.rules?.any() ? undefined : this.allowed.get(chat ?? PROFILE)
  }

  /**
   * Create the approved job with the values the user approved, keep its id, and start its first run. Main's own
   * work: nobody can call it off half way. `asked`: whether the user approved it in a dialog, or "Do not ask again"
   * covered it.
   */
  async create(job: ExpeditionNewJob, values: ExpeditionJobValues, asked: boolean): Promise<ExpeditionSubmitResult> {
    const { record } = this.options
    const { chat, projectId, projectName, script, ticket } = job
    // F39 slice 18: written down before anything of it reaches the workbench.
    const begun = (await record?.begin({ asked, chat, projectId, projectName, script, ticket, values })) ?? null

    if (!begun || !record) {
      return this.createAs(job, values, asked, null)
    }

    if ('status' in begun) {
      this.log(`[athena] expedition job: not created: ${begun.status}`)

      return begun
    }

    try {
      return await this.createAs(job, values, asked, { record, token: begun.token })
    } finally {
      record.over(begun.token)
    }
  }

  private async createAs(
    job: ExpeditionNewJob,
    values: ExpeditionJobValues,
    asked: boolean,
    run: null | { record: ExpeditionRunRecord; token: string }
  ): Promise<ExpeditionSubmitResult> {
    // Slice 46: on a runtime the wrapper serves, main writes it into `.athena/runs/` and makes it the job's script,
    // so the run's output is kept in a file beside it (expedition-runs.ts). Main's own write: the agent's file tool
    // has no way into `.athena`. A wrapper that cannot be written creates no job.
    const kind = expeditionWrapperKind(
      job.runtimes.find(runtime => runtime.id === values.runtime),
      job.script
    )

    let output: ExpeditionSubmitOutput = { output: 'not_kept' }

    if (kind) {
      const folder = expeditionRunsFolder(hpcTrashStamp(new Date()))
      const wrapper = expeditionWrapperPath(folder)

      const written = await expeditionOpCall(this.options.expedition, 'uploadFile', {
        file: { content: Buffer.from(expeditionRunWrapper(job.script, kind, folder), 'utf8'), path: wrapper },
        params: { project_id: job.projectId }
      })

      if ('failure' in written) {
        run?.record.notSubmitted(run.token)
        this.log(`[athena] expedition job: the run wrapper was not written (${written.failure}); nothing created`)

        return { status: written.failure }
      }

      output = { output: 'kept', wrapper }
    }

    const created = await expeditionOpCall(this.options.expedition, 'createJob', {
      body: expeditionJobRequestBody(
        output.output === 'kept' ? output.wrapper : job.script,
        run ? { ...values, name: expeditionRunName(values.name, run.token) } : values
      ),
      params: { project_id: job.projectId }
    })

    let id = 'failure' in created || !isRecord(created.body) ? null : text(created.body.id)

    if (!ID(id)) {
      const failure = 'failure' in created ? created.failure : 'workbench_error'
      const became = !run ? null : expeditionMayHave(failure) ? await run.record.lost(run.token, failure) : 'not_submitted'

      if (became === 'unknown') {
        this.log('[athena] expedition job: the workbench did not answer; whether it created the job is not known')

        return { status: 'submit_unknown' }
      }

      if (became === null || became === 'not_submitted') {
        run?.record.notSubmitted(run.token)
        this.log(`[athena] expedition job: the workbench did not create it (${failure})`)

        return { status: failure }
      }

      id = became.jobId
    }

    try {
      keepExpeditionJob(this.options.athenaDir, {
        ...(job.chat ? { chat: job.chat } : {}),
        id,
        keptAt: new Date().toISOString(),
        output: output.output === 'kept' ? 'wrapper' : 'none',
        projectId: job.projectId,
        // Slice 33: the user's script, which the workbench lists as the wrapper for a job that keeps its output.
        script: job.script
      })
    } catch (error) {
      this.log(`[athena] expedition job: ${id} not kept: ${error instanceof Error ? error.message : String(error)}`)
    }

    const changed = EXPEDITION_JOB_FIELDS.filter(field => !sameExpeditionJobField(values, job.proposed, field))
    const parentName = job.jobs?.find(choice => choice.id === values.runs_after)?.name ?? null

    const common = {
      asked,
      job_id: id,
      project_id: job.projectId,
      repeats: expeditionRepeatText(values, parentName),
      script: job.script,
      values: wire(values),
      ...output
    }

    if (run && !run.record.created(run.token, id)) {
      // The job is there and does not run: the record starts it when it can be written (expedition-project-runs.ts).
      return { status: 'submit_unknown' }
    }

    const started = await (run ? run.record.start(run.token) : this.startFirst(job.projectId, id))

    if (started === 'unknown') {
      return { status: 'submit_unknown' }
    }

    if ('failure' in started) {
      this.log(`[athena] expedition job: created ${id}; its run did not start`)

      return { ...common, failure: started.failure, status: 'run_not_started' }
    }

    const { runId } = started

    this.log(`[athena] expedition job: created ${id} and started run ${runId}${asked ? '' : ' with no dialog'}`)

    return { ...common, changed, run_id: runId, status: 'submitted' }
  }

  /** Start the first run of a new job. */
  private async startFirst(projectId: string, id: string): Promise<{ failure: ExpeditionCallFailure } | { runId: string }> {
    const run = await expeditionOpCall(this.options.expedition, 'createJobRun', {
      body: {},
      params: { job_id: id, project_id: projectId }
    })

    const runId = 'failure' in run || !isRecord(run.body) ? null : text(run.body.id)

    return ID(runId) ? { runId } : { failure: 'failure' in run ? run.failure : 'workbench_error' }
  }

  /** Open a request for the user. */
  private ask(chat: null | string, shown: Omit<ExpeditionSubmitRequest, 'id'>): ExpeditionSubmitResult | Open {
    if (!this.options.hasWindow()) {
      return { status: 'no_window' }
    }

    if (this.open.size >= MAX_OPEN_REQUESTS) {
      return { status: 'too_many_dialogs' }
    }

    let settle!: (how: Settled) => void

    const settled = new Promise<Settled>(resolve => {
      settle = resolve
    })

    const rules = shown.ticket === undefined ? this.options.rules : undefined
    const rule = rules?.forChat(chat) ?? null
    const named = rules?.shown(chat)

    const request: Open = {
      ...shown,
      ...(rules?.any() ? { alwaysAsk: true as const } : {}),
      chat,
      chatProject: named?.chatProject,
      chatShown: named?.chat,
      id: randomBytes(16).toString('hex'),
      key: chat ?? PROFILE,
      project: rule?.project?.id ?? null,
      settle,
      settled
    }

    this.open.set(request.id, request)
    this.log('[athena] expedition job: proposed, waiting in the Athena window')
    this.changed()
    this.options.attention?.()

    return request
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallExpeditionSubmitsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** Draw the user's eye to a window that is not in front, without taking the focus (hpc-agent-session.ts). */
  attention?: () => void
  /** The running client-config source: its snapshot says whether row F28 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  expedition: Pick<
    Expedition,
    'call' | 'download' | 'downloadTo' | 'onPause' | 'onRemoved' | 'onSaved' | 'paused' | 'scrubber' | 'state'
  >
  ipcMain: Pick<IpcMain, 'handle'>
  /** Tests only: the window channels' levels (default `EXPEDITION_CHANNEL_LEVELS`). */
  levels?: ExpeditionChannelLevels['levels']
  log: (line: string) => void
  /** Tests only: the pace of the record's looks (F39 slice 18). */
  runTimings?: Partial<ExpeditionRunTimings>
  timings?: Partial<ExpeditionSubmitTimings>
}

export function installAthenaExpeditionSubmits(options: InstallExpeditionSubmitsOptions): ExpeditionSubmits {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  // F39 slice 18: a job is in the record of the projects' runs before it is on the workbench.
  const runs = installExpeditionRuns({ ...options, submits: () => submits, timings: options.runTimings })

  const submits: ExpeditionSubmits = new ExpeditionSubmits({
    athenaDir: options.athenaDir,
    attention: options.attention,
    expedition: options.expedition,
    hasWindow: () => live().length > 0,
    log: options.log,
    // Slice 32: another user's job is refused, and the refusal recorded with surface `expedition`.
    onRefused: (tool, refusal) => recordRefusal(tool, refusal),
    record: runs ?? undefined,
    rules: projectRules(options),
    onChange: requests => {
      for (const win of live()) {
        win.webContents.send(EXPEDITION_SUBMIT_CHANNELS.changed, requests)
      }
    },
    timings: options.timings
  })

  // "Pause Expedition access" closes the agent's dialogs (slice 16's hook): nothing is created.
  options.expedition.onPause(now => {
    if (now) {
      submits.closeDialogs()
    }
  })

  // Removing the key ends whatever was agreed with it (design C), "Do not ask again" with it.
  options.expedition.onRemoved(() => submits.drop())

  // Row F28 going off closes the dialogs, as it ends the sessions.
  onMainPoliciesChanged(() => {
    const current = options.clientConfig()?.snapshot() ?? null

    if (!current || current.variant === 'stock' || !featureStates(current.config).flag(EXPEDITION_FEATURE)) {
      submits.drop()
    }
  })

  // These channels are the only way a job is created. Row F28's, from an app window's main frame, at the level each
  // declares (`EXPEDITION_CHANNEL_LEVELS`: the answer `full`, as it creates a job; the list `read`).

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    levels: options.levels,
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  options.ipcMain.handle(
    EXPEDITION_SUBMIT_CHANNELS.pending,
    guarded(EXPEDITION_SUBMIT_CHANNELS.pending, () => submits.requests())
  )
  options.ipcMain.handle(
    EXPEDITION_SUBMIT_CHANNELS.answer,
    guarded(EXPEDITION_SUBMIT_CHANNELS.answer, payload => submits.answer(payload))
  )

  return submits
}
