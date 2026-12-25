/**
 * F36 slice 13: which status bar items stay in Simple mode.
 *
 * Simple mode used to hide the whole status bar, and with it whether capture is on, whether the cluster is connected
 * and that an update waits. Now it keeps a short bar with only the items that opted in:
 * - Athena's own items carry `data: SIMPLE_MODE_ITEM` on their registration;
 * - the Athena desktop plugin's capture badge is known by its registration: the plugin's source and the
 *   contribution's id. The plugin host stamps both, and the badge needs no mark of its own.
 * Nothing is matched by its label, and a mark on any other source's item is ignored.
 *
 * The bar itself is `simple-statusbar.tsx`; the policy that shows it is in `src/store/interface-mode.ts`.
 */

import { registry } from '@/contrib/registry'
import type { Contribution } from '@/contrib/types'
import { setModeContext } from '@/store/interface-mode'

import { $panelFootShown } from '../look/panel-foot-shown'

const STATUSBAR_AREAS = ['statusBar.left', 'statusBar.right'] as const

/** The mark: `registry.register({ …, data: SIMPLE_MODE_ITEM, source: 'athena' })`. */
export const SIMPLE_MODE_ITEM = Object.freeze({ simpleMode: true })

/** The capture badge of athena's `client/desktop-plugins/athena` (`ctx.register({ id: 'policy-badge' })`). */
const CAPTURE_BADGE = { id: 'athena:policy-badge', source: 'plugin:athena' } as const

/** The badge that says chats are recorded. The foot of the left panel draws it while Simple mode has no bar (F37). */
export const isCaptureBadge = (item: Contribution): boolean =>
  item.source === CAPTURE_BADGE.source && item.id === CAPTURE_BADGE.id

export function showsInSimpleMode(item: Contribution): boolean {
  return isCaptureBadge(item) || (item.source === 'athena' && item.data === SIMPLE_MODE_ITEM)
}

/**
 * Tell the mode policy whether such an item is registered. While the left panel shows its foot, the panel says what
 * the short bar would (F37 slice 15), so the policy hears of none and the bar goes. Called once at
 * boot; returns the removal.
 */
export function installSimpleModeItems(): () => void {
  const update = () =>
    setModeContext({
      athenaStatusItems:
        !$panelFootShown.get() && STATUSBAR_AREAS.some(area => registry.getArea(area).some(showsInSimpleMode))
    })

  const offs = STATUSBAR_AREAS.map(area => registry.subscribeArea(area, update))

  offs.push($panelFootShown.subscribe(update))

  return () => {
    offs.forEach(off => off())
    setModeContext({ athenaStatusItems: false })
  }
}
