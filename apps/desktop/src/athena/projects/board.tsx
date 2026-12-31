/**
 * A project's Board (F39 slice 14, row F39f): what is to do, in work, waiting for the user, and done this week.
 *
 * - The plugin has the tickets, their order and the moves; a job moves its ticket by itself. This page shows them, and
 *   every move of the user is one call (`moveOnBoard`), whether by the mouse, the keyboard (board-drag.ts) or the menu.
 * - What a move means is asked first (board-moves.tsx). Nothing is submitted from here.
 * - Below 48rem the columns are under each other and only the menu moves: a drag would fight with the page's scroll.
 */

import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useResizeObserver } from '@/hooks/use-resize-observer'
import { cn } from '@/lib/utils'

import { EmptyPart } from '../folders/project-parts'
import { $hpcJobsView } from '../managed/hpc-jobs-view'

import { BACKLOG_TAB, BOARD_TAB, pageParams } from './address'
import { BACKLOG_TEXT } from './backlog-words'
import { BoardCard, CardFace } from './board-card'
import { type ColumnId, COLUMNS, columnsOf, meaningOf, openTo, type Place, type Whose } from './board-columns'
import { type Held, useBoardDrag } from './board-drag'
import { LastMoves } from './board-foot'
import { type BoardMoves, type Go, MoveDialog, useBoardMoves } from './board-moves'
import { BOARD_TEXT, COLUMN_NAMES, NOT_MOVED, WHOSE } from './board-words'
import type { LeftTicket } from './needs-you'
import { isOfBacklog, Proposal } from './proposal'
import { $projectBoards, useProjectWork } from './store'
import type { ProjectTabProps } from './tabs'
import type { ProjectBoard, WorkItem } from './work-types'

/** Whose tickets are shown, kept while the app runs. */
export const $boardWhose = atom<Whose>('all')

const NO_BOARD: ProjectBoard = { moves: [], proposal: null }

/** Whether the columns are side by side, as the page's own width has it. The probe itself has no size to watch while it is hidden. */
function useSideBySide(board: RefObject<HTMLElement | null>, probe: RefObject<HTMLElement | null>): boolean {
  const [side, setSide] = useState(true)

  useResizeObserver(
    useCallback(() => setSide(!probe.current || getComputedStyle(probe.current).display !== 'none'), [probe]),
    board
  )

  return side
}

/** Where the ticket would be. */
const PlaceLine = () => <div aria-hidden className="h-0.5 rounded-full bg-primary" data-testid="athena-board-place" />

function Column({ children, column, count, held }: { children: ReactNode; column: ColumnId; count: number; held: Held | null }) {
  const id = useId()
  const { setNodeRef } = useDroppable({ id: column })
  const over = held?.place?.column === column
  const closed = held && over && !openTo(held.item).includes(column) ? meaningOf(held.item, column) : null
  const yours = column === 'needs_you'

  return (
    <section
      aria-labelledby={id}
      className={cn('grid min-w-0 content-start gap-2 rounded-lg', over && 'bg-(--ui-row-hover-background)')}
      data-column={column}
      ref={setNodeRef}
    >
      <div
        className={cn(
          'flex items-baseline justify-between gap-2 border-b-2 pb-1.5',
          yours ? 'border-(--status-warning)' : 'border-(--ui-stroke-secondary)'
        )}
      >
        <h2 className={cn('text-section', yours ? 'text-(--status-warning)' : 'text-foreground')} id={id}>
          {COLUMN_NAMES[column]}
        </h2>
        <span className="text-label text-(--ui-text-tertiary)">{count}</span>
      </div>
      {closed ? (
        <p className="px-1 text-label text-(--ui-text-secondary)">{NOT_MOVED[closed as keyof typeof NOT_MOVED]}</p>
      ) : null}
      {children}
    </section>
  )
}

/** The line goes before the ticket that is at the place, not counting the one that is picked up. */
function withLine(items: readonly WorkItem[], held: Held | null, place: null | Place, card: (item: WorkItem) => ReactNode) {
  const rows: ReactNode[] = []
  let at = 0

  for (const item of items) {
    const moves = item.id === held?.item.id

    if (!moves && place?.at === at) {
      rows.push(<PlaceLine key="place" />)
    }

    rows.push(card(item))
    at += moves ? 0 : 1
  }

  if (place && place.at >= at) {
    rows.push(<PlaceLine key="place" />)
  }

  return rows
}

