/**
 * The user's jobs on the HPC cluster, in the renderer (F20 slice 06): one list for the Jobs section of the HPC page,
 * the count and the popover of the status item, and (later) the chat's chip.
 *
 * - `$hpcJobsView` is the renderer's copy of main's list (`window.athenaDesktop.hpcView.jobs`,
 *   electron/athena/hpc-view-types.ts). Main reads the signed-in user's own jobs; a request names no user.
 * - `readHpcJobsView` asks main once. It asks nothing while `$hpcJobsReadable` is false: row F19 or F20 off, a stock
 *   build, outside Electron, the cluster not set up, or the HPC not connected. The list is then empty.
 * - `followHpcJobsView` (installed at boot) is the only timer. It reads once when the HPC becomes connected, then at
 *   most every 2 minutes for the status item's count; while the HPC page is open (`watchHpcJobsPage`), once a
 *   minute. Only while the window is visible: a hidden window reads nothing, and reads when it shows again if a
 *   read is due. Main keeps what it read for 30 s, so the page, the item and the chip share one read.
 * - Reading works while the agent's access is paused: the list is the user's own.
 * - One job (slice 07): `readHpcJobOutput` asks main for the end of its output file, and `cancelHpcViewJob` has main
 *   cancel it, then reads the list again. Each sends the job's id and nothing else. The output is kept in no store:
 *   it is for the dialog that asked. Its last line alone is remembered for the job's card (job-output-seen.ts).
 * - `$hpcJobsPageSize` is how many jobs a page of the table holds (F25): 10, 15 or 25, the user's choice, kept on
 *   this computer.
 */

import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'

import { Codecs, persistentAtom } from '@/lib/persisted'

import {
  type AthenaHpcViewApi,
  type HpcViewJob,
  type HpcViewJobCancelResult,
  type HpcViewJobEnd,
  type HpcViewJobOutputResult,
  type HpcViewJobsFailure,
  type HpcViewJobsResult,
  sortHpcViewJobs
} from '../../../electron/athena/hpc-view-types'

import { $hpcClusterOn } from './hpc-cluster'
import { $hpcConnection, $hpcViewOn } from './hpc-connection'
import { hpcJobKey, rememberJobOutput } from './job-output-seen'

export type { HpcViewJob, HpcViewJobCancelResult, HpcViewJobOutputResult, HpcViewJobsFailure }

/** How often the list is read for the status item's count, while connected and visible. */
export const HPC_JOBS_STATUS_PACE_MS = 120_000

/** How often it is read while the HPC page is open and visible. */
export const HPC_JOBS_PAGE_PACE_MS = 60_000

/** How many jobs a page of the Jobs table can hold (F25); the first is the default. */
export const HPC_JOBS_PAGE_SIZES = [10, 15, 25] as const

export type HpcJobsPageSize = (typeof HPC_JOBS_PAGE_SIZES)[number]

/** A page size that is one of the three; anything else is the default. */
export const hpcJobsPageSize = (value: unknown): HpcJobsPageSize =>
  HPC_JOBS_PAGE_SIZES.find(size => size === value) ?? HPC_JOBS_PAGE_SIZES[0]

/** Where the choice is kept on this computer. */
export const HPC_JOBS_PAGE_SIZE_KEY = 'athena.desktop.hpc.jobsPageSize'

/** The user's choice of page size, kept across restarts. */
export const $hpcJobsPageSize = persistentAtom<HpcJobsPageSize>(
  HPC_JOBS_PAGE_SIZE_KEY,
  HPC_JOBS_PAGE_SIZES[0],
  Codecs.json(hpcJobsPageSize)
)

export interface HpcJobsView {
  /** False: the accounting did not answer, so the ended jobs are missing. */
  accountingRead: boolean
  /** When main read the list from the cluster (ms); null before the first list. */
  at: null | number
  /** How the jobs Athena submitted that are too old for the list ended (F37 slice 20). */
  ended?: readonly HpcViewJobEnd[]
  /** Why the last read gave no list; null when it gave one, and before the first. */
  failure: HpcViewJobsFailure | null
  /** Running and waiting jobs first, then the ended ones, newest first. */
  jobs: readonly HpcViewJob[]
  /** A read is under way. */
  loading: boolean
  /** False: the queue did not answer, so the running and waiting jobs are missing. */
  queueRead: boolean
}

