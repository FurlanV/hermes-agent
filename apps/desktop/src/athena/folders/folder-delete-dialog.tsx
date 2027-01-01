/**
 * F18, project folders: the delete of a managed folder (slice 13). `useFolderMenu` (`folder-menu.tsx`) mounts it in
 * place of upstream's confirm for a project with a page. One whose folder had files before the project (F37 slice 32)
 * is not asked about them: Athena never deletes that folder.
 * "Also delete its files and chats" unticked removes the project only (the disk folder and the chats stay, and the
 * chats are listed under Home); ticked also deletes the chats and the disk folder (`deleteFolder`).
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'
import { useLocation } from 'react-router'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { NEW_CHAT_ROUTE } from '@/app/routes'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { $projects } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import { $projectWorkOn } from '../projects/gate'

import { deleteFolder } from './folder-delete'
import { $managedFolders } from './store'

export const DELETE_TEXT = {
  also: 'Also delete its files and chats',
  alsoHint: (path: string) => `Deletes the folder ${path} with everything in it, and every chat in the project.`,
  /** The project has other folders too (F39 slice 04): only its own goes. */
  alsoHintMore: (path: string) =>
    `Deletes the folder ${path} with everything in it, and every chat that works there. The project’s other places and the chats in them stay.`,
  confirm: 'Delete',
  keep: 'The project’s folder and its files stay on your disk. Its chats stay too, in no project.',
  title: (name: string) => `Delete "${name}"?`
} as const

/** The delete of a managed folder: asks whether its files and chats go too. */
export function FolderDeleteDialog({
  onClose,
  onDeleted,
  open,
  project
}: {
  onClose: () => void
  onDeleted?: () => void
  open: boolean
  project: SidebarProjectTree
}) {
  const [withFiles, setWithFiles] = useState(false)
  const folder = useStore($managedFolders).get(project.id)
  const path = folder?.path ?? project.path ?? ''
  const more = (useStore($projects).find(({ id }) => id === project.id)?.folders.length ?? 0) > 1
  const alsoHint = useStore($projectWorkOn) && more ? DELETE_TEXT.alsoHintMore : DELETE_TEXT.alsoHint
  const { pathname, search } = useLocation()
  const onItsPage = pathname === FOLDER_PAGE_ROUTE && new URLSearchParams(search).get('id') === project.id

  return (
    <ConfirmDialog
      confirmLabel={DELETE_TEXT.confirm}
      description={withFiles ? alsoHint(path) : DELETE_TEXT.keep}
      destructive
      onClose={() => {
        setWithFiles(false)
        onClose()
      }}
      onConfirm={async () => {
        await deleteFolder(project.id, withFiles)
        onDeleted?.()

        if (onItsPage) {
          requestRoute(NEW_CHAT_ROUTE)
        }
      }}
      open={open}
      title={DELETE_TEXT.title(project.label)}
    >
      {folder?.had_files ? null : (
        // The question takes Space for its answer, wherever the focus is. Here it is for the checkbox.
        <label
          className="flex items-center gap-2 text-body was-14px text-foreground"
          data-testid="athena-folder-delete-files"
          onKeyDown={event => event.key === ' ' && event.stopPropagation()}
        >
          <Checkbox
            aria-label={DELETE_TEXT.also}
            checked={withFiles}
            onCheckedChange={value => setWithFiles(value === true)}
          />
          <span>{DELETE_TEXT.also}</span>
        </label>
      )}
    </ConfirmDialog>
  )
}
