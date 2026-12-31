/**
 * A plan the user writes (F39 slice 09): the slices of a ticket, from nothing or from the version that counts now. The
 * plugin checks it as it checks Athena's, and keeps it as a version of its own.
 */

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import { HpcField } from '../managed/hpc-field'

import { Failure, useAct } from './plan-part'
import { type Plan, type PlanSlice, savePlan, type SlicePlace, type TypedSlice } from './plan-store'
import { PLACES, WRITE_TEXT } from './plan-words'
import { isEmptyWorst, NO_TEXTS, readWorst, WorstFields, type WorstTexts, worstTexts } from './plan-worst'
import type { WorkItem } from './work-types'

/** As the plugin has it. */
const MOST_SLICES = 8

const TEXTS = ['title', 'data', 'shows', 'test'] as const
type TextName = (typeof TEXTS)[number]

const LABELS: Readonly<Record<TextName, { hint: string; label: string }>> = {
  data: { hint: WRITE_TEXT.dataHint, label: WRITE_TEXT.data },
  shows: { hint: WRITE_TEXT.showsHint, label: WRITE_TEXT.shows },
  test: { hint: WRITE_TEXT.testHint, label: WRITE_TEXT.test },
  title: { hint: WRITE_TEXT.titleHint, label: WRITE_TEXT.title }
}

/** A slice in the form. */
interface Row extends Record<TextName, string> {
  key: number
  place: SlicePlace
  script: string
  /** The slice it was made from: a worst case that was not touched keeps where it comes from. */
  was: null | PlanSlice
  worst: WorstTexts
}

const newRow = (key: number): Row => ({
  data: '',
  key,
  place: 'laptop',
  script: '',
  shows: '',
  test: '',
  title: '',
  was: null,
  worst: NO_TEXTS
})

const rowOf = (slice: PlanSlice, key: number): Row => ({
  data: slice.data,
  key,
  place: slice.place,
  script: slice.script ?? '',
  shows: slice.shows,
  test: slice.test,
  title: slice.title,
  was: slice,
  worst: worstTexts(slice.worst)
})

/** Its worst case was found by code, and still is about the same script on the same place: the plugin finds it again. */
const isFound = ({ place, script, was, worst }: Row): boolean =>
  was !== null &&
  was.worst_from.kind !== 'user' &&
  was.place === place &&
  (was.script ?? '') === script.trim() &&
  JSON.stringify(worstTexts(was.worst)) === JSON.stringify(worst)

const noWorst = (row: Row): boolean => isEmptyWorst(row.worst, row.place) || isFound(row)

function problemsOf(row: Row) {
  const read = noWorst(row) ? null : readWorst(row.worst, row.place)

  return {
    texts: TEXTS.filter(name => !row[name].trim()),
    worst: read && 'problems' in read ? read.problems : {}
  }
}

const isWhole = (row: Row): boolean => {
  const { texts, worst } = problemsOf(row)

  return texts.length === 0 && Object.keys(worst).length === 0
}

function typed(row: Row): TypedSlice {
  const read = noWorst(row) ? null : readWorst(row.worst, row.place)

  return {
    data: row.data.trim(),
    place: row.place,
    script: row.script.trim() || null,
    shows: row.shows.trim(),
    test: row.test.trim(),
    title: row.title.trim(),
    worst: read && 'worst' in read ? read.worst : null
  }
}

