/**
 * F37 slice 03: which parts of the window are the frame and which are the sheet.
 *
 * The frame is the column of the layout that holds the left panel, and the status bar. The sheet is everything beside
 * it: the chat, the pages, and any pane docked there. `sheet.css` paints both from the attributes set here.
 */

import { allPaneIds, type LayoutNode } from '@/components/pane-shell/tree/model'

export type Surface = 'frame' | 'sheet'

/** The panel of chats, in whichever column the user keeps it. */
const LEFT_PANEL = 'sessions'
const WORKSPACE = 'workspace'

interface Track {
  child: LayoutNode
  /** Takes no room on screen (a closed panel, a hidden pane). */
  collapsed: boolean
}

export interface SheetAttributes {
  'data-sheet-edge'?: 'end' | 'start'
  'data-sheet-surface'?: Surface
}

/**
 * The attributes of each child of a split. Only the split where the left panel and the workspace part tells them apart:
 * deeper in, a pane has the surface of the column it is in, and a child that holds both is split again below.
 * `data-sheet-edge` is the side of the sheet that meets the frame, where its corners are round; a closed panel leaves
 * the sheet square against the window.
 */
export function sheetAttributes(tracks: readonly Track[], horizontal: boolean): SheetAttributes[] {
  const panes = tracks.map(track => allPaneIds(track.child))
  const has = (id: string) => panes.some(ids => ids.includes(id))

  if (!has(WORKSPACE) || !has(LEFT_PANEL)) {
    return tracks.map(() => ({}))
  }

  const surfaces = panes.map((ids): Surface | undefined =>
    !ids.includes(LEFT_PANEL) ? 'sheet' : ids.includes(WORKSPACE) ? undefined : 'frame'
  )

  /** Whether the nearest track on screen, `step` away, is the frame. */
  const meetsFrame = (index: number, step: -1 | 1): boolean => {
    let next = index + step

    while (tracks[next]?.collapsed) {
      next += step
    }

    return surfaces[next] === 'frame'
  }

  return surfaces.map((surface, i) => {
    const edged = horizontal && surface === 'sheet'
    const edge = edged && meetsFrame(i, -1) ? 'start' : edged && meetsFrame(i, 1) ? 'end' : undefined

    return { 'data-sheet-edge': edge, 'data-sheet-surface': surface }
  })
}
