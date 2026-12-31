/**
 * F37b: the top of a chat, in place of the tab strip (`chat-name.ts` says when).
 *
 * - One thing open: the chat's name. Under the look, the button with three dots at the row's end opens the chat's own
 *   menu (rename, pin, archive…), and a chat with nothing sent yet has no name and no menu. Without the look, the name
 *   itself opens the menu.
 * - More than one: the name opens the list of what is open. A row goes to it, closes it, or opens its menu.
 *
 * With row F39 on, a chat of a project has the project's name and tabs over this row (F39 slice 03): the row is then under
 * the window's band, whatever room there is beside its buttons. Under it is the ticket the chat is about (F39 slice 16).
 *
 * Whatever is in front and can leave the zone (a file preview, a chat opened beside another) also has a close button.
 * In the title bar band the row moves the window; only its controls do not.
 */

import { useStore } from '@nanostores/react'
import { IconDots } from '@tabler/icons-react'
import { type ComponentProps, type ReactElement, type ReactNode, useState } from 'react'

import { CompactTabPicker } from '@/components/pane-shell/tree/renderer/compact-tab-picker'
import type { TabActionsMenu } from '@/components/pane-shell/tree/renderer/track-model'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { PaneStripGlyph } from '@/components/ui/pane-tab'
import { OverflowTip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { $selectedStoredSessionId } from '@/store/session'

import { useChatTabs } from '../folders/chat-project'
import { useAthenaLook } from '../look/look'
import { DraftTicketName } from '../projects/ticket-line'

interface OpenItem {
  id: string
  label: ReactNode
  title: string
}

interface ChatHeaderProps extends ComponentProps<'div'> {
  activeId: string
  /** The title bar's buttons leave too little room beside them: the row sits under the band. */
  belowControls: boolean
  inTitlebar: boolean
  /** What comes before the name: the chat's project. */
  lead?: ReactNode
  /** Another of the kind in front (a browser page); a chat has none. */
  newTab: { label: string; onSelect: () => void } | null
  /** How to close an open item; undefined when it cannot be closed. */
  onCloseTab: (id: string) => (() => void) | undefined
  onSelectTab: (id: string) => void
  tabActions: (id: string) => TabActionsMenu | undefined
  tabs: OpenItem[]
  /** The right-click menu of what is in front. */
  wrapName?: (name: ReactElement) => ReactNode
}

function ChatName({ actions, item }: { actions?: TabActionsMenu; item: OpenItem }) {
  const look = useAthenaLook()
  const [open, setOpen] = useState(false)

  // A name too long for the row ends in an ellipsis and shows in full in the tooltip.
  const name = (
    <OverflowTip label={item.label} placement="toolbar">
      <span className={cn('truncate text-body', look ? 'font-medium' : 'font-semibold')}>{item.label}</span>
    </OverflowTip>
  )

  if (look || !actions) {
    return (
      <span className="flex min-w-0 items-center px-2.5 text-foreground" data-slot="chat-name">
        {name}
      </span>
    )
  }

  return actions({
    onOpenChange: setOpen,
    open,
    trigger: (
      <Button
        className="min-w-0 shrink text-foreground [-webkit-app-region:no-drag]"
        data-slot="chat-name"
        size="sm"
        variant="ghost"
      >
        {name}
        <Codicon className="text-(--ui-text-tertiary)" name="chevron-down" size="0.75rem" />
      </Button>
    )
  })
}

/** The chat's menu, at the end of the row. */
function ChatMenu({ actions, item }: { actions: TabActionsMenu; item: OpenItem }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)

  return actions({
    onOpenChange: setOpen,
    open,
    trigger: (
      <Button
        aria-label={t.zones.tabActions(item.title)}
        className="text-(--ui-text-tertiary) [-webkit-app-region:no-drag]"
        data-slot="chat-menu"
        size="icon-titlebar"
        variant="ghost"
      >
        <IconDots className="size-4.25" stroke={1.6} />
      </Button>
    )
  })
}

export function ChatHeader({
  activeId,
  belowControls,
  className,
  inTitlebar,
  lead,
  newTab,
  onCloseTab,
  onSelectTab,
  tabActions,
  tabs,
  wrapName = name => name,
  ...props
}: ChatHeaderProps) {
  const { t } = useI18n()
  const look = useAthenaLook()
  // The chat's menu appears with its first message, without the zone drawing again.
  const started = Boolean(useStore($selectedStoredSessionId))

  const projectTabs = useChatTabs(
    activeId,
    tabs.map(tab => tab.id)
  )

  const active = tabs.find(tab => tab.id === activeId)

  if (!active) {
    return null
  }

  // Closing the chat in the workspace only empties it, so that is in its menu and not a button.
  const close = activeId === 'workspace' ? undefined : onCloseTab(activeId)
  const actions = look ? tabActions(activeId) : undefined
  const unnamed = look && activeId === 'workspace' && tabs.length === 1 && !started

  const row = (
    <div
      {...(projectTabs ? {} : props)}
      className={cn(
        'flex min-w-0 flex-1 items-center gap-0.5 pl-3 pr-2 select-none',
        !projectTabs && inTitlebar ? 'h-full [-webkit-app-region:drag]' : 'h-7',
        !projectTabs && belowControls && 'absolute inset-x-0 bottom-0',
        !projectTabs && className
      )}
      data-beside-controls={!projectTabs && inTitlebar ? '' : undefined}
      data-slot="chat-header"
    >
      {projectTabs ? null : lead}
      {unnamed ? (
        <DraftTicketName />
      ) : (
        wrapName(
          <span className="flex min-w-0 items-center">
            {tabs.length > 1 ? (
              <CompactTabPicker
                activeId={activeId}
                compact={{ countLabel: t.zones.openCount(tabs.length), onCloseTab }}
                newTab={null}
                onSelect={onSelectTab}
                tabActions={tabActions}
                tabs={tabs}
              />
            ) : (
              <ChatName actions={tabActions(activeId)} item={active} />
            )}
          </span>
        )
      )}
      {close && (
        <PaneStripGlyph
          icon={<Codicon name="close" size="0.8125rem" />}
          label={t.zones.closeItem(active.title)}
          onSelect={close}
        />
      )}
      {newTab && (
        <PaneStripGlyph
          icon={<Codicon name="add" size="0.8125rem" />}
          label={newTab.label}
          onSelect={newTab.onSelect}
        />
      )}
      {look && <span aria-hidden className="min-w-12 flex-1" />}
      {actions && <ChatMenu actions={actions} item={active} />}
    </div>
  )

  return projectTabs ? (
    <div {...props} className={cn('min-w-0 flex-1', className)} data-slot="project-chat-header">
      {projectTabs.tabs}
      {row}
      {projectTabs.ticket}
    </div>
  ) : (
    row
  )
}
