/**
 * F18, project folders: the folder page (slices 08 and 30), Athena's own page in the main area for one managed folder.
 *
 * - **Where.** `/folder?id=<project id>`, a contribution to `routes` (`installFolderPages`, from `managed/boot.ts`),
 *   there only while Athena's folders are on (`$athenaFoldersOn`); its entry `route:/folder` is on row F18. With the
 *   row off, or in a stock build, the path is not there and the router goes to a new chat.
 * - **How it opens.** Opening a managed folder in the left panel enters it as upstream does and, through one hook in
 *   upstream's sidebar (`onEnterProject`), calls `openFolderPage(id)`. A project on a folder that had files (F37
 *   slice 32) has the page too while the Athena look is on: it lists that folder's own files, with no Remove.
 * - **What it shows.** The folder's name, its disk folder's path, "New chat" (a chat in the folder's disk folder,
 *   upstream's `requestStartWorkSession`), "Add files" (`pickFilesForFolder`) and the file list: every file under
 *   `files/` with its path from there, size and date, and Remove; a document being converted to text, or one that
 *   has no text copy, is marked (`FileTextMark`, slice 15). Under the list, the folder's instructions
 *   (`FolderInstructions`, slice 11). No chats: they stay in the left panel.
 * - **A disk folder that is gone (slice 30).** The page says so with the path, offers no "New chat" and no "Add
 *   files", and offers "Check again" and "Remove project" (the project only, upstream's `deleteProject`: nothing on
 *   disk is touched). It asks the backend when it opens and when the window gets focus, so a folder put back works
 *   again without a restart. Nothing is ever made at the old path.
 * - **In the Athena look (F37 slice 23)** the same page is laid out by `ProjectLayout` (project-layout.tsx): a message
 *   box first, and at the right what runs now, the files and the instructions. With row F39 on it has tabs instead
 *   (projects/page.tsx), and the address names the open one.
 * - **Tickets (F39 slice 01).** With row F39 on, the page begins with the tickets that wait for the user, and
 *   `&item=<id>` shows one of them in the page's place (projects/ticket.tsx). `&settings=1` shows the project's settings
 *   there (projects/project-settings.tsx, slice 04).
 * - **Managed folders cache.** `installFolderPages` also keeps `$managedFolders` in step with the project list.
 */

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import { PageSearchShell } from '@/app/page-search-shell'
import { NEW_CHAT_ROUTE, type RouteContribution, ROUTES_AREA } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { registry } from '@/contrib/registry'
import { $projects, deleteProject, requestStartWorkSession } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import { $athenaLook, useAthenaLook } from '../look/look'
import { useLastPage } from '../projects/address'
import { $projectTabsOn, $projectWorkOn } from '../projects/gate'
import { SETTINGS_PARAM } from '../projects/locations'
import { NeedsYou } from '../projects/needs-you'
import { ProjectPage } from '../projects/page'
import { ProjectSettingsPage } from '../projects/project-settings'
import { TicketPage } from '../projects/ticket'

import { formatFileDate, formatFileSize } from './file-details'
import { FileTextMark, useTextCopyRefresh } from './file-text'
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
import { folderGone } from './folder-gone'
import { FolderInstructions } from './folder-instructions'
import { $athenaFoldersOn, athenaFoldersActive } from './gate'
import { PROJECT_PAGE, ProjectLayout } from './project-layout'
import { $managedFolders, isManagedFolder, refreshManagedFolders } from './store'

export { FOLDER_PAGE_ROUTE, formatFileSize }

/** The id of the page's route contribution. */
export const FOLDER_PAGE_ID = 'athena-folder-page'

