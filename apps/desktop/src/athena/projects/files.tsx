/** A project's Files tab (F39 slice 03): the list F37's page has beside the message box. */

import { useStore } from '@nanostores/react'
import { useMemo } from 'react'

import { projectChatsStore } from '../folders/project-chats'
import { Files } from '../folders/project-layout'

import type { ProjectTabProps } from './tabs'

export function FilesTab({ onRemoveFile, projectId, view }: ProjectTabProps) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))

  return view && <Files chats={chats} onRemove={onRemoveFile} projectId={projectId} view={view} />
}
