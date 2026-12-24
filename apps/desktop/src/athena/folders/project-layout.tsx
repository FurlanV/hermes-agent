/**
 * A project's page in the Athena look (F37 slice 23): the arrangement of folder-page.tsx while row F37 is on.
 *
 * - The name, and how many chats and files there are. The chats themselves are in the left panel.
 * - The message box: what is sent starts a chat in the project (project-chat-box.tsx).
 * - At the right, or below when the page itself is under 768px wide: what runs now (project-running.tsx), the files
 *   with a place to drop more, and the instructions. A part with nothing in it has no heading.
 *
 * A file is "new" until a chat of the project is used after the file was put there. The app does not know which files
 * a chat has read, so a file added while a chat goes on is no longer "new" after that chat's next message.
 *
 * The project's menu is in the bar over the page (project-bar-menu.tsx).
 *
 * With the disk folder missing only the notice is there, as nothing else would work.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import { FileText, X } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { revealPath } from '@/store/projects'

import { formatFileDate, formatFileSize } from './file-details'
import { FileTextMark } from './file-text'
import { canAddFiles, type FolderFileInfo, type FolderFilesView, pickFilesForFolder } from './files'
import { useFolderFileDrop } from './folder-drop'
import { FolderInstructions, INSTRUCTIONS_TEXT } from './folder-instructions'
import { $folderInstructions, loadFolderInstructions } from './instructions'
import { useProjectBarMenu } from './project-bar-menu'
import { ProjectChatBox } from './project-chat-box'
import { type ProjectChats, projectChatsStore } from './project-chats'
import { ProjectRunning } from './project-running'

export const PROJECT_PAGE = {
  browse: 'browse',
  chats: (count: number) => `${count} ${count === 1 ? 'chat' : 'chats'}`,
  drop: 'Drop files here or',
  empty: 'No chats or files yet',
  files: 'Files',
  fileCount: (count: number, more = false) => `${count}${more ? '+' : ''} ${count === 1 ? 'file' : 'files'}`,
  isNew: 'new',
  more: 'Only the first files are shown. The others are in the project’s folder.',
  onDisk: 'On disk',
  openFolder: 'Open folder',
  remove: (path: string) => `Remove ${path}`,
  showAll: (count: number) => `Show all ${count} files`
} as const

/** How many files are listed before "Show all". */
export const FILES_SHOWN = 10

/** Whether no chat was used since the file was put there. */
const isNew = (file: FolderFileInfo, chats: null | ProjectChats): boolean =>
  chats !== null && file.modified > chats.lastUsed

/** "3 chats · 4 files", without what there is none of. */
function countWords(chats: null | ProjectChats, view: FolderFilesView | undefined): string {
  const files = view?.status === 'ok' ? view.files.length : null

  if (chats?.count === 0 && files === 0) {
    return PROJECT_PAGE.empty
  }

  return [chats?.count ? PROJECT_PAGE.chats(chats.count) : '', files ? PROJECT_PAGE.fileCount(files, view?.more) : '']
    .filter(Boolean)
    .join(' · ')
}

/** A quiet control at the right of a heading, or alone in place of a section that would be empty. */
function Quiet({ children, onClick, title }: { children: string; onClick: () => void; title?: string }) {
  const button = (
    <Button
      className="-mr-2 text-label font-normal text-(--ui-text-tertiary) hover:text-foreground"
      onClick={onClick}
      size="xs"
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  )

  return title ? <Tip label={title}>{button}</Tip> : button
}

function Heading({ children, title }: { children?: ReactNode; title: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-section text-foreground">{title}</h2>
      {children}
    </div>
  )
}