const EMPTY: HpcJobsView = { accountingRead: true, at: null, failure: null, jobs: [], loading: false, queueRead: true }

export const $hpcJobsView = atom<HpcJobsView>(EMPTY)

/** Whether the list may be read: rows F19 and F20 on in the Athena build, the cluster set up, the HPC connected. */
export const $hpcJobsReadable = computed(
  [$hpcViewOn, $hpcClusterOn, $hpcConnection],
  (view, cluster, connection) =>
    view && cluster && connection.cluster && (connection.state === 'connected' || connection.state === 'paused')
)

// ── Selectors ───────────────────────────────────────────────────────────────

/** The jobs that run or wait. */
export const activeHpcJobs = (jobs: readonly HpcViewJob[]): HpcViewJob[] => jobs.filter(job => job.phase !== 'ended')

/** The jobs that run or wait: the status item's count and popover. */
export const $hpcActiveJobs = computed($hpcJobsView, view => activeHpcJobs(view.jobs))

/** The jobs a chat submitted, by hermes's id of the chat; all of them, or only those that run or wait. */
export function hpcJobsOfChat(
  jobs: readonly HpcViewJob[],
  chat: null | string | undefined,
  only: 'active' | 'all' = 'active'
): HpcViewJob[] {
  return chat ? jobs.filter(job => job.chat === chat && (only === 'all' || job.phase !== 'ended')) : []
}

/** This chat's jobs that run or wait, kept up to date (the chat's chip, slice 10). */
export function useHpcChatJobs(chat: null | string | undefined): HpcViewJob[] {
  return hpcJobsOfChat(useStore($hpcJobsView).jobs, chat)
}

/** "1 job", "2 jobs". */
export const hpcJobCount = (count: number): string => `${count} ${count === 1 ? 'job' : 'jobs'}`

// ── Reading ─────────────────────────────────────────────────────────────────

const viewApi = (): AthenaHpcViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcView?: AthenaHpcViewApi } }).athenaDesktop?.hpcView

const FAILURES: readonly HpcViewJobsFailure[] = [
  'bad_request',
  'failed',
  'not_configured',
  'not_signed_in',
  'slurm_unavailable'
]

const isJob = (value: unknown): value is HpcViewJob =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as HpcViewJob).id === 'string' &&
  typeof (value as HpcViewJob).name === 'string' &&
  ['ended', 'running', 'waiting'].includes((value as HpcViewJob).phase)

let reading: null | Promise<void> = null
/** Counts the answers that still matter: one from before a disconnect is dropped. */
let epoch = 0
let lastAsked = -Infinity

function take(result: HpcViewJobsResult | null | undefined): void {
  const view = $hpcJobsView.get()

  if (result && result.ok === true && Array.isArray(result.jobs)) {
    $hpcJobsView.set({
      accountingRead: result.accountingRead !== false,
      at: typeof result.at === 'number' ? result.at : Date.now(),
      ...(Array.isArray(result.ended) ? { ended: result.ended } : {}),
      failure: null,
      jobs: sortHpcViewJobs(result.jobs.filter(isJob)),
      loading: false,
      queueRead: result.queueRead !== false
    })

    return
  }

  const failure = result && result.ok === false && FAILURES.includes(result.failure) ? result.failure : 'failed'

  // Not signed in: what was listed is no longer known to be the user's. Otherwise the last list stays.
  $hpcJobsView.set(
    failure === 'not_signed_in' || failure === 'not_configured'
      ? { ...EMPTY, failure }
      : { ...view, failure, loading: false }
  )
}

/**
 * Ask main for the list; `refresh` makes main read the cluster again instead of answering what it kept. Nothing is
 * asked while the list is not readable. Calls made while one is under way share it. Never rejects.
 */
