/** A ticket by hand (F39 slice 07): something to do, or a question with the answers to choose from. */

import { useId, useState } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { SegmentedControl } from '@/components/ui/segmented-control'

import { HpcField } from '../managed/hpc-field'

import { addTicket } from './backlog-store'
import { FORM_TEXT, KINDS } from './backlog-words'
import { linesOf, TicketFormDialog } from './ticket-form'
import { type Wait, waitProblem, WaitsForField } from './waits-for'
import type { WorkItem } from './work-types'

export function AddTicketDialog({
  items,
  onAdded,
  onClose,
  projectId
}: {
  /** The project's tickets, for what this one waits for. */
  items: readonly WorkItem[]
  onAdded: (item: WorkItem) => void
  onClose: () => void
  projectId: string
}) {
  const later = useId()
  const [kind, setKind] = useState<(typeof KINDS)[number]['id']>('task')
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [checks, setChecks] = useState('')
  const [answers, setAnswers] = useState('')
  const [wait, setWait] = useState<Wait>(null)
  const [isLater, setIsLater] = useState(false)
  /** Problems are said once Add was pressed, and follow what is typed from then on. */
  const [checked, setChecked] = useState(false)
  const question = kind === 'question'
  const choices = linesOf(answers)

  const problems = {
    answers: question && new Set(choices).size < Math.max(2, choices.length) ? FORM_TEXT.answersProblem : null,
    title: title.trim() ? null : question ? FORM_TEXT.questionProblem : FORM_TEXT.titleProblem,
    wait: question ? null : waitProblem(wait)
  }

  const add = () => {
    setChecked(true)

    if (Object.values(problems).some(Boolean)) {
      return null
    }

    return addTicket(projectId, {
      title,
      ...(goal.trim() ? { goal } : {}),
      ...(question
        ? { answers: choices }
        : {
            checks: linesOf(checks),
            later: isLater,
            ...(wait === null ? {} : 'outside' in wait ? wait : { waits_for: [wait.waits_for] })
          })
    }).then(onAdded)
  }

  return (
    <TicketFormDialog onClose={onClose} onSubmit={add} submit={FORM_TEXT.add} title={FORM_TEXT.addTitle}>
      {busy => (
        <>
          <div aria-label={FORM_TEXT.kind} role="group">
            <SegmentedControl disabled={busy} onChange={setKind} options={KINDS} value={kind} />
          </div>
          <HpcField
            disabled={busy}
            label={question ? FORM_TEXT.question : FORM_TEXT.task}
            name="athena-ticket-title"
            onChange={setTitle}
            problem={checked ? problems.title : null}
            required
            value={title}
          />
          {question ? (
            <HpcField
              disabled={busy}
              hint={FORM_TEXT.answersHint}
              label={FORM_TEXT.answers}
              lines
              name="athena-ticket-answers"
              onChange={setAnswers}
              problem={checked ? problems.answers : null}
              required
              value={answers}
            />
          ) : null}
          <HpcField
            disabled={busy}
            label={FORM_TEXT.goal}
            lines
            name="athena-ticket-goal"
            onChange={setGoal}
            optional
            value={goal}
          />
          {question ? null : (
            <>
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
              <WaitsForField
                disabled={busy}
                items={items}
                label={FORM_TEXT.waitsFor}
                onChange={setWait}
                problem={checked ? problems.wait : null}
                value={wait}
              />
              <div className="flex items-center gap-2.5">
                <Checkbox
                  checked={isLater}
                  disabled={busy}
                  id={later}
                  onCheckedChange={value => setIsLater(value === true)}
                />
                <label className="text-body text-foreground" htmlFor={later}>
                  {FORM_TEXT.later}
                </label>
              </div>
            </>
          )}
        </>
      )}
    </TicketFormDialog>
  )
}
