/**
 * F37: the rows at the top of the left panel and at its foot, as the wireframes draw them. Hermes draws the rows
 * (`app/chat/sidebar/index.tsx`); this has their icons, their order and their shortcuts. nav.css has the rest.
 */

import { IconCloud, IconEdit, IconFiles, IconInbox, IconPuzzle, IconServer2, type Icon as TablerIcon } from '@tabler/icons-react'

import type { SidebarNavItem } from '@/app/types'
import { KbdGroup } from '@/components/ui/kbd'
import { registry } from '@/contrib/registry'
import { comboTokens, formatCombo } from '@/lib/keybinds/combo'
import { cn } from '@/lib/utils'
import { SIDEBAR_NAV_PREFS_AREA, type SidebarNavPrefsContribution } from '@/store/sidebar-nav'

import { $athenaLook, useAthenaLook } from './look'

/** The stroke of the wireframes' icons. */
export const PANEL_ICON_STROKE = 1.6

/** The pages' own ids (hpc-page.tsx, expedition-page.tsx, projects/inbox.tsx), which this file must not load: the panel draws before them. */
const HPC = 'athena-hpc-page'
const EXPEDITION = 'athena-expedition-page'
const INBOX = 'athena-projects-inbox'

const ICONS: Readonly<Record<string, TablerIcon>> = {
  'new-session': IconEdit,
  [EXPEDITION]: IconCloud,
  [HPC]: IconServer2,
  [INBOX]: IconInbox,
  artifacts: IconFiles,
  capabilities: IconPuzzle
}

/** A row's icon. A row the wireframes do not have (Messaging, a plugin's) keeps its own. */
export function NavIcon({ className, item }: { className?: string; item: Pick<SidebarNavItem, 'icon' | 'id'> }) {
  const Icon = useAthenaLook() ? ICONS[item.id] : undefined

  return Icon ? (
    <Icon aria-hidden className={className} stroke={PANEL_ICON_STROKE} />
  ) : (
    <item.icon className={className} />
  )
}

/** A row's shortcut: plain words, as the system's menus write it ("⌘N", "Ctrl+N"). Key caps while the look is off. */
export function NavShortcut({ className, combo }: { className?: string; combo?: string }) {
  if (useAthenaLook()) {
    return combo ? (
      <span className={cn('ml-auto', className)} data-slot="nav-shortcut">
        {formatCombo(combo)}
      </span>
    ) : null
  }

  return <KbdGroup className={cn('ml-auto', className)} keys={combo ? comboTokens(combo) : []} size="sm" />
}

const ORDER = ['new-session', INBOX, 'artifacts', 'capabilities', HPC, EXPEDITION]

/** The rows' order while the look is on. After a plugin's own order, which wins, and before the pages' (1000, 1001). */
export function installNavOrder(): () => void {
  let remove = () => {}

  const off = $athenaLook.subscribe(on => {
    remove()

    remove = on
      ? registry.register({
          area: SIDEBAR_NAV_PREFS_AREA,
          data: { order: ORDER } satisfies SidebarNavPrefsContribution,
          id: 'athena-look-order',
          order: 999,
          source: 'athena'
        })
      : () => {}
  })

  return () => {
    off()
    remove()
  }
}