export const FOLDER_PAGE_TEXT = {
  checkAgain: 'Check again',
  empty: 'No files yet. Add files, or drop them on the project in the left panel.',
  missingHint:
    'It was moved or deleted outside Athena. Put it back to use the project again, or remove the project: its chats stay listed, and nothing on disk is deleted.',
  missingTitle: 'This project’s folder is missing',
  more: PROJECT_PAGE.more,
  newChat: 'New chat',
  notAFolder: 'This project has no page.',
  onDisk: 'On disk',
  remove: 'Remove',
  removeConfirm: 'This deletes the copy in the project’s folder. The file you added it from is not touched.',
  removeFolder: 'Remove project',
  removeFolderConfirm:
    'This removes the project from Athena. Its chats stay, in no project. Nothing on disk is deleted.',
  removeTitle: (path: string) => `Remove "${path}"?`,
  removeFolderTitle: (name: string) => `Remove "${name}"?`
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

function FileRow({ file, onRemove }: { file: FolderFileInfo; onRemove?: () => void }) {
  const folder = file.path.includes('/') ? file.path.slice(0, file.path.length - file.name.length) : ''

  return (
    <li
      className="flex items-center gap-3 border-b border-(--ui-stroke-tertiary) px-1 py-1.5 text-body was-14px last:border-b-0"
      data-testid="athena-folder-file"
    >
      <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="file" size="0.875rem" />
      <span className="min-w-0 flex-1 truncate">
        {folder ? <span className="text-(--ui-text-tertiary)">{folder}</span> : null}
        <span className="text-foreground">{file.name}</span>
      </span>
      <FileTextMark text={file.text} />
      <span className="w-20 shrink-0 text-right text-label text-(--ui-text-tertiary)">{formatFileSize(file.size)}</span>
      <span className="w-40 shrink-0 text-right text-label text-(--ui-text-tertiary)">
        {formatFileDate(file.modified)}
      </span>
      {onRemove ? (
        <Button aria-label={`${FOLDER_PAGE_TEXT.remove} ${file.path}`} onClick={onRemove} size="sm" variant="ghost">
          {FOLDER_PAGE_TEXT.remove}
        </Button>
      ) : null}
    </li>
  )
}

function MissingNotice({
  name,
  onCheck,
  path,
  projectId
}: {
  name: string
  onCheck: () => void
  path: string
  projectId: string
}) {
  const [confirm, setConfirm] = useState(false)

  return (
    <div
      className="grid gap-2 rounded-lg border border-(--ui-stroke-tertiary) px-4 py-3"
      data-testid="athena-folder-missing"
      role="alert"
    >
      <p className="text-section text-foreground">{FOLDER_PAGE_TEXT.missingTitle}</p>
      <p className="break-all font-mono text-label text-(--ui-text-secondary)">{path}</p>
      <p className="text-label text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.missingHint}</p>
      <div className="flex gap-1.5">
        <Button onClick={onCheck} size="sm" variant="outline">
          {FOLDER_PAGE_TEXT.checkAgain}
        </Button>
        <Button onClick={() => setConfirm(true)} size="sm" variant="outline">
          {FOLDER_PAGE_TEXT.removeFolder}
        </Button>
      </div>
      <ConfirmDialog
        confirmLabel={FOLDER_PAGE_TEXT.removeFolder}
        description={FOLDER_PAGE_TEXT.removeFolderConfirm}
        destructive
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          await deleteProject(projectId)
          requestRoute(NEW_CHAT_ROUTE)
        }}
        open={confirm}
        title={FOLDER_PAGE_TEXT.removeFolderTitle(name)}
      />
    </div>
  )
}

/** Asks before a file is deleted; `file` null: closed. */
function RemoveFileDialog({
  file,
  onClose,
  projectId
}: {
  file: FolderFileInfo | null
  onClose: () => void
  projectId: string
}) {
  return (
    <ConfirmDialog
      confirmLabel={FOLDER_PAGE_TEXT.remove}
      description={FOLDER_PAGE_TEXT.removeConfirm}
      destructive
      onClose={onClose}
      onConfirm={async () => {
        if (file) {
          await removeFolderFile(projectId, file.path)
        }
      }}
      open={file !== null}
      title={file ? FOLDER_PAGE_TEXT.removeTitle(file.path) : ''}
    />
  )
}

