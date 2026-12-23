/**
 * F36 slice 13: the status bar of Simple mode. It is upstream's bar with only the items that opted in
 * (`simple-mode-items.ts`), so none of upstream's readouts, nor the status poll behind them, runs here.
 *
 * An item may draw nothing (no update, HPC not set up). When none of them draws, the bar takes no space.
 */

import { useStore } from '@nanostores/react'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { $chatOnboardingSolo } from '@/store/onboarding-intro'

import { allowedStatusbarItems } from './entry-points'
import { useFeatureFilter } from './features'
import { showsInSimpleMode } from './simple-mode-items'

/** Hidden while neither side of the bar has an element in it. */
const NO_SPACE_WHEN_EMPTY = 'not-has-[>div>*]:hidden'

export function SimpleStatusbar() {
  const filter = useFeatureFilter()
  const demoLayout = useStore($chatOnboardingSolo)
  const left = useStatusbarContributions('left', showsInSimpleMode)
  const right = useStatusbarContributions('right', showsInSimpleMode)

  // The first-run intro has no status bar, as upstream's.
  return demoLayout ? null : (
    <StatusbarControls
      className={NO_SPACE_WHEN_EMPTY}
      items={allowedStatusbarItems(right, filter)}
      leftItems={allowedStatusbarItems(left, filter)}
    />
  )
}
