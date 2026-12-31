/**
 * A project's Files tab. With row F39e (slice 12) it is one list of what is in all places of the project, in Code, Data
 * and Documents and results, with a filter, a search, and beside it the places, the rules and the drop area. Without it, it is the list
 * F37's page has beside the message box, of the project's own folder.
 *
 * What a place has is asked when the tab opens (file-store.ts). A place that is not connected shows its last list with its
 * date, and the rest of the page works.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useId, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'

import { canAddFiles, type FolderFilesView } from '../folders/files'
import { useFolderFileDrop } from '../folders/folder-drop'
import { projectChatsStore } from '../folders/project-chats'
import { Files } from '../folders/project-layout'
import { EmptyPart } from '../folders/project-parts'

import { hpcTarget } from './bring-drop'
import { DropBox, useDropped } from './bring-drop-box'
import { MoveDialog, type Moving } from './bring-move'
import type { Bring } from './bring-row'
import { Rules } from './bring-rules'
import { $projectMoves, $projectResults, useBringing } from './bring-store'
import {
  type FileGroup,
  type FilePlace,
  type FileRow,
  type FilesAnswer,
  findFiles,
  inReach,
  useProjectFiles
} from './file-store'
import { FileGroupTable, type FileTableProps } from './file-table'
import { FILE_TEXT, FILTERS, GIT_STEPS, placeNotice, shownName } from './file-words'
import { $projectFilesOn } from './gate'
import { ActionButton, useReach } from './location-list'
import { placeStatus, type Reach } from './location-words'
import { $projectLocations, type Location, type Place } from './locations'
import { Places } from './project-settings'
import type { ProjectTabProps } from './tabs'

const GROUPS: readonly FileGroup[] = ['code', 'data', 'documents']

/** How long typing rests before it is searched. */
const TYPING_MS = 200

export function FilesTab(props: ProjectTabProps) {
  return useStore($projectFilesOn) ? <AllFiles {...props} /> : <OwnFiles {...props} />
}

function OwnFiles({ onRemoveFile, projectId, view }: ProjectTabProps) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))

  return view && <Files chats={chats} onRemove={onRemoveFile} projectId={projectId} view={view} />
}

/** What must be known of a place's list, with what can be done about it. */
function Notice({ now, place, reach }: { now: number; place: FilePlace; reach: Reach }) {
  const reached = inReach(place.place, reach)
  const text = placeNotice(place, reached, now)
  const action = reached ? undefined : placeStatus({ place: place.place, state: 'ok' }, reach).action

  return text ? (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-(--ui-text-secondary)" data-testid="athena-files-notice">
      <span className="min-w-0 break-words">{text}</span>
      {action ? <ActionButton action={action} /> : null}
    </li>
  ) : null
}

/** One line for each place, and one for a computer that cannot be reached, however many folders are there. */
const told = (places: readonly FilePlace[], reach: Reach): FilePlace[] =>
  places.filter(
    (place, n) =>
      inReach(place.place, reach) ||
      places.findIndex(other => other.place === place.place && other.listed_at === place.listed_at) === n
  )

