// Athena HPC cluster (F19 slice 27, "Job resources"): the jobs the agent submits, each with resources the user
// approved in the Athena window.
//
// The agent asks with the `hpc_submit` tool, which is the `submit` operation of the local socket (hpc-socket.ts): a
// job script, the resources the job needs (hpc-job-types.ts) and a reason. Then:
//
// 1. The chat must have an accepted session (hpc-agent-session.ts), as for `run`. The account and the partition the
//    agent leaves out are the session's.
// 2. The script must be a file inside the session's write folders, outside the denied folders, on the path the
//    cluster resolves, every link followed (hpc-files.ts `hpcResolve`). The job is submitted by that path.
//    Its `#SBATCH` lines may set only what main's flags override or what does not change what the job holds
//    (hpc-job-types.ts `hpcScriptOptionsRefused`); main reads them again just before the real `sbatch`, against the
//    values the user approved, since a field the user emptied sends no flag.
// 3. Main runs `sbatch --test-only` with the numbers, in the chat's shell. It submits nothing. A job the cluster would
//    refuse goes back to the agent with the cluster's words (`refused_by_cluster`), and the user is not asked. A
//    check that takes too long is stopped, and the dialog opens all the same. Its start time is not shown: on the
//    cluster it named months ahead for a ten-minute job (slice 07), which says nothing the user can use.
// 4. Main asks every Athena window to show a dialog: the script, the reason, each number in a field the user can
//    change, and what the job holds at most. The wait is inside the tool call, as for a session; a dialog nobody
//    answers in `waitMs` is closed and the answer is `timed_out`. Nothing is submitted then: a job that starts when
//    nobody is there to hear of it is worse than asking again.
// 5. **Only the Athena window submits a job.** On Submit, which comes over Electron IPC (`athena:hpc:job:answer`)
//    from the main frame of one of the app's own windows and names the id main made, main checks the values again
//    and runs the real `sbatch --parsable` in the chat's shell, with the approved numbers as flags and the Athena tag
//    as the job's comment. The socket has no operation and no argument that approves a job.
// 6. Main keeps the id of every job it submitted in `$HERMES_HOME/athena/hpc-jobs.json` (0600, the newest
//    `HPC_JOBS_KEPT`), so later work knows Athena's jobs: the cluster's accounting keeps no comment (slice 07). With
//    it, the chat's id in hermes and the output file Slurm names (`scontrol show job`), so the chat can be told when
//    the job ends (slice 31, hpc-job-watch.ts), and how and whether it was told.
//
// Why the chat's shell: `sbatch` gives the job the environment and the folder it is run from (Slurm's default
// `--export=ALL`), so a job submitted there starts where the agent's commands run, with the session's environment
// setup in place, as it would from the user's own terminal. Main writes the command line itself, every word quoted,
// and runs it with the shell's `SBATCH_*` variables removed: Slurm puts them above the script's `#SBATCH` lines and
// takes from them what no flag sets (slice 07), so one the agent exported (`SBATCH_ARRAY_INX`) would change the job.
// The session's account and partition, which the shell exports that way for a workflow run's jobs, go as flags.
//
// `sbatch`, `srun` and `salloc` typed in `hpc_run` are refused (hpc-deny-list.ts `use_hpc_submit`), so a submission
// does not skip the dialog by habit. That check reads text; see "What the limits are worth" in the plan.
//
// - Row F19 going off and the HPC settings being deleted close the open dialogs (`drop`); so does pausing the agent's
//   cluster access (`closeDialogs`), and no new one opens while it is paused.
// - The log says that a job was proposed, submitted or declined, with its id once submitted; never a value.
// - The HPC password is in none of this: a reason or a script path that holds it is refused.
// - Local scratch (F23 slice 04) is one more number, `scratch`, sent as `--tmp`, while row F23 is on (`facts`). With
//   the row off a proposal that asks for it is answered `scratch_unavailable` before anything else, rather than
//   submitted without it, and the dialog has no scratch line; a proposal without it is as before F23.
// - The wall-time tiers (F23 slice 07): for a job script, main asks for the connection's tiers (hpc-tiers.ts, read
//   once per connection while row F23 is on) as soon as the chat's shell is ready, so the read runs beside the path
//   check and the dry run, and the request carries them when they are known by then (`tiers`). The dialog says which
//   tier the wall time falls in. Nothing waits for them past a short while: without them the dialog has no such line.
// - A ticket of a project (F39 slice 01, project-runs.ts) is submitted here too (`submitTicket`): the same checks of the
//   values, the script and its `#SBATCH` lines, the same `--test-only` and the same `sbatch`, with no dialog, because
//   the user's own Submit on the ticket is the approval. The socket has no operation for it.
// - **Once, and found again** (F39 slice 02), while row F39 is on: each submission is written down before it reaches the
//   cluster (`HpcRunRecord`, project-runs.ts), and the command that runs `sbatch` leaves a receipt there
//   (hpc-receipt.ts). When its answer is lost, main looks for the job by its receipt before it answers, so the agent is
//   told of a job that was submitted. A submission that cannot be written down, here or there, is not made
//   (`not_recorded`), and a chat's job that would repeat one a ticket runs now is refused (`already_running`). A chat's
//   job whose earlier try nobody can account for asks the user, also where they said not to ask again: the dialog says so
//   (`earlier`). With the row off a job is submitted as before F39.
// - **The script that was read is the one that is submitted.** Its SHA-256 is compared on the cluster just before
//   `sbatch`, with row F39 on or off. One that changed since is read and checked again, a few times; a ticket's Submit is
//   answered `script_changed`, as when the script is not the one of the job it repeats.
// - **A chat of a project** (F39 slice 05, project-rules.ts). A project at "Only suggests" gets no dialog and no job: the
//   answer is `project_level`, and the job goes on the project's page as a proposal (project-proposals.ts), where the
//   user can submit it. At every other level the dialog opens each time. "Do not ask again" is neither offered nor counts
//   in any chat while there is a project: main has the chat from the request, so an agent in a project could name one
//   where it was ticked. The dialog says which chat it is for. A ticket's Submit is the user's own act: no level stops it.
// - **A slice of a plan, and a paused project** (F39 slice 11, project-slices.ts, `rules.work`). In a project the user
//   paused nothing is submitted, on a ticket neither. A chat that works on a slice submits that slice's job only, within
//   its worst case; the dialog shows the script, and a value the user raises above the worst case is asked about again.

import { createHash, randomBytes } from 'node:crypto'

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import { type HpcSessionFolders, hpcWindowChannel } from './hpc-agent-session'
import type { HpcSessionValues } from './hpc-agent-session-types'
import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { hpcStartsWorkflow } from './hpc-deny-list'
import { hpcFactsOn } from './hpc-facts'
import { hpcFilePath, hpcResolve } from './hpc-files'
import { hpcFilesStep, lineValue } from './hpc-files-node'
import { hpcJobCommand, hpcSbatchCommand, testHpcJob } from './hpc-job-commands'
import {
  checkHpcJobValues,
  HPC_JOB_CHANNELS,
  HPC_JOB_FIELDS,
  HPC_WORKFLOW_MAX_JOBS,
  type HpcJobAnswerResult,
  type HpcJobField,
  type HpcJobProblems,
  type HpcJobRequest,
  hpcJobTexts,
  hpcJobTotalsText,
  type HpcJobValues,
  hpcJobWithin,
  hpcScriptNamesJob,
  hpcScriptOptionsRefused,
  type HpcWorkflowRun,
  sameHpcJobField
} from './hpc-job-types'
import { type HpcKeptJob, keepHpcJob } from './hpc-kept-jobs'
import { hpcJobPlaces } from './hpc-queue'
import {
  openHpcReceipts,
  readHpcReceiptAnswer,
  removeOldHpcReceipts
} from './hpc-receipt'
import { HPC_RUN_MAX_COMMAND_BYTES, hpcChatKey, type HpcCommandCheck, type HpcRunSessions, type HpcShellReady } from './hpc-run'
import type { HpcShell, HpcShellStart } from './hpc-shell'
import type { HpcSlurm, HpcSlurmPrograms } from './hpc-slurm-programs'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { type HpcStatusWord, statusOf } from './hpc-status'
import type { HpcClusterTiers } from './hpc-tier-types'
import type { HpcTierReader } from './hpc-tiers'
import type { ProjectRules } from './project-rules'
import { NO_RUN_STOP, type RunStop } from './project-run-dev'
import type { ProjectRecordProblem } from './project-run-types'
import { mostTexts, overMost, type SliceOver } from './project-slice-types'
import type { ProjectSlices, SliceWork } from './project-slices'

