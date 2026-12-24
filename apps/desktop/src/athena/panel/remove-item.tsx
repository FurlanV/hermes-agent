/** F24 slice 11: "Remove from project" in a chat's menu, for a chat that is in one. */

import { useStore } from '@nanostores/react'

import { type MenuKit, renderActionItem } from '@/components/ui/actions-menu'
import { triggerHaptic } from '@/lib/haptics'

import { projectOfChat } from './chat-place'
import { $removeFromProjectOn, removeFromProject } from './remove'
import { PANEL_TEXT } from './text'

/** Its words take one line: the menu is a little wider while it has the item. */
export const REMOVE_ITEM_ROOM = 'has-[[data-panel-remove]]:w-44'

interface RemoveFromProjectItemProps {
  kit: MenuKit
  profile?: string
  sessionId: string
}

export function RemoveFromProjectItem({ kit, profile, sessionId }: RemoveFromProjectItemProps) {
  // The menu is drawn when it opens, so the chat's project is the one it has then.
  return useStore($removeFromProjectOn) && projectOfChat(sessionId)
    ? renderActionItem(kit, {
        icon: 'remove',
        key: 'remove-from-project',
        label: <span data-panel-remove="">{PANEL_TEXT.remove}</span>,
        onSelect: () => {
          triggerHaptic('selection')
          void removeFromProject(sessionId, profile)
        }
      })
    : null
}
