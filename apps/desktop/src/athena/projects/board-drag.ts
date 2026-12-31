/**
 * A ticket that is picked up on the board (F39 slice 14), by the mouse or by the keyboard: where it would be put, and
 * what is said of it. Both end in one move (`onPut`), and a place is told the same way.
 *
 * By the keyboard: Space or Enter picks it up and puts it down, the arrows go up and down and to the columns that are
 * open to it, Escape or leaving the button leaves it where it was. The ticket itself stays where it is meanwhile, and a
 * line shows the place, so the focus is never lost.
 */

import { type DragMoveEvent, type DragStartEvent, getFirstCollision } from '@dnd-kit/core'
import { useState } from 'react'

import type { Grip } from './board-card'
import { afterOf, type ColumnId, type Columns, openTo, type Place, placeOf } from './board-columns'
import type { Go } from './board-moves'
import { SAID } from './board-words'
import type { WorkItem } from './work-types'

export interface Held {
  by: 'keyboard' | 'mouse'
  item: WorkItem
  /** Null while the mouse is over no column. */
  place: null | Place
}

interface Dragging {
  gripOf: (item: WorkItem) => Omit<Grip, 'hintId'>
  held: Held | null
  onCancel: () => void
  onDragMove: (event: DragMoveEvent) => void
  onDragStart: (event: DragStartEvent) => void
  onDrop: () => void
}

/** The place in a column for a card whose middle is at `y`: before the first ticket whose middle is under it. */
function placeAt(column: ColumnId, y: number, id: string, list: Element | null): Place {
  const cards = [...(list?.querySelectorAll<HTMLElement>('[data-ticket]') ?? [])].filter(card => card.dataset.ticket !== id)

  const at = cards.findIndex(card => {
    const { height, top } = card.getBoundingClientRect()

    return y < top + height / 2
  })

  return { at: column === 'done' ? 0 : at < 0 ? cards.length : at, column }
}

const STEPS: Readonly<Record<string, { across: number; down: number }>> = {
  ArrowDown: { across: 0, down: 1 },
  ArrowLeft: { across: -1, down: 0 },
  ArrowRight: { across: 1, down: 0 },
  ArrowUp: { across: 0, down: -1 }
}

/** One step of an arrow key; the place it was when there is none. */
function step(columns: Columns, item: WorkItem, { at, column }: Place, key: string): Place {
  const { across, down } = STEPS[key]!
  const open = openTo(item)
  const to = open[open.indexOf(column) + across] ?? column
  const most = to === 'done' ? 0 : columns[to].filter(({ id }) => id !== item.id).length

  return { at: Math.max(0, Math.min(most, at + down)), column: to }
}

/** `listOf`: the element with the cards of a column. */
export function useBoardDrag({
  columns,
  listOf,
  onGo,
  say
}: {
  columns: Columns
  listOf: (column: ColumnId) => Element | null
  onGo: Go
  say: (words: string) => void
}): Dragging {
  const [held, setHeld] = useState<Held | null>(null)

  const leave = () => {
    if (held) {
      say(SAID.stays(held.item))
      setHeld(null)
    }
  }

  const put = () => {
    if (!held?.place) {
      return leave()
    }

    const { item, place } = held
    const now = placeOf(columns, item.id)

    // It may be gone from the board meanwhile.
    if (!now || (now.column === place.column && now.at === place.at)) {
      return leave()
    }

    setHeld(null)
    onGo(item, place.column, afterOf(columns, item.id, place))
  }

  return {
    gripOf: item => {
      const mine = held?.by === 'keyboard' && held.item.id === item.id

      return {
        held: mine,
        onKey: key => {
          if (key === 'Escape') {
            leave()

            return true
          }

          if (!mine || !held.place || !Object.hasOwn(STEPS, key)) {
            return false
          }

          const place = step(columns, item, held.place, key)

          setHeld({ ...held, item, place })
          say(SAID.over(columns, item.id, place))

          return true
        },
        onLeave: () => mine && leave(),
        onToggle: () => {
          const place = placeOf(columns, item.id)

          if (mine) {
            put()
          } else if (place) {
            setHeld({ by: 'keyboard', item, place })
            say(SAID.pickedUp(columns, item, place))
          }
        }
      }
    },
    held,
    onCancel: leave,
    onDragMove: ({ active, collisions }) => {
      const box = active.rect.current.translated
      // `over` of the event is the column of the move before this one.
      const column = getFirstCollision(collisions, 'id') as ColumnId | null

      setHeld(now => {
        if (!now || !box) {
          return now
        }

        const place = column ? placeAt(column, box.top + box.height / 2, now.item.id, listOf(column)) : null

        return place?.at === now.place?.at && place?.column === now.place?.column ? now : { ...now, place }
      })
    },
    onDragStart: ({ active }) => {
      const item = Object.values(columns)
        .flat()
        .find(({ id }) => id === active.id)

      setHeld(item ? { by: 'mouse', item, place: placeOf(columns, item.id) } : null)
    },
    onDrop: put
  }
}
