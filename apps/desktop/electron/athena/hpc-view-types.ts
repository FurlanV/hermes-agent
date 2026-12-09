// Athena HPC see and steer (F20): what main and the renderer both name. No runtime imports, so the renderer and the
// sandboxed preload can use these.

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
export const HPC_VIEW_CHANNELS = Object.freeze({
  /** The signed-in user's jobs (slice 06). */
  jobs: 'athena:hpc:view:jobs',
  /** The end of one job's output file (slice 07). */
  jobOutput: 'athena:hpc:view:job-output',
  /** Cancel one job of the user's (slice 07). */
  jobCancel: 'athena:hpc:view:job-cancel'
})

// ── The user's jobs (slice 06) ──────────────────────────────────────────────

/** The days of ended jobs the list covers. */
export const HPC_VIEW_JOBS_DAYS = 7

/** How long main keeps a list it read, so the page, the status item and the chip share one read. */
export const HPC_VIEW_JOBS_KEPT_MS = 30_000

/** `running`: in the queue and not waiting. `waiting`: every task waits. `ended`: no longer in the queue. */
export type HpcViewJobPhase = 'ended' | 'running' | 'waiting'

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
  partition: string
  account: string
  /** How long it has run, or ran. */
  elapsed: string
  timeLimit: string
  /** How many nodes it has, had or asked for. */
  nodes: string
  /** Whether it is an array. */
  array: boolean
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
