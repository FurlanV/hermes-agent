/** A project's Overview tab (F39 slice 03): what F37's page has first, without the files, which have a tab. */

import { useStore } from '@nanostores/react'
import { useMemo } from 'react'

import { ProjectChatBox } from '../folders/project-chat-box'
import { projectChatsStore } from '../folders/project-chats'
import { Instructions } from '../folders/project-layout'
import { ProjectOverviewSection } from '../folders/project-overview'
import { ProjectRunning } from '../folders/project-running'

import { NeedsYou } from './needs-you'
import type { ProjectTabProps } from './tabs'

export function OverviewTab({ projectId, view }: ProjectTabProps) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))

  return (
    view && (
      <div className="grid items-start gap-x-9 gap-y-6 @min-[48rem]/project:grid-cols-[minmax(0,1fr)_16.75rem]">
        <div className="grid min-w-0 gap-6">
          <NeedsYou projectId={projectId} />
          <ProjectChatBox path={view.folder.path} projectId={projectId} />
          <ProjectOverviewSection projectId={projectId} />
        </div>
        <div className="grid min-w-0 gap-6">
          <ProjectRunning chats={chats} />
          <Instructions projectId={projectId} />
        </div>
      </div>
    )
  )
}
