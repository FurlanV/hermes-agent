/**
 * F24: which chats the Chats section lists. The project tree files every chat with the same upstream rules as before
 * (`overlayLivePreviews`); a chat is under Chats when no project the panel draws has it, so none is ever left out.
 */

import { useStore } from '@nanostores/react'
import { useMemo } from 'react'

import { mergeVisibleReorder } from '@/app/chat/sidebar/order'
import {
  overlayLivePreviews,
  type SessionOwnerKey,
  type SidebarProjectTree
} from '@/app/chat/sidebar/projects/workspace-groups'
import type { SessionInfo } from '@/hermes'
import { $projects } from '@/store/projects'
import type { ProjectInfo } from '@/types/hermes'

const idsOf = (session: SessionInfo): string[] =>
  session._lineage_root_id ? [session.id, session._lineage_root_id] : [session.id]

/**
 * The loaded chats (`live`, newest first) that are in none of `projects`, with the ones the tree's Home bucket knows
 * and the loaded page does not have yet.
 */
export function chatsOutsideProjects(
  live: SessionInfo[],
  projects: SidebarProjectTree[],
  explicitProjects: ProjectInfo[],
  ownerKey?: SessionOwnerKey,
  removed?: ReadonlySet<string>
): SessionInfo[] {
  const rows = overlayLivePreviews(projects, live, explicitProjects, Infinity, { ownerKey, removed })
  const inProject = new Set(projects.flatMap(node => (node.isNoProject ? [] : (rows[node.id] ?? []).flatMap(idsOf))))
  const outside = live.filter(session => !idsOf(session).some(id => inProject.has(id)))
  const loaded = new Set(live.flatMap(idsOf))

  const older = projects
    .filter(node => node.isNoProject)
    .flatMap(node => rows[node.id] ?? [])
    .filter(session => !idsOf(session).some(id => loaded.has(id) || inProject.has(id)))

  return older.length ? [...outside, ...older] : outside
}

/** The stored order after a drag in Chats: it also ranks the chats of projects, and those keep their places. */
export function orderAfterDrag(stored: string[], ids: string[]): string[] {
  const known = new Set(stored)

  return stored.length ? mergeVisibleReorder([...stored, ...ids.filter(id => !known.has(id))], ids) : ids
}

/** What the main list shows: `live` as it is while the panel is upstream's, else the chats in no project. */
export function usePanelChats(
  sections: boolean,
  live: SessionInfo[],
  projects: SidebarProjectTree[] | undefined,
  ownerKey: SessionOwnerKey,
  removed: ReadonlySet<string>
): SessionInfo[] {
  const explicitProjects = useStore($projects)

  return useMemo(
    () => (sections && projects ? chatsOutsideProjects(live, projects, explicitProjects, ownerKey, removed) : live),
    [explicitProjects, live, ownerKey, projects, removed, sections]
  )
}
