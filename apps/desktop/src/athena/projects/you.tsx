/**
 * "You" on a project's Overview (F39 slice 06): what only the user can do, in the plugin's order (order.py), as much of
 * it as fits the time they chose.
 *
 * The rows are a list of kinds, `ROWS`: a kind of the plugin's `order.KINDS` has its row here. One that has none opens
 * its ticket. What a row says about its place comes from the plugin (`why`).
 *
 * An answer shows at once, and is taken back when the plugin refused it. A job is another thing: it is said to be
 * submitted once main has said so. An answered row stays where it is, as one line with Undo.
 *
 * The Inbox (inbox.tsx, slice 20) shows the rows of all projects with the same parts: `useDayRows`, `DayRowsHead` and
 * `DayRows`.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'

import { $expeditionLevel } from '../managed/expedition-view'
import { $hpcConnection } from '../managed/hpc-connection'

import { BACKLOG_TAB, pageParams } from './address'
import { named, refusalWords } from './backlog-words'
import { aboutWords, asSaid, DAY_TEXT, decidedWords, fixLabel, rerunWords, timeName, whyWords } from './day-words'
import { FOREIGN_MINE, ForeignAnswers } from './foreign-job'
import { FOREIGN_TEXT, foreignWords } from './foreign-words'
import { usableFixes } from './next-run'
import { PLAN_TEXT, planLine } from './plan-words'
import { Refusal } from './refusal'
import { asksOfPlan } from './slice-words'
import { answerAsk, submitRun } from './store'
import { SUGGESTION_TEXT } from './suggestion-words'
import { refreshAnswered } from './summary'
import { TalkThrough } from './talk-through'
import { UndoAnswer } from './undo-answer'
import { NEEDS_YOU_TEXT, submitRefusal, unsettledWords } from './words'
import {
  activeRun,
  type DayRow,
  endedRun,
  isUnsettledRun,
  type ProjectDay,
  type SubmitRefusal,
  type WorkFix,
  type WorkItem
} from './work-types'

/** What the user did in a row, until the plugin has it. */
interface Answering {
  /** Why it was taken back. */
  failure: null | string
  /** What shows meanwhile; null when nothing is on its way. */
  words: null | string
}

interface RowProps {
  failure: null | string
  /** The row's ticket; undefined for a row that stands for something else (`item_id` null). */
  item: undefined | WorkItem
  onAnswering: (now: Answering) => void
  /** `plan`: at its plan. */
  onOpen: (ticket: string, plan?: boolean) => void
  row: DayRow
}

type TicketRowProps = RowProps & { item: WorkItem }

/** A row that waits: what it is about, how long it takes, why it is here, and what the user can do. */
function OpenRow({
  children,
  title,
  words,
  row
}: {
  children: ReactNode
  row: DayRow
  title: string
  /** Each a sentence or two. */
  words: readonly (null | string | undefined)[]
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="min-w-0 text-body font-medium break-words text-foreground">{title}</h3>
        <span className="shrink-0 text-label text-(--ui-text-tertiary)">{aboutWords(row.minutes)}</span>
      </div>
      <p className="max-w-prose text-label break-words text-(--ui-text-secondary)">{words.filter(Boolean).join(' ')}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">{children}</div>
    </>
  )
}

/** The way to the ticket: a link beside the answers, or the row's only button. */
function OpenTicket({
  item,
  label,
  link = false,
  onOpen
}: Pick<TicketRowProps, 'item' | 'onOpen'> & { label: string; link?: boolean }) {
  return (
    <Button
      aria-label={NEEDS_YOU_TEXT.label(label, item.title)}
      className={link ? 'text-label font-normal text-primary hover:text-primary' : undefined}
      data-ticket={item.id}
      onClick={() => onOpen(item.id)}
      size="sm"
      type="button"
      variant={link ? 'ghost' : 'outline'}
    >
      {label}
    </Button>
  )
}

const happenedWords = ({ happened }: WorkItem): null | string => happened && `${happened.words}.`

const Failure = ({ children }: { children: string }) => (
  <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
    {children}
  </p>
)

/** The answer to the question of a row, shown at once. */
function useAnswer({ item, onAnswering }: Pick<TicketRowProps, 'item' | 'onAnswering'>) {
  return async (id: string, label: string) => {
    onAnswering({ failure: null, words: `Decided: ${label}` })

    try {
      await answerAsk(item, item.ask!.id, id)
      // What waited for it is another ticket, and the order is new.
      await refreshAnswered(item.project_id)
      onAnswering({ failure: null, words: null })
    } catch (error) {
      onAnswering({ failure: refusalWords(error), words: null })
    }
  }
}

