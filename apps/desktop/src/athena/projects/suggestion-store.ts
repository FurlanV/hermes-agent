/**
 * F39 slice 08: the tasks Athena picked up from chats, which wait as suggestions. The plugin `athena_projects` finds and
 * keeps them (`item.kind` is `suggestion`), and decides what an answer does. This file asks.
 *
 * - `useSorting(items, mine)`: the suggestions of a list, and the user's answers. One that was answered stays in the list
 *   while the list is there, with Undo (undo-answer.tsx); one that was merged says into what.
 * - `openQuote(quote)`: the chat of a quote, at the message with the words.
 */

import { type RefObject, useEffect, useRef, useState } from 'react'

import { PRIMARY_SESSION_VIEW } from '@/app/chat/session-view'
import { sessionRoute } from '@/app/routes'
import { requestRoute } from '@/store/recovery-requests'

import { showMessage } from '../managed/chat-jobs'

import { refusalWords } from './backlog-words'
import { askPlugin, change, refreshWork } from './store'
import type { WorkItem, WorkQuote } from './work-types'

export const SUGGESTION_RPC = {
  drop: 'plugin.athena_projects.suggestion.drop',
  keep: 'plugin.athena_projects.suggestion.keep',
  merge: 'plugin.athena_projects.suggestion.merge',
  place: 'plugin.athena_projects.suggestion.place'
} as const

export const isWaiting = ({ status }: WorkItem): boolean => status === 'suggested'

// ── The user's answer ───────────────────────────────────────────────────────

/** `keep`: it goes to the backlog, into the ticket it overlaps with when there is one. */
export type Answer = 'drop' | 'keep'

async function answerSuggestion(item: WorkItem, answer: Answer): Promise<void> {
  const into = answer === 'keep' ? item.overlaps?.item_id : undefined

  await change(item, into ? SUGGESTION_RPC.merge : SUGGESTION_RPC[answer], {
    item_id: item.id,
    rev: item.rev,
    ...(into ? { into } : {})
  })

  if (into) {
    // The ticket that got its words.
    await refreshWork(item.project_id).catch(() => undefined)
  }
}

export interface Sorting {
  answer: (item: WorkItem, answer: Answer) => void
  /** The one whose answer is on its way. */
  busy: null | string
  failure: { id: string; words: string } | null
  /** For the list of the rows: it keeps the focus when an answer takes a button away. */
  list: RefObject<HTMLUListElement | null>
  /** Before the Undo of an answer. */
  onUndo: (item: WorkItem) => void
  /** Those that wait, and those answered here. */
  rows: readonly WorkItem[]
  waiting: readonly WorkItem[]
}

/** `mine`: which of the suggestions that wait are in this list. */
export function useSorting(items: readonly WorkItem[], mine: (item: WorkItem) => boolean): Sorting {
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<null | string>(null)
  const [failure, setFailure] = useState<Sorting['failure']>(null)
  const waiting = items.filter(item => isWaiting(item) && mine(item))
  const rows = items.filter(item => answered.has(item.id) || waiting.includes(item))
  const { keep, list } = useKeptFocus(rows, busy)

  const answer = async (item: WorkItem, how: Answer) => {
    keep(item.id, 'next')
    setBusy(item.id)
    setFailure(null)

    try {
      await answerSuggestion(item, how)
      setAnswered(current => new Set([...current, item.id]))
    } catch (error) {
      setFailure({ id: item.id, words: refusalWords(error) })
    }

    setBusy(null)
  }

  return {
    answer: (item, how) => void (busy === null && isWaiting(item) && answer(item, how)),
    busy,
    failure,
    list,
    onUndo: item => keep(item.id, 'stay'),
    rows,
    waiting
  }
}

/** Where the focus goes once a button did its work: to the next suggestion that waits, or it stays in the row. */
type Focus = 'next' | 'stay'

interface KeptFocus {
  /** Before an answer or an Undo of this row. Nothing when the focus is not in the list. */
  keep: (row: string, focus: Focus) => void
  list: RefObject<HTMLUListElement | null>
}

/** The button that was pressed is gone once it did its work: this is how the keyboard goes on from there. */
function useKeptFocus(rows: readonly WorkItem[], busy: null | string): KeptFocus {
  const list = useRef<HTMLUListElement>(null)
  /** None or one. */
  const kept = useRef(new Map<string, Focus>())

  useEffect(() => {
    const [[id, focus] = []] = kept.current
    const at = rows.findIndex(row => row.id === id)

    if (at < 0 || busy !== null || document.activeElement !== document.body) {
      return
    }

    const next =
      focus === 'stay' || isWaiting(rows[at]!) ? undefined : [...rows.slice(at), ...rows.slice(0, at)].find(isWaiting)

    const button = [...(list.current?.children ?? [])]
      .find(row => row instanceof HTMLElement && row.dataset.suggestion === (next ?? rows[at]!).id)
      ?.querySelector<HTMLElement>('button:not(:disabled)')

    if (button) {
      kept.current.clear()
      button.focus()
    }
  })

  return {
    keep: (row, focus) => {
      kept.current.clear()

      if (list.current?.contains(document.activeElement)) {
        kept.current.set(row, focus)
      }
    },
    list
  }
}

// ── The words, where they were said ─────────────────────────────────────────

/** How long a chat may take to load before the click is only an opened chat. */
const LOAD_MS = 15_000
const LOOK_AGAIN_MS = 100

let asked = 0

/** Open the chat the words were said in, at the message that has them. When the message is gone, the chat opens. */
export async function openQuote({ id, session_id }: WorkQuote): Promise<void> {
  const mine = ++asked

  const place = await askPlugin<{ row: null | number; session_id: string }>(SUGGESTION_RPC.place, { quote_id: id }).catch(
    () => ({ row: null, session_id })
  )

  if (mine !== asked || !place.session_id) {
    return
  }

  requestRoute(sessionRoute(place.session_id))

  const { row, session_id: chat } = place
  const until = Date.now() + LOAD_MS

  const look = () => {
    const pane = document.querySelector('[data-composer-target="main"]')
    const { $messagesEmpty, $storedId } = PRIMARY_SESSION_VIEW

    if (mine !== asked || row === null) {
      return
    }

    if ($storedId.get() === chat && !$messagesEmpty.get() && pane?.querySelector('[data-slot="aui_thread-viewport"]')) {
      void showMessage(pane, row)
    } else if (Date.now() < until) {
      setTimeout(look, LOOK_AGAIN_MS)
    }
  }

  setTimeout(look, LOOK_AGAIN_MS)
}