/** The rows the search found, asked again when the list changed. Null while there is no search. */
function useFound(projectId: string, words: string, place: 'all' | Place, answer: FilesAnswer | null) {
  const [found, setFound] = useState<{ answer: FilesAnswer; words: string } | null>(null)
  const [error, setError] = useState<null | string>(null)
  const find = words.trim()

  useEffect(() => {
    if (!find) {
      setFound(null)
      setError(null)

      return
    }

    let there = true

    const timer = setTimeout(() => {
      findFiles(projectId, find, place === 'all' ? undefined : place).then(
        next => {
          if (there) {
            setFound({ answer: next, words: find })
            setError(null)
          }
        },
        (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
      )
    }, TYPING_MS)

    return () => {
      there = false
      clearTimeout(timer)
    }
  }, [answer, find, place, projectId])

  return { error, found: find ? found : null }
}

function GitSteps({ onClose, row }: { onClose: () => void; row: FileRow }) {
  const main = row.at.find(at => at.is_main) ?? row.at[0]!

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{GIT_STEPS.title}</DialogTitle>
          <DialogDescription>{GIT_STEPS.intro}</DialogDescription>
        </DialogHeader>
        <ol className="grid list-decimal gap-2 ps-5 text-body break-words text-(--ui-text-secondary)">
          {GIT_STEPS.steps(shownName(main.path), row.at.length > 1).map(step => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <DialogFooter>
          <Button onClick={onClose} type="button">
            {GIT_STEPS.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Groups({
  answer,
  filter,
  rows,
  words,
  ...table
}: { answer: FilesAnswer; filter: 'all' | Place; rows: readonly FileRow[]; words: null | string } & FileTableProps) {
  const groups = GROUPS.map(group => ({ group, rows: rows.filter(row => row.group === group) })).filter(
    ({ rows: some }) => some.length > 0
  )

  if (groups.length > 0) {
    return groups.map(({ group, rows: some }) => (
      <FileGroupTable {...table} answer={answer} group={group} key={group} rows={some} />
    ))
  }

  return words !== null || filter !== 'all' ? (
    <p className="text-body text-(--ui-text-secondary)" role="status">
      {words !== null ? FILE_TEXT.nothingFound(words) : FILE_TEXT.nothingHere(filter as Place)}
    </p>
  ) : (
    <EmptyPart title={FILE_TEXT.empty}>{FILE_TEXT.emptyHint}</EmptyPart>
  )
}

/** A word for the places of the project and the files Athena keeps for it: another one when there is more to look at. */
function useChanged(locations: readonly Location[] | undefined, view: FolderFilesView | null): string {
  const files = useMemo(() => view && JSON.stringify(view.files.map(({ modified, path }) => [path, modified])), [view])
  const [first, setFirst] = useState(files)

  // The first list of them is no change.
  if (first === null && files !== null) {
    setFirst(files)
  }

  return useMemo(
    () =>
      locations
        ? JSON.stringify([
            locations.map(({ holds, id, is_main }) => [id, holds, is_main]),
            first !== null && files !== first ? files : null
          ])
        : '',
    [files, first, locations]
  )
}

const NONE: readonly never[] = []

/** What the rows can have brought where it is needed; null where hermes, and so the project's folder, is elsewhere. */
function useBring(projectId: string, answer: FilesAnswer | null, reach: Reach, onMove: (moving: Moving) => void): Bring | null {
  const moves = useStore($projectMoves)[projectId] ?? NONE
  const results = useStore($projectResults)[projectId] ?? null
  const folder = useStore($projectLocations)[projectId]?.find(place => place.main_folder)?.path ?? null

  useBringing(projectId, reach.hpc === 'off' ? null : inReach('hpc', reach))

  return answer && canAddFiles()
    ? { answer, folder, moves, onMove: (row, at, path) => onMove({ at, path, row }), results }
    : null
}

function AllFiles({ onRemoveFile, projectId, view }: ProjectTabProps) {
  const field = useId()
  const reach = useReach()
  const locations = useStore($projectLocations)[projectId]
  const [filter, setFilter] = useState<'all' | Place>('all')
  const [words, setWords] = useState('')
  const [settingUp, setSettingUp] = useState<FileRow | null>(null)
  const [moving, setMoving] = useState<Moving | null>(null)

  const changed = useChanged(locations, view)
  const { answer, error, looking, refresh } = useProjectFiles(projectId, reach, changed)
  const bring = useBring(projectId, answer, reach, setMoving)
  const { dropped, setDropped, take } = useDropped(projectId, locations ?? NONE, reach.hpc !== 'off')
  const drop = useFolderFileDrop({ id: projectId }, take)
  const search = useFound(projectId, words, filter, answer)
  const shown = search.found?.answer ?? answer
  const places = answer?.places ?? []
  const present = FILTERS.filter(({ id }) => id === 'all' || places.some(({ place }) => place === id))
  const active = present.some(({ id }) => id === filter) ? filter : 'all'
  const failed = search.error ?? error

  const old = new Set(
    places.filter(place => place.trouble || !inReach(place.place, reach)).map(({ location_id }) => location_id)
  )

  const remove = (path: string) => {
    const file = view?.files.find(known => known.path === path)

    if (file) {
      onRemoveFile(file)
    }
  }

  return (
    <div className="grid items-start gap-x-9 gap-y-6 @min-[52rem]/project:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]" data-testid="athena-all-files">
      <div className="@container/files grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {present.length > 2 ? (
            <div aria-label={FILE_TEXT.filter} role="group">
              <SegmentedControl onChange={setFilter} options={present} sizing="content" value={active} />
            </div>
          ) : null}
          <div className="ms-auto flex min-w-0 items-center gap-2">
            <label className="text-label text-(--ui-text-secondary)" htmlFor={field}>
              {FILE_TEXT.find}
            </label>
            <Input
              className="w-44 min-w-0"
              id={field}
              onChange={event => setWords(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && words) {
                  event.stopPropagation()
                  setWords('')
                }
              }}
              type="search"
              value={words}
            />
            <Button aria-busy={looking} disabled={looking} onClick={refresh} size="sm" type="button" variant="outline">
              {FILE_TEXT.refresh}
            </Button>
          </div>
        </div>
        {failed ? (
          <p className="text-body text-(--status-danger)" role="alert">
            {FILE_TEXT.failed(failed)}
          </p>
        ) : null}
        <ul className="grid gap-1.5 empty:hidden" role="status">
          {told(places, reach).map(place => (
            <Notice key={place.location_id} now={answer!.now} place={place} reach={reach} />
          ))}
        </ul>
        {shown && (shown.rows.length > 0 || !looking) ? (
          <Groups
            answer={shown}
            bring={bring}
            filter={active}
            old={old}
            onRemove={remove}
            onSetUpGit={setSettingUp}
            rows={active === 'all' ? shown.rows : shown.rows.filter(row => row.at.some(at => at.place === active))}
            words={search.found?.words ?? null}
          />
        ) : failed ? null : (
          <p className="text-body text-(--ui-text-secondary)" role="status">
            {FILE_TEXT.looking}
          </p>
        )}
        {search.found && search.found.answer.left > 0 ? (
          <p className="text-label text-(--ui-text-tertiary)">{FILE_TEXT.left(search.found.answer.left)}</p>
        ) : null}
      </div>
      <aside className="group/drop grid min-w-0 gap-6" {...(canAddFiles() ? drop : {})}>
        <Places beside={FILE_TEXT.places} projectId={projectId} />
        <Rules projectId={projectId} rows={answer?.rows ?? []} />
        {canAddFiles() && view ? (
          <DropBox
            dropped={dropped}
            names={new Set(view.files.map(({ path }) => path.split('/')[0]!))}
            onChange={setDropped}
            onTake={take}
            projectId={projectId}
            target={hpcTarget(locations ?? NONE)}
          />
        ) : null}
      </aside>
      {settingUp ? <GitSteps onClose={() => setSettingUp(null)} row={settingUp} /> : null}
      {moving ? (
        <MoveDialog locations={locations ?? NONE} moving={moving} onClose={() => setMoving(null)} projectId={projectId} />
      ) : null}
    </div>
  )
}