/** `about`: the question does not say which ticket it is of. */
function DecideRow({ about = false, failure, item, onAnswering, onOpen, row }: TicketRowProps & { about?: boolean }) {
  const { ask } = item
  const question = ask?.question ?? item.title
  const answer = useAnswer({ item, onAnswering })

  return (
    <OpenRow
      row={row}
      title={about ? item.title : question}
      words={[about ? question : null, whyWords(row.why, item.unblocks)]}
    >
      {ask?.options.map(({ id, label }) => (
        <Button key={id} onClick={() => void answer(id, label)} size="sm" type="button" variant="outline">
          {label}
        </Button>
      ))}
      <TalkThrough item={item} />
      <OpenTicket item={item} label={DAY_TEXT.open} link onOpen={onOpen} />
      {failure ? <Failure>{failure}</Failure> : null}
    </OpenRow>
  )
}

/** A job that was not started from here (slice 22): whose it is, and what is known of it to tell. */
function ForeignRow(props: TicketRowProps) {
  const { failure, item, onOpen, row } = props
  const { ask, foreign_job: job } = item
  const answer = useAnswer(props)

  if (!ask || !job) {
    return <TaskRow {...props} />
  }

  return (
    <OpenRow row={row} title={ask.question} words={foreignWords(job)}>
      <ForeignAnswers item={item} job={job} onMine={() => void answer(FOREIGN_MINE, FOREIGN_TEXT.mine)} />
      <OpenTicket item={item} label={DAY_TEXT.open} link onOpen={onOpen} />
      {failure ? <Failure>{failure}</Failure> : null}
    </OpenRow>
  )
}

function FixRow({ item: now, onAnswering, onOpen, row }: TicketRowProps) {
  /** The ticket as it was when a Submit was sent: a run is written down before main has answered. */
  const [sent, setSent] = useState<null | WorkItem>(null)
  const [refusal, setRefusal] = useState<null | SubmitRefusal>(null)
  const { state } = useStore($hpcConnection)
  const item = sent ?? now
  const run = activeRun(item)
  const last = endedRun(item)
  // Where the role may only read, the ticket says why nothing is submitted.
  const reads = useStore($expeditionLevel) === 'read' && last?.place === 'expedition'
  const fixes = last && !run && !reads ? usableFixes(item.fixes) : []

  // Once connected there is nothing left to do about "not connected" but to submit.
  useEffect(() => {
    if (state === 'connected') {
      setRefusal(before => (before && submitRefusal(before).action === 'connect' ? null : before))
    }
  }, [state])

  // The script the user was told of, as on the ticket: the next press submits that one.
  const changed = refusal?.status === 'script_changed' ? { scriptSha256: refusal.sha256 } : {}

  const submit = async (fix: WorkFix) => {
    setSent(now)
    setRefusal(null)

    const result = await submitRun({
      item: item.id,
      previous: last!.token,
      project: item.project_id,
      values: fix.values,
      ...changed
    })

    if (result.status === 'submitted') {
      onAnswering({ failure: null, words: `Decided: ${asSaid(fixLabel(item, fix))}` })
    } else {
      setRefusal(result)
    }

    await refreshAnswered(item.project_id)
    setSent(null)
    onAnswering({ failure: null, words: null })
  }

  return (
    <OpenRow
      row={row}
      title={run ? item.title : (item.ask?.question ?? item.title)}
      words={[
        isUnsettledRun(run) ? `${unsettledWords(run)}.` : happenedWords(item),
        rerunWords(item, fixes),
        whyWords(row.why, item.unblocks)
      ]}
    >
      {fixes.map((fix, at) => (
        <Button
          disabled={sent !== null}
          key={fix.id}
          onClick={() => void submit(fix)}
          size="sm"
          type="button"
          variant={at === 0 ? 'default' : 'outline'}
        >
          {sent && fixes.length === 1
            ? DAY_TEXT.sending
            : `${fixLabel(item, fix)}${refusal?.status === 'script_changed' ? DAY_TEXT.withChanged : ''}`}
        </Button>
      ))}
      <OpenTicket item={item} label={DAY_TEXT.see} link={fixes.length > 0} onOpen={onOpen} />
      {refusal && last ? (
        <div className="basis-full">
          <Refusal item={item} onSettled={() => setRefusal(null)} refusal={refusal} run={last} />
        </div>
      ) : null}
    </OpenRow>
  )
}

/** A job Athena proposes (slice 05): what it asks for is on its ticket, with the Submit. */
function StartRow({ item, onOpen, row }: TicketRowProps) {
  return (
    <OpenRow
      row={row}
      title={item.ask?.question ?? item.title}
      words={[item.fixes[0]?.text, whyWords(row.why, item.unblocks)]}
    >
      <OpenTicket item={item} label={NEEDS_YOU_TEXT.start} onOpen={onOpen} />
    </OpenRow>
  )
}

