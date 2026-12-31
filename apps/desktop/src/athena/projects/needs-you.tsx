/**
 * "Needs you" at the top of a project's page while it has no tabs, which is with row F37 off (F39 slice 01): the tickets
 * that wait for the user, each with what happened and a button that opens it. Nothing is submitted from here. With no
 * such ticket, with row F39 off, or with a gateway that has no `athena_projects`, there is no section. A page with tabs
 * has the list of its Overview (you.tsx).
 */

import { type RefObject, useEffect, useRef } from 'react'
import { useLocation, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'

import { needsYou, useProjectWork } from './store'
import { NEEDS_YOU_TEXT, unsettledWords } from './words'
import { activeRun, isUnsettledRun, type WorkItem } from './work-types'

/** What a ticket's page leaves in the history on the way back: its button here takes the focus. */
export interface LeftTicket {
  ticket: string
}

/**
 * Give the focus back to the button of the ticket the user comes from, in `within`. The message box takes the focus when
 * the page opens, and again a frame later (focusComposerInput): the ticket is after it. One that has no button here any
 * more leaves the focus in the box.
 */
export function useLeftTicket(within: RefObject<HTMLElement | null>): void {
  const left = (useLocation().state as LeftTicket | null)?.ticket

  useEffect(() => {
    if (!left) {
      return
    }

    let timer = 0

    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() =>
        [...(within.current?.querySelectorAll('button') ?? [])].find(({ dataset }) => dataset.ticket === left)?.focus()
      )
    })

    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [left, within])
}

const minutesOf = (item: WorkItem): null | number => item.ask?.minutes ?? item.minutes ?? null

function NeedsYouRow({ item, onOpen }: { item: WorkItem; onOpen: () => void }) {
  const minutes = minutesOf(item)
  const run = activeRun(item)
  // Whether its new run was submitted is what the user needs to hear first (slice 02).
  const kind = item.ask?.kind
  const asks = kind === 'foreign_job' || kind === 'move' || kind === 'slice' || kind === 'start' ? item.ask?.question : null
  const words = isUnsettledRun(run) ? unsettledWords(run) : (asks ?? item.happened?.words)

  const action =
    kind === 'check' || kind === 'decide' || kind === 'foreign_job' || kind === 'move' || kind === 'slice' || kind === 'start'
      ? NEEDS_YOU_TEXT[kind]
      : NEEDS_YOU_TEXT.see

  return (
    <li className="grid gap-1 border-t border-(--ui-stroke-tertiary) py-3" data-testid="athena-needs-you-item">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="min-w-0 text-body font-medium break-words text-foreground">{item.title}</h3>
        {minutes ? (
          <span className="shrink-0 text-label text-(--ui-text-tertiary)">{NEEDS_YOU_TEXT.minutes(minutes)}</span>
        ) : null}
      </div>
      {words ? <p className="text-body break-words text-(--ui-text-secondary)">{words}</p> : null}
      <div className="mt-1">
        <Button
          aria-label={NEEDS_YOU_TEXT.label(action, item.title)}
          data-ticket={item.id}
          onClick={onOpen}
          size="sm"
          type="button"
          variant="outline"
        >
          {action}
        </Button>
      </div>
    </li>
  )
}

export function NeedsYou({ projectId }: { projectId: string }) {
  const [, setParams] = useSearchParams()
  const list = useRef<HTMLUListElement>(null)
  const items = needsYou(useProjectWork(projectId).items)
  // Only when the time of each one is known: a part of it is not what the user needs.
  const minutes = items.every(minutesOf) ? items.reduce((sum, item) => sum + (minutesOf(item) ?? 0), 0) : 0

  useLeftTicket(list)

  if (items.length === 0) {
    return null
  }

  return (
    <section aria-labelledby="athena-needs-you" data-testid="athena-needs-you">
      <div className="flex min-h-6 items-center justify-between gap-2 pb-1.5">
        <h2 className="text-section text-foreground" id="athena-needs-you">
          {NEEDS_YOU_TEXT.title}
        </h2>
        {minutes > 0 ? (
          <span className="text-label text-(--ui-text-tertiary)">{NEEDS_YOU_TEXT.total(minutes)}</span>
        ) : null}
      </div>
      <ul className="border-b border-(--ui-stroke-tertiary)" ref={list}>
        {items.map(item => (
          <NeedsYouRow item={item} key={item.id} onOpen={() => setParams({ id: projectId, item: item.id })} />
        ))}
      </ul>
    </section>
  )
}
