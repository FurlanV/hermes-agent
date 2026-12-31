/**
 * The slices of a plan (F39 slice 09): one row each, from its data to how the user knows that it works. In a narrow
 * window each slice is a block, and every value stands under its own name. The roles are written out because a table that
 * is laid out as blocks is no table to a screen reader any more.
 */

import { type ReactNode, useState } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { Plan, PlanSlice } from './plan-store'
import { COLUMNS, PLACES, PLAN_TEXT, WORST_TEXT, worstFromWords, worstWords } from './plan-words'
import { WorstDialog } from './plan-worst'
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

/** `onSet`: opens the form for it; null when this version cannot be changed. */
function WorstCell({ onSet, slice }: { onSet: (() => void) | null; slice: PlanSlice }) {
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
    </Cell>
  )
}

const HEADS = [COLUMNS.slice, COLUMNS.data, COLUMNS.shows, COLUMNS.test, COLUMNS.runs]

/** `open`: the version is in review, and the user may change its worst cases. */
export function PlanSlices({ item, open, plan }: { item: WorkItem; open: boolean; plan: Plan }) {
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
              className="block border-b border-(--ui-stroke-tertiary) py-2.5 @min-[44rem]/ticket:table-row"
              data-testid="athena-plan-slice"
              key={slice.id}
              role="row"
            >
              <th className={cn(CELL, 'font-normal')} role="rowheader" scope="row">
                <span className="font-medium text-foreground">{`${slice.position}. ${slice.title}`}</span>
                {/* What runs is slice 11's to say. */}
                {slice.status === 'waiting' ? <span className="mt-0.5 block text-label">{PLAN_TEXT.notStarted}</span> : null}
              </th>
              <Cell name={COLUMNS.data}>{slice.data}</Cell>
              <Cell name={COLUMNS.shows}>{slice.shows}</Cell>
              <Cell name={COLUMNS.test}>{slice.test}</Cell>
              <WorstCell onSet={open ? () => setSetting(slice.position) : null} slice={slice} />
            </tr>
          ))}
        </tbody>
      </table>
      {chosen && open ? <WorstDialog item={item} onClose={() => setSetting(null)} plan={plan} slice={chosen} /> : null}
    </section>
  )
}
