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

/** What is beside the sheet at one of its ends. */
type Beside = 'panel' | 'window'

export interface SheetAttributes {
  /** Under the row that holds the left panel, across the whole window. */
  'data-sheet-below'?: ''
  'data-sheet-end'?: Beside
  'data-sheet-start'?: Beside
  'data-sheet-surface'?: Surface
}

/**
 * The attributes of each child of a split. Only the split where the left panel and the workspace part tells them apart:
 * deeper in, a pane has the surface of the column it is in, and a child that holds both is split again below.
 *
 * Panes next to each other make one sheet. `data-sheet-start` and `data-sheet-end` are on the first and the last of
 * them, where its corners are round, and say what it stands beside: the left panel, or the window's edge.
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

  /** What the nearest track on screen, `step` away, is; undefined when it is another part of the sheet. */
  const beside = (index: number, step: -1 | 1): Beside | undefined => {
    let next = index + step

    while (tracks[next]?.collapsed) {
      next += step
    }

    return !tracks[next] ? 'window' : surfaces[next] === 'frame' ? 'panel' : undefined
  }

  return surfaces.map((surface, i) => {
    if (surface !== 'sheet') {
      return { 'data-sheet-surface': surface }
    }

    return horizontal
      ? { 'data-sheet-end': beside(i, 1), 'data-sheet-start': beside(i, -1), 'data-sheet-surface': surface }
      : {
          'data-sheet-below': i > 0 ? '' : undefined,
          'data-sheet-end': 'window',
          'data-sheet-start': 'window',
          'data-sheet-surface': surface
        }
  })
}
