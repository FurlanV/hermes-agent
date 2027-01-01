/**
 * What the user does with a ticket by hand (F39 slice 07), under the dots beside its title: edit it, move it to another
 * group of the backlog, mark it as done, or decide against it with a reason. The plugin decides whether a move may be.
 */

import { useStore } from '@nanostores/react'
import { useId, useRef, useState } from 'react'

import { ActionsMenu, renderActionItem } from '@/components/ui/actions-menu'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { MoreHorizontal } from '@/lib/icons'

import { HpcField } from '../managed/hpc-field'

import { editTicket, moveTicket, type TicketText } from './backlog-store'
import { FORM_TEXT, MOVE_TEXT, refusalWords } from './backlog-words'
import { $projectBoardOn } from './gate'
import { dateText, dayOf, linesOf, MOST_MINUTES, TicketFormDialog } from './ticket-form'
import { activeRun, type WorkItem } from './work-types'

interface HandMove {
  label: string
  to: string
}

const LATER: HandMove = { label: MOVE_TEXT.later, to: 'later' }
const READY: HandMove = { label: MOVE_TEXT.ready, to: 'backlog' }
const DONE: HandMove = { label: MOVE_TEXT.done, to: 'done' }
const OPEN: HandMove = { label: MOVE_TEXT.open, to: 'backlog' }

/** The moves the user makes here, by the status of the ticket. What a job or a question decides is not among them. */
const MOVES: Readonly<Record<string, readonly HandMove[]>> = {
  backlog: [LATER, DONE],
  decided_against: [OPEN],
  done: [OPEN],
  later: [READY, DONE],
  ready: [LATER, DONE]
}

const ADD: HandMove = { label: MOVE_TEXT.board, to: 'todo' }
const TO_DO: HandMove = { label: MOVE_TEXT.toDo, to: 'todo' }

/** Those that the board adds, before the others (slice 14). A start is asked for on the board. */
const BOARD_MOVES: Readonly<Record<string, readonly HandMove[]>> = {
  backlog: [ADD],
  later: [ADD],
  ready: [ADD],
  todo: [READY, LATER, DONE],
  working: [TO_DO, DONE]
}

/** Whether the ticket can be decided against. A stopped job has answers of its own. */
const canDecideAgainst = ({ ask, status }: WorkItem): boolean =>
  ['backlog', 'later', 'ready'].includes(status) || (status === 'needs_you' && ask?.kind === 'decide')

function EditDialog({ item, onClose, text }: { item: WorkItem; onClose: () => void; text: null | TicketText }) {
  // As it was when the dialog opened: only what the user changed is sent.
  const [was] = useState(() => ({
    checks: item.checks,
    checkLines: item.checks.map(check => check.text).join('\n'),
    due: item.due_at ? dateText(item.due_at) : '',
    goal: text?.goal ?? item.goal ?? '',
    minutes: item.minutes ? String(item.minutes) : '',
    onlyMe: item.doer === 'user',
    title: item.title
  }))

  const [title, setTitle] = useState(was.title)
  const [goal, setGoal] = useState(was.goal)
  const [checks, setChecks] = useState(was.checkLines)
  const [minutes, setMinutes] = useState(was.minutes)
  const [due, setDue] = useState(was.due)
  const [onlyMe, setOnlyMe] = useState(was.onlyMe)
  const [checked, setChecked] = useState(false)
  const onlyMeHint = useId()
  const long = minutes.trim() === '' ? null : Number(minutes)
  const date = due.trim() === '' ? null : dayOf(due.trim())

  const wrong = {
    due: date === undefined,
    minutes: long !== null && !(Number.isInteger(long) && long >= 1 && long <= MOST_MINUTES),
    title: !title.trim()
  }

  const save = () => {
    setChecked(true)

    if (wrong.due || wrong.minutes || wrong.title) {
      return null
    }

    // A line that is still there keeps its tick.
    const known = [...was.checks]

    const lines = linesOf(checks).map(line => {
      const at = known.findIndex(check => check.text === line)

      return at < 0 ? { text: line } : { id: known.splice(at, 1)[0]!.id, text: line }
    })

    const edit = {
      ...(title.trim() === was.title ? {} : { title }),
      ...(goal.trim() === was.goal.trim() ? {} : { goal }),
      ...(checks === was.checkLines ? {} : { checks: lines }),
      ...(minutes.trim() === was.minutes ? {} : { minutes: long }),
      ...(due.trim() === was.due ? {} : { due_at: date }),
      ...(onlyMe === was.onlyMe ? {} : { doer: onlyMe ? ('user' as const) : ('both' as const) })
    }

    return Object.keys(edit).length > 0 ? editTicket(item, edit) : Promise.resolve()
  }

  return (
    <TicketFormDialog onClose={onClose} onSubmit={save} submit={FORM_TEXT.save} title={FORM_TEXT.editTitle}>
      {busy => (
        <>
          <HpcField
            disabled={busy}
            label={FORM_TEXT.task}
            name="athena-ticket-title"
            onChange={setTitle}
            problem={checked && wrong.title ? FORM_TEXT.titleProblem : null}
            required
            value={title}
          />
          <HpcField
            disabled={busy}
            hint={item.file ? FORM_TEXT.goalHint : undefined}
            label={FORM_TEXT.goal}
            lines
            name="athena-ticket-goal"
            onChange={setGoal}
            optional
            value={goal}
          />
          <HpcField
            disabled={busy}
            hint={FORM_TEXT.checksHint}
            label={FORM_TEXT.checks}
            lines
            name="athena-ticket-checks"
            onChange={setChecks}
            optional
            value={checks}
          />
          <HpcField
            disabled={busy}
            hint={FORM_TEXT.minutesHint}
            label={FORM_TEXT.minutes}
            name="athena-ticket-minutes"
            onChange={setMinutes}
            optional
            problem={checked && wrong.minutes ? FORM_TEXT.minutesProblem(MOST_MINUTES) : null}
            value={minutes}
            width="name"
          />
          <HpcField
            disabled={busy}
            hint={FORM_TEXT.dueHint}
            label={FORM_TEXT.due}
            name="athena-ticket-due"
            onChange={setDue}
            optional
            problem={checked && wrong.due ? FORM_TEXT.dueProblem : null}
            value={due}
            width="name"
          />
          <label className="flex items-start gap-2.5 text-body text-foreground">
            <Checkbox
              aria-describedby={onlyMeHint}
              checked={onlyMe}
              disabled={busy}
              onCheckedChange={value => setOnlyMe(value === true)}
            />
            <span className="grid min-w-0">
              {FORM_TEXT.onlyMe}
              <span className="text-label text-(--ui-text-tertiary)" id={onlyMeHint}>
                {FORM_TEXT.onlyMeHint}
              </span>
            </span>
          </label>
        </>
      )}
    </TicketFormDialog>
  )
}

function AgainstDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [checked, setChecked] = useState(false)

  return (
    <TicketFormDialog
      onClose={onClose}
      onSubmit={() => {
        setChecked(true)

        return reason.trim() ? moveTicket(item, 'decided_against', reason.trim()) : null
      }}
      submit={MOVE_TEXT.againstConfirm}
      title={MOVE_TEXT.againstTitle(item.title)}
    >
      {busy => (
        <HpcField
          disabled={busy}
          hint={MOVE_TEXT.againstReasonHint}
          label={MOVE_TEXT.againstReason}
          name="athena-ticket-reason"
          onChange={setReason}
          problem={checked && !reason.trim() ? MOVE_TEXT.againstReasonProblem : null}
          required
          value={reason}
        />
      )}
    </TicketFormDialog>
  )
}

export function TicketActions({
  item,
  onFailure,
  text
}: {
  item: WorkItem
  onFailure: (words: null | string) => void
  text: null | TicketText
}) {
  const [dialog, setDialog] = useState<'against' | 'edit' | null>(null)
  const dots = useRef<HTMLButtonElement>(null)
  // A job that is not over decides what comes next.
  const running = activeRun(item) !== null
  const board = useStore($projectBoardOn)
  const byHand = [...((board && BOARD_MOVES[item.status]) || []), ...(MOVES[item.status] ?? [])]

  const close = () => {
    setDialog(null)
    dots.current?.focus()
  }

  const move = async (to: string) => {
    onFailure(null)

    try {
      await moveTicket(item, to)
    } catch (error) {
      onFailure(refusalWords(error))
    }
  }

  return (
    <>
      <ActionsMenu
        ariaLabel={MOVE_TEXT.actions}
        items={kit => (
          <>
            {renderActionItem(kit, { label: MOVE_TEXT.edit, onSelect: () => setDialog('edit') })}
            {running
              ? null
              : byHand.map(({ label, to }) => renderActionItem(kit, { label, onSelect: () => void move(to) }))}
            {!running && canDecideAgainst(item)
              ? renderActionItem(kit, { label: MOVE_TEXT.against, onSelect: () => setDialog('against') })
              : null}
          </>
        )}
      >
        <Button
          aria-label={MOVE_TEXT.actions}
          className="self-center text-(--ui-text-tertiary)"
          ref={dots}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </ActionsMenu>
      {dialog === 'edit' ? <EditDialog item={item} onClose={close} text={text} /> : null}
      {dialog === 'against' ? <AgainstDialog item={item} onClose={close} /> : null}
    </>
  )
}
