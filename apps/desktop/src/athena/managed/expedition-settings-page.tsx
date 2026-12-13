/**
 * Settings › Expedition: the page that holds the Expedition settings (F28 slice 10), as Settings › HPC cluster
 * holds the HPC's (hpc-settings-page.tsx).
 *
 * - The page is the view `expedition` (`/settings?tab=expedition`), listed in the Settings sidebar after "HPC
 *   cluster" (after "Model" while the HPC cluster is off). Its entry in the feature registry is
 *   `settings:expedition`, on row F28: with the row off the sidebar, the route guard, the command palette, the
 *   settings search and the deep links all leave it out, as for every other page a row turns off.
 * - A stock build has no feature filter, so everything here also asks `$expeditionOn`: no sidebar entry, no palette
 *   row, and a `?tab=expedition` link lands on the Settings home.
 * - The settings themselves are `AthenaExpeditionSettings` (expedition-settings.tsx).
 */

import { useStore } from '@nanostores/react'
import { useEffect } from 'react'

import type { OverlayNavGroup } from '@/app/overlays/overlay-split-layout'
import { SettingsContent } from '@/app/settings/primitives'
import { Cloud, type IconComponent } from '@/lib/icons'
import { requestRoute } from '@/store/recovery-requests'

import { $clientConfig } from './client-config'
import { $expeditionOn } from './expedition'
import { AthenaExpeditionSettings, EXPEDITION_SETTINGS } from './expedition-settings'
import { isSettingsPageAllowed } from './settings-entries'

/** The view id: `?tab=expedition`, entry `settings:expedition`. */
export const EXPEDITION_SETTINGS_VIEW = 'expedition'

export const EXPEDITION_SETTINGS_HREF = `/settings?tab=${EXPEDITION_SETTINGS_VIEW}`

export const EXPEDITION_SETTINGS_ICON: IconComponent = Cloud

/** Open the page from anywhere in the app. */
export const openExpeditionSettings = (): void => requestRoute(EXPEDITION_SETTINGS_HREF)

/** The page. `AthenaExpeditionSettings` shows nothing while row F28 is off, or in a stock build. */
export function AthenaExpeditionSettingsPage() {
  return (
    <SettingsContent>
      <AthenaExpeditionSettings />
    </SettingsContent>
  )
}

/**
 * The sidebar entry, for src/app/settings/index.tsx to list while `useExpeditionSettingsListed` says so. The nav's
 * own filter (`filterSettingsNav`) drops it as well when `settings:expedition` is refused.
 */
export const expeditionSettingsNavGroup = (active: boolean, onSelect: () => void): OverlayNavGroup => ({
  active,
  icon: EXPEDITION_SETTINGS_ICON,
  id: EXPEDITION_SETTINGS_VIEW,
  label: EXPEDITION_SETTINGS.title,
  onSelect
})

/** Whether Settings lists the page: only while Expedition is on (row F28, in the Athena build). */
export const useExpeditionSettingsListed = (): boolean => useStore($expeditionOn)

/**
 * A stock build has no route guard for the page (its filter allows everything), so a `?tab=expedition` link goes to
 * the Settings home there. In the Athena build the route guard does this, with its notice, when the row is off.
 */
export function useExpeditionSettingsStockFallback(active: boolean, openHome: () => void): void {
  const stock = useStore($clientConfig)?.variant === 'stock'

  useEffect(() => {
    if (active && stock) {
      openHome()
    }
  }, [active, openHome, stock])
}

export interface ExpeditionPaletteEntry {
  icon: IconComponent
  id: string
  keywords: string[]
  label: string
}

/**
 * The command palette's row for the page (the root list and the Settings search), as `hpcPaletteEntries` gives the
 * HPC cluster's. Empty while Expedition is off or the page is refused.
 */
export function expeditionPaletteEntries(): ExpeditionPaletteEntry[] {
  return $expeditionOn.get() && isSettingsPageAllowed(EXPEDITION_SETTINGS_VIEW)
    ? [
        {
          icon: EXPEDITION_SETTINGS_ICON,
          id: EXPEDITION_SETTINGS_VIEW,
          keywords: ['settings', 'expedition', 'workbench', 'cloudera', 'cml', 'key', 'test connection'],
          label: EXPEDITION_SETTINGS.title
        }
      ]
    : []
}