export interface HpcJobsTimings {
  /** How long main looks for a job whose answer was lost, before it answers that it does not know (F39 slice 02). */
  lostMs: number
  /** How long main waits for a workflow run it started, before it answers that the run goes on (slice 28). */
  workflowMs: number
  /** How long `sbatch --test-only` may take before the dialog opens without the cluster's check. */
  testMs: number
  /** How long the real `sbatch` may take. Past it the agent is told to look in the queue: the job may be there. */
  submitMs: number
  /** How long the operation waits for the user's answer before it closes the dialog. */
  waitMs: number
}

// The waits stay under the socket's 360 s for a request, which is under hermes's 420 s.
export const HPC_JOBS_TIMINGS: HpcJobsTimings = Object.freeze({
  lostMs: 15_000,
  submitMs: 30_000,
  testMs: 15_000,
  waitMs: 240_000,
  workflowMs: 20_000
})

/** Room in the request's deadline beside the waits: the sign-in, the path check, the answer. */
const DEADLINE_ROOM_MS = 40_000

/** How often a script that changes while it is submitted is read again. */
const SCRIPT_TRIES = 3

/** More dialogs than any use opens at once: past it a job is not shown. */
const MAX_OPEN_REQUESTS = 8

const MAX_CHAT_LENGTH = 256

/** The longest reason taken: a few sentences. */
export const HPC_JOB_MAX_REASON_CHARS = 2000

/** The longest text of the cluster's that is passed on to the agent. */
const MAX_CLUSTER_TEXT = 2000

/** How long the path check, and the reading of the script, may take. */
const RESOLVE_MS = 20_000

/** The longest job script whose `#SBATCH` lines main reads: longer ones are refused. */
const SCRIPT_MAX_BYTES = 256 * 1024

/** How long main waits for Slurm to say where a submitted job runs and where its output goes. */
const PLACES_MS = 8000

/** How long the removal of old receipts may take, beside the chat's work (F39 slice 02). */
const OLD_RECEIPTS_MS = 60_000

/**
 * How long a proposal waits for the wall-time tiers, from when the shell is ready (F23 slice 07). The read runs beside
 * the path check and the dry run, which take longer: it is rarely waited for at all.
 */
const TIERS_WAIT_MS = 1000

/** The names of a job's values on the socket. */
const WIRE: Readonly<Record<HpcJobField, string>> = {
  account: 'account',
  array: 'array',
  arrayParallel: 'array_parallel',
  cpusPerTask: 'cpus_per_task',
  gpus: 'gpus',
  memory: 'memory',
  partition: 'partition',
  scratch: 'scratch',
  tasks: 'tasks',
  time: 'time'
}

/** Those names: what a job's values are kept and sent under. */
export const HPC_WIRE_JOB_FIELDS: readonly string[] = Object.values(WIRE)

/** Everything a `submit` request may carry. Nothing here says "approved". */
const ARGUMENTS: readonly string[] = [
  'chat',
  'script',
  'command',
  'max_jobs',
  'config_file',
  'reason',
  ...HPC_WIRE_JOB_FIELDS
]

/** A job's values on the socket: as the dialog shows them. */
export type HpcWireJob = Record<string, null | number | string>

/** What is wrong with a job's values, by their names on the socket. */
const wireProblems = (problems: HpcJobProblems): Record<string, string> =>
  Object.fromEntries(Object.entries(problems).map(([field, problem]) => [WIRE[field as HpcJobField], problem]))

/**
 * The values of a job given by their names on the socket, as they were given; null when one is no value at all. Other
 * names are the caller's to refuse.
 */
function givenValues(args: Readonly<Record<string, unknown>>): null | Partial<Record<HpcJobField, number | string>> {
  const given: Partial<Record<HpcJobField, number | string>> = {}

  for (const field of HPC_JOB_FIELDS) {
    const value = args[WIRE[field]]

    if (typeof value === 'string' ? value.length <= 8192 : typeof value === 'number' && Number.isFinite(value)) {
      given[field] = value as number | string
    } else if (value !== undefined && value !== null) {
      return null
    }
  }

  return given
}

const wire = (values: HpcJobValues): HpcWireJob => {
  const texts = hpcJobTexts(values)

  return {
    account: values.account,
    array: values.array,
    array_parallel: values.arrayParallel,
    cpus_per_task: values.cpusPerTask,
    gpus: values.gpus,
    memory: texts.memory,
    partition: values.partition,
    // Only when the job asks for it (F23 slice 04): a job without it is told as before.
    ...(values.scratchMb === undefined ? {} : { scratch: texts.scratch }),
    tasks: values.tasks,
    time: texts.time
  }
}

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

