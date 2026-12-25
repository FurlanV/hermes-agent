/** F37: the title bar's icons under the look, by Hermes' name for each. */

import {
  type Icon,
  IconLayoutDashboard,
  IconLayoutSidebar,
  IconLayoutSidebarRight,
  IconSettings
} from '@tabler/icons-react'

import { useAthenaLook } from './look'

const LOOK_ICONS: Record<string, Icon | undefined> = {
  layout: IconLayoutDashboard,
  'layout-sidebar-left': IconLayoutSidebar,
  'layout-sidebar-right': IconLayoutSidebarRight,
  'settings-gear': IconSettings
}

export function useLookTitlebarIcon(name: string): Icon | undefined {
  return useAthenaLook() ? LOOK_ICONS[name] : undefined
}
