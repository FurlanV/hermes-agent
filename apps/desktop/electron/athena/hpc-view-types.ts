// Athena HPC see and steer (F20): what main and the renderer both name. No runtime imports, so the renderer and the
// sandboxed preload can use these.

import type { HpcSessionValues } from './hpc-agent-session-types'
import type { HpcWaitKind } from './hpc-wait-reasons'

/**
 * The feature row that gates everything F20 adds: the HPC item in the status bar, the HPC page, and later the
 * `athena:hpc:view:*` channels. With it off the Desktop is as F19 left it.
 */
export const HPC_VIEW_FEATURE = 'F20'

/** The id of the HPC item in the status bar (a contribution to `statusBar.right`). */
export const HPC_STATUS_ITEM_ID = 'athena-hpc'

/** The item's entry in the feature registry (row F20). */
export const HPC_STATUS_ITEM_ENTRY = `statusbar:${HPC_STATUS_ITEM_ID}`

/** The path of the HPC page (a contribution to `routes`, slice 05). */
export const HPC_PAGE_ROUTE = '/hpc'

/** The page's entry in the feature registry (row F20): in-app links and OS deep links to it are judged by it. */
export const HPC_PAGE_ENTRY = `route:${HPC_PAGE_ROUTE}`

// ── The channels ────────────────────────────────────────────────────────────

/**
 * The channels of F20 (mirrored in preload-bridge.ts). Row F19's wildcard (`athena:hpc:*`) registers them, and each
 * handler also asks row F20 (hpc-view.ts).
 */
/**
 * main → every window (F26 slice 07): a chat's HPC request was refused because its model may not use the HPC tools.
 * `{ chat }`, hermes's id of the chat; null for a request with no chat. A push only, so not in `HPC_VIEW_CHANNELS`,
 * whose channels the window asks.
 */
export const HPC_MODEL_REFUSED_CHANNEL = 'athena:hpc:view:model-refused'

/**
 * F26 slice 16: the chats that used the cluster (hpc-cluster-chats.ts), for the window's model picker (slice 20).
 * `list`: window → main, `{ chats }` (hermes's ids the window knows), answered with those that are cluster chats.
 * `changed`: main → every window, no payload, after a chat is marked or forgotten: the window asks again.
 * Not in `HPC_VIEW_CHANNELS`: they belong to F26.
 */
export const HPC_CLUSTER_CHATS_CHANNELS = Object.freeze({
  changed: 'athena:hpc:view:cluster-chats-changed',
  list: 'athena:hpc:view:cluster-chats'
})

export const HPC_VIEW_CHANNELS = Object.freeze({
  /** The signed-in user's jobs (slice 06). */
  jobs: 'athena:hpc:view:jobs',
  /** The end of one job's output file (slice 07). */
  jobOutput: 'athena:hpc:view:job-output',
  /** Cancel one job of the user's (slice 07). */
  jobCancel: 'athena:hpc:view:job-cancel',
  /** The chats that hold a session, and what each is running (slice 08). */
  sessions: 'athena:hpc:view:sessions',
  /** main → every window: the same list, after each change (slice 08). */
  changed: 'athena:hpc:view:changed',
  /** Stop the command a chat is running (slice 08). */
  interrupt: 'athena:hpc:view:interrupt',
  /** End a chat's session (slice 08). */
  end: 'athena:hpc:view:end',
  /** Open the session dialog with a chat's session, to change it (slice 08). */
  edit: 'athena:hpc:view:edit'
})

// ── The user's jobs (slice 06) ──────────────────────────────────────────────

/** The days of ended jobs the list covers. */
export const HPC_VIEW_JOBS_DAYS = 7

/** How long main keeps a list it read, so the page, the status item and the chip share one read. */
export const HPC_VIEW_JOBS_KEPT_MS = 30_000

/** `running`: in the queue and not waiting. `waiting`: every task waits. `ended`: no longer in the queue. */
export type HpcViewJobPhase = 'ended' | 'running' | 'waiting'

/** One task of an array, or the tasks of it that wait together (F37 slice 20). */
export interface HpcViewTask {
  /** As Slurm lists it: `1234_5`, or `1234_[6-9]` for tasks that wait. */
  id: string
  /** How many tasks this is; null when Slurm cut the list short, so it is not known. */
  count: null | number
  /** Slurm's word. */
  state: string
  elapsed: string
  /** Slurm's exit code (`1:0`), for a task that ended with one other than `0:0`. */
  exitCode?: string
}

/** How a job Athena submitted ended, as main kept it, when it is too old for the list (F37 slice 20). */
export interface HpcViewJobEnd {
  id: string
  /** When main saw it (ms since the epoch). */
  at: number
  /** Slurm's word, or an array's count by state; empty when the accounting did not say. */
  state: string
  exitCode?: string
}

