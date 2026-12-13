/**
 * The jobs the agent proposes on the workbench, in the renderer (F28 slice 30).
 *
 * - `$expeditionSubmitRequests` is the renderer's copy of the requests main holds open
 *   (`window.athenaDesktop.expeditionSubmit`, electron/athena/expedition-submit-types.ts). The dialog
 *   (expedition-submit-dialog.tsx) shows the first. Main is the authority: nothing here creates or decides anything.
 *   It stays empty while feature row F28 is off, in a stock build and outside Electron.
 * - `answerExpeditionSubmit` hands the user's Submit or Decline to main, which checks the values again. A job is
 *   created in main only, and only on this answer.
 */

import { atom } from 'nanostores'

import type {
  AthenaExpeditionSubmitApi,
  ExpeditionSubmitAnswer,
  ExpeditionSubmitAnswerResult,
  ExpeditionSubmitRequest
} from '../../../electron/athena/expedition-submit-types'

import { $expeditionOn } from './expedition'

export type { ExpeditionSubmitRequest }

/** The proposed jobs waiting for the user, oldest first. */
export const $expeditionSubmitRequests = atom<ExpeditionSubmitRequest[]>([])

const submitApi = (): AthenaExpeditionSubmitApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionSubmit?: AthenaExpeditionSubmitApi } }).athenaDesktop?.expeditionSubmit

const isRequest = (value: unknown): value is ExpeditionSubmitRequest =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ExpeditionSubmitRequest).id === 'string' &&
  typeof (value as ExpeditionSubmitRequest).script === 'string' &&
  typeof (value as ExpeditionSubmitRequest).values?.name === 'string' &&
  Array.isArray((value as ExpeditionSubmitRequest).options?.cpuProfiles)

function setRequests(value: unknown): void {
  $expeditionSubmitRequests.set(Array.isArray(value) ? value.filter(isRequest) : [])
}

/**
 * Hand the user's answer to main. Answers what main said (taken, what is wrong with each field, or that the request is
 * gone); null when main did not answer.
 */
export async function answerExpeditionSubmit(
  answer: ExpeditionSubmitAnswer
): Promise<ExpeditionSubmitAnswerResult | null> {
  try {
    const result = (await submitApi()?.answer(answer)) ?? null

    // Taken, or answered elsewhere: either way it is no longer waiting. Main says so too, to every window.
    if (result && (result.ok || 'reason' in result)) {
      $expeditionSubmitRequests.set($expeditionSubmitRequests.get().filter(request => request.id !== answer.id))
    }

    return result
  } catch {
    return null
  }
}

/** Follow main's open requests. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectExpeditionSubmits(): () => void {
  const api = submitApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setRequests)

  // The channels exist only while the row is on: ask each time it comes on, forget when it goes.
  const offOn = $expeditionOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.pending())
        .then(setRequests, () => {})
    } else {
      $expeditionSubmitRequests.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
