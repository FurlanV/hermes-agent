/**
 * The text of a ticket's page (F39 slices 01 and 07): what the ticket is for, when it is done, what was decided, and what
 * happened to its job. A tick is the user's: with the last one a ticket in work is done, which the plugin decides.
 */

import { type ReactNode, useState } from 'react'

import { Checkbox } from '@/components/ui/checkbox'

import { tickCheck, type TicketText } from './backlog-store'
import { DECIDE_TEXT, refusalWords } from './backlog-words'
import { UNDO_TEXT } from './day-words'
import { SUGGESTION_TEXT } from './suggestion-words'
import { QuoteLink } from './suggestions'
import { DecidedIn } from './talk-through'
import { TICKET_TEXT } from './words'
import type { WorkItem } from './work-types'

export function Part({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-section text-foreground">{title}</h2>
      {children}
    </section>
  )
}

/** What the ticket is for, as it was written on it or in its file. */
export function Goal({ item, text }: { item: WorkItem; text: null | TicketText }) {
  const goal = item.goal ?? text?.goal

  return goal ? (
    <Part title={TICKET_TEXT.goal}>
      <p className="text-body break-words whitespace-pre-wrap text-(--ui-text-secondary)">{goal}</p>
    </Part>
  ) : null
}

/** The user's own words that the ticket was made from (slice 08), each with the way to where they said them. */
export function YouSaid({ item }: { item: WorkItem }) {
  return item.quotes.length > 0 ? (
    <Part title={SUGGESTION_TEXT.youSaid}>
      <ul className="grid gap-2">
        {item.quotes.map(quote => (
          <li className="grid justify-items-start gap-0.5 text-body text-(--ui-text-secondary)" key={quote.id}>
            {quote.gone ? (
              SUGGESTION_TEXT.gone
            ) : (
              <>
                <span className="max-w-full break-words">“{quote.quote}”</span>
                <span className="-ml-2 flex max-w-full min-w-0">
                  <QuoteLink quote={quote} />
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </Part>
  ) : null
}

export function DoneWhen({ item }: { item: WorkItem }) {
  /** The tick that is on its way. */
  const [ticking, setTicking] = useState<{ done: boolean; id: string } | null>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const over = item.status === 'done' || item.status === 'decided_against'

  if (item.checks.length === 0) {
    return null
  }

  const tick = async (id: string, done: boolean) => {
    if (ticking) {
      return
    }

    setTicking({ done, id })
    setFailure(null)

    try {
      await tickCheck(item, id, done)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setTicking(null)
  }

  return (
    <Part title={TICKET_TEXT.doneWhen}>
      <ul className="grid gap-1.5">
        {item.checks.map(check => (
          <li key={check.id}>
            <label className="flex items-start gap-2.5 text-body text-(--ui-text-secondary)">
              <Checkbox
                checked={ticking?.id === check.id ? ticking.done : check.done}
                disabled={over}
                onCheckedChange={done => void tick(check.id, done === true)}
              />
              <span className="min-w-0 break-words">{check.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {failure ? (
        <p className="text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
    </Part>
  )
}

/** The answer to a question that was decided, or why it is decided against. */
export function Decided({ item }: { item: WorkItem }) {
  const words = item.status === 'decided_against' ? item.reason : item.decided

  return words ? (
    <Part title={DECIDE_TEXT.decided}>
      <p className="text-body break-words text-(--ui-text-secondary)">{words}</p>
      {item.status === 'done' ? <DecidedIn item={item} /> : null}
    </Part>
  ) : null
}

/** The jobs whose start was undone. What they wrote is still where they wrote it, so they are not hidden. */
export function NotUsed({ item }: { item: WorkItem }) {
  const runs = item.runs.filter(run => run.state === 'ended' && !run.used)

  return runs.length > 0 ? (
    <Part title={UNDO_TEXT.notUsedTitle}>
      {runs.map(run => (
        <p className="text-body break-words text-(--ui-text-secondary)" key={run.token}>
          {UNDO_TEXT.notUsed(run.job_id)}
        </p>
      ))}
    </Part>
  ) : null
}
