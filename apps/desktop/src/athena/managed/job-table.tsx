/**
 * The table of jobs of the new look (F37 slice 09), one for the HPC and Expedition pages: the name first with its
 * number under it, the state on a tag, the time in words, one more column on a wide table, and the row's buttons,
 * which stay at the right edge while the table scrolls sideways. Hairlines between rows, no box. The pages keep their
 * own tables for row F37 off.
 */

import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import { RefreshCw } from '@/lib/icons'

import { useAthenaLook } from '../look/look'

const CELL = 'py-2.5 pr-3 align-middle'

/** The last column stays in view over what scrolls under it (`data-glass-opaque` keeps it filled on a glass window). */
const ACTIONS = 'sticky right-0 bg-(--ui-chat-surface-background) pl-2 @max-[30rem]:static @max-[30rem]:pl-0'

/** A column left out when the table has less than 700 pixels. */
const WIDE_ONLY = '@max-[43.75rem]:hidden'

/** Under 480 pixels (a small window at a large text size) a row is three lines: the name, the state and time, the buttons. */
const STACKED = '@max-[30rem]:block'

/** One whole line of such a row. */
const LINE = '@max-[30rem]:w-full @max-[30rem]:max-w-none @max-[30rem]:py-1'

export const JOB_TABLE = { actions: 'Actions', job: 'Job', state: 'State', time: 'Time' } as const

export interface JobTableProps {
  children: ReactNode
  /** The heading of the column before the buttons, on a wide table; none leaves the column out. */
  extra?: string
  /** The heading of the first column. */
  first?: string
  testId?: string
}

export function JobTable({ children, extra, first = JOB_TABLE.job, testId }: JobTableProps) {
  const head = 'py-1.75 pr-3 text-left font-medium text-(--ui-text-tertiary)'

  return (
    <div className="@container overflow-x-auto">
      <table
        className={`w-full border-collapse text-body tabular-nums ${STACKED}`}
        data-slot="athena-job-table"
        data-testid={testId}
      >
        <thead className="text-label @max-[30rem]:hidden">
          <tr>
            <th className={`${head} @min-[43.75rem]:w-[21%]`} scope="col">
              {first}
            </th>
            <th className={`${head} @min-[43.75rem]:w-[17.5%]`} scope="col">
              {JOB_TABLE.state}
            </th>
            <th className={`${head} @min-[43.75rem]:w-[33%]`} scope="col">
              {JOB_TABLE.time}
            </th>
            {extra ? (
              <th className={`${head} ${WIDE_ONLY}`} scope="col">
                {extra}
              </th>
            ) : null}
            <th className={ACTIONS} data-glass-opaque="" scope="col">
              <span className="sr-only">{JOB_TABLE.actions}</span>
            </th>
          </tr>
        </thead>
        {children}
      </table>
    </div>
  )
}

/** The part of the table that holds rows. */
export const JobTableBody = ({ children, testId }: { children: ReactNode; testId?: string }) => (
  <tbody className={`border-y border-(--ui-stroke-tertiary) ${STACKED}`} data-testid={testId}>
    {children}
  </tbody>
)

export interface JobTableRowProps {
  /** The row's buttons. */
  actions?: ReactNode
  extra?: ReactNode
  /** The tooltip of the extra column. */
  extraTitle?: string
  name: ReactNode
  /** The tooltip of the name: all of a name that is cut. */
  nameTitle?: string
  /** Under the name, small: a sentence about this job. */
  note?: ReactNode
  /** Under the name, in grey: its number, and what else tells it apart. */
  number?: ReactNode
  /** The state's tag (`JobStateTag`). */
  state: ReactNode
  time: ReactNode
  /** The tooltip of the time: the cluster's own numbers. */
  timeTitle?: string
  /** Under the time, in grey. */
  when?: ReactNode
}

export function JobTableRow({
  actions,
  extra,
  extraTitle,
  name,
  nameTitle,
  note,
  number,
  state,
  time,
  timeTitle,
  when,
  ...props
}: JobTableRowProps & Record<`data-${string}`, string>) {
  return (
    <tr
      className="border-t border-(--ui-stroke-tertiary) first:border-t-0 @max-[30rem]:flex @max-[30rem]:flex-wrap @max-[30rem]:items-center @max-[30rem]:py-1.5"
      {...props}
    >
      <th className={`${CELL} max-w-72 text-left font-normal @max-[43.75rem]:max-w-40 ${LINE}`} scope="row">
        <span className="block truncate font-medium text-foreground" title={nameTitle}>
          {name}
        </span>
        {number ? <span className="block text-label text-(--ui-text-tertiary)">{number}</span> : null}
        {note ? <span className="mt-0.5 block text-label text-(--ui-text-secondary)">{note}</span> : null}
      </th>
      <td className={`${CELL} @max-[30rem]:py-1`}>{state}</td>
      <td className={`${CELL} min-w-24 text-foreground [overflow-wrap:anywhere] @max-[30rem]:py-1`} title={timeTitle}>
        {time}
        {when ? <span className="block text-label text-(--ui-text-tertiary)">{when}</span> : null}
      </td>
      {extra !== undefined ? (
        <td className={`${CELL} ${WIDE_ONLY} text-foreground`} title={extraTitle}>
          {extra}
        </td>
      ) : null}
      {/* Without the room for them on one line the buttons wrap, before they cover the time. */}
      <td
        className={`py-2.5 align-middle ${ACTIONS} [&>*]:flex-wrap @max-[30rem]:[&>*]:justify-start ${LINE} @max-[30rem]:empty:hidden`}
        data-glass-opaque=""
      >
        {actions}
      </td>
    </tr>
  )
}

/** "Refresh" of a section: an icon with that name in the new look, the word without it. */
export function JobsRefreshButton({
  disabled,
  label,
  onClick,
  testId
}: {
  disabled: boolean
  label: string
  onClick: () => void
  testId: string
}) {
  const look = useAthenaLook()

  return look ? (
    <Tip label={label}>
      <Button
        aria-label={label}
        data-testid={testId}
        disabled={disabled}
        onClick={onClick}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <RefreshCw />
      </Button>
    </Tip>
  ) : (
    <Button data-testid={testId} disabled={disabled} onClick={onClick} size="sm" type="button" variant="outline">
      {label}
    </Button>
  )
}
