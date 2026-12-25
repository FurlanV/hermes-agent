/**
 * F24: the one place Hermes's chat list (`app/chat/sidebar/index.tsx`) hands its sections to Athena. It passes the
 * pinned chats, then the project tree with the chats, with the props its own section takes.
 *
 * With the row off and outside `$panelSectionsOn`, both are drawn as Hermes draws them. Else:
 * - no pinned chat: no Pinned section, only the place to drop one (`PinDropZone`);
 * - the project tree and the chats become two sections, Projects (without the Home bucket) and Chats.
 */

import { useStore } from '@nanostores/react'
import { IconPlus } from '@tabler/icons-react'
import type * as React from 'react'
import { useMemo } from 'react'

import { SidebarSectionAddButton } from '@/app/chat/sidebar/chrome'
import { orderProjectsByIds, sortProjectsForOverview } from '@/app/chat/sidebar/projects/model'
import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { SidebarSessionSkeletons } from '@/app/chat/sidebar/section-states'
import {
  SidebarSessionsSection,
  type SidebarSessionsSectionProps,
  VIRTUALIZE_THRESHOLD
} from '@/app/chat/sidebar/sessions-section'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import {
  $sidebarFiltersActive,
  $sidebarProjectFilter,
  $sidebarProjectOrderIds,
  $sidebarSessionOrderIds
} from '@/store/layout'
import { $newProjectDropPlacement, openProjectCreate } from '@/store/projects'
import { $sessionsLoadError } from '@/store/session'

import { useAthenaLook } from '../look/look'
import { PANEL_ICON_STROKE } from '../look/nav'

import { orderAfterDrag } from './chats'
import { PanelContext } from './context'
import { $projectsSectionOpen, usePanelSections } from './layout'
import { PinDropZone } from './pin'
import { PanelProjectsContext, useHiddenOrMoved, usePanelProjects } from './project-row'
import { useOwnReorder } from './reorder'
import { leaveProjectOf, useProjectEntered, withoutProject } from './scope'
import { PANEL_TEXT } from './text'

export function PanelSection(props: SidebarSessionsSectionProps) {
  const sections = usePanelSections()

  if (!sections) {
    return <SidebarSessionsSection {...props} />
  }

  return <Sections {...props} onResumeSession={resumeFromPanel(props.onResumeSession)} />
}

/** A chat opened here takes the user out of a project it is not in. */
const resumeFromPanel =
  (resume: SidebarSessionsSectionProps['onResumeSession']): SidebarSessionsSectionProps['onResumeSession'] =>
  (id, session) => {
    leaveProjectOf(session)
    resume(id, session)
  }

function Sections(props: SidebarSessionsSectionProps) {
  if (props.pinned && !props.sessions.length) {
    return <PinDropZone />
  }

  return (
    <PanelContext.Provider value>
      {props.pinned ? (
        <PinnedSection {...props} />
      ) : (
        <>
          <ProjectsSection {...props} />
          <ChatsSection {...props} />
        </>
      )}
    </PanelContext.Provider>
  )
}

function PinnedSection(props: SidebarSessionsSectionProps) {
  const [around, reorder] = useOwnReorder(props.onReorderSessions)

  return (
    <div className="contents" ref={around}>
      <SidebarSessionsSection {...props} onReorderSessions={reorder} />
    </div>
  )
}

const OneLine = ({ children }: { children: React.ReactNode }) => (
  <div className="flex min-h-7 items-center px-2 text-label text-(--ui-text-tertiary)">{children}</div>
)

/** With the look, a list of chats has date labels from this many on: a shorter one is in view at once. */
const DATED_FROM = 10

const LIST = 'flex flex-col gap-px pb-1.75'

/** The tree is still on its way: neither section can say yet what is in it. */
const treeAwaited = (props: SidebarSessionsSectionProps): boolean =>
  Boolean(props.projectsLoading) && !props.projectOverview?.length

/** The projects in the panel's order: by hand, else the latest first. The one opened last stays where it is. */
export const panelProjects = (projects: SidebarProjectTree[], orderIds: string[]): SidebarProjectTree[] =>
  orderProjectsByIds(
    sortProjectsForOverview(
      projects.filter(node => !node.isNoProject),
      null
    ),
    orderIds
  )

