/**
 * The project of a chat that has its session (F37 slice 24), and the item of the chat's menu that says it. This file is
 * what hermes's menu needs, and no more; the header and the tabs are in chat-project.tsx.
 */

import { useStore } from '@nanostores/react'

import { liveSessionProjectId, type SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { type MenuKit, renderActionItem } from '@/components/ui/actions-menu'
import { normalizeProfileKey } from '@/store/profile'
import { $projectOwnerBySessionId, $projects, $projectTree } from '@/store/projects'
import { $sessions, sessionMatchesStoredId } from '@/store/session'

import { openFolderPage } from './folder-page'
import { $athenaFoldersOn } from './gate'
import { $newChatProjectOn, $projectTreeOwner } from './new-chat-scope'
import { $managedFolders } from './store'

export const PROJECT_OF_CHAT = (project: string) => `Project: ${project}`

/** The project the left panel lists a chat under. Null for a chat in none, and for one of another profile. */
export function useChatProject(storedId: null | string): null | SidebarProjectTree {
  const on = useStore($athenaFoldersOn)
  const tree = useStore($projectTree)
  const owner = useStore($projectTreeOwner)
  const projects = useStore($projects)
  const owners = useStore($projectOwnerBySessionId)
  const session = useStore($sessions).find(row => storedId && sessionMatchesStoredId(row, storedId))

  if (!on || !storedId) {
    return null
  }

  if (session?.profile && owner?.profile && normalizeProfileKey(session.profile) !== owner.profile) {
    return null
  }

  const id = session ? liveSessionProjectId(session, projects, owners) : owners.get(storedId)

  return tree.find(node => node.id === id && !node.isNoProject) ?? null
}

interface ChatProjectItemProps {
  kit: MenuKit
  sessionId: string
}

/** The chat's project in its menu. It opens the project's page. */
export function ChatProjectItem(props: ChatProjectItemProps) {
  return useStore($newChatProjectOn) ? <ProjectItem {...props} /> : null
}

function ProjectItem({ kit, sessionId }: ChatProjectItemProps) {
  const project = useChatProject(sessionId)
  const managed = useStore($managedFolders)

  return (
    project &&
    renderActionItem(kit, {
      disabled: !managed.has(project.id),
      icon: 'folder-opened',
      label: <span className="truncate">{PROJECT_OF_CHAT(project.label)}</span>,
      onSelect: () => void openFolderPage(project.id)
    })
  )
}
