/**
 * F18, project folders: the folder page (slice 08), Athena's own page in the main area for one managed folder.
 *
 * - **Where.** `/folder?id=<project id>`, a contribution to `routes` (`installFolderPages`, from `managed/boot.ts`),
 *   there only while Athena's folders are on (`$athenaFoldersOn`); its entry `route:/folder` is on row F18. With the
 *   row off, or in a stock build, the path is not there and the router goes to a new chat.
 * - **How it opens.** Opening a managed folder in the left panel enters it as upstream does and, through one hook in
 *   upstream's sidebar (`onEnterProject`), calls `openFolderPage(id)`. A project made from an existing disk folder
 *   has no page: `openFolderPage` does nothing for it.
 * - **What it shows.** The folder's name, its disk folder's path, "New chat" (a chat in the folder's disk folder,
 *   upstream's `requestStartWorkSession`), "Add files" (`pickFilesForFolder`) and the file list: every file under
 *   `files/` with its path from there, size and date, and Remove. No chats: they stay in the left panel.
 * - **Managed folders cache.** `installFolderPages` also keeps `$managedFolders` in step with the project list.
 */

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import { PageSearchShell } from '@/app/page-search-shell'
import { type RouteContribution, ROUTES_AREA } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { registry } from '@/contrib/registry'
import { $projects, requestStartWorkSession } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'

import {
  $folderFiles,
  canAddFiles,
  FILES_TEXT,
  type FolderFileInfo,
  type FolderFilesView,
  loadFolderFiles,
  pickFilesForFolder,
  removeFolderFile
} from './files'
import { $athenaFoldersOn, athenaFoldersActive } from './gate'
import { $managedFolders, isManagedFolder, refreshManagedFolders } from './store'

export { FOLDER_PAGE_ROUTE }

/** The id of the page's route contribution. */
export const FOLDER_PAGE_ID = 'athena-folder-page'

export const FOLDER_PAGE_TEXT = {
  empty: 'No files yet. Add files, or drop them on the folder in the left panel.',
  newChat: 'New chat',
  notAFolder: 'This project has no folder page.',
  onDisk: 'On disk',
  remove: 'Remove',
  removeConfirm: 'This deletes the copy in the folder. The file you added it from is not touched.',
  removeTitle: (path: string) => `Remove "${path}"?`
} as const

/** The page's path for a project. */
export function folderPagePath(projectId: string): string {
  return `${FOLDER_PAGE_ROUTE}?id=${encodeURIComponent(projectId)}`
}

/**
 * Show a managed folder's page in the main area (the left panel's open, slice 08). Does nothing for any other project,
 * and whenever Athena's folders are off. Asks the backend which folders are managed when the cache does not know.
 */
export async function openFolderPage(projectId: string): Promise<boolean> {
  if (!athenaFoldersActive() || !projectId.startsWith('p_')) {
    return false
  }

  if (!isManagedFolder(projectId)) {
    await refreshManagedFolders().catch(() => undefined)
  }

  if (!isManagedFolder(projectId)) {
    return false
  }

  requestRoute(folderPagePath(projectId))

  return true
}

// ── the page ────────────────────────────────────────────────────────────────

const SIZE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const