function CheckRow({ item, onOpen, row }: TicketRowProps) {
  return (
    <OpenRow
      row={row}
      title={item.ask?.question ?? item.title}
      words={[happenedWords(item), whyWords(row.why, item.unblocks)]}
    >
      <OpenTicket item={item} label={DAY_TEXT.check} onOpen={onOpen} />
    </OpenRow>
  )
}

/** A slice of a plan that waits for the user (slice 11): they answer on the plan's page, beside what it made. */
function SliceRow({ item, onOpen, row }: TicketRowProps) {
  const checks = item.ask?.options.some(({ id }) => id === 'passed')

  return (
    <OpenRow
      row={row}
      title={item.ask?.question ?? item.title}
      words={[`${named(item)}.`, item.ask?.kind === 'fix' ? happenedWords(item) : null, whyWords(row.why, item.unblocks)]}
    >
      <OpenTicket item={item} label={checks ? DAY_TEXT.check : PLAN_TEXT.open} onOpen={ticket => onOpen(ticket, true)} />
    </OpenRow>
  )
}

/** A plan that waits for the user's answer (slice 09), which they give on its page. */
function ReviewRow({ item, onOpen, row }: TicketRowProps) {
  return (
    <OpenRow row={row} title={item.title} words={[`${planLine(item) ?? PLAN_TEXT.toReview}.`, whyWords(row.why, item.unblocks)]}>
      <OpenTicket item={item} label={PLAN_TEXT.review} onOpen={ticket => onOpen(ticket, true)} />
    </OpenRow>
  )
}

function TaskRow({ item, onOpen, row }: TicketRowProps) {
  return (
    <OpenRow row={row} title={item.title} words={[whyWords(row.why, item.unblocks)]}>
      <OpenTicket item={item} label={DAY_TEXT.open} onOpen={onOpen} />
    </OpenRow>
  )
}

/** The tasks Athena picked up from chats (slice 08): one row for all of them, sorted on the Backlog tab. */
function SuggestionsRow({ row }: RowProps) {
  const [, setParams] = useSearchParams()

  return (
    <OpenRow row={row} title={SUGGESTION_TEXT.sort(row.count ?? 0)} words={[whyWords(row.why)]}>
      <Button
        onClick={() => setParams(now => pageParams(now.get('id') ?? '', BACKLOG_TAB))}
        size="sm"
        type="button"
        variant="outline"
      >
        {SUGGESTION_TEXT.open}
      </Button>
    </OpenRow>
  )
}

const ofTicket =
  (Row: (props: TicketRowProps) => ReactNode) =>
  ({ item, ...props }: RowProps): ReactNode =>
    item ? <Row {...props} item={item} /> : null

const OPENS_TICKET = ofTicket(TaskRow)

/** The row of each kind of the plugin's list. Any other kind opens its ticket. */
const ROWS: Readonly<Record<string, (props: RowProps) => ReactNode>> = {
  check: ofTicket(CheckRow),
  decide: ofTicket(DecideRow),
  // The job of a slice goes on from the plan: there the slice is started again first.
  fix: ofTicket(props => (asksOfPlan(props.item) ? <SliceRow {...props} /> : <FixRow {...props} />)),
  foreign_job: ofTicket(ForeignRow),
  move: ofTicket(props => <DecideRow {...props} about />),
  review: ofTicket(ReviewRow),
  slice: ofTicket(SliceRow),
  start: ofTicket(StartRow),
  suggestions: SuggestionsRow
}

function AnsweredRow({ item, words }: { item: WorkItem; words: null | string }) {
  const { undo } = item

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <p className="min-w-0 flex-[1_1_12rem] text-body break-words text-(--ui-text-secondary)">
        {words ?? (undo ? decidedWords(item, undo) : null)}
        <span className="block text-label text-(--ui-text-tertiary)">{item.title}</span>
      </p>
      <UndoAnswer busy={words !== null} item={item} />
    </div>
  )
}

/**
 * What the user clicked in a row is gone once it is done: the focus goes to the first button the row has then. Returns
 * what tells it which row was clicked.
 */
function useKeptFocus(list: { current: HTMLUListElement | null }): (row: string) => void {
  /** None or one. */
  const clicked = useRef(new Set<string>())

  useEffect(() => {
    if (clicked.current.size === 0 || document.activeElement !== document.body) {
      return
    }

    const row = [...(list.current?.children ?? [])].find(
      child => child instanceof HTMLElement && clicked.current.has(child.dataset.row ?? '')
    )

    const button = row?.querySelector<HTMLElement>('button:not(:disabled)')

    if (button) {
      clicked.current.clear()
      button.focus()
    }
  })

  return row => {
    clicked.current.clear()
    clicked.current.add(row)
  }
}

export interface ShownRow {
  answered: boolean
  item: undefined | WorkItem
  row: DayRow
  sent: Answering
}

