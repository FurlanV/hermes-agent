/**
 * Settings › HPC cluster: the page of its own that holds the HPC cluster settings (F19 slice 45).
 *
 * - The page is the view `hpc` (`/settings?tab=hpc`), listed in the Settings sidebar after "Model". Its entry in the
 *   feature registry is `settings:hpc`, on row F19: with the row off the sidebar, the route guard, the command
 *   palette, the settings search and the deep links all leave it out, as for every other page a row turns off.
 * - A stock build has no feature filter, so everything here also asks `$hpcClusterOn`: no sidebar entry, no palette
 *   row, and a `?tab=hpc` link lands on the Settings home.
 * - The settings themselves are `AthenaHpcSettings` (hpc-settings.tsx).
 */

import { useStore } from '@nanostores/react'
import { useEffect } from 'react'

import type { OverlayNavGroup } from '@/app/overlays/overlay-split-layout'
import { SettingsContent } from '@/app/settings/primitives'
import { type IconComponent, Terminal } from '@/lib/icons'
import { requestRoute } from '@/store/recovery-requests'

import { $clientConfig } from './client-config'
import { $hpcClusterOn } from './hpc-cluster'
import { AthenaHpcSettings, HPC_SETTINGS } from './hpc-settings'
import { isSettingsPageAllowed } from './settings-entries'

/** The view id: `?tab=hpc`, entry `settings:hpc`. */
export const HPC_SETTINGS_VIEW = 'hpc'

export const HPC_SETTINGS_HREF = `/settings?tab=${HPC_SETTINGS_VIEW}`

export const HPC_SETTINGS_ICON: IconComponent = Terminal

/** Open the page from anywhere in the app (the link under the local models). */
export const openHpcSettings = (): void => requestRoute(HPC_SETTINGS_HREF)

/** The page. `AthenaHpcSettings` shows nothing while row F19 is off, or in a stock build. */
export function AthenaHpcSettingsPage() {
  return (
    <SettingsContent>
      <AthenaHpcSettings />
    </SettingsContent>
  )
}

/**
 * The sidebar entry, for src/app/settings/index.tsx to put after "Model" while `useHpcSettingsListed` says so. The
 * nav's own filter (`filterSettingsNav`) drops it as well when `settings:hpc` is refused.
 */
export const hpcSettingsNavGroup = (active: boolean, onSelect: () => void): OverlayNavGroup => ({
  active,
  icon: HPC_SETTINGS_ICON,
  id: HPC_SETTINGS_VIEW,
  label: HPC_SETTINGS.title,
  onSelect
})

/** Whether Settings lists the page: only while the HPC cluster is on (row F19, in the Athena build). */
export const useHpcSettingsListed = (): boolean => useStore($hpcClusterOn)

/**
 * A stock build has no route guard for the page (its filter allows everything), so a `?tab=hpc` link goes to the
 * Settings home there. In the Athena build the route guard does this, with its notice, when the row is off.
 */
export function useHpcSettingsStockFallback(active: boolean, openHome: () => void): void {
  const stock = useStore($clientConfig)?.variant === 'stock'

  useEffect(() => {
    if (active && stock) {
      openHome()
    }
  }, [active, openHome, stock])
}

export interface HpcPaletteEntry {
  icon: IconComponent
  id: string
  keywords: string[]
  label: string
}

/**
 * The command palette's row for the page (the root list and the Settings search), as `backupPaletteEntries` gives
 * the Backup rows. Empty while the HPC cluster is off or the page is refused.
 */
export function hpcPaletteEntries(): HpcPaletteEntry[] {
  return $hpcClusterOn.get() && isSettingsPageAllowed(HPC_SETTINGS_VIEW)
    ? [
        {
          icon: HPC_SETTINGS_ICON,
          id: HPC_SETTINGS_VIEW,
          keywords: [
            'settings',
            'hpc',
            'cluster',
            'slurm',
            'username',
            'account',
            'partition',
            'project folder',
            'folders',
            'test connection',
            'pause',
            'trash'
          ],
          label: HPC_SETTINGS.title
        }
      ]
    : []
}
