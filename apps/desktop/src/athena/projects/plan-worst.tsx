/**
 * The worst case of a slice as the user types it (F39 slice 09): the rules and the words are those of the job dialog
 * (hpc-job-dialog.tsx). Only a slice on the HPC asks for more than a time.
 */

import { useId, useState } from 'react'

import { Checkbox } from '@/components/ui/checkbox'

import {
  HPC_JOB_LIMITS,
  hpcJobMemory,
  hpcJobMemoryText,
  type HpcJobProblem,
  hpcJobTime,
  hpcJobTimeText
} from '../../../electron/athena/hpc-job-types'
import { HpcField } from '../managed/hpc-field'
import { HPC_JOB_PROBLEMS } from '../managed/hpc-job-dialog'

import { type Plan, type PlanSlice, setWorst, type SlicePlace, type Worst } from './plan-store'
import { WORST_TEXT } from './plan-words'
import { TicketFormDialog } from './ticket-form'
import type { WorkItem } from './work-types'

type WorstField = keyof Worst
export type WorstTexts = Record<WorstField, string>

const FIELDS: readonly { field: WorstField; hint?: string; label: string }[] = [
  { field: 'minutes', hint: WORST_TEXT.timeHint, label: WORST_TEXT.time },
  { field: 'memory_mb', hint: WORST_TEXT.memoryHint, label: WORST_TEXT.memory },
  { field: 'cpus', label: WORST_TEXT.cpus },
  { field: 'gpus', hint: WORST_TEXT.gpusHint, label: WORST_TEXT.gpus }
]

const fieldsOf = (place: SlicePlace) => FIELDS.filter(({ field }) => place === 'hpc' || field === 'minutes')

export const NO_TEXTS: WorstTexts = { cpus: '', gpus: '', memory_mb: '', minutes: '' }

export const worstTexts = ({ cpus, gpus, memory_mb, minutes }: Worst): WorstTexts => ({
  cpus: cpus === null ? '' : String(cpus),
  gpus: gpus === null ? '' : String(gpus),
  memory_mb: memory_mb === null ? '' : hpcJobMemoryText(memory_mb),
  minutes: minutes === null ? '' : hpcJobTimeText(minutes * 60)
})

const whole = (text: string, least: number, most: number): HpcJobProblem | number =>
  text.trim() === ''
    ? 'required'
    : !/^\s*\d+\s*$/.test(text) || Number(text) < least
      ? 'invalid'
      : Number(text) > most
        ? 'too_large'
        : Number(text)

const READ: Readonly<Record<WorstField, (text: string) => HpcJobProblem | number>> = {
  cpus: text => whole(text, 1, HPC_JOB_LIMITS.cpusPerTask),
  gpus: text => whole(text, 0, HPC_JOB_LIMITS.gpus),
  memory_mb: hpcJobMemory,
  minutes: text => {
    const seconds = hpcJobTime(text)

    return typeof seconds === 'number' ? Math.ceil(seconds / 60) : seconds
  }
}

export type WorstProblems = Partial<Record<WorstField, string>>

/** The numbers, or what is wrong with each field. */
export function readWorst(texts: WorstTexts, place: SlicePlace): { problems: WorstProblems } | { worst: Partial<Worst> } {
  const read = fieldsOf(place).map(({ field }) => [field, READ[field](texts[field])] as const)

  const problems = read.flatMap(([field, value]) =>
    typeof value === 'number' ? [] : [[field, HPC_JOB_PROBLEMS[value]] as const]
  )

  return problems.length > 0 ? { problems: Object.fromEntries(problems) } : { worst: Object.fromEntries(read) }
}

/** Nothing is typed in any field that counts on this place. */
export const isEmptyWorst = (texts: WorstTexts, place: SlicePlace): boolean =>
  fieldsOf(place).every(({ field }) => !texts[field].trim())

export function WorstFields({
  disabled,
  name,
  onChange,
  place,
  problems,
  texts
}: {
  disabled: boolean
  name: string
  onChange: (texts: WorstTexts) => void
  place: SlicePlace
  problems: WorstProblems
  texts: WorstTexts
}) {
  return (
    <div className="grid gap-x-4 gap-y-3 @min-[26rem]/worst:grid-cols-2">
      {fieldsOf(place).map(({ field, hint, label }) => (
        <HpcField
          disabled={disabled}
          hint={hint}
          key={field}
          label={label}
          name={`${name}-${field}`}
          onChange={value => onChange({ ...texts, [field]: value })}
          problem={problems[field]}
          value={texts[field]}
        />
      ))}
    </div>
  )
}

/** The worst case of one slice of the version in review, and of the others on its place that have none. */
export function WorstDialog({ item, onClose, plan, slice }: { item: WorkItem; onClose: () => void; plan: Plan; slice: PlanSlice }) {
  const id = useId()
  const [texts, setTexts] = useState(() => worstTexts(slice.worst))
  const [checked, setChecked] = useState(false)
  const [all, setAll] = useState(false)
  const read = readWorst(texts, slice.place)

  const others = plan.slices.some(
    one => one.position !== slice.position && one.place === slice.place && 'problems' in readWorst(worstTexts(one.worst), one.place)
  )

  const save = () => {
    setChecked(true)

    return 'worst' in read ? setWorst(item, plan, slice.position, read.worst, all) : null
  }

  return (
    <TicketFormDialog onClose={onClose} onSubmit={save} submit={WORST_TEXT.save} title={WORST_TEXT.title(slice.position)}>
      {busy => (
        <div className="@container/worst grid gap-4">
          <p className="text-body text-(--ui-text-secondary)">{WORST_TEXT.hint}</p>
          <WorstFields
            disabled={busy}
            name="athena-plan-worst"
            onChange={setTexts}
            place={slice.place}
            problems={checked && 'problems' in read ? read.problems : {}}
            texts={texts}
          />
          {others ? (
            <div className="flex items-center gap-2.5">
              <Checkbox checked={all} disabled={busy} id={id} onCheckedChange={value => setAll(value === true)} />
              <label className="text-body text-foreground" htmlFor={id}>
                {WORST_TEXT.all(slice.place)}
              </label>
            </div>
          ) : null}
        </div>
      )}
    </TicketFormDialog>
  )
}