const AT_REST: Answering = { failure: null, words: null }

type SetAnswering = (row: DayRow, now: Answering) => void

/** The rows with their tickets and with what the user is doing in each, and how a row tells of it. */
export function useDayRows(rows: readonly DayRow[], items: readonly WorkItem[]): [ShownRow[], SetAnswering] {
  const [answering, setAnswering] = useState<Readonly<Record<string, Answering>>>({})

  const shown = rows.flatMap((row): ShownRow[] => {
    const item = items.find(({ id }) => id === row.item_id)
    const sent = answering[row.id] ?? AT_REST

    // The ticket can be ahead of the list: an undo moves it first.
    const answered = sent.words !== null || (row.answered && item?.status !== 'needs_you' && item?.status !== 'plan_review')

    // A ticket that is gone has no row, nor has a kind this app does not know and that names no ticket.
    return item || (row.item_id === null && Object.hasOwn(ROWS, row.kind)) ? [{ answered, item, row, sent }] : []
  })

  return [shown, (row, now) => setAnswering(current => ({ ...current, [row.id]: now }))]
}

/** The heading of the rows, with how long those that wait take together. */
export function DayRowsHead({ id, rows, title }: { id: string; rows: readonly ShownRow[]; title: string }) {
  const minutes = rows.reduce((sum, { answered, row }) => sum + (answered ? 0 : row.minutes), 0)

  return (
    <div className="flex min-h-6 items-center justify-between gap-2 pb-1.5">
      <h2 className="text-section text-foreground" id={id}>
        {title}
      </h2>
      <span className="text-label text-(--ui-text-tertiary)" data-testid="athena-you-total" role="status">
        {minutes > 0 ? NEEDS_YOU_TEXT.total(minutes) : ''}
      </span>
    </div>
  )
}

interface DayRowsProps {
  /** What stands above a row, such as its project. */
  above?: (item: WorkItem) => ReactNode
  onAnswering: SetAnswering
  onOpen: RowProps['onOpen']
  rows: readonly ShownRow[]
}

export function DayRows({ above, onAnswering, onOpen, rows }: DayRowsProps) {
  const list = useRef<HTMLUListElement>(null)
  const clicked = useKeptFocus(list)

  return (
    <ul className="border-b border-(--ui-stroke-tertiary)" ref={list}>
      {rows.map(({ answered, item, row, sent }) => {
        const Row = ROWS[row.kind] ?? OPENS_TICKET

        return (
          <li
            className="grid gap-1 border-t border-(--ui-stroke-tertiary) py-3.5"
            data-row={row.id}
            data-testid="athena-you-row"
            key={row.id}
            onClickCapture={() => clicked(row.id)}
          >
            {item ? above?.(item) : null}
            {answered && item ? (
              <AnsweredRow item={item} words={sent.words} />
            ) : (
              <Row
                failure={sent.failure}
                item={item}
                onAnswering={now => onAnswering(row, now)}
                onOpen={onOpen}
                row={row}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** What is under the rows: that nothing is left, that nothing fits, or how many take longer. */
function Rest({ day, later, open, shown, time }: { day: ProjectDay; later: number[]; open: number; shown: number; time: number }) {
  const name = timeName(day.times, time).toLowerCase()

  return (
    <>
      {open > 0 ? null : (
        <p className="pt-3 text-body text-(--ui-text-secondary)">
          {shown > 0
            ? DAY_TEXT.allDone
            : later.length > 0
              ? DAY_TEXT.noFits(name, Math.min(...later))
              : DAY_TEXT.nothing}
        </p>
      )}
      {later.length > 0 && shown > 0 ? (
        <p className="pt-2.5 text-label text-(--ui-text-tertiary)">{DAY_TEXT.takeLonger(later.length)}</p>
      ) : null}
    </>
  )
}

/** The list for a time. `time`: which of `day.times`. */
export function You({
  day,
  items,
  onOpen,
  time
}: {
  day: ProjectDay
  items: readonly WorkItem[]
  onOpen: RowProps['onOpen']
  time: number
}) {
  const [all, onAnswering] = useDayRows(day.rows, items)
  const shown = all.filter(({ answered, row }) => answered || (row.fits !== null && row.fits <= time))
  const later = all.filter(one => !shown.includes(one))

  return (
    <section aria-labelledby="athena-you" data-testid="athena-you">
      <DayRowsHead id="athena-you" rows={shown} title={DAY_TEXT.you} />
      <DayRows onAnswering={onAnswering} onOpen={onOpen} rows={shown} />
      <Rest
        day={day}
        later={later.map(({ row }) => row.minutes)}
        open={shown.filter(({ answered }) => !answered).length}
        shown={shown.length}
        time={time}
      />
    </section>
  )
}
