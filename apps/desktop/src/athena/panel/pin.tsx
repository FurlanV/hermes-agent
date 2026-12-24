/** F24: what the three-section panel changes for pins: the drop zone and the pin on a pinned row. The menu's: pin-label.tsx. */

import { useStore } from '@nanostores/react'
import { IconPin } from '@tabler/icons-react'

import { SidebarRowLeadGlyph } from '@/app/chat/sidebar/chrome'
import { $treeDragging, SESSION_TILE_DRAG } from '@/components/pane-shell/tree/store'
import { Codicon } from '@/components/ui/codicon'
import type { SessionInfo } from '@/hermes'
import { cn } from '@/lib/utils'
import { $sessionColorById, sessionColorFor } from '@/store/session-color'

import { useAthenaLook } from '../look/look'
import { PANEL_ICON_STROKE } from '../look/nav'

import { useInPanel } from './context'
import { PANEL_TEXT } from './text'

/**
 * Where a dragged chat is dropped to pin it, while there is no Pinned section. It takes no room, and is there before
 * the drag starts: `session-drag.ts` measures its targets once, when the drag begins.
 */
export function PinDropZone() {
  const dragging = useStore($treeDragging) === SESSION_TILE_DRAG

  return (
    <div aria-hidden className="pointer-events-none sticky top-0 z-10 h-0 shrink-0">
      <div
        className={cn(
          'absolute inset-x-0 top-0 flex h-7 items-center gap-1.5 rounded-md border border-dashed border-(--ui-stroke-primary) bg-(--ui-sidebar-surface-background) px-2 text-label text-(--ui-text-secondary)',
          'data-[session-drop-hover=true]:border-solid data-[session-drop-hover=true]:border-sidebar-ring data-[session-drop-hover=true]:text-foreground',
          !dragging && 'invisible'
        )}
        data-glass-opaque=""
        data-session-pin-drop=""
      >
        <Codicon name="pin" size="0.75rem" />
        {PANEL_TEXT.dropToPin}
      </div>
    </div>
  )
}

function PinGlyph({ session }: { session: SessionInfo }) {
  useStore($sessionColorById)
  const look = useAthenaLook()
  const color = sessionColorFor(session)

  return (
    <SidebarRowLeadGlyph style={color ? { color } : undefined}>
      {look ? (
        <IconPin aria-hidden className="size-4" stroke={PANEL_ICON_STROKE} />
      ) : (
        <Codicon name="pin" size="0.75rem" />
      )}
    </SidebarRowLeadGlyph>
  )
}

/** The pin in the place of a pinned chat's dot, while the dot has nothing to say. Null: the dot. */
export function usePinLead(session: SessionInfo, pinned: boolean): React.ReactNode {
  return useInPanel() && pinned ? <PinGlyph session={session} /> : null
}
