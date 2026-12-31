/**
 * The question of a ticket that the user has to decide (F39 slice 07), in the place where a ticket with a job has its
 * next run. The answer is kept on the ticket, the ticket is done, and what waited for it moves up.
 */

import { type FormEvent, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'

import { DECIDE_TEXT, refusalWords } from './backlog-words'
import { Choices } from './next-run'
import { answerAsk } from './store'
import { TalkThrough } from './talk-through'
import type { WorkAsk, WorkItem } from './work-types'

export function Decide({ ask, item }: { ask: WorkAsk; item: WorkItem }) {
  const [chosen, setChosen] = useState<null | string>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const button = useRef<HTMLButtonElement>(null)

  // It lost the focus while it was busy.
  useEffect(() => {
    if (failure) {
      button.current?.focus()
    }
  }, [failure])

  const decide = async (event: FormEvent) => {
    event.preventDefault()

    if (busy || !chosen) {
      return
    }

    setBusy(true)
    setFailure(null)

    try {
      await answerAsk(item, ask.id, chosen)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setBusy(false)
  }

  return (
    <section
      aria-labelledby="athena-ticket-decide"
      className="grid min-w-0 content-start gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-ticket-decide"
    >
      <h2 className="text-section text-foreground" id="athena-ticket-decide">
        {DECIDE_TEXT.title}
      </h2>
      <form className="grid min-w-0 gap-4" onSubmit={event => void decide(event)}>
        <Choices
          choices={ask.options.map(({ id, label }) => ({ id, title: label }))}
          chosen={chosen}
          disabled={busy}
          legend={DECIDE_TEXT.legend}
          onChoose={setChosen}
        />
        {failure ? (
          <p className="text-label break-words text-(--status-danger)" role="alert">
            {failure}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || !chosen} ref={button} type="submit">
            {busy ? DECIDE_TEXT.deciding : DECIDE_TEXT.decide}
          </Button>
          <TalkThrough item={item} />
        </div>
        <p className="text-label text-(--ui-text-tertiary)">{DECIDE_TEXT.hint}</p>
      </form>
    </section>
  )
}