function Columns({ items, onOpen }: { items: readonly WorkItem[]; onOpen: (ticket: string) => void }) {
  const whose = useStore($boardWhose)
  const view = useStore($hpcJobsView)
  const moves = useBoardMoves(items, whose)
  const hint = useId()
  const board = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const side = useSideBySide(board, probe)
  const now = new Date()
  const columns = columnsOf(items, whose, now, moves.moving)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const go = useKeptPart(board, moves)

  const drag = useBoardDrag({
    columns,
    listOf: column => board.current?.querySelector(`[data-column="${column}"]`) ?? null,
    onGo: go,
    say: moves.say
  })

  const { held } = drag

  const card = (item: WorkItem) => (
    <BoardCard
      columns={columns}
      grip={side ? { ...drag.gripOf(item), hintId: hint } : null}
      held={held?.item.id === item.id}
      item={item}
      key={item.id}
      now={now}
      onGo={go}
      view={view}
    />
  )

  return (
    <DndContext
      // What a drag does is said here, in one place for the mouse and the keyboard.
      accessibility={{ announcements: SILENT, screenReaderInstructions: { draggable: '' } }}
      collisionDetection={pointerWithin}
      onDragCancel={drag.onCancel}
      onDragEnd={drag.onDrop}
      onDragMove={drag.onDragMove}
      onDragStart={drag.onDragStart}
      sensors={sensors}
    >
      <span aria-hidden className="absolute hidden w-full @min-[48rem]/project:block" ref={probe} />
      <p className="sr-only" data-testid="athena-board-said" role="status">
        {moves.said}
      </p>
      <p hidden id={hint}>
        {BOARD_TEXT.gripHint}
      </p>
      {moves.failure ? (
        <p className="text-body break-words text-(--status-danger)" role="alert">
          {moves.failure}
        </p>
      ) : null}
      <div className={cn('grid items-stretch gap-x-3 gap-y-6', side ? 'grid-cols-4' : 'grid-cols-1')} ref={board}>
        {COLUMNS.map(column => {
          const place = held?.place?.column === column && openTo(held.item).includes(column) ? held.place : null

          return (
            <Column column={column} count={columns[column].length} held={held} key={column}>
              {withLine(columns[column], held, place, card)}
              {columns[column].length === 0 && !place ? (
                <p className="px-1 text-label text-(--ui-text-tertiary)">{BOARD_TEXT.none[column]}</p>
              ) : null}
            </Column>
          )
        })}
      </div>
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {held?.by === 'mouse' ? (
            <div className="cursor-grabbing rounded-xl bg-[var(--athena-sheet,var(--dt-background))] shadow-md">
              <CardFace item={held.item} now={now} view={view} />
            </div>
          ) : null}
        </DragOverlay>,
        document.body
      )}
      <MoveDialog moves={moves} onOpen={onOpen} />
    </DndContext>
  )
}

const quiet = () => undefined
const SILENT = { onDragCancel: quiet, onDragEnd: quiet, onDragMove: quiet, onDragOver: quiet, onDragStart: quiet }

/** How often, and how many times, it is looked whether the menu or the dialog of a move has closed. */
const LOOK_MS = 50
const LOOKS = 20

/**
 * A ticket in another column is another card on the page: the button that moved it has the focus again there. A button
 * the ticket has no more, such as Start, leaves it to the title.
 */
function useKeptPart(board: RefObject<HTMLElement | null>, { asking, go }: BoardMoves): Go {
  const kept = useRef<{ id: string; part: string } | null>(null)

  // eslint-disable-next-line no-restricted-syntax -- what was clicked once, not a mirrored atom
  useEffect(() => {
    if (asking || !kept.current) {
      return
    }

    const { id, part } = kept.current
    let looks = 0

    kept.current = null

    const timer = window.setInterval(() => {
      const now = document.activeElement

      if (now?.closest('[role="menu"], [role="dialog"]') && ++looks < LOOKS) {
        return
      }

      window.clearInterval(timer)

      if (now === document.body) {
        const card = board.current?.querySelector(`[data-ticket="${CSS.escape(id)}"]`)
        const button = card?.querySelector<HTMLElement>(`[data-part="${part}"]`) ?? card?.querySelector<HTMLElement>('a')

        button?.focus()
      }
    }, LOOK_MS)
  })

  return (item, to, after) => {
    const part = document.activeElement?.closest<HTMLElement>('[data-part]')?.dataset.part

    kept.current = { id: item.id, part: part ?? 'menu' }
    go(item, to, after)
  }
}

function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
      <p role="alert">{BOARD_TEXT.failed(message)}</p>
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        {BOARD_TEXT.tryAgain}
      </Button>
    </div>
  )
}

export function BoardTab({ projectId }: ProjectTabProps) {
  const [, setParams] = useSearchParams()
  const left = (useLocation().state as LeftTicket | null)?.ticket
  const work = useProjectWork(projectId)
  const { moves, proposal } = useStore($projectBoards)[projectId] ?? NO_BOARD
  const whose = useStore($boardWhose)
  const page = useRef<HTMLDivElement>(null)
  const { items } = work
  const loaded = items !== null

  // The ticket the user comes from.
  useEffect(() => {
    if (loaded && left) {
      page.current?.querySelector<HTMLElement>(`[data-ticket="${CSS.escape(left)}"] a`)?.focus()
    }
  }, [left, loaded])

  if (!work.on) {
    return <p className="text-body text-(--ui-text-secondary)">{BACKLOG_TEXT.off}</p>
  }

  if (!items) {
    return work.error ? <Failure message={work.error} onRetry={work.reload} /> : null
  }

  const now = new Date()
  const empty = COLUMNS.every(column => columnsOf(items, 'all', now)[column].length === 0)

  return (
    <div className="relative flex flex-1 flex-col gap-4 outline-none" data-testid="athena-board" ref={page} tabIndex={-1}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div aria-label={BOARD_TEXT.show} role="group">
          <SegmentedControl
            className="[&_button]:px-3 [&_button]:py-1.5 [&_button]:text-label"
            onChange={id => $boardWhose.set(id)}
            options={WHOSE}
            sizing="content"
            value={whose}
          />
        </div>
        <Button onClick={() => setParams(pageParams(projectId, BACKLOG_TAB))} size="sm" type="button" variant="outline">
          {BOARD_TEXT.addFromBacklog}
        </Button>
      </div>
      {work.error ? <Failure message={work.error} onRetry={work.reload} /> : null}
      {proposal && !isOfBacklog(proposal) ? (
        <Proposal
          items={items}
          key={proposal.id}
          onAnswered={() => page.current?.focus()}
          projectId={projectId}
          proposal={proposal}
        />
      ) : null}
      {empty ? (
        <EmptyPart title={BOARD_TEXT.empty}>{BOARD_TEXT.emptyHint}</EmptyPart>
      ) : (
        <Columns
          items={items}
          onOpen={item => setParams({ id: projectId, item, tab: BOARD_TAB })}
        />
      )}
      <LastMoves items={items} moves={moves} projectId={projectId} />
    </div>
  )
}
