/** What a ticket waits for, chosen among the project's other tickets or written in words (F39 slice 07). */

import { useId } from 'react'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import { HpcField } from '../managed/hpc-field'

import { FORM_TEXT, named } from './backlog-words'
import type { WorkItem } from './work-types'

const NOTHING = '-'
const OUTSIDE = '+'

/** A ticket by its id, something in words, or nothing. */
export type Wait = { outside: string } | { waits_for: string } | null

/** The tickets that something can still wait for. */
export const canBeWaitedFor = (items: readonly WorkItem[]): readonly WorkItem[] =>
  items.filter(({ group }) => group !== null && group !== 'done' && group !== 'decided_against')

export const waitProblem = (wait: Wait): null | string =>
  wait && 'outside' in wait && !wait.outside.trim() ? FORM_TEXT.waitsForProblem : null

export function WaitsForField({
  disabled,
  items,
  label,
  onChange,
  problem,
  value
}: {
  disabled: boolean
  items: readonly WorkItem[]
  label: string
  onChange: (wait: Wait) => void
  problem: null | string
  value: Wait
}) {
  const id = useId()

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <label className="text-body font-medium leading-4 text-foreground" htmlFor={id}>
          {label}
        </label>
        <Select
          disabled={disabled}
          onValueChange={chosen =>
            onChange(chosen === NOTHING ? null : chosen === OUTSIDE ? { outside: '' } : { waits_for: chosen })
          }
          value={value === null ? NOTHING : 'outside' in value ? OUTSIDE : value.waits_for}
        >
          <SelectTrigger className="w-full" id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NOTHING}>{FORM_TEXT.none}</SelectItem>
            {canBeWaitedFor(items).map(item => (
              <SelectItem key={item.id} value={item.id}>
                {named(item)}
              </SelectItem>
            ))}
            <SelectItem value={OUTSIDE}>{FORM_TEXT.something}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {value && 'outside' in value ? (
        <HpcField
          disabled={disabled}
          label={FORM_TEXT.waitsForOutside}
          name="athena-ticket-outside"
          onChange={outside => onChange({ outside })}
          problem={problem}
          required
          value={value.outside}
        />
      ) : null}
    </div>
  )
}