function FileRow({ file, fresh, onRemove }: { file: FolderFileInfo; fresh: boolean; onRemove?: () => void }) {
  const folder = file.path.slice(0, file.path.length - file.name.length)
  const details = `${formatFileSize(file.size)} · ${formatFileDate(file.modified)}`

  return (
    <li
      className="group/file relative flex min-h-[1.96875rem] items-center gap-2.25 text-body text-(--ui-text-secondary)"
      data-testid="athena-folder-file"
    >
      <FileText aria-hidden className="size-4 shrink-0 text-(--ui-text-tertiary)" />
      <Tip label={`${file.path} · ${details}`}>
        <span className="min-w-0 flex-1 truncate">
          {folder ? <span className="text-(--ui-text-tertiary)">{folder}</span> : null}
          {file.name}
        </span>
      </Tip>
      {/* In the narrow column Remove comes in the place of these, under the pointer or with the focus. */}
      <span
        className={cn(
          'flex shrink-0 items-center gap-2 empty:hidden',
          onRemove && 'group-focus-within/file:invisible group-hover/file:invisible @min-[32rem]/files:visible!'
        )}
      >
        <FileTextMark text={file.text} />
        {fresh ? <span className="text-small-print text-(--ui-text-tertiary)">{PROJECT_PAGE.isNew}</span> : null}
      </span>
      {/* Beside the message box there is only room for the name: the tooltip has them. */}
      <span className="sr-only shrink-0 text-label text-(--ui-text-tertiary) @min-[32rem]/files:not-sr-only">
        {details}
      </span>
      {onRemove ? (
        <Button
          aria-label={PROJECT_PAGE.remove(file.path)}
          className="absolute right-0 text-(--ui-text-tertiary) opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100 @min-[32rem]/files:static @min-[32rem]/files:opacity-100"
          onClick={onRemove}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <X aria-hidden />
        </Button>
      ) : null}
    </li>
  )
}

function Files({
  chats,
  onRemove,
  projectId,
  view
}: {
  chats: null | ProjectChats
  onRemove: (file: FolderFileInfo) => void
  projectId: string
  view: FolderFilesView
}) {
  const [all, setAll] = useState(false)
  const drop = useFolderFileDrop({ id: projectId })
  const here = canAddFiles()
  const openFolder = () => void revealPath(view.folder.path)

  const files = useMemo(
    () => [...view.files].sort((a, b) => Number(isNew(b, chats)) - Number(isNew(a, chats))),
    [chats, view.files]
  )

  // One more than the list holds is shown and not asked for.
  const shown = all || files.length <= FILES_SHOWN + 1 ? files : files.slice(0, FILES_SHOWN)

  return (
    <section className="group/drop @container/files" data-testid="athena-project-files" {...(here ? drop : {})}>
      {files.length > 0 ? (
        <>
          <Heading title={PROJECT_PAGE.files}>
            {here ? (
              <Quiet onClick={openFolder} title={view.folder.path}>
                {PROJECT_PAGE.openFolder}
              </Quiet>
            ) : null}
          </Heading>
          <ul className="mt-1.5" data-testid="athena-folder-files">
            {shown.map(file => (
              <FileRow
                file={file}
                fresh={isNew(file, chats)}
                key={file.path}
                onRemove={view.folder.had_files ? undefined : () => onRemove(file)}
              />
            ))}
          </ul>
          {shown.length < files.length ? (
            <Button className="-ml-2" onClick={() => setAll(true)} size="xs" type="button" variant="ghost">
              {PROJECT_PAGE.showAll(files.length)}
            </Button>
          ) : view.more ? (
            <p className="text-label text-(--ui-text-tertiary)">{PROJECT_PAGE.more}</p>
          ) : null}
        </>
      ) : null}
      {here ? (
        <p
          className={cn(
            'relative rounded-[9px] border border-dashed border-(--ui-text-tertiary) p-2.25 text-center text-label text-(--ui-text-tertiary)',
            'group-data-[athena-file-drop=true]/drop:border-solid group-data-[athena-file-drop=true]/drop:border-primary group-data-[athena-file-drop=true]/drop:bg-(--status-info-soft) group-data-[athena-file-drop=true]/drop:text-foreground',
            files.length > 0 && 'mt-1.75'
          )}
        >
          {PROJECT_PAGE.drop} {/* The whole box is its target. */}
          <button
            className="cursor-pointer underline-offset-2 outline-none after:absolute after:inset-0 after:rounded-[8px] hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:after:outline-2 focus-visible:after:outline-ring"
            onClick={() => void pickFilesForFolder(projectId)}
            type="button"
          >
            {PROJECT_PAGE.browse}
          </button>
        </p>
      ) : (
        <p className="break-all text-label text-(--ui-text-tertiary)" data-testid="athena-folder-path">
          {PROJECT_PAGE.onDisk}: {view.folder.path}
        </p>
      )}
      {here && files.length === 0 ? (
        <div className="mt-1 flex justify-end">
          <Quiet onClick={openFolder} title={view.folder.path}>
            {PROJECT_PAGE.openFolder}
          </Quiet>
        </div>
      ) : null}
    </section>
  )
}