function ProjectsSection(props: SidebarSessionsSectionProps) {
  const { t } = useI18n()
  const look = useAthenaLook()
  const open = useStore($projectsSectionOpen)
  const orderIds = useStore($sidebarProjectOrderIds)
  const filtered = useStore($sidebarProjectFilter).length > 0
  const { projectOverview, projectOverviewHidden, projectOverviewPreviews } = props
  const projects = useMemo(() => panelProjects(projectOverview ?? [], orderIds), [orderIds, projectOverview])
  const says = usePanelProjects(projects, projectOverviewPreviews, projectOverviewHidden)
  const isHidden = useHiddenOrMoved(projectOverviewHidden?.isHidden)
  const enter = useProjectEntered(projectOverview ?? [], props.onEnterProject)

  return (
    <PanelProjectsContext.Provider value={says}>
      <SidebarSessionsSection
        {...props}
        contentClassName={LIST}
        emptyState={<OneLine>{filtered ? PANEL_TEXT.noProjectMatches : PANEL_TEXT.noProjects}</OneLine>}
        footer={null}
        forceEmptyState={false}
        groups={undefined}
        headerAction={
          // Seen without the pointer: with no project yet, this is the way to the first one.
          <div className="flex shrink-0 items-center [&_button]:opacity-100">
            <SidebarSectionAddButton
              ariaLabel={t.sidebar.projects.newButton}
              icon={look ? <IconPlus aria-hidden className="size-[0.9375rem]" stroke={PANEL_ICON_STROKE} /> : undefined}
              onNewProjectDrag={{ onArm: placement => $newProjectDropPlacement.set(placement) }}
              onPlainClick={openProjectCreate}
            />
          </div>
        }
        label={PANEL_TEXT.projects}
        onEnterProject={enter}
        onToggle={() => $projectsSectionOpen.set(!open)}
        open={open}
        projectOverview={projects}
        projectOverviewHidden={{ counts: projectOverviewHidden?.counts ?? {}, isHidden }}
        projectsLoading={treeAwaited(props)}
        rootClassName="shrink-0 p-0 pb-1"
        sessions={[]}
      />
    </PanelProjectsContext.Provider>
  )
}

function ChatsSection(props: SidebarSessionsSectionProps) {
  const undated = useAthenaLook() && props.sessions.length < DATED_FROM
  const filtered = useStore($sidebarFiltersActive)
  const failed = useStore($sessionsLoadError)
  const waiting = treeAwaited(props)
  const { onNewSessionInWorkspace, onNewSessionSplit } = props
  const [around, onReorderSessions] = useOwnReorder(props.onReorderSessions)

  // Chats that are only in projects: "no chats yet" would be wrong, and with more to load nothing is known.
  const elsewhere =
    !filtered && !failed && !props.forceEmptyState && props.projectOverview?.some(p => p.sessionCount > 0)

  const ownScroll = props.open && !waiting && !props.forceEmptyState && props.sessions.length >= VIRTUALIZE_THRESHOLD

  return (
    // Where session-drag.ts finds the place to drop a chat that leaves its project (`chatsDropTargets`).
    <div className="contents" data-panel-chats="" ref={around}>
      <SidebarSessionsSection
        {...props}
        contentClassName={cn(
          LIST,
          ownScroll && 'min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-fade'
        )}
        emptyState={
          waiting ? (
            <SidebarSessionSkeletons />
          ) : elsewhere ? (
            props.footer ? null : (
              <OneLine>{PANEL_TEXT.noOtherChats}</OneLine>
            )
          ) : (
            props.emptyState
          )
        }
        forceEmptyState={props.forceEmptyState || waiting}
        // The stored grouping is upstream's; the filter menu does not offer it here.
        grouping={props.grouping === 'none' || undated ? 'none' : 'date'}
        label={PANEL_TEXT.chats}
        labelMeta={undefined}
        onNewSessionInWorkspace={onNewSessionInWorkspace && withoutProject(true, onNewSessionInWorkspace)}
        onNewSessionSplit={onNewSessionSplit && withoutProject(true, onNewSessionSplit)}
        onReorderSessions={
          onReorderSessions && (ids => onReorderSessions(orderAfterDrag($sidebarSessionOrderIds.get(), ids)))
        }
        projectOverview={undefined}
        projectsLoading={false}
        // One scroll for the whole panel, except a long list: it draws only the rows in view, and needs its own.
        rootClassName={cn('p-0', ownScroll ? 'min-h-80 flex-1 overflow-hidden' : 'shrink-0')}
        sortable={props.sessions.length > 1}
      />
    </div>
  )
}