/** One job of the signed-in user's, or one array (all its tasks). */
export interface HpcViewJob {
  /** The job's id, or the array's: what cancels it. */
  id: string
  name: string
  phase: HpcViewJobPhase
  /** Slurm's word (`RUNNING`, `FAILED`); for an array whose tasks differ, their count by state. */
  state: string
  /** Why it waits (`Priority`); empty unless it waits. */
  reason: string
  /**
   * What the reason means, in a plain sentence (F23 slice 08, hpc-wait-reasons.ts). Only while row F23 is on, for a
   * job that waits on a reason on the list; absent otherwise. `reason` stays Slurm's word.
   */
  reasonSentence?: string
  /** The kind of that reason: with `dependency` the view puts Cancel beside the sentence. Absent with no sentence. */
  reasonKind?: HpcWaitKind
  partition: string
  account: string
  /** How long it has run, or ran. */
  elapsed: string
  timeLimit: string
  /** How many nodes it has, had or asked for. */
  nodes: string
  /** Whether it is an array. */
  array: boolean
  /** An array's tasks: those in the queue, and those that ended while others are still in it (F37 slice 20). */
  tasks?: HpcViewTask[]
  /** Slurm's exit code (`1:0`), for a job that ended with one other than `0:0`; absent for an array. */
  exitCode?: string
  /** When it ended, as Slurm writes it (`2026-12-08T10:10:00`); empty while it is in the queue. */
  ended: string
  /** Whether Athena submitted it: an id main kept on this computer, or the Athena tag while it is queued. */
  athena: boolean
  /** Hermes's id of the chat that submitted it; null when it was not submitted from a chat on this computer. */
  chat: null | string
}

/**
 * Why there is no list:
 * - `not_configured`: the HPC cluster is not set up;
 * - `not_signed_in`: main is not connected and holds nothing to sign in with (or the sign-in failed);
 * - `slurm_unavailable`: Slurm did not answer;
 * - `bad_request`: the request named something it may not (a user, a path);
 * - `failed`: the read failed (the connection went, or the cluster did not answer in time).
 */
export type HpcViewJobsFailure = 'bad_request' | 'failed' | 'not_configured' | 'not_signed_in' | 'slurm_unavailable'

export type HpcViewJobsResult =
  | { failure: HpcViewJobsFailure; ok: false }
  | {
      /** False: the accounting did not answer, so the ended jobs are missing. */
      accountingRead: boolean
      /** When main read the list from the cluster (ms since the epoch). */
      at: number
      /** Running and waiting jobs first, then the ended ones, newest first. */
      jobs: HpcViewJob[]
      /** The jobs Athena submitted that ended and are no longer in `jobs`; absent when there is none. */
      ended?: HpcViewJobEnd[]
      ok: true
      /** False: the queue did not answer, so the running and waiting jobs are missing. */
      queueRead: boolean
    }

// ── One job's output, and cancelling it (slice 07) ──────────────────────────

/** The most bytes of a job's output file the window is shown: its end. */
export const HPC_VIEW_OUTPUT_BYTES = 16 * 1024

/**
 * Why a job's output is not shown, or a job not cancelled:
 * - `bad_request`: the request is not `{ id }` with a job id (it named a path, say);
 * - `not_configured`, `not_signed_in`, `slurm_unavailable`: as for the list;
 * - `other_user`: the job is another user's;
 * - `not_found`: Slurm knows no such job, in the queue or in the accounting;
 * - `failed`: the cluster did not answer, or refused the step.
 */
export type HpcViewJobFailure =
  'bad_request' | 'failed' | 'not_configured' | 'not_found' | 'not_signed_in' | 'other_user' | 'slurm_unavailable'

/**
 * Why there is no output to show, besides `HpcViewJobFailure`:
 * - `no_output_file`: neither main nor Slurm knows where the job writes;
 * - `file_missing`: the file is not there (the job has not started, or the file was removed);
 * - `denied_path`: the file is in a folder the lab's administrator keeps Athena out of;
 * - `not_text`: the file's end is not text;
 * - `unreadable`: it is not a file the user's account can read.
 */
export type HpcViewJobOutputFailure =
  'denied_path' | 'file_missing' | 'no_output_file' | 'not_text' | 'unreadable' | HpcViewJobFailure

export type HpcViewJobOutputResult =
  | { failure: HpcViewJobOutputFailure; ok: false }
  | {
      /** When main read it (ms since the epoch). */
      at: number
      ok: true
      /** The file's size in bytes when it was read. */
      size: number
      /** The file's end, at most `HPC_VIEW_OUTPUT_BYTES`. */
      text: string
      /** Whether the file is longer than what is shown. */
      truncated: boolean
    }

/** `already_ended`: the job is no longer in the queue, with how it ended when the accounting says. */
export type HpcViewJobCancelResult =
  | { failure: 'already_ended'; ok: false; state: string }
  /** `message`: Slurm's words when it refused the cancel. */
  | { failure: HpcViewJobFailure; message?: string; ok: false }
  | { ok: true }

// ── The agent's sessions (slice 08) ─────────────────────────────────────────

/** The most characters of a running command's text a window is sent: its start. */
export const HPC_VIEW_COMMAND_CHARS = 4096