/** `1536` → `1.5 KB`. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  let value = bytes / 1024
  let unit = 0

  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }

  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${SIZE_UNITS[unit]}`
}

function formatDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function FileRow({ file, onRemove }: { file: FolderFileInfo; onRemove: () => void }) {
  const folder = file.path.includes('/') ? file.path.slice(0, file.path.length - file.name.length) : ''

  return (
    <li
      className="flex items-center gap-3 border-b border-(--ui-stroke-tertiary) px-1 py-1.5 text-sm last:border-b-0"
      data-testid="athena-folder-file"
    >
      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="file" size="0.875rem" />
      <span className="min-w-0 flex-1 truncate">
        {folder ? <span className="text-(--ui-text-tertiary)">{folder}</span> : null}
        <span className="text-foreground">{file.name}</span>
      </span>
      <span className="w-20 shrink-0 text-right text-xs text-(--ui-text-tertiary)">{formatFileSize(file.size)}</span>
      <span className="w-40 shrink-0 text-right text-xs text-(--ui-text-tertiary)">{formatDate(file.modified)}</span>
      <Button aria-label={`${FOLDER_PAGE_TEXT.remove} ${file.path}`} onClick={onRemove} size="sm" variant="ghost">
        {FOLDER_PAGE_TEXT.remove}
      </Button>
    </li>
  )
}

function FileList({ projectId, view }: { projectId: string; view: FolderFilesView }) {
  const [removing, setRemoving] = useState<FolderFileInfo | null>(null)

  if (!view.files.length) {
    return <p className="text-sm text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.empty}</p>
  }

  return (
    <>
      <ul className="grid" data-testid="athena-folder-files">
        {view.files.map(file => (
          <FileRow file={file} key={file.path} onRemove={() => setRemoving(file)} />
        ))}
      </ul>
      <ConfirmDialog
        confirmLabel={FOLDER_PAGE_TEXT.remove}
        description={FOLDER_PAGE_TEXT.removeConfirm}
        destructive
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (removing) {
            await removeFolderFile(projectId, removing.path)
          }
        }}
        open={removing !== null}
        title={removing ? FOLDER_PAGE_TEXT.removeTitle(removing.path) : ''}
      />
    </>
  )
}

/** The page for the folder in `?id=`. Nothing while Athena's folders are off. */
export function FolderPage() {
  const on = useStore($athenaFoldersOn)
  const [params] = useSearchParams()
  const projectId = params.get('id') ?? ''
  const view = useStore($folderFiles)[projectId]
  const project = useStore($projects).find(item => item.id === projectId)
  const [error, setError] = useState<null | string>(null)

  const load = useCallback(() => {
    if (!projectId) {
      return
    }

    loadFolderFiles(projectId).then(
      () => setError(null),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err))
    )
  }, [projectId])

  useEffect(() => {
    if (!on) {
      return
    }

    load()
  }, [load, on])

  if (!on) {
    return null
  }

  const path = view?.folder.path ?? project?.primary_path ?? ''
  const name = project?.name ?? path.split(/[\\/]/).pop() ?? ''

  return (
    <PageSearchShell data-testid="athena-folder-page" searchHidden>
      <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pb-4 pt-[calc(var(--titlebar-height)+1.5rem)]">
          <div className="grid min-w-0 gap-1">
            <h1 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Codicon name="folder" size="1rem" />
              <span className="truncate">{name}</span>
            </h1>
            {path ? (
              <p className="break-all text-xs text-(--ui-text-tertiary)" data-testid="athena-folder-path">
                {FOLDER_PAGE_TEXT.onDisk}: {path}
              </p>
            ) : null}
          </div>
          {view ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {canAddFiles() ? (
                <Button onClick={() => void pickFilesForFolder(projectId)} size="sm" variant="outline">
                  {FILES_TEXT.addFiles}
                </Button>
              ) : null}
              <Button onClick={() => requestStartWorkSession(path)} size="sm">
                {FOLDER_PAGE_TEXT.newChat}
              </Button>
            </div>
          ) : null}
        </header>
        <div className="flex flex-col gap-4 px-6 pb-6">
          {error ? (
            <p className="text-sm text-(--ui-text-secondary)" role="alert">
              {error}
            </p>
          ) : null}
          {view ? <FileList projectId={projectId} view={view} /> : null}
          {!view && error ? <p className="text-sm text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.notAFolder}</p> : null}
        </div>
      </div>
    </PageSearchShell>
  )
}

// ── where the page is ───────────────────────────────────────────────────────

function registerPage(): () => void {
  return registry.register({
    area: ROUTES_AREA,
    data: { path: FOLDER_PAGE_ROUTE } satisfies RouteContribution,
    id: FOLDER_PAGE_ID,
    render: () => <FolderPage />,
    source: 'athena',
    title: 'Folder'
  })
}

/**
 * Put the folder page in the app while Athena's folders are on, take it out when they go off, and keep
 * `$managedFolders` in step with the project list (a new or deleted project re-reads it). Called once at boot;
 * returns the removal.
 */
export function installFolderPages(): () => void {
  let remove: (() => void) | null = null
  let lastIds = ''

  const refresh = () => {
    if (!athenaFoldersActive()) {
      return
    }

    const ids = $projects
      .get()
      .map(project => project.id)
      .sort()
      .join(',')

    if (ids !== lastIds) {
      lastIds = ids
      void refreshManagedFolders().catch(() => {
        lastIds = ''
      })
    }
  }

  const offGate = $athenaFoldersOn.subscribe(on => {
    if (on && !remove) {
      remove = registerPage()
      lastIds = ''
      refresh()
    } else if (!on && remove) {
      remove()
      remove = null
      $managedFolders.set(new Map())
    }
  })

  const offProjects = $projects.listen(refresh)

  return () => {
    offGate()
    offProjects()
    remove?.()
    remove = null
  }
}
