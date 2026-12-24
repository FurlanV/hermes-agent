/**
 * F37 slice 15: the foot of the left panel. One row, "Settings", which looks like the rows at the top because it is a
 * place to go too, and above it an update when one is offered. It is outside the lists, so it stays in view while they
 * scroll. `$panelFootShown` says when it is there.
 *
 * Simple mode has no status bar while the foot shows, and chats are still recorded: until the badge that says so goes
 * (slice 31), the foot draws it, from the plugin's own registration, as a quiet line above the rest.
 */

import { useStore } from '@nanostores/react'
import { useNavigate } from 'react-router'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { SETTINGS_ROUTE } from '@/app/routes'
import { Codicon } from '@/components/ui/codicon'
import { KbdGroup } from '@/components/ui/kbd'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { ContribRender } from '@/contrib/react/boundary'
import { useI18n } from '@/i18n'
import { comboTokens } from '@/lib/keybinds/combo'
import { cn } from '@/lib/utils'
import { recordAction } from '@/store/desktop-metrics'
import { $interfaceMode } from '@/store/interface-mode'
import { $bindings } from '@/store/keybinds'
import { $statusbarVisible } from '@/store/statusbar-prefs'

import { allowedStatusbarItems } from '../managed/entry-points'
import { useFeatureFilter } from '../managed/features'
import { isCaptureBadge } from '../managed/simple-mode-items'
import { AppUpdatePanelLine } from '../update/update-status-item'

import { $panelFootShown } from './panel-foot-shown'

/** The rows at the top of the panel, as sidebar/index.tsx draws them. */
const ROW_CLASS =
  'flex h-7 w-full items-center justify-start gap-2 rounded-md border border-transparent px-2 text-left text-body font-medium text-(--ui-text-secondary) transition-colors duration-100 ease-out [-webkit-app-region:no-drag] hover:bg-(--ui-control-hover-background) hover:text-foreground hover:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring'

export function PanelFoot() {
  return useStore($panelFootShown) ? <Foot /> : null
}

function Foot() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const combo = useStore($bindings)['nav.settings']?.[0]

  return (
    <div data-slot="panel-foot">
      <SidebarMenu className="gap-px">
        <CaptureBadgeLine />
        <SidebarMenuItem className="empty:hidden">
          {/* The dot stands where the icons of the other rows do. */}
          <AppUpdatePanelLine className={cn(ROW_CLASS, '[&>span:first-child]:mx-[0.3125rem]')} />
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            className={ROW_CLASS}
            onClick={() => {
              recordAction('nav.settings', 'click')
              navigate(SETTINGS_ROUTE)
            }}
            type="button"
          >
            <Codicon
              className="size-4 shrink-0 text-[color-mix(in_srgb,currentColor_72%,transparent)]"
              name="settings-gear"
            />
            <span className="min-w-0 truncate">{t.commandCenter.nav.settings.title}</span>
            {combo && <KbdGroup className="ml-auto" keys={comboTokens(combo)} size="sm" />}
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  )
}

function CaptureBadgeLine() {
  const filter = useFeatureFilter()
  const mode = useStore($interfaceMode)
  const barShown = useStore($statusbarVisible)
  const badge = allowedStatusbarItems(useStatusbarContributions('right', isCaptureBadge), filter)

  return mode === 'simple' && !barShown
    ? badge.map(item => (
        <SidebarMenuItem
          className="flex min-h-6 items-center px-2 text-label text-(--ui-text-tertiary) empty:hidden"
          key={item.id}
        >
          {item.render && <ContribRender render={item.render} />}
        </SidebarMenuItem>
      ))
    : null
}
