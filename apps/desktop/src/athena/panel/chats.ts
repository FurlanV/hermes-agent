/**
 * F24: which chats the Chats section lists. The project tree files every chat with the same upstream rules as before
 * (`overlayLivePreviews`); a chat is under Chats when no project the panel draws has it, so none is ever left out.
 */

import { useMemo } from 'react'

import { mergeVisibleReorder } from '@/app/chat/sidebar/order'
import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import type { SessionInfo } from '@/hermes'

/** The ids a chat has had: its own, and the one it started with. */
export const idsOf = (session: SessionInfo): string[] =>
  session._lineage_root_id ? [session.id, session._lineage_root_id] : [session.id]

/**
 * The loaded chats (`live`, newest first) that are in none of `projects`, with the ones the tree's Home bucket knows
 * and the loaded page does not have yet. `rows`: every loaded chat of each project.
 */
export function chatsOutsideProjects(
  live: SessionInfo[],
  projects: SidebarProjectTree[],
  rows: Record<string, SessionInfo[]>
): SessionInfo[] {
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
  rows: Record<string, SessionInfo[]>
): SessionInfo[] {
  return useMemo(
    () => (sections && projects ? chatsOutsideProjects(live, projects, rows) : live),
    [live, projects, rows, sections]
  )
}