/** The sessions the user accepted, as the `submit` operation asks them. */
export interface HpcJobSessions extends HpcRunSessions {
  /** The folders of the chat's accepted session; null when it has none. */
  folders: (key: string) => HpcSessionFolders | null
  /** Whether the user let the agent go on when a job of the chat ends (slice 31); false when not said. */
  jobNotices?: (key: string) => boolean
  /** The values of the chat's accepted session; null when it has none. */
  values: (key: string) => HpcSessionValues | null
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

/**
 * How `sbatch` went. `sure`: whether it is known that nothing was submitted. `changed`: the script is not the one main
 * read, so it was not run.
 */
type Sent = 'changed' | { answer: HpcSubmitResult; sure: boolean } | { id: string }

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

/** The user's Submit on a ticket. Its session is open under `key` (`HpcAgentSessions.openForTicket`). */
export interface HpcTicketSubmit {
  key: string
  run: HpcTicketRun
  /** The script of the run it repeats, a full path. */
  script: string
  /** The SHA-256 the script must have; null when it is not known; empty: whatever it is, the user confirms it first. */
  scriptSha256: null | string
  /** As `ticketValues` answered them. */
  values: HpcJobValues
}

type Settled = { closed: 'closed' | 'declined' } | { dontAskAgain: boolean; values: HpcJobValues }

interface Open extends HpcJobRequest {
  key: string
  settle: (how: Settled) => void
  settled: Promise<Settled>
}

/** What a chat's project lets Athena do (F39 slice 05, project-rules.ts), and where a job it may not start is put. */
export interface HpcJobRules extends Pick<ProjectRules, 'any' | 'forbids' | 'forChat' | 'shown'> {
  /** Put a job the agent asked for on the project's page. Answers whether it is there. */
  propose: (job: {
    chat: null | string
    folder: null | string
    reason: string
    script: string
    scriptSha256: null | string
    values: HpcWireJob
  }) => boolean
  /**
   * A workflow run starts in this folder, in the shell of this key (F39 slice 22): the jobs it submits are Athena's too.
   * Answers what is told whether its command goes on.
   */
  workflow?: (folder: string, key: string) => (goesOn: boolean) => void
  /** Why a ticket's job is not submitted now (F39 slice 11); null when nothing stands in its way. */
  ticket?: ProjectSlices['ticket']
  /** What stands in the way of a chat's job, or the slice it is of (F39 slice 11). */
  work?: ProjectSlices['work']
}

export interface HpcJobsOptions {
  /** `$HERMES_HOME/athena`: names the Profile, and holds the kept jobs. */
  athenaDir: string
  /** Draw the user's eye to the Athena window without taking the focus (a new request opened). */
  attention?: () => void
  cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>
  /**
   * Whether row F23 is on (`hpcFactsOn`), asked per request: it lets a job ask for local scratch (F23 slice 04).
   * Default: off, as before F23.
   */
  facts?: () => boolean
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths?: () => readonly string[]
  /** Whether an Athena window is there to show a dialog in. */
  hasWindow: () => boolean
  log?: (line: string) => void
  /** Called with the open requests after each change: main sends them to every window. */
  onChange?: (requests: HpcJobRequest[]) => void
  /** Whether the user has paused the agent's cluster access (default: never). */
  paused?: () => boolean
  /** The projects' rules (F39 slice 05). Default: none, and every chat is as one in no project. */
  rules?: HpcJobRules
  /** The record of the projects' runs (F39): default none, and jobs are submitted as before F39. */
  runs?: HpcRunRecord
  /** Where a submission waits, in development (project-run-dev.ts; default: nowhere). */
  runStop?: RunStop
  sessions: HpcJobSessions
  /**
   * The deny list, for a workflow run's command (slice 28): with the workflow managers let through, and every other
   * rule as for `hpc_run` (default: every command is allowed).
   */
  workflowCheck?: HpcCommandCheck
  shell: Pick<HpcShell, 'interrupt' | 'run' | 'running'>
  /** Slurm's own programs on each connection (F39 slice 05). Default: none, and `sbatch` runs by its name. */
  slurm?: Pick<HpcSlurmPrograms, 'of'>
  /** The cluster's wall-time tiers for the dialog (F23 slice 07): the reader asks row F23 itself. Default: none. */
  tiers?: Pick<HpcTierReader, 'within'>
  timings?: Partial<HpcJobsTimings>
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

/** The last part of what the cluster said, without the blank lines around it. */
const clusterText = (output: string): string => {
  const text = output.trim()

  return text.length > MAX_CLUSTER_TEXT ? `…${text.slice(-MAX_CLUSTER_TEXT)}` : text
}

/** The job id of `sbatch --parsable`'s answer: its last line that is one (`<id>` or `<id>;<cluster>`). */
export function hpcParsableJobId(output: string): null | string {
  const lines = output.split('\n').map(line => line.trim())

  for (const line of lines.reverse()) {
    const match = /^(\d+)(?:;\S+)?$/.exec(line)

    if (match) {
      return match[1]!
    }
  }

  return null
}

/** A script that passed every check: where it is, and what it was then. */
interface TestedScript {
  path: string
  sha256: string
  text: string
}

interface Proposal {
  chat: null | string
  given: Partial<Record<HpcJobField, number | string>>
  reason: string
  /** The job script; null for a workflow run. */
  script: null | string
  /** A workflow run (slice 28) as the agent proposed it; null for a job script. */
  workflow: null | { command: string; configFile: null | string; maxJobs: unknown }
}

export class HpcJobs {
  private readonly log: (line: string) => void
  private readonly timings: HpcJobsTimings
  /** The requests waiting for the user, by their id. */
  private readonly open = new Map<string, Open>()
  /**
   * What the user allowed with "Do not ask again", by the key of the chat (slice 33). In memory only: it ends when
   * the app quits, when row F19 goes off and when the HPC settings are deleted.
   */
  private readonly allowed = new Map<string, HpcJobValues>()
  /** Where the receipts are on each connection (F39 slice 02), and whether the old ones were removed over it. */
  private readonly receipts = new WeakMap<Client, { pruned: boolean; root: string }>()

  constructor(private readonly options: HpcJobsOptions) {
    this.log = options.log ?? (() => {})
    this.timings = { ...HPC_JOBS_TIMINGS, ...options.timings }
  }

  /** The `submit` operation of the socket: propose a job, wait for the user's answer, and submit it on Submit. */
  op(): HpcSocketOp {
    const { lostMs, submitMs, testMs, waitMs } = this.timings

    return {
      deadlineMs: testMs + waitMs + submitMs + lostMs + DEADLINE_ROOM_MS,
      run: (args, { signal }) => this.propose(args, signal)
    }
  }

  /** The requests waiting for the user, as the windows are told them. */
  requests(): HpcJobRequest[] {
    return [...this.open.values()].map(
      ({ alwaysAsk, chat, chatProject, earlier, id, offersScratch, reason, script, scriptText, slice, tiers, values, workflow, workingDirectory }) => ({
        ...(chat ? { chat } : {}),
        ...(chatProject ? { chatProject } : {}),
        ...(earlier ? { earlier } : {}),
        id,
        ...(alwaysAsk ? { alwaysAsk } : {}),
        ...(offersScratch ? { offersScratch } : {}),
        reason,
        script,
        ...(slice ? { scriptText, slice } : {}),
        ...(tiers ? { tiers } : {}),
        values,
        workflow,
        workingDirectory
      })
    )
  }

  /**
   * The user's answer to an open request, from the Athena window. The one place a job is approved. The values are
   * checked again: what the dialog sent is not trusted more than what the agent proposed.
   */
  answer(input: unknown): HpcJobAnswerResult {
    const given = (input && typeof input === 'object' ? input : {}) as {
      action?: unknown
      dontAskAgain?: unknown
      id?: unknown
      overPlan?: unknown
      values?: unknown
    }

    const request = this.options.paused?.() || typeof given.id !== 'string' ? undefined : this.open.get(given.id)

    if (!request || (given.action !== 'submit' && given.action !== 'decline')) {
      return { ok: false, reason: 'gone' }
    }

    if (given.action === 'decline') {
      this.close(request, { closed: 'declined' })
      this.log('[athena] hpc job: declined in the Athena window')

      return { ok: true }
    }

    // A workflow run's numbers are the agent's declaration: shown, not changed here, and never "Do not ask again".
    if (request.workflow) {
      this.close(request, { dontAskAgain: false, values: request.values })

      return { ok: true }
    }

    // A dialog that offered no scratch line takes no scratch amount (F23 slice 04).
    const answered =
      request.offersScratch || !given.values || typeof given.values !== 'object'
        ? given.values
        : { ...given.values, scratch: undefined }

    const checked = checkHpcJobValues(answered)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    // More than the slice's worst case is a question of its own (F39 slice 11).
    const over = request.slice ? overMost(checked.values, request.slice.most) : []

    if (over.length > 0 && given.overPlan !== true) {
      return { ok: false, over, reason: 'over_plan' }
    }

    // While there is a project each job is asked for (F39 slice 05): the dialog has no such box.
    const dontAskAgain = given.dontAskAgain === true && !request.alwaysAsk

    if (dontAskAgain) {
      this.allowed.set(request.key, checked.values)
    }

    this.close(request, { dontAskAgain, values: checked.values })

    return { ok: true }
  }

  /** Row F19 went off, or the HPC settings were deleted: the open dialogs are closed. */
  drop(): void {
    this.closeDialogs()
    this.allowed.clear()
  }

  /** Close the open dialogs, each answered `closed`. Nothing is submitted. */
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