function FileList({ projectId, view }: { projectId: string; view: FolderFilesView }) {
  const [removing, setRemoving] = useState<FolderFileInfo | null>(null)

  if (!view.files.length) {
    return <p className="text-body was-14px text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.empty}</p>
  }

  return (
    <>
      <ul className="grid" data-testid="athena-folder-files">
        {view.files.map(file => (
          <FileRow
            file={file}
            key={file.path}
            onRemove={view.folder.had_files ? undefined : () => setRemoving(file)}
          />
        ))}
      </ul>
      {view.more ? <p className="text-label text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.more}</p> : null}
      <RemoveFileDialog file={removing} onClose={() => setRemoving(null)} projectId={projectId} />
    </>
  )
}

/** The page for the folder in `?id=`. Nothing while Athena's folders are off. */
export function FolderPage() {
  const on = useStore($athenaFoldersOn)
  const look = useAthenaLook()
  const [removing, setRemoving] = useState<FolderFileInfo | null>(null)
  const [params] = useSearchParams()
  const projectId = params.get('id') ?? ''
  const view = useStore($folderFiles)[projectId]
  const work = useStore($projectWorkOn)
  const tabs = useStore($projectTabsOn)
  const itemId = params.get('item')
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
    window.addEventListener('focus', load)

    return () => window.removeEventListener('focus', load)
  }, [load, on])

  useTextCopyRefresh(view, load)
  useLastPage(tabs)

  if (!on) {
    return null
  }

  const path = view?.folder.path ?? project?.primary_path ?? ''
  const name = project?.name ?? path.split(/[\\/]/).pop() ?? ''
  const missing = view?.status === 'missing'

  if (work && itemId) {
    return (
      <PageSearchShell data-testid="athena-folder-page" searchHidden>
        <TicketPage itemId={itemId} key={itemId} name={name} projectId={projectId} />
      </PageSearchShell>
    )
  }

  if (work && projectId && params.has(SETTINGS_PARAM)) {
    return (
      <PageSearchShell data-testid="athena-folder-page" searchHidden>
        <ProjectSettingsPage key={projectId} name={name} projectId={projectId} />
      </PageSearchShell>
    )
  }

  if (look) {
    const notice =
      view && missing ? (
        <MissingNotice name={name} onCheck={load} path={view.folder.path} projectId={projectId} />
      ) : error ? (
        <div className="grid gap-1 text-body text-(--ui-text-secondary)">
          <p role="alert">{error}</p>
          {view ? null : <p>{FOLDER_PAGE_TEXT.notAFolder}</p>}
        </div>
      ) : null

    return (
      <PageSearchShell data-testid="athena-folder-page" searchHidden>
        {tabs ? (
          <ProjectPage
            key={projectId}
            name={name}
            notice={notice}
            onRemoveFile={setRemoving}
            projectId={projectId}
            view={view}
          />
        ) : (
          <ProjectLayout
            key={projectId}
            name={name}
            notice={notice}
            onRemove={setRemoving}
            projectId={projectId}
            view={view}
          />
        )}
        <RemoveFileDialog file={removing} onClose={() => setRemoving(null)} projectId={projectId} />
      </PageSearchShell>
    )
  }

  const newChat = async () => {
    if (!(await folderGone(path))) {
      requestStartWorkSession(path)
    }
  }

  return (
    <PageSearchShell data-testid="athena-folder-page" searchHidden>
      <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pb-4 pt-[calc(var(--titlebar-height)+1.5rem)]">
          <div className="grid min-w-0 gap-1">
            <h1 className="flex items-center gap-2 text-page-title text-foreground">
              <Codicon name="folder" size="1rem" />
              <span className="truncate">{name}</span>
            </h1>
            {path ? (
              <p className="break-all text-label text-(--ui-text-tertiary)" data-testid="athena-folder-path">
                {FOLDER_PAGE_TEXT.onDisk}: {path}
              </p>
            ) : null}
          </div>
          {view && !missing ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {canAddFiles() ? (
                <Button onClick={() => void pickFilesForFolder(projectId)} size="sm" variant="outline">
                  {FILES_TEXT.addFiles}
                </Button>
              ) : null}
              <Button onClick={() => void newChat()} size="sm">
                {FOLDER_PAGE_TEXT.newChat}
              </Button>
            </div>
          ) : null}
        </header>
        <div className="flex flex-col gap-4 px-6 pb-6">
          {error ? (
            <p className="text-body was-14px text-(--ui-text-secondary)" role="alert">
              {error}
            </p>
          ) : null}
          {view && missing ? (
            <MissingNotice name={name} onCheck={load} path={view.folder.path} projectId={projectId} />
          ) : null}
          {view && !missing ? <NeedsYou projectId={projectId} /> : null}
          {view && !missing ? <FileList projectId={projectId} view={view} /> : null}
          {view && !missing ? <FolderInstructions projectId={projectId} /> : null}
          {!view && error ? (
            <p className="text-body was-14px text-(--ui-text-tertiary)">{FOLDER_PAGE_TEXT.notAFolder}</p>
          ) : null}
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
    title: 'Project'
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

  // Which projects have a page follows the look (`refreshManagedFolders`).
  const offLook = $athenaLook.listen(() => {
    lastIds = ''
    refresh()
  })

  return () => {
    offGate()
    offProjects()
    offLook()
    remove?.()
    remove = null
  }
}
