/**
 * The session the agent proposes for a chat on the workbench, in the renderer (F28 slice 21).
 *
 * - `$expeditionSessionRequests` is the renderer's copy of the requests main holds open
 *   (`window.athenaDesktop.expeditionSession`, electron/athena/expedition-session-types.ts). The dialog
 *   (expedition-session-dialog.tsx) shows the first. Main is the authority: nothing here accepts or decides anything.
 *   It stays empty while feature row F28 is off, in a stock build and outside Electron.
 * - `answerExpeditionSession` hands the user's Accept or Cancel to main, which checks the values again. A session takes
 *   effect in main only, and only on this answer.
 * - `$expeditionChatSessions` (slice 22) is the chats that have an accepted session, with their project's name, as main
 *   lists them: what the label by the chat input names (expedition-session-label.tsx). Empty while row F28 is off.
 */

import { atom } from 'nanostores'

import type {
  AthenaExpeditionSessionApi,
  ExpeditionChatSession,
  ExpeditionSessionAnswer,
  ExpeditionSessionAnswerResult,
  ExpeditionSessionRequest
} from '../../../electron/athena/expedition-session-types'

import { $expeditionOn } from './expedition'

export type { ExpeditionChatSession, ExpeditionSessionRequest }

/** The proposed sessions waiting for the user, oldest first. */
export const $expeditionSessionRequests = atom<ExpeditionSessionRequest[]>([])

const sessionApi = (): AthenaExpeditionSessionApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionSession?: AthenaExpeditionSessionApi } }).athenaDesktop
        ?.expeditionSession

const isRequest = (value: unknown): value is ExpeditionSessionRequest =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ExpeditionSessionRequest).id === 'string' &&
  typeof (value as ExpeditionSessionRequest).values?.projectId === 'string' &&
  Array.isArray((value as ExpeditionSessionRequest).options?.projects)

function setRequests(value: unknown): void {
  $expeditionSessionRequests.set(Array.isArray(value) ? value.filter(isRequest) : [])
}

/**
 * Hand the user's answer to main. Answers what main said (taken, what is wrong with each field, or that the request is
 * gone); null when main did not answer.
 */
export async function answerExpeditionSession(
  answer: ExpeditionSessionAnswer
): Promise<ExpeditionSessionAnswerResult | null> {
  try {
    const result = (await sessionApi()?.answer(answer)) ?? null

    // Taken, or answered elsewhere: either way it is no longer waiting. Main says so too, to every window.
    if (result && (result.ok || 'reason' in result)) {
      $expeditionSessionRequests.set($expeditionSessionRequests.get().filter(request => request.id !== answer.id))
    }

    return result
  } catch {
    return null
  }
}

/** Follow main's open requests. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectExpeditionSessions(): () => void {
  const api = sessionApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setRequests)

  // The channels exist only while the row is on: ask each time it comes on (a request may be open already, from
  // before this window was), forget when it goes.
  const offOn = $expeditionOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.pending())
        .then(setRequests, () => {})
    } else {
      $expeditionSessionRequests.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}

/** The chats that have an accepted session (slice 22), as main lists them. */
export const $expeditionChatSessions = atom<ExpeditionChatSession[]>([])

const isChatSession = (value: unknown): value is ExpeditionChatSession =>
  Boolean(value) &&
  typeof value === 'object' &&
  ((value as ExpeditionChatSession).chat === null || typeof (value as ExpeditionChatSession).chat === 'string') &&
  typeof (value as ExpeditionChatSession).projectName === 'string'

function setChatSessions(value: unknown): void {
  $expeditionChatSessions.set($expeditionOn.get() && Array.isArray(value) ? value.filter(isChatSession) : [])
}

/**
 * Follow the chats that have an accepted session (slice 22). Returns the unsubscribe; a no-op without the bridge
 * (outside Electron).
 */
export function connectExpeditionChatSessions(): () => void {
  const api = sessionApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onSessionsChanged(setChatSessions)

  // As for the requests: ask each time the row comes on, forget when it goes.
  const offOn = $expeditionOn.subscribe(on => {
    if (on) {
      void Promise.resolve()
        .then(() => api.sessions())
        .then(setChatSessions, () => {})
    } else {
      $expeditionChatSessions.set([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