function SliceFields({
  checked,
  disabled,
  number,
  onChange,
  onRemove,
  row
}: {
  /** The problems are said. */
  checked: boolean
  disabled: boolean
  number: number
  onChange: (row: Row) => void
  /** Null for the only one. */
  onRemove: (() => void) | null
  row: Row
}) {
  const id = useId()
  const problems = problemsOf(row)
  const name = `athena-plan-${number}`

  return (
    <fieldset
      className="@container/worst m-0 grid min-w-0 gap-4 border-0 border-t border-(--ui-stroke-tertiary) p-0 pt-4"
      data-testid="athena-plan-form-slice"
      disabled={disabled}
    >
      <legend className="sr-only">{WRITE_TEXT.slice(number)}</legend>
      <div className="flex min-h-6 items-center justify-between gap-4">
        <h2 aria-hidden className="text-section text-foreground">
          {WRITE_TEXT.slice(number)}
        </h2>
        {onRemove ? (
          <Button aria-label={WRITE_TEXT.removeOf(number)} onClick={onRemove} size="xs" type="button" variant="ghost">
            {WRITE_TEXT.remove}
          </Button>
        ) : null}
      </div>
      {TEXTS.map(text => (
        <HpcField
          {...LABELS[text]}
          disabled={disabled}
          key={text}
          name={`${name}-${text}`}
          onChange={value => onChange({ ...row, [text]: value })}
          problem={checked && problems.texts.includes(text) ? WRITE_TEXT.needed : null}
          required
          value={row[text]}
        />
      ))}
      <div className="grid justify-items-start gap-1.5">
        <label className="text-body leading-4 font-medium text-foreground" htmlFor={id}>
          {WRITE_TEXT.place}
        </label>
        <Select disabled={disabled} onValueChange={value => onChange({ ...row, place: value as SlicePlace })} value={row.place}>
          <SelectTrigger className="w-48" id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['laptop', 'hpc', 'expedition'] as const).map(place => (
              <SelectItem key={place} value={place}>
                {PLACES[place]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <HpcField
        disabled={disabled}
        hint={WRITE_TEXT.scriptHint}
        label={WRITE_TEXT.script}
        mono
        name={`${name}-script`}
        onChange={value => onChange({ ...row, script: value })}
        optional
        value={row.script}
      />
      <div aria-labelledby={`${id}-worst`} className="grid gap-2" role="group">
        <div>
          <h3 className="text-body font-medium text-foreground" id={`${id}-worst`}>
            {WRITE_TEXT.worst}
          </h3>
          <p className="text-label text-(--ui-text-tertiary)">{WRITE_TEXT.worstHint}</p>
        </div>
        <WorstFields
          disabled={disabled}
          name={name}
          onChange={worst => onChange({ ...row, worst })}
          place={row.place}
          problems={checked ? problems.worst : {}}
          texts={row.worst}
        />
      </div>
    </fieldset>
  )
}

/** `from`: the version it starts from; null for an empty form. `version`: the number it gets. */
export function PlanForm({
  from,
  item,
  onDone,
  version
}: {
  from: null | Plan
  item: WorkItem
  onDone: () => void
  version: number
}) {
  const [goal, setGoal] = useState(from?.goal ?? item.goal ?? '')
  const [rows, setRows] = useState<readonly Row[]>(() => from?.slices.map(rowOf) ?? [newRow(0)])
  /** The key of the next slice. */
  const [next, setNext] = useState(rows.length)
  const [checked, setChecked] = useState(false)
  /** How many times Save did not leave the form. */
  const [back, setBack] = useState(0)
  /** How many times a slice was added or removed. */
  const [moved, setMoved] = useState(0)
  const { busy, failure, run } = useAct()
  const form = useRef<HTMLFormElement>(null)

  // To the first field to correct, else to Save, which lost the focus while it was busy.
  useEffect(() => {
    if (back > 0) {
      const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')

      ;(wrong ?? form.current?.querySelector<HTMLElement>('[type="submit"]'))?.focus()
    }
  }, [back])

  // To the slice that was added; to the last one when one was removed, with its button.
  useEffect(() => {
    if (moved > 0) {
      ;[...(form.current?.querySelectorAll<HTMLElement>('fieldset') ?? [])].at(-1)?.querySelector('input')?.focus()
    }
  }, [moved])

  const save = async (event: FormEvent) => {
    event.preventDefault()

    if (busy) {
      return
    }

    setChecked(true)

    if (rows.every(isWhole) && (await run(() => savePlan(item, { goal: goal.trim(), slices: rows.map(typed) }, from)))) {
      onDone()
    } else {
      setBack(times => times + 1)
    }
  }

  return (
    <form className="mt-6 grid max-w-3xl gap-6" data-testid="athena-plan-form" noValidate onSubmit={event => void save(event)} ref={form}>
      <p className="max-w-prose text-body text-(--ui-text-secondary)">{WRITE_TEXT.hint}</p>
      <HpcField
        disabled={busy}
        hint={WRITE_TEXT.goalHint}
        label={WRITE_TEXT.goal}
        lines
        name="athena-plan-goal"
        onChange={setGoal}
        optional
        value={goal}
      />
      {rows.map((row, at) => (
        <SliceFields
          checked={checked}
          disabled={busy}
          key={row.key}
          number={at + 1}
          onChange={changed => setRows(now => now.map(one => (one.key === row.key ? changed : one)))}
          onRemove={
            rows.length > 1
              ? () => {
                  setRows(now => now.filter(({ key }) => key !== row.key))
                  setMoved(times => times + 1)
                }
              : null
          }
          row={row}
        />
      ))}
      <div className="flex flex-wrap items-center gap-3 border-t border-(--ui-stroke-tertiary) pt-4">
        <Button
          disabled={busy || rows.length >= MOST_SLICES}
          onClick={() => {
            setRows([...rows, newRow(next)])
            setNext(next + 1)
            setMoved(times => times + 1)
          }}
          type="button"
          variant="outline"
        >
          {WRITE_TEXT.add}
        </Button>
        {rows.length >= MOST_SLICES ? (
          <p className="text-label text-(--ui-text-tertiary)">{WRITE_TEXT.most(MOST_SLICES)}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} type="submit">
          {busy ? WRITE_TEXT.saving : WRITE_TEXT.save(version)}
        </Button>
        <Button disabled={busy} onClick={onDone} type="button" variant="ghost">
          {WRITE_TEXT.cancel}
        </Button>
        {failure ? <Failure>{failure}</Failure> : null}
      </div>
    </form>
  )
}
