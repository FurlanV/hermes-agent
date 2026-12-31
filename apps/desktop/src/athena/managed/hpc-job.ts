/**
 * The jobs the agent proposes on the HPC cluster, in the renderer (F19 slice 27).
 *
 * - `$hpcJobRequests` is the renderer's copy of the requests main holds open (`window.athenaDesktop.hpcJob`,
 *   electron/athena/hpc-job-types.ts). The dialog (hpc-job-dialog.tsx) shows the first. Main is the authority:
 *   nothing here submits or decides anything. It stays empty while feature row F19 is off, in a stock build and
 *   outside Electron.
 * - `answerHpcJob` hands the user's Submit or Decline to main, which checks the values again. A job is submitted by
 *   main only, and only on this answer.
 * - `deliverHpcJobNotice` (slice 31): when a job ends whose session let the agent go on, main asks the primary
 *   window to put a notice into the chat that submitted it. It goes the way Quick Entry sends to a stored chat:
 *   the chat is resumed in the background (the main view stays where it is) and the text is submitted there, which
 *   starts a turn. The window tells main whether the chat took it; only a proof that the requested chat took it
 *   counts as delivered.
 */

import { atom } from 'nanostores'

import { type SessionTileDelegate, sessionTileDelegate } from '@/store/session-states'
import { isMainWindow } from '@/store/windows'

import type {
  AthenaHpcJobApi,
  HpcJobAnswer,
  HpcJobAnswerResult,
  HpcJobNotice,
  HpcJobNoticeOutcome,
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

    // Taken, or answered elsewhere: either way it is no longer waiting. Main says so too, to every window. One that is
    // more than its slice may use (F39 slice 11) waits for the user's second word.
    if (result && (result.ok || ('reason' in result && result.reason === 'gone'))) {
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

  // Job-end notices (slice 31) go to the primary window only: another window would put the notice in twice.
  const offNotice = isMainWindow() ? api.onNotice(notice => void handleNotice(api, notice)) : () => {}

  return () => {
    offChanged()
    offOn()
    offNotice()
  }
}

const isNotice = (value: unknown): value is HpcJobNotice =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as HpcJobNotice).id === 'string' &&
  typeof (value as HpcJobNotice).chat === 'string' &&
  (value as HpcJobNotice).chat !== '' &&
  typeof (value as HpcJobNotice).text === 'string' &&
  (value as HpcJobNotice).text.trim() !== ''

async function handleNotice(api: AthenaHpcJobApi, notice: unknown): Promise<void> {
  if (!isNotice(notice)) {
    return
  }

  const outcome = await deliverHpcJobNotice(notice, sessionTileDelegate())

  try {
    await api.ackNotice(notice.id, outcome)
  } catch {
    // Main stopped waiting: it offers the notice again later if it was not taken.
  }
}

/**
 * Put a notice into its chat: resume the stored chat in the background, then submit the text there. `delivered`
 * only when the chat that accepted it is the one asked for; `unknown` when it was sent and the answer was lost (so
 * it is never sent twice); `failed` when nothing was sent.
 */
export async function deliverHpcJobNotice(
  notice: Pick<HpcJobNotice, 'chat' | 'text'>,
  delegate: null | Pick<SessionTileDelegate, 'resumeTile' | 'submitToSession'>
): Promise<HpcJobNoticeOutcome> {
  if (!delegate) {
    return 'failed'
  }

  let runtimeId: string

  try {
    runtimeId = await delegate.resumeTile(notice.chat)
  } catch {
    return 'failed'
  }

  try {
    const accepted = await delegate.submitToSession(runtimeId, notice.text)

    return accepted.storedSessionId === notice.chat ? 'delivered' : 'unknown'
  } catch {
    return 'unknown'
  }
}
