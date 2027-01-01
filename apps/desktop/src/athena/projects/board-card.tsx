/**
 * A ticket on the board (F39 slice 14): what it is, what goes on, who does it, and the one thing to do with it. The
 * whole card is picked up with the mouse; with the keyboard, the button that shows once it has the focus. Everything a
 * drag does is in the menu under the dots too.
 */

import { useDraggable } from '@dnd-kit/core'
import { type KeyboardEvent, type ReactNode, useRef } from 'react'
import { Link } from 'react-router'

import { ActionsMenu, type MenuKit, renderActionItem } from '@/components/ui/actions-menu'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Progress } from '@/components/ui/progress'
import { MoreHorizontal } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import type { HpcJobsView } from '../managed/hpc-jobs-view'

import { BOARD_TAB } from './address'
import { type Columns, openTo, placeOf } from './board-columns'
import type { Go } from './board-moves'
import { actionOf, BOARD_TEXT, COLUMN_NAMES, noteOf, PLACE_TEXT, timeUsed, timeUsedLabel, whoWords } from './board-words'
import { activeRun, type WorkItem } from './work-types'

const ticketPath = (item: WorkItem): string =>
  `${FOLDER_PAGE_ROUTE}?${new URLSearchParams({ id: item.project_id, item: item.id, tab: BOARD_TAB })}`

const ACTION = 'shrink-0 text-label font-medium whitespace-nowrap outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring rounded-sm'

/** The one thing to do. A ticket that waits for something else has none. */
function Action({ item, onGo }: { item: WorkItem; onGo: Go }) {
  if (item.status === 'needs_you' || (item.status === 'working' && item.ask)) {
    const action = item.status === 'working' ? 'Decide' : actionOf(item)

    return (
      <Link
        aria-label={`${action}: ${item.title}`}
        className={cn(ACTION, 'text-(--status-warning)')}
        data-part="action"
        draggable={false}
        to={ticketPath(item)}
      >
        {action}
      </Link>
    )
  }

  return item.status === 'todo' && item.waits_for.length === 0 && !activeRun(item) ? (
    <button
      aria-label={`${BOARD_TEXT.start}: ${item.title}`}
      className={cn(ACTION, 'cursor-pointer text-primary')}
      data-part="action"
      onClick={() => onGo(item, 'working')}
      type="button"
    >
      {BOARD_TEXT.start}
    </button>
  ) : null
}

/** What the card looks like, on the board and under the pointer while it is dragged. */
export function CardFace({
  action,
  corner,
  item,
  now,
  view
}: {
  action?: ReactNode
  corner?: ReactNode
  item: WorkItem
  now: Date
  view: HpcJobsView
}) {
  const note = noteOf(item, view, now)
  const used = timeUsed(item, view, now.getTime())

  return (
    <div className="relative grid gap-1.5 rounded-xl bg-(--ui-bg-quinary) px-3.5 pt-3 pb-2.5">
      <Link
        className="rounded-sm pe-6 text-body font-medium text-pretty break-words text-foreground outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        data-part="title"
        draggable={false}
        to={ticketPath(item)}
      >
        {item.title}
      </Link>
      {note ? <p className="text-label text-pretty break-words text-(--ui-text-secondary)">{note}</p> : null}
      {used === null ? null : (
        <Progress
          aria-label={timeUsedLabel(item.title)}
          className="bg-(--ui-bg-tertiary)"
          fillClassName="bg-(--status-info)"
          size="sm"
          value={used}
        />
      )}
      <div className="flex min-h-5 items-center justify-between gap-2 text-label">
        <span className="min-w-0 break-words text-(--ui-text-tertiary)">{whoWords(item)}</span>
        {action}
      </div>
      {corner}
    </div>
  )
}