  /** Whether row F23 is on now (F23 slice 04). */
  private facts(): boolean {
    return this.options.facts?.() ?? false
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

  /** What a request proposes, or the refusal of arguments that are not a proposal. */
  private readArgs(args: Record<string, unknown>): Proposal {
    const { chat = null, command, config_file: configFile = null, max_jobs: maxJobs, reason, script } = args

    // A job script or a workflow run's command: one of the two.
    const one = (value: unknown) => typeof value === 'string' && Buffer.byteLength(value) <= HPC_RUN_MAX_COMMAND_BYTES

    const usable =
      Object.keys(args).every(name => ARGUMENTS.includes(name)) &&
      (chat === null || (typeof chat === 'string' && chat.length <= MAX_CHAT_LENGTH)) &&
      (script === undefined) !== (command === undefined) &&
      (script === undefined || one(script)) &&
      (command === undefined || one(command)) &&
      (configFile === null || (typeof configFile === 'string' && configFile.length <= 8192)) &&
      (maxJobs === undefined || maxJobs === null || typeof maxJobs === 'number') &&
      (command !== undefined || (configFile === null && (maxJobs === undefined || maxJobs === null))) &&
      typeof reason === 'string' &&
      reason.length <= 4 * HPC_JOB_MAX_REASON_CHARS

    const given = givenValues(args)

    if (!usable || !given) {
      throw new HpcSocketError('bad_request')
    }

    return {
      chat: typeof chat === 'string' && chat !== '' ? chat : null,
      given,
      reason: (reason as string).replace(/\r\n?/g, '\n').trim(),
      script: typeof script === 'string' ? script : null,
      workflow:
        typeof command === 'string'
          ? { command: command.replace(/\r\n?/g, '\n').trim(), configFile: configFile as null | string, maxJobs }
          : null
    }
  }

  /** What is wrong with the reason, and with the values the agent proposed; or the values with the session's filled in. */
  private check(proposal: Proposal, session: Pick<HpcSessionValues, 'account' | 'partition'> & { workingDirectory?: string }): { problems: Record<string, string> } | { values: HpcJobValues } {
    const problems: Record<string, string> = {}
    const scrubber = this.options.cluster.scrubber()
    const { reason, script } = proposal

    if (reason === '') {
      problems.reason = 'required'
    } else if (
      reason.length > HPC_JOB_MAX_REASON_CHARS ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0009\u000b-\u001f\u007f]/.test(reason) ||
      scrubber.text(reason) !== reason
    ) {
      problems.reason = 'invalid'
    }

    if (script !== null && (script.trim() === '' || scrubber.text(script) !== script)) {
      problems.script = script.trim() === '' ? 'required' : 'invalid'
    }

    const { workflow } = proposal

    if (workflow) {
      if (workflow.command === '') {
        problems.command = 'required'
        // eslint-disable-next-line no-control-regex
      } else if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(workflow.command) || scrubber.text(workflow.command) !== workflow.command) {
        problems.command = 'invalid'
      } else if (!hpcStartsWorkflow(workflow.command)) {
        // Not a run of Snakemake or Nextflow: a job goes through the script form.
        problems.command = 'not_a_workflow'
      }

      const jobs = workflow.maxJobs

      if (jobs === undefined || jobs === null) {
        problems.max_jobs = 'required'
      } else if (!Number.isSafeInteger(jobs) || (jobs as number) < 1) {
        problems.max_jobs = 'invalid'
      } else if ((jobs as number) > HPC_WORKFLOW_MAX_JOBS) {
        problems.max_jobs = 'too_large'
      }

      if (
        workflow.configFile !== null &&
        (hpcFilePath(workflow.configFile, session.workingDirectory ?? '') === null ||
          scrubber.text(workflow.configFile) !== workflow.configFile)
      ) {
        problems.config_file = 'invalid'
      }

      // The run's jobs are its own: one job's numbers, never an array.
      if (proposal.given.array !== undefined || proposal.given.arrayParallel !== undefined) {
        problems.array = 'invalid'
      }

      // Nor local scratch (F23 slice 04): the workflow's own profile sets it for its jobs.
      if (proposal.given.scratch !== undefined) {
        problems.scratch = 'invalid'
      }
    }

    const checked = checkHpcJobValues({
      ...proposal.given,
      account: proposal.given.account ?? session.account,
      partition: proposal.given.partition ?? session.partition
    })

    if ('problems' in checked) {
      Object.assign(problems, wireProblems(checked.problems))
    }

    return Object.keys(problems).length > 0 || 'problems' in checked ? { problems } : checked
  }

  /** The script as the cluster resolves it, once it passed the rules; or why it does not. */
  private async script(
    client: Client,
    given: string,
    folders: HpcSessionFolders
  ): Promise<HpcSubmitResult | { path: string }> {
    const asked = hpcFilePath(given, folders.workingDirectory)

    if (asked === null) {
      return { problems: { script: 'invalid' }, status: 'invalid' }
    }

    const denied = this.options.deniedPaths?.() ?? []
    const resolved = await hpcResolve(client, 'follow', asked, folders, RESOLVE_MS, denied)

    if ('failure' in resolved) {
      return { status: 'connection_lost' }
    }

    const refused = (problem: HpcJobScriptProblem): HpcSubmitResult => ({ problem, script: asked, status: 'script_refused' })

    if (resolved.path === null) {
      return refused('unresolvable')
    }

    if (deniedFolderOf(resolved.path, resolved.denied) || deniedFolderOf(asked, denied)) {
      return refused('denied_path')
    }

    if (!resolved.write.some(folder => insideFolder(resolved.path!, folder))) {
      return refused('outside_write_folders')
    }

    return resolved.kind === 'file' ? { path: resolved.path } : refused('not_a_file')
  }

  /**
   * The script's `#SBATCH` lines against the job's values: the script's SHA-256 when main's flags cover every one, else
   * the answer that refuses the script. The script is read whole, at the path the cluster resolved.
   */
  private async scriptLines(
    client: Client,
    script: string,
    values: HpcJobValues
  ): Promise<HpcSubmitResult | { named: boolean; sha256: string; text: string }> {
    const answer = await hpcFilesStep(client, 'read', [script, script, '0', String(SCRIPT_MAX_BYTES + 1)], {
      maxBytes: 2 * SCRIPT_MAX_BYTES + 4096,
      timeoutMs: RESOLVE_MS
    })

    if ('failure' in answer) {
      return { status: 'connection_lost' }
    }

    const unreadable: HpcSubmitResult = { problem: 'unreadable', script, status: 'script_refused' }
    const size = Number(lineValue(answer, 'size'))

    if (!answer.payload || !Number.isSafeInteger(size) || size > SCRIPT_MAX_BYTES || answer.payload.includes(0)) {
      return unreadable
    }

    let text: string

    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(answer.payload)
    } catch {
      return unreadable
    }

    const scrubber = this.options.cluster.scrubber()

    const options = hpcScriptOptionsRefused(text, values, { scratch: this.facts() }).map(option =>
      scrubber.text(option).slice(0, 100)
    )

    return options.length > 0
      ? { options, problem: 'sbatch_lines', script, status: 'script_refused' }
      : { named: hpcScriptNamesJob(text), sha256: createHash('sha256').update(answer.payload).digest('hex'), text }
  }

  /**
   * Everything that is checked before a job may be submitted: where its script is, the script's `#SBATCH` lines, and
   * the cluster's own word (`sbatch --test-only`, which submits nothing). Answers the script's path as the cluster
   * resolves it, or the answer that refuses the job.
   */
  private async tested(
    first: { client: Client; ready: { start: HpcShellStart } },
    key: string,
    given: string,
    values: HpcJobValues,
    folders: HpcSessionFolders,
    /** Whether only Slurm's own programs may run it: in a project. */
    strict: boolean
  ): Promise<HpcSubmitResult | TestedScript> {
    const script = await this.script(first.client, given, folders)

    if (!('path' in script)) {
      return script
    }

    const lines = await this.scriptLines(first.client, script.path, values)

    if (!('text' in lines)) {
      return lines
    }

    const passed = { path: script.path, sha256: lines.sha256, text: lines.text }

    const known = await this.slurm(first.client, strict)

    if ('status' in known) {
      return known
    }

    if (known.slurm) {
      return this.testedByMain(first, key, passed, values, known.slurm)
    }

    const test = await this.options.shell.run({
      client: first.client,
      command: hpcSbatchCommand(values, script.path, ['--test-only']),
      cpuSeconds: 0,
      key,
      nice: false,
      signal: new AbortController().signal,
      start: first.ready.start,
      waitMs: this.timings.testMs
    })

    switch (test.status) {
      case 'done':
        return test.exitCode === 0
          ? passed
          : { exit_code: test.exitCode, message: clusterText(test.output), status: 'refused_by_cluster' }

      case 'running':
        // Too slow to wait for: it goes on all the same, and the real `sbatch` still has the last word.
        await this.options.shell.interrupt(key, new AbortController().signal)

        return passed

      case 'cut_off':

      case 'interrupted':
        return passed

      case 'left':
        throw new HpcSocketError('timeout')

      case 'start_folder_missing':
        return { status: 'start_folder_missing', working_directory: first.ready.start.folder }

      default:
        // `no_command` cannot happen: main always sends one.
        return { status: test.status === 'no_command' ? 'failed_to_start' : test.status }
    }
  }

