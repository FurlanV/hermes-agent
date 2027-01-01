/**
 * F18, project folders: drop files on a folder in the left panel (slice 09).
 *
 * `useFolderFileDrop(project)` gives upstream's project row (`overview-row.tsx`) the handlers for files and
 * directories dragged from the system: on a managed folder they are copied in through the same path as "Add files"
 * (`addFilesToFolder`), and the row shows a drop state (`data-athena-file-drop`, `FOLDER_DROP_CLASS`) while files
 * are over it. A directory is copied with its sub-folders by the backend. On a project made from an existing disk
 * folder the drop adds nothing and says why. Dragging a chat onto a folder is upstream's pointer drag (not an HTML
 * drag), so it is not touched. With Athena's folders off the hook gives no handlers.
 */

import type * as React from 'react'
import { useRef, useState } from 'react'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { notify } from '@/store/notifications'

import { addFilesToFolder } from './files'
import { useManagedFolder } from './folder-menu'
import { useAthenaFolders } from './gate'

export const DROP_TEXT = {
  notManaged: 'Files can be added only to projects whose folder Athena made. This project uses a folder of yours.'
} as const

/** The in-app drag MIME (the project tree's files): `{ path }[]` as JSON (`use-composer-actions.ts`). */
const HERMES_PATHS_MIME = 'application/x-hermes-paths'

/**
 * The absolute paths a drop carries: each system file or directory through Electron's `webUtils.getPathForFile` (the
 * preload's `getPathForFile`, as the composer and the terminal read a drop), and the in-app drag's paths. Read inside
 * the drop handler: the `DataTransfer` is detached once it returns.
 */
export function droppedPaths(transfer: DataTransfer): string[] {
  const paths = new Set<string>()
  const getPath = window.hermesDesktop?.getPathForFile

  try {
    const raw = transfer.getData(HERMES_PATHS_MIME)

    for (const entry of raw ? (JSON.parse(raw) as { path?: unknown }[]) : []) {
      if (typeof entry?.path === 'string' && entry.path) {
        paths.add(entry.path)
      }
    }
  } catch {
    // A malformed in-app payload: the system files below still count.
  }

  for (const file of Array.from(transfer.files ?? [])) {
    try {
      const path = getPath?.(file) ?? ''

      if (path) {
        paths.add(path)
      }
    } catch {
      // No path for this file (not from the system).
    }
  }

  return [...paths]
}

const carriesFiles = (transfer: DataTransfer | null): boolean =>
  Boolean(transfer && [...transfer.types].some(type => type === 'Files' || type === HERMES_PATHS_MIME))

export interface FolderDropProps {
  'data-athena-file-drop'?: 'true'
  onDragEnter?: React.DragEventHandler<HTMLElement>
  onDragLeave?: React.DragEventHandler<HTMLElement>
  onDragOver?: React.DragEventHandler<HTMLElement>
  onDrop?: React.DragEventHandler<HTMLElement>
}

/** Classes for the row's drop state (`data-athena-file-drop`). */
export const FOLDER_DROP_CLASS =
  'data-[athena-file-drop=true]:outline-2 data-[athena-file-drop=true]:-outline-offset-2 data-[athena-file-drop=true]:outline-sidebar-ring'

/**
 * Props for a folder row that takes dropped files: a managed folder copies them in (as "Add files" does); a project
 * made from an existing disk folder takes the drop and says why nothing was added. None for Home and for auto
 * projects, and none while Athena's folders are off. `onPaths`: the drop goes there, and nothing is added (F39 slice 13).
 */
export function useFolderFileDrop(
  project: Pick<SidebarProjectTree, 'id' | 'isAuto' | 'isNoProject'>,
  onPaths?: (paths: string[]) => void
): FolderDropProps {
  const on = useAthenaFolders()
  const managed = useManagedFolder(project.id)
  const takes = managed || onPaths !== undefined
  const [over, setOver] = useState(false)
  const depth = useRef(0)

  if (!on || project.isNoProject || project.isAuto) {
    return {}
  }

  const leave = () => {
    depth.current = 0
    setOver(false)
  }

  return {
    'data-athena-file-drop': over && takes ? 'true' : undefined,
    onDragEnter: event => {
      if (carriesFiles(event.dataTransfer)) {
        event.preventDefault()
        depth.current += 1
        setOver(true)
      }
    },
    onDragLeave: event => {
      if (carriesFiles(event.dataTransfer)) {
        depth.current = Math.max(0, depth.current - 1)

        if (depth.current === 0) {
          setOver(false)
        }
      }
    },
    onDragOver: event => {
      if (carriesFiles(event.dataTransfer)) {
        event.preventDefault()
        event.dataTransfer.dropEffect = takes ? 'copy' : 'none'
      }
    },
    onDrop: event => {
      if (!carriesFiles(event.dataTransfer)) {
        return
      }

      event.preventDefault()
      event.stopPropagation()

      // Read the paths now: the DataTransfer is detached once the handler returns.
      const paths = droppedPaths(event.dataTransfer)

      leave()

      if (onPaths) {
        onPaths(paths)

        return
      }

      if (!managed) {
        notify({ kind: 'info', message: DROP_TEXT.notManaged })

        return
      }

      void addFilesToFolder(project.id, paths)
    }
  }
}
