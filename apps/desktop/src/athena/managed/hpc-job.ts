/**
 * The jobs the agent proposes on the HPC cluster, in the renderer (F19 slice 27).
 *
 * - `$hpcJobRequests` is the renderer's copy of the requests main holds open (`window.athenaDesktop.hpcJob`,
 *   electron/athena/hpc-job-types.ts). The dialog (hpc-job-dialog.tsx) shows the first. Main is the authority:
 *   nothing here submits or decides anything. It stays empty while feature row F19 is off, in a stock build and
 *   outside Electron.
 * - `answerHpcJob` hands the user's Submit or Decline to main, which checks the values again. A job is submitted by
 *   main only, and only on this answer.
 */

import { atom } from 'nanostores'

import type {
  AthenaHpcJobApi,
  HpcJobAnswer,
  HpcJobAnswerResult,
  HpcJobRequest
} from '../../../electron/athena/hpc-job-types'

import { $hpcClusterOn } from './hpc-cluster'

export type { HpcJobRequest }

/** The proposed jobs waiting for the user, oldest first. */
export const $hpcJobRequests = atom<HpcJobRequest[]>([])

const jobApi = (): AthenaHpcJobApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcJob?: AthenaHpcJobApi } }).athenaDesktop?.hpcJob

const isRequest = (value: unknown): value is HpcJobRequest =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as HpcJobRequest).id === 'string' &&
  typeof (value as HpcJobRequest).script === 'string' &&
  typeof (value as HpcJobRequest).values?.memoryMb === 'number' &&
  isWorkflow((value as HpcJobRequest).workflow)

/** A workflow run (slice 28), or none: null, or left out by a main from before it. */
const isWorkflow = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === 'object' &&
    typeof (value as { command?: unknown }).command === 'string' &&
    typeof (value as { maxJobs?: unknown }).maxJobs === 'number')

function setRequests(value: unknown): void {
  $hpcJobRequests.set(
    Array.isArray(value) ? value.filter(isRequest).map(request => ({ ...request, workflow: request.workflow ?? null })) : []
  )
}

/**
 * Hand the user's answer to main. Answers what main said (taken, what is wrong with each field, or that the
 * request is gone); null when main did not answer.
 */
export async function answerHpcJob(answer: HpcJobAnswer): Promise<HpcJobAnswerResult | null> {
  try {
    const result = (await jobApi()?.answer(answer)) ?? null

    // Taken, or answered elsewhere: either way it is no longer waiting. Main says so too, to every window.
    if (result && (result.ok || 'reason' in result)) {
      $hpcJobRequests.set($hpcJobRequests.get().filter(request => request.id !== answer.id))
    }

    return result
  } catch {
    return null
  }
}

/** Follow main's open requests. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectHpcJobs(): () => void {
  const api = jobApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setRequests)

  // The channels exist only while the row is on: ask each time it comes on, forget when it goes.
  const offOn = $hpcClusterOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.pending())
        .then(setRequests, () => {})
    } else {
      $hpcJobRequests.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