  /** The dry run with Slurm's own `sbatch`, outside the chat's shell (hpc-job-commands.ts). */
  private async testedByMain(
    { client, ready }: { client: Client; ready: { start: HpcShellStart } },
    key: string,
    script: TestedScript,
    values: HpcJobValues,
    slurm: HpcSlurm
  ): Promise<HpcSubmitResult | TestedScript> {
    // The job needs the chat's shell in the end: said before the user is asked.
    if (this.options.shell.running(key)) {
      return { status: 'busy' }
    }

    const job = { folder: ready.start.folder, key, script: script.path, values }
    const test = await testHpcJob(client, slurm, job, this.timings.testMs)

    if (test === 'connection_lost') {
      return { status: test }
    }

    if (test === 'start_folder_missing') {
      return { status: test, working_directory: ready.start.folder }
    }

    return test === 'slow' || test.code === 0
      ? script
      : { exit_code: test.code, message: clusterText(this.options.cluster.scrubber().text(test.output)), status: 'refused_by_cluster' }
  }

  /**
   * Slurm's own programs on this connection (F39 slice 05); null: `sbatch` runs by its name, as before F39. `strict`: in a
   * project, where a job goes with these programs or not at all.
   */
  private async slurm(client: Client, strict: boolean): Promise<HpcSubmitResult | { slurm: HpcSlurm | null }> {
    const slurm = await this.options.slurm?.of(client)

    if (slurm && typeof slurm === 'object') {
      return { slurm }
    }

    if (!strict || slurm === undefined) {
      return { slurm: null }
    }

    this.log(`[athena] hpc job: Slurm's own programs: ${slurm}; not submitted`)

    return { status: slurm === 'unreachable' ? 'connection_lost' : 'slurm_not_trusted' }
  }

  /** Whether the job is one of a project: a ticket's, or of a chat of one. */
  private strict(chat: null | string, ticket: HpcTicketRun | null = null): boolean {
    return ticket !== null || Boolean(this.options.rules?.forChat(chat))
  }

  /** The chat's shell, ready; or the answer instead. Signs in quietly first. */
  private async ready(key: string): Promise<{ client: Client; ready: HpcShellReady } | HpcSubmitResult> {
    const failure = await this.options.cluster.signInQuietly()
    const client = this.options.cluster.client

    if (failure === 'not_configured') {
      return { status: 'not_configured' }
    }

    if (!this.options.sessions.accepted(key)) {
      return { status: 'session_required' }
    }

    if (failure || !client) {
      return { status: statusOf(failure ?? 'unreachable') }
    }

    return { client, ready: await this.options.sessions.prepare(key, client) }
  }

  private async propose(args: Record<string, unknown>, signal: AbortSignal): Promise<HpcSubmitResult> {
    const proposal = this.readArgs(args)
    const scratch = proposal.given.scratch

    // Local scratch while row F23 is off (F23 slice 04): said, never dropped, before anything else is done.
    if (scratch !== undefined && String(scratch).trim() !== '' && !this.facts()) {
      this.log('[athena] hpc job: asks for local scratch, which row F23 does not offer; refused')

      return { status: 'scratch_unavailable' }
    }

    const key = hpcChatKey(this.options.athenaDir, proposal.chat)
    const work = this.options.rules?.work?.(proposal.chat, proposal.workflow !== null) ?? null

    if (work && 'refused' in work) {
      return this.held(work.refused)
    }

    const forbidden = this.forbidden(proposal.chat)

    if (forbidden) {
      return work ? { ...forbidden, offer: true, proposed: false } : { ...forbidden, proposed: await this.suggest(proposal) }
    }

    const first = await this.ready(key)

    if ('status' in first) {
      return first
    }

    if (!('start' in first.ready)) {
      return first.ready
    }

    // Asked again after the sign-in: the switch may have been turned meanwhile.
    if (this.options.paused?.()) {
      throw new HpcSocketError('paused')
    }

    const folders = this.options.sessions.folders(key)
    const session = this.options.sessions.values(key)

    if (!folders || !session) {
      return { status: 'session_required' }
    }

    const checked = this.check(proposal, session)

    if ('problems' in checked) {
      return { problems: checked.problems, status: 'invalid' }
    }

    const slice = work && 'slice' in work ? work.slice : null
    const over = slice ? overMost(checked.values, slice.most) : []

    if (slice && over.length > 0) {
      return this.held({ most: mostTexts(slice.most), over, status: 'slice_over_plan' })
    }

    if (proposal.workflow) {
      return this.proposeWorkflow(key, proposal, checked.values, session, signal)
    }

    // The wall-time tiers for the dialog (F23 slice 07), asked for now so the read runs beside what follows.
    const tiers = this.options.tiers?.within(first.client, TIERS_WAIT_MS) ?? Promise.resolve(null)

    // Before the user is asked.
    const script = await this.tested(
      { client: first.client, ready: first.ready },
      key,
      proposal.script!,
      checked.values,
      folders,
      this.strict(proposal.chat)
    )

    if (!('path' in script)) {
      return script
    }

    // A ticket runs this script now, or this chat was not told of a job it submitted (F39 slice 02).
    const same = { item: slice?.item ?? null, script: script.path, session: proposal.chat }
    const repeated = await this.options.runs?.repeated(same)

    if (repeated && 'refused' in repeated) {
      return repeated.refused
    }

    const earlier = repeated && 'earlier' in repeated ? repeated.earlier : null

    // One whose earlier try may be running is always asked: the user did not know of it when they allowed others.
    if (!earlier && this.needsNoDialog(key, checked.values)) {
      this.log('[athena] hpc job: within what the user allowed in this chat; no dialog')

      return this.submit(key, proposal.chat, { proposed: checked.values, script: script.path }, checked.values, false)
    }

    const request = this.ask(key, proposal, script.path, checked.values, folders.workingDirectory, null, await tiers, {
      ...(earlier ? { earlier: earlier.since } : {}),
      ...(slice
        ? {
            // As main's own words from the cluster are: with nothing in them that is a password.
            scriptText: this.options.cluster.scrubber().text(script.text),
            slice: { most: slice.most, position: slice.position, title: slice.title }
          }
        : {})
    })

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, signal)

    if ('status' in settled) {
      return settled
    }

    if (earlier) {
      // The earlier job may have been found while the dialog was open.
      const again = await this.options.runs?.repeated({ ...same, known: earlier.tokens })

      if (again && 'refused' in again) {
        return again.refused
      }
    }

    // The user approved the script that was there when they were asked. Before F39 another one was read and checked again.
    const expected = this.options.runs?.keeps(null) ? script.sha256 : null

