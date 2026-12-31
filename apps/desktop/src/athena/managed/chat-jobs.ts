/**
 * The jobs of one chat (F37 slice 21), for the line above its message box: those its loaded messages started, and
 * those main lists for the chat whose call is further back than what is loaded; and which of their cards are on
 * screen. It asks main for nothing.
 */

import { computed, map, type ReadableAtom } from 'nanostores'
import { type RefObject, useEffect } from 'react'

import {
  TIMELINE_REVEAL_EVENT,
  type TimelineRevealRequest
} from '@/components/assistant-ui/thread/timeline-data'
import type { ChatMessage } from '@/lib/chat-messages'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'

import { type JobCall, jobCallOf } from './job-calls'
import { hpcJobKey } from './job-output-seen'

export interface ChatJob extends JobCall {
  /** The message its turn starts with, to scroll to; null when the call is not among the loaded messages. */
  turn: { id: string; rowId?: number } | null
}

const callsOf = new WeakMap<ChatMessage, JobCall[]>()

function messageCalls(message: ChatMessage): JobCall[] {
  let calls = callsOf.get(message)

  if (!calls) {
    calls = message.parts.flatMap(part => {
      const call = part.type === 'tool-call' ? jobCallOf(part) : null

      return call ? [call] : []
    })
    callsOf.set(message, calls)
  }

  return calls
}

/** The jobs a chat's loaded messages started, oldest first; the same list while they are the same. */
export function chatJobsStore($messages: ReadableAtom<ChatMessage[]>): ReadableAtom<readonly ChatJob[]> {
  let kept: readonly ChatJob[] = []
  let keptKey = ''

  return computed($messages, messages => {
    const jobs: ChatJob[] = []
    let turn: ChatJob['turn'] = null

    for (const message of messages) {
      const here = { id: message.id, ...(message.rowId === undefined ? {} : { rowId: message.rowId }) }

      if (message.role === 'user') {
        turn = here
      }

      jobs.push(...messageCalls(message).map(call => ({ ...call, turn: turn ?? here })))
    }

    const key = jobs.map(job => `${job.key} ${job.turn!.id}`).join('\n')

    if (key !== keptKey) {
      kept = jobs
      keptKey = key
    }

    return kept
  })
}

/** Those of the chat, with the ones main lists for it and whose call is not loaded first: they are older. */
export function withListedJobs(calls: readonly ChatJob[], listed: readonly HpcViewJob[]): ChatJob[] {
  const known = new Set(calls.map(call => call.key))

  return [
    ...listed
      .filter(job => !known.has(hpcJobKey(job.id)))
      .map(
        (job): ChatJob => ({
          id: job.id,
          key: hpcJobKey(job.id),
          limit: null,
          memory: '',
          name: job.name,
          run: null,
          tasks: job.tasks ? 0 : null,
          turn: null,
          where: 'hpc'
        })
      ),
    ...calls
  ]
}

// ── Which cards are on screen ───────────────────────────────────────────────

/** The chat pane a node is in: its composer's name. */
const paneOf = (node: Element | null): string =>
  node?.closest<HTMLElement>('[data-composer-target]')?.dataset.composerTarget ?? 'main'

export const cardPlace = (target: string, key: string): string => `${target} ${key}`

/** The cards that are on screen, by pane and job. A card that was only just drawn counts until it is measured. */
export const $jobCardsInView = map<Record<string, boolean>>({})

const VIEWPORT = '[data-slot="aui_thread-viewport"]'

/** Say whether this card is on screen, for the line of its own pane. */
export function useCardInView(card: RefObject<HTMLElement | null>, key: string): void {
  useEffect(() => {
    const node = card.current

    if (!node || typeof IntersectionObserver === 'undefined') {
      return
    }

    const place = cardPlace(paneOf(node), key)
    const viewport = node.closest(VIEWPORT)
    // The message box lies over the end of the chat: what is under it is not in view.
    const over = node.closest('[data-composer-target]')?.querySelector<HTMLElement>('[data-slot="composer-root"]')

    const observer = new IntersectionObserver(
      entries => $jobCardsInView.setKey(place, entries.at(-1)?.isIntersecting ?? false),
      { root: viewport, rootMargin: `0px 0px -${over?.offsetHeight ?? 0}px 0px` }
    )

    $jobCardsInView.setKey(place, true)
    observer.observe(node)

    return () => {
      observer.disconnect()

      const { [place]: _gone, ...rest } = $jobCardsInView.get()

      $jobCardsInView.set(rest)
    }
  }, [card, key])
}

/** Have the thread draw a message, and stop following the end of the chat (use-timeline-reveal.ts). Its id there. */
function drawTurn(viewport: HTMLElement, turn: NonNullable<ChatJob['turn']>): Promise<false | string> {
  const abort = new AbortController()

  return new Promise(resolve => {
    const timeout = setTimeout(() => {
      abort.abort()
      resolve(false)
    }, REVEAL_MS)

    const detail: TimelineRevealRequest = {
      ...turn,
      complete: id => {
        clearTimeout(timeout)
        resolve(id)
      },
      signal: abort.signal
    }

    viewport.dispatchEvent(new CustomEvent(TIMELINE_REVEAL_EVENT, { detail }))
  })
}

/** Scroll a pane to a message by its number in the chat, loading it first. False when it cannot be found. */
export async function showMessage(pane: Element, rowId: number): Promise<boolean> {
  const viewport = pane.querySelector<HTMLElement>(VIEWPORT)
  const id = viewport && (await drawTurn(viewport, { id: `history:${rowId}`, rowId }))
  const message = id ? viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`) : null

  if (message) {
    message.scrollIntoView({ block: 'center' })
    message.tabIndex = -1
    message.focus({ preventScroll: true })
  }

  return message !== null
}

/** Scroll a pane to a job's card, loading its turn first when it is not drawn. False when it cannot be found. */
export async function showJobCard(pane: Element, job: Pick<ChatJob, 'key' | 'turn'>): Promise<boolean> {
  const viewport = pane.querySelector<HTMLElement>(VIEWPORT)

  if (!viewport || !job.turn) {
    return false
  }

  await drawTurn(viewport, job.turn)

  const card = [...viewport.querySelectorAll<HTMLElement>('[data-athena-job-card]')].find(
    node => node.dataset.athenaJobCard === job.key
  )

  card?.scrollIntoView({ block: 'center' })
  // The line goes once the card is in view: the focus goes where the user went.
  card?.focus({ preventScroll: true })

  return Boolean(card)
}

const REVEAL_MS = 10_000
