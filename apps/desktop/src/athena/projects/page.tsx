/**
 * A project's page with row F39 on (slice 03): its name, its tabs, and the open tab under them. Which tab is in the
 * address (address.ts). What is wrong with the project's folder is said above every tab: its chats are still there.
 *
 * A project that has chats or files and never had a brief opens on its start page instead (slice 15), where it would
 * open on the Overview.
 */

import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router'

import type { FolderFileInfo, FolderFilesView } from '../folders/files'
import { useProjectBarMenu } from '../folders/project-bar-menu'

import { FIRST_TAB } from './address'
import { PROJECT_PANEL_ID, ProjectHeader, projectTabId } from './project-header'
import { StartPage } from './start'
import { useStart } from './start-store'
import { useProjectVisit } from './summary'
import { useProjectTab } from './tabs'

interface ProjectPageProps {
  name: string
  /** What is wrong with the folder on the disk. */
  notice: ReactNode
  onRemoveFile: (file: FolderFileInfo) => void
  projectId: string
  view: FolderFilesView | undefined
}

export function ProjectPage({ name, notice, onRemoveFile, projectId, view }: ProjectPageProps) {
  const [params, setParams] = useSearchParams()
  const tab = useProjectTab(params.get('tab'))

  const { over, start } = useStart(projectId)

  useProjectBarMenu(projectId)
  useProjectVisit(projectId)

  const starts = tab.id === FIRST_TAB && !notice

  if (starts && start) {
    return <StartPage contents={start} name={name} onOver={over} projectId={projectId} />
  }

  return (
    <div className="@container/project flex h-full flex-col pt-[calc(var(--titlebar-height)+0.125rem)]" data-slot="athena-project">
      <ProjectHeader
        active={tab.id}
        name={name}
        onOpen={id => setParams(id === FIRST_TAB ? { id: projectId } : { id: projectId, tab: id })}
        onPage
        projectId={projectId}
      />
      <div
        aria-labelledby={projectTabId(tab.id)}
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        id={PROJECT_PANEL_ID}
        // Another tab starts at its top.
        key={tab.id}
        role="tabpanel"
      >
        <div
          // As high as the panel, so that a tab can have its foot at the bottom (board.tsx).
          className="mx-auto flex min-h-full w-full max-w-320 flex-col gap-6 ps-8 pe-6 pt-5 pb-7 *:min-w-0">
          {notice}
          {/* The Overview waits until it is known that the project does not open on its start page. */}
          {starts && start === undefined ? null : (
            <tab.Page onRemoveFile={onRemoveFile} projectId={projectId} view={view?.status === 'ok' ? view : null} />
          )}
        </div>
      </div>
    </div>
  )
}
