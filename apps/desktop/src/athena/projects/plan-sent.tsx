/**
 * Where a plan's texts go (F39 slice 09). Before: which model gets the ticket and files of the project, beside each
 * button that starts a plan. Afterwards: each file that was sent, also when there is no plan in the end.
 */

import { useStore } from '@nanostores/react'

import { $planningOn } from './gate'
import { useProjectLevel } from './level'
import { useModelWords } from './model-words'
import type { AskedBefore, SentFile } from './plan-store'
import { PLAN_TEXT, SENT_TEXT, sentWords } from './plan-words'
import { $planningModel, $planningUses } from './store'
import type { WorkItem, WorkPlan } from './work-types'

const NOTE = 'text-label break-words text-(--ui-text-tertiary)'

/** A model by the administrator's name for it and where it runs. One that is not on the role's list any more keeps its
 *  id. */
export const usePlanModelWords = (id: null | string): string => useModelWords(id) ?? id ?? SENT_TEXT.someModel

/** The model a plan would be sent to now, in words; null when none is chosen, or the row is off. */
export function usePlanModel(): null | string {
  const on = useStore($planningOn)
  const chosen = useStore($planningModel)
  const words = usePlanModelWords(useStore($planningUses))

  return on && chosen ? words : null
}

/** Beside a list of buttons that start a plan. */
export function SendsNote({ id }: { id?: string }) {
  const model = usePlanModel()

  return model ? (
    <p className={NOTE} data-testid="athena-plan-sends" id={id}>
      {SENT_TEXT.planThis(model)}
    </p>
  ) : null
}

/** Beside Keep, where a kept suggestion is planned by itself. One that is merged is not. */
export function KeepSendsNote({ waiting }: { waiting: readonly WorkItem[] }) {
  const model = usePlanModel()
  const kept = waiting.find(({ overlaps }) => !overlaps)
  const { view } = useProjectLevel(kept?.project_id ?? '')

  return model && kept && view?.level !== 'suggests' ? (
    <p className={NOTE} data-testid="athena-keep-sends">
      {SENT_TEXT.keep(model)}
    </p>
  ) : null
}

/** Beside what makes a next version. */
export function NextSendsNote() {
  const model = usePlanModel()

  return model ? <p className={NOTE}>{SENT_TEXT.next(model)}</p> : null
}

const SentFiles = ({ files }: { files: readonly SentFile[] }) =>
  files.length > 0 ? (
    <ul aria-label={PLAN_TEXT.sentFiles} className="grid list-disc gap-0.5 pl-4">
      {files.map(({ path, what }) => (
        <li className="break-words" key={path}>
          {`${path}: ${sentWords(what)}`}
        </li>
      ))}
    </ul>
  ) : null

/** What a model got that was asked first and did not answer. */
export function SentFirst({ asked: { model, sent } }: { asked: AskedBefore }) {
  const words = usePlanModelWords(model)

  return (
    <div data-testid="athena-plan-asked-before">
      <p>{sent.length > 0 ? SENT_TEXT.askedWith(words) : SENT_TEXT.asked(words)}</p>
      <SentFiles files={sent} />
    </div>
  )
}

/** What had been sent for a plan that was stopped or that failed. */
export function SentBefore({ failed }: { failed: NonNullable<WorkPlan['failed']> }) {
  const model = usePlanModelWords(failed.model)

  return (
    <div className={NOTE} data-testid="athena-plan-sent">
      {failed.model === null ? (
        <p>{SENT_TEXT.nothing}</p>
      ) : (
        <>
          <p>{failed.sent.length > 0 ? SENT_TEXT.before(model) : SENT_TEXT.onlyTicket(model)}</p>
          <SentFiles files={failed.sent} />
        </>
      )}
      {failed.asked_before?.map(asked => <SentFirst asked={asked} key={asked.model} />)}
    </div>
  )
}
