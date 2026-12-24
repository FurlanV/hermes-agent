/**
 * F37: what is at the window's edges under the look, for the stylesheets and for main.
 *
 * - `data-athena-panel` on <html> is where the open left panel is: at the window's start or end, or "closed". A window
 *   with no left panel of its own (a chat in its own window) has "none", and no sheet.
 * - `data-athena-caption` is there when the system draws the window's buttons at the right, over the sheet's corner.
 * - Main is told what is under the macOS buttons, and moves them into the middle of the bar there
 *   (electron/athena/window-chrome.ts).
 */

import { computed } from 'nanostores'

import { TITLEBAR_CHROME_CHANGED_EVENT } from '@/app/shell/titlebar'
import { allPaneIds, type LayoutNode } from '@/components/pane-shell/tree/model'
import { $layoutTree } from '@/components/pane-shell/tree/store'
import { $panesFlipped } from '@/store/layout'
import { $connection } from '@/store/session'

import type { AthenaWindowChromeApi, WindowButtonsPlace } from '../../../electron/athena/window-chrome-types'
import { LEFT_PANEL_PANE_ID } from '../managed/chat-name'

import { $athenaLook } from './look'
import { $panelFootShown } from './panel-foot-shown'

export type PanelPlace = 'closed' | 'end' | 'none' | 'start'

export const PANEL_ATTRIBUTE = 'data-athena-panel'
export const CAPTION_ATTRIBUTE = 'data-athena-caption'

const hasSheet = (tree: LayoutNode | null): boolean => {
  const ids = tree ? allPaneIds(tree) : []

  return ids.includes(LEFT_PANEL_PANE_ID) && ids.includes('workspace')
}

export const panelPlace = (tree: LayoutNode | null, open: boolean, flipped: boolean): PanelPlace =>
  !hasSheet(tree) ? 'none' : !open ? 'closed' : flipped ? 'end' : 'start'

export const buttonsPlace = (panel: PanelPlace): WindowButtonsPlace =>
  panel === 'closed' || panel === 'end' ? 'sheet' : 'panel'

const bridge = () =>
  (window as { athenaDesktop?: { windowChrome?: AthenaWindowChromeApi } }).athenaDesktop?.windowChrome

/** Called once at boot; returns what undoes it. */
export function installWindowFrame(): () => void {
  const root = document.documentElement

  const $place = computed([$athenaLook, $layoutTree, $panelFootShown, $panesFlipped], (look, tree, open, flipped) =>
    look ? panelPlace(tree, open, flipped) : null
  )

  const $caption = computed([$athenaLook, $connection], (look, connection) =>
    Boolean(look && ((connection?.nativeOverlayWidth ?? 0) > 0 || connection?.customWindowControls))
  )

  const moved = () => window.dispatchEvent(new CustomEvent(TITLEBAR_CHROME_CHANGED_EVENT))

  const offPlace = $place.subscribe(place => {
    if (place) {
      root.setAttribute(PANEL_ATTRIBUTE, place)
    } else {
      root.removeAttribute(PANEL_ATTRIBUTE)
    }

    bridge()?.place(place && buttonsPlace(place))
    moved()
  })

  const offCaption = $caption.subscribe(caption => {
    root.toggleAttribute(CAPTION_ATTRIBUTE, caption)
    moved()
  })

  return () => {
    offPlace()
    offCaption()
    root.removeAttribute(PANEL_ATTRIBUTE)
    root.removeAttribute(CAPTION_ATTRIBUTE)
  }
}
