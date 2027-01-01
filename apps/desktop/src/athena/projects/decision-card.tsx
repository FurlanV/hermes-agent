/**
 * The card of a decision made in a chat (F39 slice 16), under the message in which Athena handed it over. It asks first:
 * nothing is saved until the user presses "Save as decided". Then it says what was saved and what that changed, and has
 * Undo. After an Undo the card stays, says what waits again, and has "Save as decided" again.
 *
 * The card shows the ticket as it is now and not as it was then, so it says the same in every window and next to the
 * Overview: an Undo made elsewhere reopens this card too. Athena saves by itself only where the managed key
 * `decisions_ask_first` is false.
 */

import { useAuiState } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { Button } from '@/components/ui/button'
import { requestRoute } from '@/store/recovery-requests'

import { projectPagePath, ticketPath } from './address'
import { refusalWords } from './backlog-words'
import { type DecisionCall, decisionCallOf } from './decision-calls'
import { DECISION_TEXT, reopenedWords, savedWords, TALK_TEXT } from './decision-words'
import { $suggestionsOn } from './gate'
import { answerAsk, useProjectWork } from './store'
import { refreshAnswered } from './summary'
import { UndoAnswer } from './undo-answer'
import type { WorkItem } from './work-types'

const LINK = 'text-label text-primary hover:text-primary'

/** The question of the call is open: the user can still settle it with the words they said. */
function SaveAsDecided({ call, item }: { call: DecisionCall; item: WorkItem }) {
  const chat = useStore(useSessionView().$storedId)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)

  const save = async () => {
    setBusy(true)
    setFailure(null)

    try {
      await answerAsk(item, call.ask, call.answer, { message: call.message, quote: call.quote, session_id: chat ?? '' })
      // What waited for it is another ticket.
      await refreshAnswered(item.project_id)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setBusy(false)
  }

  return (
    <>
      <Button className={LINK} disabled={busy} onClick={() => void save()} size="xs" type="button" variant="ghost">
        {busy ? DECISION_TEXT.saving : DECISION_TEXT.save}
      </Button>
      {failure ? (
        <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
    </>
  )
}

const Open = ({ children, path }: { children: string; path: string }) => (
  <Button className={LINK} onClick={() => requestRoute(path)} size="xs" type="button" variant="ghost">
    {children}
  </Button>
)

interface Said {
  actions?: ReactNode
  text: string
  title: string
}

/** What the card says of the ticket as it is now. */
function said(call: DecisionCall, item: undefined | WorkItem): Said {
  if (!item) {
    return { text: DECISION_TEXT.gone, title: DECISION_TEXT.otherTitle }
  }

  const { ask, decision } = item
  const mine = decision?.ask === call.ask && decision.message === call.message ? decision : null
  const open = ask?.id === call.ask

  if (mine && !mine.undone && item.status === 'done') {
    return {
      actions: (
        <>
          {item.undo?.event_id === mine.event_id ? <UndoAnswer item={item} /> : null}
          {mine.brief === 'full' ? <Open path={projectPagePath(call.project)}>{DECISION_TEXT.brief}</Open> : null}
        </>
      ),
      text: savedWords(mine),
      title: DECISION_TEXT.saved(mine.label)
    }
  }

  if (open && (mine || !call.saved)) {
    const label = ask.options.find(({ id }) => id === call.answer)?.label ?? ''

    return {
      actions: <SaveAsDecided call={call} item={item} />,
      text: mine ? reopenedWords(mine, item) : DECISION_TEXT.asksWhy,
      title: mine ? DECISION_TEXT.reopened : DECISION_TEXT.asks(label)
    }
  }

  return {
    actions: <Open path={ticketPath(call.project, item.id)}>{TALK_TEXT.openTicket}</Open>,
    text: open ? DECISION_TEXT.open : DECISION_TEXT.other(item.status === 'done' ? item.decided : null),
    title: DECISION_TEXT.otherTitle
  }
}

function DecisionCard({ call }: { call: DecisionCall }) {
  const id = useId()
  const card = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const { items } = useProjectWork(call.project)

  // The button that was pressed is gone once it did its work: the focus goes to the one that takes its place.
  // eslint-disable-next-line no-restricted-syntax -- a press that was answered, not a mirrored atom
  useEffect(() => {
    const next = card.current?.querySelector<HTMLElement>('button:not(:disabled)')

    if (pressed.current && next && document.activeElement === document.body) {
      pressed.current = false
      next.focus()
    }
  })

  // Nothing is said of a ticket before it was read.
  if (!items) {
    return null
  }

  const { actions, text, title } = said(
    call,
    items.find(item => item.id === call.ticket)
  )

  return (
    <div
      aria-labelledby={id}
      className="mt-1 grid max-w-155 gap-1.5 rounded-xl border border-(--ui-stroke-tertiary) px-4 py-3.5"
      data-testid="athena-decision"
      onClickCapture={() => {
        pressed.current = true
      }}
      ref={card}
      role="group"
    >
      <div className="grid gap-1.5" role="status">
        <p className="text-body font-medium break-words text-foreground" id={id}>
          {title}
        </p>
        <p className="text-label break-words text-(--ui-text-secondary)">{text}</p>
      </div>
      {actions ? (
        <div className="-ml-2 flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 [&>p]:pl-2">{actions}</div>
      ) : null}
    </div>
  )
}

/** The decisions of this message. With row F39b off there is no card, and the tickets are not asked for. */
export function DecisionCards() {
  const on = useStore($suggestionsOn)

  // One text for all of them: the message streams, and a card is drawn again only for what is about it.
  const calls = useAuiState(({ message }) => {
    const all = on
      ? message.parts.flatMap(part => {
          const call = part.type === 'tool-call' ? decisionCallOf(part) : null

          return call ? [call] : []
        })
      : []

    return all.length > 0 ? JSON.stringify(all) : ''
  })

  return calls
    ? (JSON.parse(calls) as DecisionCall[]).map(call => <DecisionCard call={call} key={`${call.ask} ${call.message}`} />)
    : null
}