function Instructions({ projectId }: { projectId: string }) {
  const stored = useStore($folderInstructions)[projectId]
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    void loadFolderInstructions(projectId).catch(() => undefined)
  }, [projectId])

  if (editing) {
    return (
      <FolderInstructions
        onDone={done => {
          setEditing(false)
          setSaved(done)
        }}
        projectId={projectId}
      />
    )
  }

  const edit = () => {
    setEditing(true)
    setSaved(false)
  }

  return (
    <section data-testid="athena-project-instructions">
      {stored?.instructions ? (
        <>
          <Heading title={INSTRUCTIONS_TEXT.label}>
            <Quiet onClick={edit}>{INSTRUCTIONS_TEXT.edit}</Quiet>
          </Heading>
          <p className="mt-1.5 line-clamp-[12] text-body break-words whitespace-pre-wrap text-(--ui-text-secondary)">
            {stored.instructions}
          </p>
        </>
      ) : (
        <div className="flex justify-end">
          <Quiet onClick={edit}>{INSTRUCTIONS_TEXT.add}</Quiet>
        </div>
      )}
      {stored && stored.refused.length > 0 ? (
        <p className="mt-1 text-label text-(--status-danger)" role="alert">
          {INSTRUCTIONS_TEXT.storedRefused}
        </p>
      ) : null}
      {saved ? (
        <p className="mt-1 text-label text-(--ui-text-tertiary)" role="status">
          {INSTRUCTIONS_TEXT.saved}
        </p>
      ) : null}
    </section>
  )
}

interface ProjectLayoutProps {
  name: string
  /** What is wrong with the folder on the disk, in place of what needs it. */
  notice: ReactNode
  onRemove: (file: FolderFileInfo) => void
  projectId: string
  view: FolderFilesView | undefined
}

export function ProjectLayout({ name, notice, onRemove, projectId, view }: ProjectLayoutProps) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))
  const ready = view?.status === 'ok'

  useProjectBarMenu(projectId)

  // 2rem at both sides: the scrollbar's room is the rest of the right one.
  return (
    <div className="@container/project h-full overflow-y-auto [scrollbar-gutter:stable]" data-slot="athena-project">
      <header className="ps-8 pe-6 pt-[calc(var(--titlebar-height)+0.125rem)] pb-4">
        <h1 className="text-page-title break-words text-foreground">{name}</h1>
        <p className="mt-0.5 min-h-5 text-body text-(--ui-text-secondary)">{countWords(chats, view)}</p>
      </header>
      {notice ? <div className="ps-8 pe-6 pb-7">{notice}</div> : null}
      {ready ? (
        <div className="grid items-start gap-x-9 gap-y-6 ps-8 pe-6 pb-7 @min-[48rem]/project:grid-cols-[minmax(0,1fr)_16.75rem]">
          <ProjectChatBox path={view.folder.path} projectId={projectId} />
          <div className="grid min-w-0 gap-6">
            <ProjectRunning chats={chats} />
            <Files chats={chats} onRemove={onRemove} projectId={projectId} view={view} />
            <Instructions projectId={projectId} />
          </div>
        </div>
      ) : null}
    </div>
  )
}
