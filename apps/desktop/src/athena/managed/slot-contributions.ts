/**
 * What a `<Slot>` draws, less what a feature row hides (F36 slice 19).
 *
 * A plugin puts its own controls into slots (`composer.actions`, `titleBar.center`, …), outside every list the feature
 * filter narrows. A row names one as `slot:<area>/<contribution id>`; the id carries the plugin's (`athena:project-tag`).
 * The contribution stays registered, so turning the row on draws it again at once. One no row names is drawn, as upstream.
 */

import { useMemo } from 'react'

import { useContributions } from '@/contrib/react/use-contributions'
import type { Contribution } from '@/contrib/types'

import { allowedEntries, useFeatureFilter } from './features'

export const slotEntry = (area: string, id: string): string => `slot:${area}/${id}`

export function useAllowedContributions(area: string): readonly Contribution[] {
  const items = useContributions(area)
  const filter = useFeatureFilter()

  return useMemo(() => allowedEntries(items, item => filter(slotEntry(area, item.id))), [area, filter, items])
}
