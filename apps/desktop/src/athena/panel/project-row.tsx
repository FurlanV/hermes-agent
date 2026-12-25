/**
 * F24: a project's row in the three-section panel, which opens in place. Hermes draws the row
 * (`projects/overview-row.tsx`); this has what it says: how many chats the project lists when it is fully shown, and,
 * while it is closed, that a job failed in one of them (F37 slice 22: a running job is not told here).
 */

import { useStore } from '@nanostores/react'
import { IconFolder, IconFolderOpen } from '@tabler/icons-react'
import type * as React from 'react'
import { createContext, useContext, useMemo } from 'react'
import { useLocation } from 'react-router'

import { SidebarRowLeadGlyph } from '@/app/chat/sidebar/chrome'
import { sessionBucketId, type SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { Tip } from '@/components/ui/tooltip'
import type { SessionInfo } from '@/hermes'
import { $sidebarRowMeta } from '@/store/layout'
import { $projects } from '@/store/projects'
import { $sessions } from '@/store/session'
import { $removedSessionIds } from '@/store/session-removal'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import { useAthenaLook } from '../look/look'
import { PANEL_ICON_STROKE } from '../look/nav'
import type { ChatJobs } from '../managed/job-attention'
import { $jobsByChat } from '../managed/job-attention-store'

import { idsOf } from './chats'
import { PANEL_TEXT } from './text'

export interface PanelProject {
  count: number
  failed: boolean
  /** Its page is open. */
  onPage?: boolean
}

interface Loaded {
  /** The chats of the loaded page. */
  chats: readonly SessionInfo[]
  /** Pinned, filtered out or just deleted: not in the project's list. */
  isHidden: (session: SessionInfo) => boolean
  jobs: Readonly<Record<string, ChatJobs>>
  removed: ReadonlySet<string>
}

/** `rows`: every chat of the project that is loaded, as `overlayLivePreviews` files them. */
export function panelProject(
  project: SidebarProjectTree,
  rows: SessionInfo[],
  hiddenCount: number,
  { chats, isHidden, jobs, removed }: Loaded
): PanelProject {
  const filed = new Set(project.sessionIds ?? [])
  const loaded = new Set(chats.map(session => session.id))
  // The tree is a snapshot: a chat made since is not in its count, and one deleted since still is.
  const newer = rows.filter(session => !idsOf(session).some(id => filed.has(id))).length
  const gone = [...filed].filter(id => removed.has(id) && !loaded.has(id)).length
  const hidden = new Set(chats.filter(isHidden).flatMap(idsOf))

  return {
    count: Math.max(project.sessionCount - hiddenCount - gone + newer, rows.length),
    failed: [...filed, ...rows.map(session => session.id)].some(id => jobs[id]?.failed && !hidden.has(id))
  }
}

export const PanelProjectsContext = createContext<null | ReadonlyMap<string, PanelProject>>(null)

/** What the panel says of a project. Null anywhere else: Hermes's row is as it was. */
export const usePanelProject = (id: string): null | PanelProject => useContext(PanelProjectsContext)?.get(id) ?? null

/** `PanelProjectsContext`'s value for the projects the panel draws. */
export function usePanelProjects(
  projects: SidebarProjectTree[],
  previews: Record<string, SessionInfo[]> | undefined,
  hidden: { counts: Record<string, number>; isHidden: (session: SessionInfo) => boolean } | undefined
): ReadonlyMap<string, PanelProject> {
  const chats = useStore($sessions)
  const jobs = useStore($jobsByChat)
  const removed = useStore($removedSessionIds)
  const { pathname, search } = useLocation()
  const page = pathname === FOLDER_PAGE_ROUTE ? new URLSearchParams(search).get('id') : null

  return useMemo(
    () =>
      new Map(
        projects.map(project => [
          project.id,
          {
            ...panelProject(project, previews?.[project.id] ?? [], hidden?.counts[project.id] ?? 0, {
              chats,
              isHidden: hidden?.isHidden ?? (() => false),
              jobs,
              removed
            }),
            onPage: project.id === page
          }
        ])
      ),
    [chats, hidden, jobs, page, previews, projects, removed]
  )
}

/**
 * "Show all" keeps the rows it read. This also hides the ones that were moved to another project, or out of one, since
 * then: their row is there now.
 */
export function useHiddenOrMoved(
  isHidden: ((session: SessionInfo) => boolean) | undefined
): (session: SessionInfo) => boolean {
  const chats = useStore($sessions)
  const explicit = useStore($projects)

  return useMemo(() => {
    const byId = new Map(chats.map(session => [session.id, session]))

    return session => {
      const live = byId.get(session.id)

      return Boolean(
        isHidden?.(session) ||
        (live && live.cwd !== session.cwd && sessionBucketId(live, explicit) !== sessionBucketId(session, explicit))
      )
    }
  }, [chats, explicit, isHidden])
}

/** The icon of a project's row: the one the user chose, else a folder that is open or closed. */
export const panelProjectIcon = (project: SidebarProjectTree, open: boolean): SidebarProjectTree => ({
  ...project,
  icon: project.icon || (project.isAuto ? null : open ? 'folder-opened' : 'folder')
})

interface PanelProjectIconProps {
  /** Hermes's drawing of `panelProjectIcon`. */
  children: React.ReactNode
  open: boolean
  project: SidebarProjectTree
}

/** The same icon as the look draws it. One the user chose and that of a found repository stay Hermes's. */
export function PanelProjectIcon({ children, open, project }: PanelProjectIconProps) {
  const look = useAthenaLook()

  if (!look || project.icon || project.isAuto) {
    return children
  }

  const Icon = open ? IconFolderOpen : IconFolder

  return (
    <SidebarRowLeadGlyph style={project.color ? { color: project.color } : undefined}>
      <Icon aria-hidden className="size-4" stroke={PANEL_ICON_STROKE} />
    </SidebarRowLeadGlyph>
  )
}

/** At the right of the row. With the look it waits for the pointer, unless it stands with figures the user asked for. */
export function PanelProjectCount({ count }: { count: number }) {
  const shown = useStore($sidebarRowMeta)
  const figures = shown.includes('tokens') || shown.includes('cost')

  return (
    <>
      <span className="sr-only">{PANEL_TEXT.chatCount(count)}</span>
      <span aria-hidden className="text-small-print tabular-nums" data-panel-count={figures ? 'figures' : 'quiet'}>
        {count}
      </span>
    </>
  )
}

/** On a closed project's row, before the count. */
export const PanelProjectFailed = () => (
  <Tip label={PANEL_TEXT.jobFailed}>
    <span aria-label={PANEL_TEXT.jobFailed} data-athena-job-mark="failed" role="img">
      Failed
    </span>
  </Tip>
)

/** In an open project with no chat. */
export const PanelProjectEmpty = () => (
  <div className="flex min-h-6.5 items-center pl-7 text-label text-(--ui-text-tertiary)">{PANEL_TEXT.projectEmpty}</div>
)