    return this.submit(key, proposal.chat, { expected, proposed: request.values, script: request.script }, settled.values, true)
  }

  /**
   * Whether a chat's job is submitted with no dialog: the one place that says so. "Do not ask again" (slice 33) covers one
   * at or under what the user allowed in this chat. Never while there is a project (F39 slice 05): the request names the
   * chat, and an agent in a project can name one outside of it. A project that lets Athena run small jobs itself (F39
   * slice 17) is asked here too.
   */
  private needsNoDialog(key: string, values: HpcJobValues): boolean {
    const allowed = this.options.rules?.any() ? undefined : this.allowed.get(key)

    return allowed !== undefined && hpcJobWithin(values, allowed)
  }

  /** The refusal of a job whose project is paused, or that is not the one its slice waits for (F39 slice 11). */
  private held(refused: HpcSubmitResult): HpcSubmitResult {
    this.log(`[athena] hpc job: not submitted: ${refused.status}`)

    return refused
  }

  /**
   * The values of a ticket's job, given by their names on the socket, as they take effect; or why there is no job in
   * them (null: one is no value at all). They are what the user saw when they pressed Submit, so nothing is filled in
   * from the session, as for the answer of a dialog.
   */
  ticketValues(
    given: Readonly<Record<string, unknown>>
  ): null | { refused: HpcSubmitResult } | { values: HpcJobValues } {
    const read = givenValues(given)

    if (!read) {
      return null
    }

    if (read.scratch !== undefined && String(read.scratch).trim() !== '' && !this.facts()) {
      return { refused: { status: 'scratch_unavailable' } }
    }

    const checked = checkHpcJobValues(read)

    return 'problems' in checked
      ? { refused: { problems: wireProblems(checked.problems), status: 'invalid' } }
      : checked
  }

  /**
   * The user pressed Submit on a ticket of a project (F39 slice 01): every check of a proposal, then `sbatch`. The press
   * is the approval, so no dialog opens. No chat and no agent is part of it.
   */
  async submitTicket(ticket: HpcTicketSubmit): Promise<HpcSubmitResult> {
    const { key, run, values } = ticket
    const first = await this.ready(key)

    if ('status' in first) {
      return first
    }

    if (!('start' in first.ready)) {
      return first.ready
    }

    const folders = this.options.sessions.folders(key)

    if (!folders) {
      return { status: 'session_required' }
    }

    const script = await this.tested({ client: first.client, ready: first.ready }, key, ticket.script, values, folders, true)

    return 'path' in script
      ? this.submit(key, null, { expected: ticket.scriptSha256, proposed: values, script: script.path }, values, true, run)
      : script
  }

  /**
   * The refusal of a chat's job that its project does not let Athena start (F39 slice 05); null when it may be asked for.
   * Asked before the dialog, when the proposal goes on the project's page; and again before the job is sent: the user may
   * have changed the level while the dialog was open.
   */
  private forbidden(chat: null | string): null | { project: string; proposed: boolean; status: 'project_level' } {
    const rule = this.options.rules?.forbids(chat, 'large_job')

    if (!rule) {
      return null
    }

    this.log('[athena] hpc job: the project does not let Athena start jobs; refused')

    return { project: rule.project?.name ?? '', proposed: false, status: 'project_level' }
  }

  /** Put a job script with usable values on the project's page. A workflow run has no ticket to submit it from. */
  private async suggest(proposal: Proposal): Promise<boolean> {
    const session = this.options.sessions.values(hpcChatKey(this.options.athenaDir, proposal.chat))
    const checked = this.check(proposal, session ?? { account: null, partition: null })
    // With no session yet, a script that is not named by its full path is nowhere.
    const placed = proposal.script !== null && (session !== null || proposal.script.trim().startsWith('/'))
    const script = placed ? hpcFilePath(proposal.script!, session?.workingDirectory ?? '') : null

    return (
      'values' in checked &&
      script !== null &&
      this.options.rules!.propose({
        chat: proposal.chat,
        folder: session?.workingDirectory ?? null,
        reason: proposal.reason,
        script,
        scriptSha256: await this.proposedHash(script, checked.values),
        values: wire(checked.values)
      })
    )
  }

  /** The SHA-256 of a script that is proposed; null when it cannot be read now. Nothing signs in for it. */
  private async proposedHash(script: string, values: HpcJobValues): Promise<null | string> {
    const { client } = this.options.cluster

    if (!client || this.options.paused?.() || deniedFolderOf(script, this.options.deniedPaths?.() ?? [])) {
      return null
    }

    const lines = await this.scriptLines(client, script, values)

    return 'sha256' in lines ? lines.sha256 : null
  }

  /** The user's answer to an open request, or the answer when there is none: declined, closed, or not in time. */
  private async wait(request: Open, signal: AbortSignal): Promise<HpcSubmitResult | { values: HpcJobValues }> {
    const settled = await Promise.race([
      request.settled,
      pause(this.timings.waitMs, signal).then(passed => (passed ? ('timed_out' as const) : ('left' as const)))
    ])

    if (settled === 'left' || settled === 'timed_out') {
      // Nothing is submitted for a job nobody will hear of.
      this.close(request, { closed: 'closed' })
      this.log(`[athena] hpc job: ${settled === 'left' ? 'the agent left' : 'not answered in time'}; dialog closed`)

      if (settled === 'left') {
        throw new HpcSocketError('timeout')
      }

      return { status: 'timed_out' }
    }

    if ('closed' in settled) {
      return { status: settled.closed }
    }

    return settled
  }

  /**
   * A workflow run (slice 28): the deny list with the workflow managers let through, then one dialog with the
   * command and what the agent declared, and on Submit the command in the chat's shell. There is no `--test-only`:
   * the run submits its own jobs, which Athena does not see one by one.
   */
  private async proposeWorkflow(
    key: string,
    proposal: Proposal,
    values: HpcJobValues,
    session: HpcSessionValues,
    signal: AbortSignal
  ): Promise<HpcSubmitResult> {
    const workflow = proposal.workflow!
    const verdict = (this.options.workflowCheck ?? (() => ({ allow: true }) as const))(workflow.command, proposal.chat)

    if (verdict.allow === false) {
      return { code: verdict.code, message: verdict.message, program: verdict.program ?? null, status: 'refused' }
    }

    const run: HpcWorkflowRun = {
      command: workflow.command,
      configFile:
        workflow.configFile === null ? null : hpcFilePath(workflow.configFile, session.workingDirectory),
      maxJobs: workflow.maxJobs as number
    }

    const request = this.ask(key, proposal, '', values, session.workingDirectory, run, null)

    if ('status' in request) {
      return request
    }

    const settled = await this.wait(request, signal)

    if ('status' in settled) {
      return settled
    }

    const ready = await this.ready(key)
    const work = this.options.rules?.work?.(proposal.chat, true) ?? null
    const forbidden = work && 'refused' in work ? work.refused : this.forbidden(proposal.chat)

    if (forbidden || 'status' in ready) {
      return forbidden ?? (ready as HpcSubmitResult)
    }

    if (!('start' in ready.ready)) {
      return ready.ready
    }

    this.log('[athena] hpc job: workflow run approved; starting it')

    const started = this.options.rules?.workflow?.(session.workingDirectory, key)
    let goesOn = false

    const outcome = await this.options.shell
      .run({
        client: ready.client,
        command: run.command,
        cpuSeconds: 0,
        key,
        nice: false,
        signal: new AbortController().signal,
        start: ready.ready.start,
        waitMs: this.timings.workflowMs
      })
      .then(answer => {
        goesOn = answer.status === 'running'

        return answer
      })
      .finally(() => started?.(goesOn))

    switch (outcome.status) {
      case 'running':
        return { elapsed_seconds: Math.round(outcome.elapsedMs / 1000), output: outcome.output, status: 'workflow_running' }

      case 'done':

      case 'interrupted':
        return { exit_code: outcome.exitCode, output: outcome.output, status: 'workflow_ended' }

      case 'cut_off':
        return { exit_code: null, output: outcome.output, status: 'workflow_ended' }

      case 'left':
        throw new HpcSocketError('timeout')

      case 'start_folder_missing':
        return { status: 'start_folder_missing', working_directory: ready.ready.start.folder }

      default:
        return { status: outcome.status === 'no_command' ? 'failed_to_start' : outcome.status }
    }
  }

  /** Submit an approved job. A script that is another one when `sbatch` would read it is checked again from the start. */
  private async submit(...job: Parameters<HpcJobs['submitOnce']>): Promise<HpcSubmitResult> {
    const { script } = job[2]

    for (let tries = 0; tries < SCRIPT_TRIES; tries += 1) {
      const answer = await this.submitOnce(...job)

      if (answer !== 'changed') {
        return answer
      }

      this.log('[athena] hpc job: the script changed while it was submitted; not submitted')
    }

    return { problem: 'changing', script, status: 'script_refused' }
  }

  /**
   * Submit an approved job in the chat's shell, once. Main's own wait: nobody can call it off half way. `asked`: whether
   * the user approved it (in a dialog, or on a ticket), or "Do not ask again" covered it. `expected`: the SHA-256 of the
   * script the user was shown. `changed`: a chat's script is not the one that was read, and nothing was submitted.
   */
  private async submitOnce(
    key: string,
    chat: null | string,
    job: { expected?: null | string; proposed: HpcJobValues; script: string },
    values: HpcJobValues,
    asked: boolean,
    ticket: HpcTicketRun | null = null
  ): Promise<'changed' | HpcSubmitResult> {
    const second = await this.ready(key)
    const forbidden = ticket ? null : this.forbidden(chat)

    if (forbidden || 'status' in second) {
      return forbidden ?? (second as HpcSubmitResult)
    }

    if (!('start' in second.ready)) {
      return second.ready
    }

    const known = await this.slurm(second.client, this.strict(chat, ticket))

    if ('status' in known) {
      return known
    }

    const { runs, runStop = NO_RUN_STOP } = this.options
    const keeps = runs?.keeps(ticket) ?? false
    // Before the script is read: little time passes between that and `sbatch`.
    let receipts: null | { root: string } = null

    if (keeps) {
      const opened = await this.receiptsOf(second.client)

      if ('status' in opened) {
        return opened
      }

      receipts = opened
    }

    // Again, with the values the user approved: a field emptied in the dialog sends no flag, and the script may have
    // changed while the dialog was open.
    const lines = await this.scriptLines(second.client, job.script, values)

    if (!('named' in lines)) {
      this.log('[athena] hpc job: the script`s #SBATCH lines are not covered by the approved values; not submitted')

      return lines
    }

    if (typeof job.expected === 'string' && lines.sha256 !== job.expected) {
      this.log('[athena] hpc job: the script is not the one the user was shown; not submitted')

      return { script: job.script, sha256: lines.sha256, status: 'script_changed' }
    }

    const { start } = second.ready
    const notify = this.options.sessions.jobNotices?.(key) ?? false
    let token: null | string = null

    if (runs && keeps) {
      await runStop.at('before_write')

      // In one step with the record: nothing is awaited from here until the run is written down.
      const work = ticket ? null : (this.options.rules?.work?.(chat, false) ?? null)
      const refused = ticket ? this.options.rules?.ticket?.(ticket) : work && 'refused' in work ? work.refused : null

      if (refused) {
        return this.held(refused)
      }

      const begun = runs.begin({
        asked,
        folder: start.folder,
        notify,
        script: job.script,
        scriptSha256: lines.sha256,
        session: chat,
        slice: work && 'slice' in work ? work.slice : null,
        ticket,
        values: wire(values)
      })

      if ('status' in begun) {
        this.log(`[athena] hpc job: not submitted: ${begun.status}`)

        return begun
      }

      token = begun.token
    }

    try {
      if (token !== null) {
        await runStop.at('after_write')
      }

      const sent = await this.send(
        second.client,
        start,
        { key, script: job.script, ...lines, values },
        receipts && token ? { root: receipts.root, token } : null,
        known.slurm
      )

      if (token !== null) {
        await runStop.at('after_sbatch')
      }

      if (sent === 'changed') {
        if (token !== null) {
          runs?.notSubmitted(token)
        }

        // Nobody was shown the one that was read: it is read again.
        if (typeof job.expected !== 'string' && !ticket) {
          return sent
        }

        const now = await this.scriptLines(second.client, job.script, values)

        return 'sha256' in now ? { script: job.script, sha256: now.sha256, status: 'script_changed' } : now
      }

      const done = await this.known(sent, token)

      if (!('id' in done)) {
        return done
      }

      if (!done.kept) {
        await this.keep(second.client, done.id, {
          asked,
          folder: start.folder,
          key,
          notify,
          script: job.script,
          scriptSha256: lines.sha256,
          session: chat,
          token,
          values
        })
      }

      this.log(`[athena] hpc job: submitted ${done.id}${asked ? '' : ' with no dialog'}`)

      return {
        asked,
        changed: HPC_JOB_FIELDS.filter(field => !sameHpcJobField(values, job.proposed, field)).map(field => WIRE[field]),
        job_id: done.id,
        notify,
        script: job.script,
        status: 'submitted',
        totals: hpcJobTotalsText(values),
        values: wire(values)
      }
    } finally {
      if (token !== null) {
        runs?.over(token)
      }
    }
  }

  /** Where the receipts are on this connection (F39 slice 02); or the answer when the cluster can keep none. */
  private async receiptsOf(client: Client): Promise<HpcSubmitResult | { root: string }> {
    const known = this.receipts.get(client)

    if (known) {
      return { root: known.root }
    }

    const opened = await openHpcReceipts(client, RESOLVE_MS)

    if (opened === 'unreachable') {
      return { status: 'connection_lost' }
    }

    if ('refused' in opened) {
      this.log('[athena] hpc job: no receipt can be kept on the cluster; not submitted')

      return this.notRecorded(opened.refused)
    }

    this.receipts.set(client, { pruned: false, root: opened.root })

    return opened
  }

  private notRecorded(words: string): HpcSubmitResult {
    return { message: clusterText(this.options.cluster.scrubber().text(words)), status: 'not_recorded', where: 'cluster' }
  }

  /**
   * Run `sbatch` on the script main read: once for its token when a receipt is kept. With the environment of the chat's
   * shell, or in it (hpc-job-commands.ts).
   */
  private async send(
    client: Client,
    start: HpcShellStart,
    job: { key: string; named: boolean; script: string; sha256: string; values: HpcJobValues },
    receipt: null | { root: string; token: string },
    slurm: HpcSlurm | null
  ): Promise<Sent> {
    const other = `__ATHENA_CHANGED_${randomBytes(8).toString('hex')}__`

    const outcome = await this.options.shell.run({
      client,
      ...hpcJobCommand({
        ...job,
        other,
        receipt: receipt && { ...receipt, waitSeconds: this.options.runStop?.secondsBeforeId() },
        slurm
      }),
      cpuSeconds: 0,
      key: job.key,
      nice: false,
      signal: new AbortController().signal,
      start,
      waitMs: this.timings.submitMs
    })

    const maybe: Sent = { answer: { status: 'submit_unknown' }, sure: false }

    switch (outcome.status) {
      case 'running':
        // Not stopped: the job may be in the queue already.
        this.log('[athena] hpc job: sbatch did not answer in time')

        return maybe

      case 'cut_off':

      case 'interrupted':

      case 'left':
        return maybe

      case 'connection_lost':
        // The command may have reached the cluster, and its channel's answer not this computer.
        return { answer: { status: 'connection_lost' }, sure: false }

      case 'start_folder_missing':
        return { answer: { status: 'start_folder_missing', working_directory: start.folder }, sure: true }

      case 'done':
        break

      default:
        return { answer: { status: outcome.status === 'no_command' ? 'failed_to_start' : outcome.status }, sure: true }
    }

    if (receipt) {
      return this.receiptSays(client, outcome, receipt.token)
    }

    if (outcome.output.includes(other)) {
      return 'changed'
    }

    const id = outcome.exitCode === 0 ? hpcParsableJobId(outcome.output) : null

    if (id !== null) {
      return { id }
    }

    // An answer of 0 with no id in it: the job may be in the queue all the same.
    return outcome.exitCode === 0
      ? maybe
      : {
          answer: { exit_code: outcome.exitCode, message: clusterText(outcome.output), status: 'submit_failed' },
          sure: true
        }
  }

  /** What the command that keeps a receipt said (hpc-receipt.ts). */
  private receiptSays(client: Client, done: { exitCode: number; output: string }, token: string): Sent {
    const said = readHpcReceiptAnswer(done.output, token)

    switch (said?.did) {
      case 'id': {
        const kept = this.receipts.get(client)

        if (kept && !kept.pruned) {
          kept.pruned = true
          void removeOldHpcReceipts(client, this.options.runs?.unsettled() ?? [], OLD_RECEIPTS_MS)
        }

        return { id: said.id }
      }

      case 'changed':
        return 'changed'

      case 'failed':
        return {
          answer: { exit_code: done.exitCode, message: clusterText(said.text), status: 'submit_failed' },
          sure: true
        }

      case 'no_receipt':
        // The folder may be gone: it is asked for anew next time.
        this.receipts.delete(client)

        return { answer: this.notRecorded(said.text), sure: true }

      case 'none':
        return { answer: { status: 'connection_lost' }, sure: true }

      default:
        return { answer: { status: 'submit_unknown' }, sure: false }
    }
  }

  /**
   * What is known of a submission in the end: its job's id (`kept`: the record has kept it already), or the answer. One
   * whose answer was lost is looked for first, when it was written down.
   */
  private async known(sent: Exclude<Sent, 'changed'>, token: null | string): Promise<HpcSubmitResult | { id: string; kept: boolean }> {
    if ('id' in sent) {
      return { id: sent.id, kept: false }
    }

    const { runs } = this.options

    if (!runs || token === null) {
      return sent.answer
    }

    if (sent.sure) {
      runs.notSubmitted(token)

      return sent.answer
    }

    const found = await runs.lost(token, this.timings.lostMs)

    this.log(`[athena] hpc job: the answer of sbatch was lost; looked for it: ${typeof found === 'string' ? found : 'found'}`)

    if (typeof found !== 'string') {
      return { id: found.jobId, kept: true }
    }

    return { status: found === 'not_submitted' ? 'connection_lost' : 'submit_unknown' }
  }

  /** Keep a job that was submitted, with where Slurm says it runs, and tell the record of the runs. */
  private async keep(
    client: Client,
    id: string,
    job: { key: string; values: HpcJobValues } & Omit<HpcRunStart, 'slice' | 'ticket' | 'values'> & Pick<HpcSubmittedJob, 'token'>
  ): Promise<void> {
    // Where it runs and where its output goes, for the notice when it ends (slice 31) and for the record of the
    // projects' runs (F39): Slurm's word, asked once, not waited on long.
    const { folder, output } = await hpcJobPlaces(client, id, PLACES_MS)
    const clean = (path: null | string) => (path === null ? null : this.options.cluster.scrubber().text(path))

    const kept: HpcKeptJob = {
      asked: job.asked,
      chat: job.key,
      id,
      notify: job.notify,
      output: clean(output),
      script: job.script,
      session: job.session,
      submittedAt: new Date().toISOString(),
      values: wire(job.values)
    }

    try {
      keepHpcJob(this.options.athenaDir, kept)
    } catch (error) {
      this.log(`[athena] hpc job: ${id} not kept: ${error instanceof Error ? error.message : String(error)}`)
    }

    this.options.runs?.submitted({
      folder: clean(folder) ?? job.folder,
      job: kept,
      scriptSha256: job.scriptSha256,
      token: job.token
    })
  }

  /** Open a request for the user. */
  private ask(
    key: string,
    proposal: Proposal,
    script: string,
    values: HpcJobValues,
    workingDirectory: string,
    workflow: HpcWorkflowRun | null,
    tiers: HpcClusterTiers | null,
    /** `earlier`: nobody can say whether an earlier try of it was submitted (F39 slice 02). The rest is a slice's. */
    more: Pick<HpcJobRequest, 'earlier' | 'scriptText' | 'slice'> = {}
  ): HpcSubmitResult | Open {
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

    const request: Open = {
      ...more,
      id: randomBytes(16).toString('hex'),
      key,
      ...(this.options.rules?.any() ? { alwaysAsk: true as const } : {}),
      ...this.options.rules?.shown(proposal.chat),
      // The scratch line, for a job script while row F23 is on (F23 slice 04).
      ...(workflow === null && this.facts() ? { offersScratch: true as const } : {}),
      reason: proposal.reason,
      script,
      settle,
      settled,
      // The wall-time tiers, for a job script (F23 slice 07): the reader gives none with row F23 off.
      ...(workflow === null && tiers ? { tiers } : {}),
      values,
      workflow,
      workingDirectory
    }

    this.open.set(request.id, request)
    this.log('[athena] hpc job: proposed, waiting in the Athena window')
    this.changed()
    this.options.attention?.()

    return request
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallHpcJobsOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  attention?: () => void
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  cluster: HpcCluster
  deniedPaths?: () => readonly string[]
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
  rules?: HpcJobRules
  runs?: HpcRunRecord
  runStop?: RunStop
  sessions: HpcJobSessions
  shell: HpcShell
  slurm?: Pick<HpcSlurmPrograms, 'of'>
  /** The connection's wall-time tiers for the dialog (F23 slice 07). */
  tiers?: Pick<HpcTierReader, 'within'>
  timings?: Partial<HpcJobsTimings>
  workflowCheck?: HpcCommandCheck
}

