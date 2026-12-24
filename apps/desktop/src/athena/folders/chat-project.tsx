/**
 * F37 slice 24: the project of a chat that has one, where the chat's name is.
 *
 * - The chat's header in Simple mode: the project before the name, which opens the project's page.
 * - The tabs of Advanced: the project in the tab's tip, and in the chat's menu (chat-project-item.tsx).
 */

import { useStore } from '@nanostores/react'
import { IconChevronRight } from '@tabler/icons-react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { PaneTabLabel } from '@/components/ui/pane-tab'
import { OverflowTip } from '@/components/ui/tooltip'
import { $selectedStoredSessionId } from '@/store/session'
import { TILE_PANE_PREFIX } from '@/store/session-focus'

import { useAthenaLook } from '../look/look'

import { PROJECT_OF_CHAT, useChatProject } from './chat-project-item'
import { openFolderPage } from './folder-page'
import { $newChatProjectOn } from './new-chat-scope'
import { $managedFolders } from './store'

function useChatOfPane(paneId: string): null | string {
  const selected = useStore($selectedStoredSessionId)

  return paneId === 'workspace'
    ? selected
    : paneId.startsWith(TILE_PANE_PREFIX)
      ? paneId.slice(TILE_PANE_PREFIX.length)
      : null
}

/** "SHANK3 cohorts ›", before the chat's name. A project made from a folder of the user's has no page to open. */
export function ChatHeaderProject({ paneId }: { paneId: string }) {
  const project = useChatProject(useChatOfPane(paneId))
  const managed = useStore($managedFolders)
  const look = useAthenaLook()

  if (!project) {
    return null
  }

  const name = (
    <OverflowTip label={project.label} placement="toolbar">
      <span className="truncate text-body">{project.label}</span>
    </OverflowTip>
  )

  // It gives up its width before the chat's name does.
  return (
    <span className="flex min-w-12 shrink-[99999] items-center text-(--ui-text-tertiary)" data-slot="chat-project">
      {managed.has(project.id) ? (
        <Button
          className="min-w-0 shrink font-normal text-(--ui-text-tertiary) hover:text-foreground [-webkit-app-region:no-drag]"
          onClick={() => void openFolderPage(project.id)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {name}
        </Button>
      ) : (
        <span className="flex min-w-0 items-center px-2.5">{name}</span>
      )}
      {look ? (
        <IconChevronRight aria-hidden className="size-3.25 shrink-0" stroke={1.6} />
      ) : (
        <span aria-hidden className="shrink-0">
          ›
        </span>
      )}
    </span>
  )
}

/** A tab's name, with the chat's project in its tip. */
export function ChatTabLabel({ children, paneId }: { children: ReactNode; paneId: string }) {
  const on = useStore($newChatProjectOn)
  const project = useChatProject(useChatOfPane(paneId))

  return (
    <PaneTabLabel
      tip={
        on && project ? (
          <>
            {children}
            <span className="block opacity-70">{PROJECT_OF_CHAT(project.label)}</span>
          </>
        ) : undefined
      }
    >
      {children}
    </PaneTabLabel>
  )
}
