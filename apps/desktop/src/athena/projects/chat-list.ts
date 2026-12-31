/**
 * The chats of a project for its Chats tab (F39 slice 03): the ones the left panel's tree lists under it, and the
 * pinned ones, which the tree has under Pinned.
 *
 * What the window has loaded comes first. When the project has chats that are not loaded, the backend is asked for all
 * of the project's, as the tree's "Show all" does, once for each such set.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useMemo, useState } from 'react'

import { liveSessionProjectId, overlayLivePreviews, type SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import type { SessionInfo } from '@/hermes'
import { $projectOwnerBySessionId, $projects, $projectTree, fetchProjectSessions } from '@/store/projects'
import { $sessions } from '@/store/session'
import { $removedSessionIds } from '@/store/session-removal'

import { idsOf } from '../panel/chats'
import { useHiddenOrMoved } from '../panel/project-row'

export interface ProjectChatList {
  /** The chat used last first. Null until the projects have been read. */
  chats: null | readonly SessionInfo[]
  /** Why the older ones could not be read. */
  error: null | string
  /** Older ones are on their way. */
  loading: boolean
  /** There are chats that are not in `chats`. */
  partial: boolean
  reload: () => void
}

const sessionsOf = (project: null | SidebarProjectTree): SessionInfo[] =>
  project?.repos.flatMap(repo => repo.groups.flatMap(group => group.sessions)) ?? []

const NONE: readonly SessionInfo[] = []

/** The older chats of the project, asked when `missing` names one that is not loaded. */
function useOlderChats(projectId: string, missing: string) {
  const [read, setRead] = useState<{ chats: readonly SessionInfo[]; error: null | string; missing: string } | null>(null)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    if (!missing) {
      return
    }

    let there = true

    fetchProjectSessions(projectId, { supersedable: false }).then(
      project => there && setRead({ chats: sessionsOf(project), error: null, missing }),
      (error: unknown) =>
        there &&
        setRead(last => ({
          chats: last?.chats ?? NONE,
          error: error instanceof Error ? error.message : String(error),
          missing
        }))
    )

    return () => {
      there = false
    }
  }, [asked, missing, projectId])

  return {
    chats: read?.chats ?? NONE,
    error: read?.missing === missing ? read.error : null,
    loading: missing !== '' && read?.missing !== missing,
    reload: () => {
      setRead(last => last && { ...last, missing: '' })
      setAsked(count => count + 1)
    }
  }
}

export function useProjectChatList(projectId: string): ProjectChatList {
  const node = useStore($projectTree).find(project => project.id === projectId)
  const sessions = useStore($sessions)
  const projects = useStore($projects)
  const owners = useStore($projectOwnerBySessionId)
  const removed = useStore($removedSessionIds)
  const isMoved = useHiddenOrMoved(undefined)

  const rowsWith = useMemo(() => {
    const live = sessions.filter(session => liveSessionProjectId(session, projects, owners) === projectId)

    return (older: readonly SessionInfo[]): SessionInfo[] => {
      if (!node) {
        return []
      }

      const previewSessions = [...(node.previewSessions ?? []), ...older].filter(session => !isMoved(session))

      return (
        overlayLivePreviews([{ ...node, previewSessions }], live, projects, Infinity, { removed })[projectId] ?? []
      ).filter(session => !session.archived)
    }
  }, [isMoved, node, owners, projectId, projects, removed, sessions])

  // The chats the project has and the window has not. One that moved away is loaded, so it is not among them.
  const missing = useMemo(() => {
    const known = new Set([...sessions, ...rowsWith(NONE)].flatMap(idsOf))

    return (node?.sessionIds ?? []).filter(id => !known.has(id) && !removed.has(id))
  }, [node, removed, rowsWith, sessions])

  const older = useOlderChats(projectId, missing.join(','))
  const chats = useMemo(() => (node ? rowsWith(older.chats) : null), [node, older.chats, rowsWith])

  const partial = useMemo(() => {
    const known = new Set([...sessions, ...older.chats].flatMap(idsOf))

    return missing.some(id => !known.has(id))
  }, [missing, older.chats, sessions])

  return { chats, error: older.error, loading: older.loading, partial, reload: older.reload }
}