export function installAthenaHpcJobs(options: InstallHpcJobsOptions): HpcJobs {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const jobs = new HpcJobs({
    athenaDir: options.athenaDir,
    attention: options.attention,
    cluster: options.cluster,
    deniedPaths: options.deniedPaths,
    // Row F23, asked per request (F23 slice 04).
    facts: () => hpcFactsOn(options.clientConfig()?.snapshot() ?? null),
    hasWindow: () => live().length > 0,
    log: options.log,
    onChange: requests => {
      for (const win of live()) {
        win.webContents.send(HPC_JOB_CHANNELS.changed, requests)
      }
    },
    paused: () => options.cluster.paused,
    rules: options.rules,
    runs: options.runs,
    runStop: options.runStop,
    sessions: options.sessions,
    shell: options.shell,
    slurm: options.slurm,
    tiers: options.tiers,
    timings: options.timings,
    workflowCheck: options.workflowCheck
  })

  // The settings were deleted: nothing proposed under them is submitted.
  options.cluster.onReset(() => jobs.drop())

  // Row F19's channels, and only from the main frame of one of the app's own windows: the only way a job is approved.
  const guarded = hpcWindowChannel(options.clientConfig, live)

  options.ipcMain.handle(
    HPC_JOB_CHANNELS.pending,
    guarded(HPC_JOB_CHANNELS.pending, () => jobs.requests())
  )
  options.ipcMain.handle(
    HPC_JOB_CHANNELS.answer,
    guarded(HPC_JOB_CHANNELS.answer, payload => jobs.answer(payload))
  )

  return jobs
}

export { hpcJobTag, hpcSbatchCommand } from './hpc-job-commands'
export type { HpcJobProblems }
export { HPC_JOBS_FILE, HPC_JOBS_KEPT, type HpcJobEnd, type HpcKeptJob, keepHpcJob, readHpcKeptJobs, updateHpcKeptJobs } from './hpc-kept-jobs'
