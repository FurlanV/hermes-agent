/**
 * F37: the buttons of the title bar under the look. Settings and the right panel stay buttons; layout, the HUD and
 * swap sides are in one "Layout" menu. It has its own icon: the dots beside it are the menu of the chat or the project. With the row off, the title bar is Hermes' own.
 */
import { computed } from 'nanostores'
import { useState } from 'react'

import { titlebarButtonClass } from '@/app/shell/titlebar'
import type { TitlebarTool } from '@/app/shell/titlebar-controls'
import { TitlebarIcon } from '@/app/shell/titlebar-icon'
import { resetLayoutTree } from '@/components/pane-shell/tree/store'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { triggerHaptic } from '@/lib/haptics'
import { useKeybindHint } from '@/lib/keybinds/use-keybind-hint'
import { cn } from '@/lib/utils'
import { recordAction } from '@/store/desktop-metrics'
import { TITLEBAR_ARRANGEMENT, type TitlebarArrangement } from '@/store/titlebar-app-actions'

import { $athenaLook } from './look'
import { $panelFootShown } from './panel-foot-shown'

const LOOK_ARRANGEMENT: TitlebarArrangement = { appActions: ['settings', 'more'], rightFixed: ['right-sidebar'] }

/** While the left panel has Settings at its foot (slice 15), the title bar does not. */
const PANEL_OPEN_ARRANGEMENT: TitlebarArrangement = { ...LOOK_ARRANGEMENT, appActions: ['more'] }

/** Which buttons stand where. The title bar draws it and the space beside the tabs is counted from it. */
export const $titlebarArrangement = computed([$athenaLook, $panelFootShown], (look, foot) => {
  if (!look) {
    return TITLEBAR_ARRANGEMENT
  }

  return foot ? PANEL_OPEN_ARRANGEMENT : LOOK_ARRANGEMENT
})

const MENU_LABEL = 'Layout'

/** The tools in the menu, in order. The layout button's own tooltip has no shortcut, so its action is named here. */
const MENU_TOOLS = [
  { action: 'layout.editMode', id: 'layout' },
  { action: 'view.flipPanes', id: 'flip-panes' },
  { action: 'view.toggleHud', id: 'hud' }
] as const

export function TitlebarMoreMenu({ tools }: { tools: readonly TitlebarTool[] }) {
  const [open, setOpen] = useState(false)

  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <TooltipProvider delayDuration={0}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={MENU_LABEL}
                className={cn(titlebarButtonClass, 'bg-transparent select-none')}
                onPointerDown={event => event.stopPropagation()}
                size="icon-titlebar"
                type="button"
                variant="ghost"
              >
                <TitlebarIcon name="layout" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{MENU_LABEL}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent align="end" className="w-56">
        {MENU_TOOLS.map(({ action, id }) => {
          const tool = tools.find(item => item.id === id)

          return tool && <MoreItem action={action} key={id} tool={tool} />
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            triggerHaptic('warning')
            resetLayoutTree()
          }}
        >
          Reset layout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MoreItem({ action, tool }: { action: string; tool: TitlebarTool }) {
  const hint = useKeybindHint(action)

  return (
    <DropdownMenuItem
      onSelect={() => {
        if (tool.actionId) {
          recordAction(tool.actionId, 'click')
        }

        tool.onSelect?.()
      }}
    >
      {tool.label}
      {hint && <DropdownMenuShortcut>{hint}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  )
}
