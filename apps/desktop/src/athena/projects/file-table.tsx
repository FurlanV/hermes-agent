/**
 * F39 slice 12: a project's files as tables, one for each group. A folder opens in its place and shows its files. In a
 * narrow window where a file is and how large come under its name.
 */

import { type ReactNode, useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { MoreHorizontal } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { revealPath } from '@/store/projects'

import { canAddFiles } from '../folders/files'

import { type Bring, bringItems, BringPart, rowWords } from './bring-row'
import { type FileAt, type FileGroup, type FileRow, type FilesAnswer, filesIn } from './file-store'
import { asOf, copyWords, FILE_TEXT, GROUP_WORDS, livesOn, rowName, shownName, sizeWords } from './file-words'

/** How many rows of a group are shown before the user asks for all. */
const SHOWN = 30

/** What opens in a program for reading. Anything else is only shown in its folder: a script, or a page or a drawing (SVG)
 *  that opens in the browser, where a script in it runs. */
const OPENS = /\.(?:pdf|docx?|odt|rtf|pptx?|odp|xlsx?|ods|csv|tsv|txt|md|png|jpe?g|gif|tiff?|webp)$/i

/**
 * The two columns only a wide table has. In a narrow one they take no room, and the name says the same below it. They
 * stay columns: a hidden `<col>` still counts, and the ones after it would get its width.
 */
const WIDE = '@max-[38rem]/files:p-0 @max-[38rem]/files:*:hidden'
const CELL = 'border-b border-(--ui-stroke-tertiary) py-2.5 pe-4 text-start align-top font-normal'

/** The file on this computer that a row's actions are for; none for one that may hold a secret. */
const hereOf = (row: FileRow): FileAt | undefined =>
  row.secret || !canAddFiles() ? undefined : row.at.find(at => at.place === 'laptop' && at.exact)

export interface FileTableProps {
  /** What the rows can have brought where it is needed (bring-row.tsx); null where nothing can. */
  bring: Bring | null
  /** The places whose list is an old one: a row in one says of when it is. */
  old: ReadonlySet<string>
  onRemove: (managedPath: string) => void
  onSetUpGit: (row: FileRow) => void
}

function RowMenu({ bring, here, onRemove, row }: { here?: FileAt; row: FileRow } & Pick<FileTableProps, 'bring' | 'onRemove'>) {
  const removable = row.kind === 'file' ? (here?.managed_path ?? null) : null
  const items = bringItems(row, bring)

  if (!here && items.length === 0) {
    return null
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={FILE_TEXT.optionsOf(rowName(row))}
          className="-my-0.5 text-(--ui-text-tertiary) hover:text-foreground"
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {here && row.kind === 'file' && OPENS.test(here.path) ? (
          <DropdownMenuItem onSelect={() => void window.hermesDesktop?.openExternal?.(here.path)}>
            {FILE_TEXT.open}
          </DropdownMenuItem>
        ) : null}
        {here ? (
          <DropdownMenuItem onSelect={() => void revealPath(here.path)}>{FILE_TEXT.reveal}</DropdownMenuItem>
        ) : null}
        {here && items.length > 0 ? <DropdownMenuSeparator /> : null}
        {items.map(({ label, run }) => (
          <DropdownMenuItem key={label} onSelect={run}>
            {label}
          </DropdownMenuItem>
        ))}
        {removable !== null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onRemove(removable)}>{FILE_TEXT.remove}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The name: a button that opens a folder in its place, or a file in its program. */
function Name({ here, onOpen, open, row }: { here?: FileAt; onOpen: (() => void) | null; open: boolean; row: FileRow }) {
  const name = rowName(row)
  const look = 'min-w-0 break-words text-start text-body font-medium text-foreground'

  if (onOpen) {
    return (
      <button
        aria-expanded={open}
        className={cn(look, 'flex cursor-pointer items-baseline gap-1 rounded-[3px] outline-none focus-visible:outline-2 focus-visible:outline-ring')}
        onClick={onOpen}
        type="button"
      >
        <DisclosureCaret className="-ms-0.5 self-center text-(--ui-text-tertiary)" open={open} />
        <span className="min-w-0 break-words">{name}</span>
      </button>
    )
  }

  if (row.kind === 'file' && here && OPENS.test(here.path)) {
    return (
      <button
        aria-label={FILE_TEXT.openFile(name)}
        className={cn(look, 'cursor-pointer rounded-[3px] outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring')}
        onClick={() => void window.hermesDesktop?.openExternal?.(here.path)}
        type="button"
      >
        {name}
      </button>
    )
  }

  return <span className={look}>{name}</span>
}

const LOOKS = { good: 'text-(--status-success)', plain: 'text-(--ui-text-secondary)', warn: 'text-(--status-warning)' }

function Use({ bring, now, onSetUpGit, row }: { now: number; row: FileRow } & Pick<FileTableProps, 'bring' | 'onSetUpGit'>) {
  const { look, text } = rowWords(row, bring)

  return (
    <div className="grid justify-items-start gap-1">
      <p className={cn('break-words', LOOKS[look])}>{text}</p>
      {row.needed_by.length > 0 ? (
        <p className="text-label break-words text-(--ui-text-tertiary)">
          {FILE_TEXT.neededBy(row.needed_by.map(({ title }) => title))}
        </p>
      ) : null}
      {row.git?.copies.map(copy => (
        <p className="text-label break-words text-(--ui-text-tertiary)" key={copy.location_id}>
          {copyWords(row, copy, now)}
        </p>
      ))}
      {row.whole_place && !row.git ? (
        <Button onClick={() => onSetUpGit(row)} size="xs" type="button" variant="outline">
          {FILE_TEXT.gitSetUp}
        </Button>
      ) : null}
      {bring ? <BringPart bring={bring} row={row} /> : null}
    </div>
  )
}

/** The files of an open row: they are asked again when the list changed. */
function Inside({ answer, row, ...table }: { answer: FilesAnswer; row: FileRow } & FileTableProps) {
  const [inside, setInside] = useState<FilesAnswer | null>(null)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    let there = true

    filesIn(answer.project_id, row.id).then(
      files => {
        if (there) {
          setInside(files)
          setError(null)
        }
      },
      (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
    )

    return () => {
      there = false
    }
  }, [answer, row.id])

  const said = error
    ? FILE_TEXT.failed(error)
    : !inside
      ? FILE_TEXT.looking
      : inside.rows.length === 0
        ? FILE_TEXT.empty
        : inside.left > 0
          ? FILE_TEXT.left(inside.left)
          : null

  return (
    <>
      {inside?.rows.map(file => <Line {...table} answer={answer} inner key={file.id} row={file} />)}
      {said ? (
        <tr>
          <td className={cn(CELL, 'ps-6 text-label text-(--ui-text-tertiary)')} colSpan={5} role={error ? 'alert' : undefined}>
            {said}
          </td>
        </tr>
      ) : null}
    </>
  )
}

function Line({ answer, inner, row, ...table }: { answer: FilesAnswer; inner?: boolean; row: FileRow } & FileTableProps) {
  const [open, setOpen] = useState(false)
  const here = hereOf(row)
  const opens = row.kind !== 'file' && row.kind !== 'link' && (row.count ?? 0) > 0
  const listed = row.at.find(at => table.old.has(at.location_id))?.listed_at
  const size = sizeWords(row)

  const where: ReactNode = (
    <>
      {livesOn(row)}
      {listed ? <span className="block text-label text-(--ui-text-tertiary)">{asOf(listed, answer.now)}</span> : null}
    </>
  )

  return (
    <>
      <tr data-testid="athena-project-file">
        <th className={cn(CELL, inner && 'ps-6')} scope="row">
          <Name here={here} onOpen={opens ? () => setOpen(!open) : null} open={open} row={row} />
          {row.within ? (
            <p className="text-label text-(--ui-text-tertiary)">{inner ? null : `in ${shownName(row.within)}`}</p>
          ) : null}
          <div className="text-label text-(--ui-text-secondary) @min-[38rem]/files:hidden">
            {where}
            {size ? <p>{size}</p> : null}
          </div>
        </th>
        <td className={cn(CELL, WIDE, 'text-(--ui-text-secondary)')}>
          <div>{where}</div>
        </td>
        <td className={cn(CELL, WIDE, 'text-(--ui-text-secondary) tabular-nums')}>
          <span>{size}</span>
        </td>
        <td className={CELL}>
          {!inner || row.secret ? (
            <Use bring={table.bring} now={answer.now} onSetUpGit={table.onSetUpGit} row={row} />
          ) : table.bring ? (
            <div className="grid justify-items-start gap-1">
              <BringPart bring={table.bring} inner row={row} />
            </div>
          ) : null}
        </td>
        <td className={cn(CELL, 'pe-0 text-end')}>
          <RowMenu bring={table.bring} here={here} onRemove={table.onRemove} row={row} />
        </td>
      </tr>
      {open && opens ? <Inside {...table} answer={answer} row={row} /> : null}
    </>
  )
}

export function FileGroupTable({
  answer,
  group,
  rows,
  ...table
}: { answer: FilesAnswer; group: FileGroup; rows: readonly FileRow[] } & FileTableProps) {
  const heading = useId()
  const [all, setAll] = useState(false)
  // One more than the list holds is shown and not asked for.
  const shown = all || rows.length <= SHOWN + 1 ? rows : rows.slice(0, SHOWN)
  const { columns } = FILE_TEXT
  const head = cn(CELL, 'py-1.5 text-label text-(--ui-text-tertiary)')

  return (
    <section aria-labelledby={heading}>
      <h2 className="min-h-6 text-section text-foreground" id={heading}>
        {GROUP_WORDS[group]}
      </h2>
      <table aria-labelledby={heading} className="w-full table-fixed border-separate border-spacing-0 text-body">
        <colgroup>
          <col className="w-[45%] @min-[38rem]/files:w-[33%]" />
          <col className="w-px @min-[38rem]/files:w-[20%]" />
          <col className="w-px @min-[38rem]/files:w-[13%]" />
          <col />
          <col className="w-7" />
        </colgroup>
        <thead>
          <tr>
            <th className={head} scope="col">
              {columns.name}
            </th>
            <th className={cn(head, WIDE)} scope="col">
              <span>{columns.place}</span>
            </th>
            <th className={cn(head, WIDE)} scope="col">
              <span>{columns.size}</span>
            </th>
            <th className={head} scope="col">
              {columns.use}
            </th>
            <td className={cn(head, 'pe-0')} />
          </tr>
        </thead>
        <tbody>
          {shown.map(row => (
            <Line {...table} answer={answer} key={row.id} row={row} />
          ))}
        </tbody>
      </table>
      {shown.length < rows.length ? (
        <Button className="mt-1 -ml-2" onClick={() => setAll(true)} size="xs" type="button" variant="ghost">
          {FILE_TEXT.showAll(rows.length)}
        </Button>
      ) : null}
    </section>
  )
}
