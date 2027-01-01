/**
 * The slices of a plan (F39 slice 09): one row each, from its data to how the user knows that it works. In a narrow
 * window each slice is a block, and every value stands under its own name. The roles are written out because a table that
 * is laid out as blocks is no table to a screen reader any more.
 */

import { type ReactNode, useState } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { Check, type Running } from './plan-run'
import type { Plan, PlanSlice } from './plan-store'
import { COLUMNS, PLACES, PLAN_TEXT, WORST_TEXT, worstFromWords, worstWords } from './plan-words'
import { WorstDialog } from './plan-worst'
import { type Look, SLICE_TEXT, sliceState } from './slice-words'
import type { WorkItem } from './work-types'

const CELL =
  'block py-1 pr-4 align-top text-body break-words text-(--ui-text-secondary) @min-[44rem]/ticket:table-cell @min-[44rem]/ticket:py-3.5'

function Cell({ children, name }: { children: ReactNode; name: string }) {
  return (
    <td className={CELL} role="cell">
      <span aria-hidden className="block text-label text-(--ui-text-tertiary) @min-[44rem]/ticket:hidden">
        {name}
      </span>
      {children}
    </td>
  )
}

/** `onSet`: opens the form for it; null when this version cannot be changed. `children`: the user's word on its result. */
function WorstCell({ children, onSet, slice }: { children?: ReactNode; onSet: (() => void) | null; slice: PlanSlice }) {
  const words = worstWords(slice)
  const from = words ? worstFromWords(slice.worst_from) : null
  // The words name it.
  const named = from !== null && slice.worst_from.kind === 'script' && slice.worst_from.path === slice.script

  return (
    <Cell name={COLUMNS.runs}>
      {words ?? (
        <>
          {`${PLACES[slice.place]}. `}
          <span className="text-(--status-warning)">{WORST_TEXT.none}</span>
        </>
      )}
      {slice.script && !named ? (
        <span className="mt-0.5 block font-mono text-label break-words text-(--ui-text-tertiary)">{slice.script}</span>
      ) : null}
      {from ? <span className="mt-0.5 block text-label text-(--ui-text-tertiary)">{from}</span> : null}
      {onSet ? (
        <Button
          aria-label={words ? WORST_TEXT.changeOf(slice.position) : WORST_TEXT.setOf(slice.position)}
          className="-ml-2 text-label text-primary hover:text-primary"
          onClick={onSet}
          size="xs"
          type="button"
          variant="ghost"
        >
          {words ? WORST_TEXT.change : WORST_TEXT.set}
        </Button>
      ) : null}
      {children}
    </Cell>
  )
}

const LOOKS: Readonly<Record<Look, string>> = {
  bad: 'text-(--status-danger)',
  good: 'text-(--status-success)',
  quiet: 'text-(--ui-text-secondary)',
  waiting: 'text-(--status-warning)'
}

/** Whether the user's word on it is asked for, or can still be another: code said that it passed, and nothing followed. */
function isChecked({ slices }: Plan, slice: PlanSlice): boolean {
  const next = slices.find(({ position }) => position === slice.position + 1)

  return slice.status === 'checking' || (slice.status === 'passed' && slice.work?.judged_by === 'code' && next?.status === 'waiting')
}

/** Its name and where it stands, and the way to what it made when that is not what shows under the table. */
function NameCell({ onShow, shown, slice }: { onShow: () => void; shown: boolean; slice: PlanSlice }) {
  const { look, text } = sliceState(slice)

  return (
    <th className={cn(CELL, 'font-normal')} role="rowheader" scope="row">
      <span className="font-medium text-foreground">{`${slice.position}. ${slice.title}`}</span>
      <span className={cn('mt-0.5 block text-label', LOOKS[look])} data-testid="athena-slice-state">
        {text}
      </span>
      {slice.work?.ended_at && !shown ? (
        <Button
          aria-label={SLICE_TEXT.resultOf(slice.position, slice.title)}
          className="-ml-2 text-label text-primary hover:text-primary"
          onClick={onShow}
          size="xs"
          type="button"
          variant="ghost"
        >
          {SLICE_TEXT.resultWord}
        </Button>
      ) : null}
    </th>
  )
}

const HEADS = [COLUMNS.slice, COLUMNS.data, COLUMNS.shows, COLUMNS.test, COLUMNS.runs]

/**
 * `open`: the version is in review, and the user may change its worst cases. `running`: it can run. `shown`: the slice
 * whose part is under the table, and `onShow` shows another.
 */
export function PlanSlices({
  item,
  onShow,
  open,
  plan,
  running,
  shown
}: {
  item: WorkItem
  onShow: (position: number) => void
  open: boolean
  plan: Plan
  running: null | Running
  shown: null | PlanSlice
}) {
  const [setting, setSetting] = useState<null | number>(null)
  const chosen = plan.slices.find(({ position }) => position === setting)

  return (
    <section aria-labelledby="athena-plan-slices" data-testid="athena-plan-slices">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-(--ui-stroke-tertiary) pb-2">
        <h2 className="text-section text-foreground" id="athena-plan-slices">
          {PLAN_TEXT.slices}
        </h2>
        <span className="text-label text-(--ui-text-tertiary)">{PLAN_TEXT.slicesNote}</span>
      </div>
      <table
        aria-labelledby="athena-plan-slices"
        className="block w-full table-fixed border-collapse text-left @min-[44rem]/ticket:table"
        role="table"
      >
        <thead className="sr-only @min-[44rem]/ticket:not-sr-only @min-[44rem]/ticket:table-header-group" role="rowgroup">
          <tr className="border-b border-(--ui-stroke-tertiary)" role="row">
            {HEADS.map(name => (
              <th
                className="py-2 pr-4 text-label font-normal last:w-[23%] text-(--ui-text-tertiary)"
                key={name}
                role="columnheader"
                scope="col"
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block @min-[44rem]/ticket:table-row-group" role="rowgroup">
          {plan.slices.map(slice => (
            <tr
              className={cn(
                'block border-b border-(--ui-stroke-tertiary) py-2.5 @min-[44rem]/ticket:table-row',
                // A little wider than the words, which stay under those of the other rows.
                plan.slices.length > 1 &&
                  shown?.id === slice.id &&
                  'bg-(--ui-row-active-background) shadow-[-0.75rem_0_0_var(--ui-row-active-background),0.75rem_0_0_var(--ui-row-active-background)]'
              )}
              data-testid="athena-plan-slice"
              key={slice.id}
              role="row"
            >
              <NameCell onShow={() => onShow(slice.position)} shown={shown?.id === slice.id} slice={slice} />
              <Cell name={COLUMNS.data}>{slice.data}</Cell>
              <Cell name={COLUMNS.shows}>{slice.shows}</Cell>
              <Cell name={COLUMNS.test}>{slice.test}</Cell>
              <WorstCell onSet={open && !slice.work ? () => setSetting(slice.position) : null} slice={slice}>
                {running && isChecked(plan, slice) ? (
                  <Check item={item} last={slice.position === plan.slices.length} slice={slice} />
                ) : null}
              </WorstCell>
            </tr>
          ))}
        </tbody>
      </table>
      {chosen && open ? <WorstDialog item={item} onClose={() => setSetting(null)} plan={plan} slice={chosen} /> : null}
    </section>
  )
}
