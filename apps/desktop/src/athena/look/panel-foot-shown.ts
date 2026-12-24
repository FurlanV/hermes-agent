/**
 * F37 slice 15: whether the left panel is open with its foot, which holds Settings and an update.
 *
 * One answer for all who ask, so that nothing is shown twice: the foot itself (panel-foot.tsx), the title bar, which
 * has Settings only without it (titlebar-tools.tsx), and Simple mode's short status bar, which comes back without it
 * (managed/simple-mode-items.ts).
 *
 * In a narrow window the panel leaves the layout and shows over the chat for a moment, so it counts as closed there.
 */

import { atom, computed, onMount } from 'nanostores'

import { $narrowViewport, $paneVisible } from '@/components/pane-shell/tree/store'
import { $chatOnboardingSolo } from '@/store/onboarding-intro'

import { $athenaLook } from './look'

/** The left panel's pane, as controller.tsx registers it. */
export const LEFT_PANEL_PANE_ID = 'sessions'

/** The pane's own store, asked when first read: hermes' tests load this file with a layout store that has no panes. */
const $panelOpen = atom(false)

onMount($panelOpen, () => $paneVisible(LEFT_PANEL_PANE_ID).subscribe(open => $panelOpen.set(open)))

export const $panelFootShown = computed(
  [$athenaLook, $panelOpen, $narrowViewport, $chatOnboardingSolo],
  (look, open, narrow, firstRun) => look && open && !narrow && !firstRun
)