/** Where the ticket can go: the columns, a place in its own, and off the board. */
function menuItems(kit: MenuKit, item: WorkItem, columns: Columns, onGo: Go) {
  const place = placeOf(columns, item.id)
  const column = place && place.column !== 'done' ? columns[place.column] : []
  const at = place?.at ?? 0
  const item_ = (key: string, label: string, onSelect: () => void) => renderActionItem(kit, { key, label, onSelect })

  return (
    <>
      <kit.Label>{BOARD_TEXT.moveTo}</kit.Label>
      {openTo(item)
        .filter(to => to !== item.status)
        .map(to => item_(to, COLUMN_NAMES[to], () => onGo(item, to)))}
      {column.length > 1 ? (
        <>
          <kit.Separator />
          {at > 0 ? item_('top', PLACE_TEXT.top, () => onGo(item, item.status, null)) : null}
          {at > 0 ? item_('up', PLACE_TEXT.up, () => onGo(item, item.status, column[at - 2]?.id ?? null)) : null}
          {at < column.length - 1
            ? item_('down', PLACE_TEXT.down, () => onGo(item, item.status, column[at + 1]!.id))
            : null}
        </>
      ) : null}
      {item.status === 'todo' && !activeRun(item) ? (
        <>
          <kit.Separator />
          {item_('backlog', PLACE_TEXT.backlog, () => onGo(item, 'backlog'))}
          {item_('later', PLACE_TEXT.later, () => onGo(item, 'later'))}
        </>
      ) : null}
    </>
  )
}

/** The keyboard's way to pick a card up. Null in a list, where only the menu moves. */
export interface Grip {
  held: boolean
  hintId: string
  onKey: (key: string) => boolean
  onToggle: () => void
  onLeave: () => void
}

function GripButton({ grip, title }: { grip: Grip; title: string }) {
  /** The key that is down. What it does is done when it comes up: held down, it would answer the dialog that opens. */
  const down = useRef<null | string>(null)

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      down.current = event.key
    } else if (grip.held && grip.onKey(event.key)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === down.current) {
      event.preventDefault()
      grip.onToggle()
    }

    down.current = null
  }

  return (
    <button
      aria-describedby={grip.hintId}
      aria-label={BOARD_TEXT.gripOf(title)}
      aria-pressed={grip.held}
      className="pointer-events-none absolute end-8 top-2 grid size-6 place-items-center rounded-md bg-(--ui-bg-elevated) text-(--ui-text-secondary) opacity-0 outline-none focus:pointer-events-auto focus:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
      data-part="grip"
      onBlur={grip.onLeave}
      // A screen reader presses it without a key.
      onClick={grip.onToggle}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      type="button"
    >
      <Codicon name="gripper" size="0.8125rem" />
    </button>
  )
}

export function BoardCard({
  columns,
  grip,
  held,
  item,
  now,
  onGo,
  view
}: {
  columns: Columns
  grip: Grip | null
  /** It is picked up. */
  held: boolean
  item: WorkItem
  now: Date
  onGo: Go
  view: HpcJobsView
}) {
  const { listeners, setNodeRef } = useDraggable({ disabled: !grip, id: item.id })

  return (
    <div
      {...listeners}
      className={cn('rounded-xl', grip && 'cursor-grab', held && 'opacity-50 outline-2 outline-ring')}
      data-testid="athena-board-ticket"
      data-ticket={item.id}
      ref={setNodeRef}
    >
      <CardFace
        action={<Action item={item} onGo={onGo} />}
        corner={
          <>
            {grip ? <GripButton grip={grip} title={item.title} /> : null}
            <ActionsMenu ariaLabel={BOARD_TEXT.menuOf(item.title)} items={kit => menuItems(kit, item, columns, onGo)}>
              <Button
                aria-label={BOARD_TEXT.menuOf(item.title)}
                className="absolute end-1.5 top-2 text-(--ui-text-tertiary)"
                data-part="menu"
                // The card is not picked up by its menu.
                onPointerDown={event => event.stopPropagation()}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <MoreHorizontal aria-hidden className="size-4" />
              </Button>
            </ActionsMenu>
          </>
        }
        item={item}
        now={now}
        view={view}
      />
    </div>
  )
}
