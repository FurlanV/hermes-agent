/**
 * F37b: the top of a chat in Simple mode, in place of the tab strip (`chat-name.ts` says when).
 *
 * - One thing open: the chat's name, which opens the chat's own menu (rename, pin, archive…). A chat with nothing sent
 *   yet has no menu, so its name is plain text.
 * - More than one: the name opens the list of what is open. A row goes to it, closes it, or opens its menu.
 *
 * Whatever is in front and can leave the zone (a file preview, a chat opened beside another) also has a close button.
 * In the title bar band the row moves the window; only its controls do not.
 */

import { useStore } from '@nanostores/react'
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
  const [open, setOpen] = useState(false)

  // A name too long for the row ends in an ellipsis and shows in full in the tooltip.
  const name = (
    <OverflowTip label={item.label} placement="toolbar">
      <span className="truncate text-body font-semibold">{item.label}</span>
    </OverflowTip>
  )

  if (!actions) {
    return <span className="flex min-w-0 items-center px-2.5 text-foreground">{name}</span>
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
  // The chat's menu appears with its first message, without the zone drawing again.
  useStore($selectedStoredSessionId)

  const active = tabs.find(tab => tab.id === activeId)

  if (!active) {
    return null
  }

  // Closing the chat in the workspace only empties it, so that is in its menu and not a button.
  const close = activeId === 'workspace' ? undefined : onCloseTab(activeId)

  return (
    <div
      {...props}
      className={cn(
        'flex min-w-0 flex-1 items-center gap-0.5 pl-3 pr-2 select-none',
        inTitlebar ? 'h-full [-webkit-app-region:drag]' : 'h-7',
        belowControls && 'absolute inset-x-0 bottom-0',
        className
      )}
      data-slot="chat-header"
    >
      {lead}
      {wrapName(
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
    </div>
  )
}