export function readHpcJobsView(options: { refresh?: boolean } = {}): Promise<void> {
  const api = viewApi()

  if (!api || !$hpcJobsReadable.get()) {
    return Promise.resolve()
  }

  if (reading) {
    return reading
  }

  const mine = epoch

  lastAsked = Date.now()
  $hpcJobsView.set({ ...$hpcJobsView.get(), loading: true })

  const read = Promise.resolve()
    .then(() => api.jobs(options.refresh ? { refresh: true } : undefined))
    .then(
      result => result,
      () => null
    )
    .then(result => {
      if (mine === epoch) {
        take(result)
      }
    })
    .finally(() => {
      if (reading === read) {
        reading = null
      }
    })

  reading = read

  return read
}

/** Forget the list (the HPC is no longer connected, or a row went off). */
export function resetHpcJobsView(): void {
  epoch += 1
  reading = null
  lastAsked = -Infinity
  $hpcJobsView.set(EMPTY)
}

// ── One job (slice 07) ──────────────────────────────────────────────────────

/** The end of a job's output file, as main read it; `failed` when main did not answer. Never rejects. */
export async function readHpcJobOutput(id: string): Promise<HpcViewJobOutputResult> {
  try {
    const result = await viewApi()?.jobOutput(id)

    if (result?.ok === true && typeof result.text === 'string') {
      rememberJobOutput(hpcJobKey(id), result.text)
    }

    return result && typeof result === 'object' && typeof result.ok === 'boolean'
      ? result
      : { failure: 'failed', ok: false }
  } catch {
    return { failure: 'failed', ok: false }
  }
}

/**
 * Have main cancel one job of the user's, then read the list again from the cluster, whatever main answered: a job
 * that had already ended is out of date on the screen too. Never rejects.
 */
export async function cancelHpcViewJob(id: string): Promise<HpcViewJobCancelResult> {
  let result: HpcViewJobCancelResult = { failure: 'failed', ok: false }

  try {
    const answer = await viewApi()?.jobCancel(id)

    if (answer && typeof answer === 'object' && typeof answer.ok === 'boolean') {
      result = answer
    }
  } catch {
    // main did not answer: `failed`
  }

  // A read under way started before the cancel: wait for it, then read again.
  void (reading ?? Promise.resolve()).then(() => readHpcJobsView({ refresh: true }))

  return result
}

// ── When it is read ─────────────────────────────────────────────────────────

let pages = 0

let reschedule: () => void = () => {}

const visible = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible'

/**
 * The HPC page is open: the list is read once a minute while the window is visible, and at once when the last read
 * is older than that. Returns the close. It does nothing by itself: `followHpcJobsView` holds the timer.
 */
export function watchHpcJobsPage(): () => void {
  pages += 1
  reschedule()

  let open = true

  return () => {
    if (open) {
      open = false
      pages -= 1
      reschedule()
    }
  }
}

/**
 * Keep the list up to date while it may be read (see the top of the file). Called once at boot. Returns the
 * removal.
 */
export function followHpcJobsView(): () => void {
  let timer: null | ReturnType<typeof setTimeout> = null

  const stop = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const schedule = () => {
    stop()

    if (!$hpcJobsReadable.get() || !visible()) {
      return
    }

    const pace = pages > 0 ? HPC_JOBS_PAGE_PACE_MS : HPC_JOBS_STATUS_PACE_MS
    const wait = lastAsked + pace - Date.now()

    if (wait > 0) {
      timer = setTimeout(schedule, wait)

      return
    }

    void readHpcJobsView()
    timer = setTimeout(schedule, pace)
  }

  reschedule = schedule

  const offReadable = $hpcJobsReadable.subscribe(readable => {
    if (!readable) {
      stop()
      resetHpcJobsView()

      return
    }

    schedule()
  })

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', schedule)
  }

  return () => {
    offReadable()
    stop()

    reschedule = () => {}

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', schedule)
    }

    resetHpcJobsView()
  }
}
