/**
 * The chats of a project, as its page needs them (F37 slice 23): how many, when one was last used, and whether a chat
 * is one of them. From what the left panel has read already; nothing is asked.
 */

import { computed, type ReadableAtom } from 'nanostores'

import { liveSessionProjectId, sessionRecency } from '@/app/chat/sidebar/projects/workspace-groups'
import { $projectOwnerBySessionId, $projects, $projectTree } from '@/store/projects'
import { $sessions, lineageAliases } from '@/store/session'

export interface ProjectChats {
  count: number
  /** Whether the chat with this id of hermes's is in the project. */
  has: (chat: string) => boolean
  /** When a chat of the project was last used, in seconds; 0 when it has none. */
  lastUsed: number
}

/** Null until the projects have been read: how many chats there are is not known. */
export const projectChatsStore = (projectId: string): ReadableAtom<null | ProjectChats> =>
  computed([$projectTree, $projectOwnerBySessionId, $projects, $sessions], (tree, owners, projects, sessions) => {
    const node = tree.find(project => project.id === projectId)

    if (!node) {
      return null
    }

    const ids = new Set([...owners].flatMap(([chat, owner]) => (owner === projectId ? [chat] : [])))
    const live = sessions.filter(chat => liveSessionProjectId(chat, projects, owners) === projectId)
    // A chat that started after the projects were read.
    const fresh = live.filter(chat => !lineageAliases(chat.id, sessions).some(id => ids.has(id)))

    live.forEach(chat => ids.add(chat.id))

    return {
      count: node.sessionCount + fresh.length,
      has: (chat: string) => ids.has(chat) || lineageAliases(chat, sessions).some(id => ids.has(id)),
      lastUsed: Math.max(node.lastActive ?? 0, ...live.map(sessionRecency))
    }
  })
