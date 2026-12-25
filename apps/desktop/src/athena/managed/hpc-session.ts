/**
 * The session the agent proposes for a chat on the HPC cluster, in the renderer (F19 slices 19 and 20).
 *
 * - `$hpcSessionRequests` is the renderer's copy of the requests main holds open
 *   (`window.athenaDesktop.hpcSession`, electron/athena/hpc-agent-session-types.ts). The dialog
 *   (hpc-session-dialog.tsx) shows the first. Main is the authority: nothing here accepts or decides anything. It
 *   stays empty while feature row F19 is off, in a stock build and outside Electron.
 * - `answerHpcSession` hands the user's Accept or Cancel to main, which checks the values again. A session takes
 *   effect in main only, and only on this answer.
 */

import { atom } from 'nanostores'

import type {
  AthenaHpcSessionApi,
  HpcSessionAnswer,
  HpcSessionAnswerResult,
  HpcSessionRequest
} from '../../../electron/athena/hpc-agent-session-types'

import { $hpcClusterOn } from './hpc-cluster'

export type { HpcSessionRequest }

/** The proposed sessions waiting for the user, oldest first. */
export const $hpcSessionRequests = atom<HpcSessionRequest[]>([])

const sessionApi = (): AthenaHpcSessionApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcSession?: AthenaHpcSessionApi } }).athenaDesktop?.hpcSession

const isRequest = (value: unknown): value is HpcSessionRequest =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as HpcSessionRequest).id === 'string' &&
  typeof (value as HpcSessionRequest).values?.workingDirectory === 'string' &&
  Array.isArray((value as HpcSessionRequest).values.writeFolders)

function setRequests(value: unknown): void {
  $hpcSessionRequests.set(Array.isArray(value) ? value.filter(isRequest) : [])
}

/**
 * Hand the user's answer to main. Answers what main said (taken, what is wrong with each field, or that the
 * request is gone); null when main did not answer.
 */
export async function answerHpcSession(answer: HpcSessionAnswer): Promise<HpcSessionAnswerResult | null> {
  try {
    const result = (await sessionApi()?.answer(answer)) ?? null

    // Taken, or answered elsewhere: either way it is no longer waiting. Main says so too, to every window.
    if (result && (result.ok || 'reason' in result)) {
      $hpcSessionRequests.set($hpcSessionRequests.get().filter(request => request.id !== answer.id))
    }

    return result
  } catch {
    return null
  }
}

/**
 * Ask main again for the requests that wait, which shows the dialog for the first (the line above the message box,
 * F37 slice 21). False when none waits, or main did not answer.
 */
export async function reviewHpcSession(): Promise<boolean> {
  try {
    setRequests(await sessionApi()?.pending())
  } catch {
    return false
  }

  return $hpcSessionRequests.get().length > 0
}

/** Follow main's open requests. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectHpcSessions(): () => void {
  const api = sessionApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setRequests)

  // The channels exist only while the row is on: ask each time it comes on (a request may be open already, from
  // before this window was), forget when it goes.
  const offOn = $hpcClusterOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.pending())
        .then(setRequests, () => {})
    } else {
      $hpcSessionRequests.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
