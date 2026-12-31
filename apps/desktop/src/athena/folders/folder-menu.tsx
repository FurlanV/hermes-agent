/**
 * F18, project folders: a managed folder in upstream's project menu (slices 08, 13). The left panel's words are
 * upstream's own: it says "project", in every language (F24 slice 02).
 *
 * - `useFolderMenu(project, onDeleted)`: for a project with a page (`isManagedFolder`), "Add files…" first in its menu (kebab and right-click,
 *   `project-menu.tsx`), and its delete asks whether its files and chats go too (`FolderDeleteDialog`). Any other
 *   project, and every project while Athena's folders are off, keeps upstream's menu. With row F39 on, "Settings" opens
 *   the project's settings (projects/project-settings.tsx).
 */

import { useStore } from '@nanostores/react'
import type * as React from 'react'
import { useState } from 'react'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import type { ActionItemSpec } from '@/components/ui/actions-menu'

import { $projectWorkOn } from '../projects/gate'
import { LOCATION_TEXT } from '../projects/location-words'
import { openProjectSettings } from '../projects/locations'

import { canAddFiles, FILES_TEXT, pickFilesForFolder } from './files'
import { FolderDeleteDialog } from './folder-delete-dialog'
import { useAthenaFolders } from './gate'
import { useOverviewMenu } from './overview-menu'
import { $managedFolders } from './store'

export const FOLDER_MENU_TEXT = {
  addFiles: `${FILES_TEXT.addFiles}…`
} as const

/** Whether this project has a page (`isManagedFolder`), with Athena's folders on. */
export function useManagedFolder(projectId: string): boolean {
  const on = useAthenaFolders()
  const managed = useStore($managedFolders)

  return on && managed.has(projectId)
}

export interface FolderMenu {
  /** The delete dialog to mount beside the menu (null: upstream's delete stands). */
  dialog: React.ReactNode
  /** Items before upstream's own (empty: none). */
  items: ActionItemSpec[]
  /** Opens Athena's delete instead of upstream's confirm; null for upstream's. */
  onDelete: (() => void) | null
}

/** The folder's menu additions: "Add files…", its page's items for the overview, and the delete with files and chats, for
 *  a managed folder only. */
export function useFolderMenu(project: SidebarProjectTree, onDeleted?: () => void): FolderMenu {
  const managed = useManagedFolder(project.id)
  const [deleting, setDeleting] = useState(false)
  const overview = useOverviewMenu(project.id)
  const work = useStore($projectWorkOn)

  if (!managed) {
    return { dialog: null, items: [], onDelete: null }
  }

  return {
    dialog: (
      <FolderDeleteDialog onClose={() => setDeleting(false)} onDeleted={onDeleted} open={deleting} project={project} />
    ),
    items: [
      {
        disabled: !canAddFiles(),
        icon: 'new-file',
        key: 'athena-add-files',
        label: FOLDER_MENU_TEXT.addFiles,
        onSelect: () => void pickFilesForFolder(project.id)
      },
      ...overview,
      ...(work
        ? [
            {
              icon: 'settings-gear',
              key: 'athena-project-settings',
              label: LOCATION_TEXT.settings,
              onSelect: () => openProjectSettings(project.id)
            }
          ]
        : [])
    ],
    onDelete: () => setDeleting(true)
  }
}
