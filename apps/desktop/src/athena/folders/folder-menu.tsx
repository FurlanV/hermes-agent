/**
 * F18, project folders: a managed folder in upstream's project menu, and the left panel's words (slices 08, 13).
 *
 * - `useFolderSidebarText(t.sidebar)`, `useFolderProjectText(t.sidebar.projects)`: while Athena's folders are on, the
 *   left panel's words for projects say "folder" ("New folder", "Folders", "All folders", the delete confirmation).
 *   Code and store keep "project". Off, the catalog's own words.
 * - `useFolderMenu(project, onDeleted)`: for a managed folder, "Add files…" first in its menu (kebab and right-click,
 *   `project-menu.tsx`), and its delete asks whether its files and chats go too (`FolderDeleteDialog`). A project made
 *   from an existing disk folder, and every project while Athena's folders are off, keep upstream's menu.
 */

import { useStore } from '@nanostores/react'
import type * as React from 'react'
import { useMemo, useState } from 'react'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import type { ActionItemSpec } from '@/components/ui/actions-menu'
import type { Translations } from '@/i18n/types'

import { canAddFiles, FILES_TEXT, pickFilesForFolder } from './files'
import { FolderDeleteDialog } from './folder-delete-dialog'
import { useAthenaFolders } from './gate'
import { MOVE_WORDS } from './move-words'
import { $managedFolders } from './store'

type SidebarText = Translations['sidebar']
type ProjectsText = SidebarText['projects']

/** The words of the left panel's projects that Athena's text says with "folder". */
export const FOLDER_WORDS = {
  back: 'All folders',
  deleteConfirm: 'This removes the folder from Athena. The folder on your disk and its files stay untouched.',
  newButton: 'New folder',
  sectionLabel: 'Folders',
  ...MOVE_WORDS
} as const satisfies Partial<ProjectsText>

export const FOLDER_MENU_TEXT = {
  addFiles: `${FILES_TEXT.addFiles}…`
} as const

/** `t.sidebar` with Athena's folder words while its folders are on. */
export function useFolderSidebarText(sidebar: SidebarText): SidebarText {
  const on = useAthenaFolders()

  return useMemo(
    () => (on ? { ...sidebar, projects: { ...sidebar.projects, ...FOLDER_WORDS } } : sidebar),
    [on, sidebar]
  )
}

/** `t.sidebar.projects` with Athena's folder words while its folders are on. */
export function useFolderProjectText(projects: ProjectsText): ProjectsText {
  const on = useAthenaFolders()

  return useMemo(() => (on ? { ...projects, ...FOLDER_WORDS } : projects), [on, projects])
}

/** Whether this project is a folder Athena made, with Athena's folders on. */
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

/** The folder's menu additions: "Add files…" and the delete with files and chats, for a managed folder only. */
export function useFolderMenu(project: SidebarProjectTree, onDeleted?: () => void): FolderMenu {
  const managed = useManagedFolder(project.id)
  const [deleting, setDeleting] = useState(false)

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
      }
    ],
    onDelete: () => setDeleting(true)
  }
}