/** The command a chat is running on the login node. */
export interface HpcViewCommand {
  /** When it was started (ms since the epoch). */
  startedAt: number
  /** Its text, with the HPC password taken out; at most `HPC_VIEW_COMMAND_CHARS`. */
  text: string
}

/**
 * One chat that holds a session on the cluster, as main knows it now. A chat with only a proposal that waits in a
 * window, or only a command that runs, is listed too (`values` and `environment` are then null).
 */
export interface HpcViewSession {
  /**
   * Hermes's id of the chat (its stored session id, as `HpcViewJob.chat`); null for the Profile's shell, which
   * requests with no chat id share. It is what the actions take.
   */
  chat: null | string
  /** The accepted session; null when the chat has none. */
  values: HpcSessionValues | null
  /**
   * Where the chat's shell stands with its session, as `hpc_status` says: `applied`, `failed` (the environment
   * setup failed) or `not_applied` (not started from the session yet). Null when the chat has no session.
   */
  environment: 'applied' | 'failed' | 'not_applied' | null
  /** Whether a proposed session for this chat waits in a window. */
  dialogOpen: boolean
  /** The command the chat is running; null when none runs. */
  command: HpcViewCommand | null
  /** The login node of the connection; null when main is not connected, or the node did not give its name. */
  node: null | string
}

/**
 * Why an action on a chat's session was not done:
 * - `bad_request`: the request is not `{ chat }` with a chat's id (or null for the Profile's shell). A window names
 *   a chat, never the key of its shell;
 * - `no_command`: the chat runs no command (`interrupt`);
 * - `no_session`: the chat has no session (`end`, `edit`);
 * - `dialog_open`: a session dialog for this chat is open already (`edit`);
 * - `no_window`, `too_many_dialogs`: the dialog could not be shown (`edit`).
 */
export type HpcViewSessionFailure =
  'bad_request' | 'dialog_open' | 'no_command' | 'no_session' | 'no_window' | 'too_many_dialogs'

/** What `interrupt` and `edit` answer. */
export type HpcViewSessionActionResult = { failure: HpcViewSessionFailure; ok: false } | { ok: true }

/**
 * What `end` answers. `shellReset`: whether the state of the chat's shell on the cluster was removed now; false
 * when main is not connected (it is removed when a session is next accepted for the chat).
 */
export type HpcViewSessionEndResult = { failure: HpcViewSessionFailure; ok: false } | { ok: true; shellReset: boolean }

/** `window.athenaDesktop.hpcView` (preload-bridge.ts). Every call is refused while row F19 or F20 is off. */
export interface AthenaHpcViewApi {
  /**
   * The signed-in user's jobs: the queue and the jobs that ended in the last 7 days. It names no user. Main answers
   * a list it read in the last 30 s unless `refresh` is true.
   */
  jobs: (options?: { refresh?: boolean }) => Promise<HpcViewJobsResult>
  /**
   * The end of a job's output file, for a job of the signed-in user's. It carries the job's id and nothing else:
   * main works out the path. The text is for the window; it goes to no chat.
   */
  jobOutput: (id: string) => Promise<HpcViewJobOutputResult>
  /** Cancel one job of the signed-in user's. The window asks the user first. */
  jobCancel: (id: string) => Promise<HpcViewJobCancelResult>
  /** The chats that hold a session on the cluster, and what each is running (slice 08). */
  sessions: () => Promise<HpcViewSession[]>
  /** Follow that list: main sends it after each change. Returns the unsubscribe. */
  onChanged: (callback: (sessions: unknown) => void) => () => void
  /**
   * F26 slice 07: told of each chat whose HPC request main refused because its model may not use the HPC tools.
   * Returns the unsubscribe.
   */
  onModelRefused: (callback: (refusal: unknown) => void) => () => void
  /** F26 slice 16: which of `chats` (hermes's ids) used the cluster; and a call when that may have changed. */
  clusterChats: (chats: readonly string[]) => Promise<string[]>
  onClusterChats: (callback: () => void) => () => void
  /**
   * Stop the command a chat is running. `chat` is hermes's id of the chat, or null for the Profile's shell. The
   * user's own act: it works while the agent's access is paused, and the agent is told the user stopped it.
   */
  interrupt: (chat: null | string) => Promise<HpcViewSessionActionResult>
  /** End a chat's session: its command is stopped and its shell on the cluster is reset. The agent is told. */
  end: (chat: null | string) => Promise<HpcViewSessionEndResult>
  /** Open the session dialog with the chat's session, to change it. Accept replaces the session. */
  edit: (chat: null | string) => Promise<HpcViewSessionActionResult>
}

const PHASE_ORDER: Readonly<Record<HpcViewJobPhase, number>> = { ended: 2, running: 0, waiting: 1 }

/** Running jobs, then waiting ones (each newest first), then the ended ones, the last to end first. */
export function sortHpcViewJobs(jobs: readonly HpcViewJob[]): HpcViewJob[] {
  return [...jobs].sort(
    (a, b) =>
      PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] ||
      (a.phase === 'ended' ? b.ended.localeCompare(a.ended) : 0) ||
      Number(b.id) - Number(a.id)
  )
}
