/**
 * F24: a chat dragged out of its section. The section's own reordering runs on the same press (`ReorderableList` takes
 * the row nearest to the drop, however far), so a chat dropped on a project, on Pinned or on the message box would
 * also change the order of the list it left. In this panel it does not: a section reorders for a drop of its own.
 */

import { type RefObject, useEffect, useRef } from 'react'

const SECTIONS = '[data-session-pin-drop], [data-session-unpin-drop]'

interface Point {
  x: number
  y: number
}

/** Whether a drop at `at` is `section`'s: in its column, and in no other section. Below the last row is, too. */
function isDropOf(section: Element, at: Point): boolean {
  const own = section.getBoundingClientRect()

  return (
    at.x >= own.left &&
    at.x <= own.right &&
    ![...section.ownerDocument.querySelectorAll(SECTIONS)].some(other => {
      const { bottom, left, right, top } = other.getBoundingClientRect()

      return other !== section && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom
    })
  )
}

/** `reorder` for drops of its own, and the ref of the element around the section. */
export function useOwnReorder(
  reorder: ((ids: string[]) => void) | undefined
): [RefObject<HTMLDivElement | null>, typeof reorder] {
  const around = useRef<HTMLDivElement>(null)
  // Where the pointer was let go last. Null for a move with the keyboard, which is always the section's.
  const dropped = useRef<null | Point>(null)

  // eslint-disable-next-line no-restricted-syntax -- legitimate non-atom ref write (see eslint rule comment)
  useEffect(() => {
    const clear = () => {
      dropped.current = null
    }

    const onUp = (event: PointerEvent) => {
      dropped.current = { x: event.clientX, y: event.clientY }
    }

    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointerdown', clear, true)
    window.addEventListener('keydown', clear, true)

    return () => {
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointerdown', clear, true)
      window.removeEventListener('keydown', clear, true)
    }
  }, [])

  return [
    around,
    reorder &&
      (ids => {
        const section = around.current?.firstElementChild

        if (!section || !dropped.current || isDropOf(section, dropped.current)) {
          reorder(ids)
        }
      })
  ]
}
