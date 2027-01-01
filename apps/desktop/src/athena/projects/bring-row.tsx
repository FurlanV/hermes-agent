/**
 * F39 slice 13: what the user can do on a row of the list to bring it where it is needed (Pull, Copy here, Move to project
 * space), what runs for it now and what the last try said. The first two or three are buttons where the row says why; all
 * of them are in the row's menu.
 */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import {
  COPY_MAX_BYTES,
  type ProjectMove,
  type RunResultFile
} from '../../../electron/athena/project-bring-types'

import { $bringing, copyHere, fileKey, pathIn, pull, type ShownResults } from './bring-store'
import { BRING_TEXT, copiedWords, movedWords, moveProblemWords, movingWords, waitingInside, waitWords } from './bring-words'
import type { FileAt, FileRow, FilesAnswer } from './file-store'
import { workWords } from './file-words'
import { newProjectChat } from './new-chat'

/** How long the row at the new place says that it was moved there. */
const MOVED_SECONDS = 2 * 86_400

/** What a project's rows need to know. Null in the table where files cannot be brought: hermes is on another computer. */
export interface Bring {
  answer: FilesAnswer
  moves: readonly ProjectMove[]
  onMove: (row: FileRow, at: FileAt, path: string) => void
  /** Where a chat for a repository without a copy here starts. */
  folder: null | string
  results: null | ShownResults
}

interface One {
  at: FileAt
  /** From the place's folder. */
  path: string
}

const isHere = (at: FileAt): boolean => at.place === 'laptop'

/** The copies that lack commits another one has, and have none of their own. */
export function behind(row: FileRow): FileAt[] {
  const main = row.at.find(at => at.is_main)

  const ids = (row.git?.compared ?? []).flatMap(beside => {
    if (beside.state === 'behind') {
      return [beside.location_id]
    }

    return beside.state === 'ahead' && main ? [main.location_id] : []
  })

  return row.git?.remote ? row.at.filter(at => ids.includes(at.location_id)) : []
}

/** The copies that can be pulled at all. */
const pullable = (row: FileRow): FileAt[] =>
  row.git?.remote ? row.at.filter(at => at.place !== 'expedition' && row.git!.copies.some(copy => copy.location_id === at.location_id)) : []

/** The file on the HPC a row can have copied here: none that is here already, unless that copy is an older one. */
export function copyable(row: FileRow, answer: FilesAnswer): null | One {
  const at = row.at.find(({ exact, place }) => place === 'hpc' && exact)

  if (row.kind !== 'file' || row.secret || !at || (row.at.some(isHere) && !row.copied?.older) || (row.size ?? 0) > COPY_MAX_BYTES) {
    return null
  }

  const path = pathIn(answer, at)

  return path === null ? null : { at, path }
}

/** What a row has in a scratch space that can be moved out of it. */
export function movable(row: FileRow, answer: FilesAnswer): null | One {
  const at = row.at.find(({ exact, scratch }) => scratch && exact)
  const path = at ? pathIn(answer, at) : null

  return at && path !== null && !row.secret && row.kind !== 'link' && row.kind !== 'loose' ? { at, path } : null
}

const moveFrom = ({ moves }: Bring, at: FileAt): ProjectMove | undefined => moves.find(({ from }) => from === at.path)

/** The results on the row, or in it, that did not come by themselves. */
function waiting(row: FileRow, { answer, results }: Bring): RunResultFile[] {
  const at = row.at.find(({ place }) => place === 'hpc')
  const path = at ? (row.whole_place ? '' : pathIn(answer, at)) : null

  if (!results || !at || path === null) {
    return []
  }

  const files = results.runs.filter(({ location }) => location === at.location_id).flatMap(run => run.files)
  const seen = new Set<string>()

  return files.filter(file => {
    const isFirst = !seen.has(file.path)

    seen.add(file.path)

    return isFirst && file.wait !== null && (file.path === path || (row.kind !== 'file' && (path === '' || file.path.startsWith(`${path}/`))))
  })
}

const isResult = (row: FileRow, { answer, results }: Bring): boolean =>
  row.at.some(at => {
    const path = at.place === 'hpc' ? pathIn(answer, at) : null

    return results?.runs.some(run => run.location === at.location_id && run.files.some(file => file.path === path)) ?? false
  })

/** What the row says of how Athena works with it. */
export function rowWords(row: FileRow, bring: Bring | null): { look: 'good' | 'plain' | 'warn'; text: string } {
  const moving = bring && row.at.map(at => moveFrom(bring, at)).find(move => move?.state === 'moving')

  if (moving) {
    return { look: 'good', text: movingWords(moving) }
  }

  if (bring && row.copied && row.kind === 'file') {
    return { look: 'plain', text: copiedWords(row.copied, true, isResult(row, bring)) }
  }

  const { text, warn } = workWords(row)

  return { look: warn ? 'warn' : 'plain', text }
}

export interface BringItem {
  label: string
  run: () => void
}

/** What the row's menu has of it. */
export function bringItems(row: FileRow, bring: Bring | null): BringItem[] {
  if (!bring) {
    return []
  }

  const { answer, onMove } = bring
  const copies = pullable(row)
  const copy = copyable(row, answer)
  const move = movable(row, answer)
  const isMoving = move && moveFrom(bring, move.at)?.state === 'moving'

  return [
    ...copies.map(at => ({
      label: at.place === 'laptop' && copies.length > 1 ? BRING_TEXT.pullHere : BRING_TEXT.pull[at.place],
      run: () => void pull(answer.project_id, at)
    })),
    ...(copy ? [{ label: BRING_TEXT.copyHere, run: () => void copyHere(answer.project_id, copy.at, copy.path) }] : []),
    ...(move && !isMoving ? [{ label: `${BRING_TEXT.move}…`, run: () => onMove(row, move.at, move.path) }] : [])
  ]
}

/** What the last try said of one place of the row, or that it runs. Always there, so that it is read aloud. */
function Told({ at, folder }: { at: FileAt; folder: null | string }) {
  const now = useStore($bringing)[fileKey(at)]
  const said = now && 'said' in now ? now.said : null

  return (
    <>
      <p
        className={cn(
          'text-label break-words empty:hidden',
          said?.tone === 'quiet' && 'sr-only',
          said?.tone === 'bad' ? 'text-(--status-danger)' : 'text-(--ui-text-secondary)'
        )}
        role="status"
      >
        {now && 'busy' in now ? (now.busy === 'pull' ? BRING_TEXT.pulling : BRING_TEXT.copying) : (said?.text ?? null)}
      </p>
      {said?.chat ? (
        <Button onClick={() => void newProjectChat(isHere(at) ? at.path : folder)} size="xs" type="button" variant="outline">
          {BRING_TEXT.openChat}
        </Button>
      ) : null}
    </>
  )
}

function Buttons({ bring, inner, row, waits }: { bring: Bring; inner: boolean; row: FileRow; waits: boolean }) {
  const busy = useStore($bringing)
  const isBusy = (at: FileAt) => 'busy' in (busy[fileKey(at)] ?? {})
  const { answer, onMove } = bring
  const move = inner ? null : movable(row, answer)
  // A document or a result is there to be opened. The rest works where it is, and has it in its menu.
  const copy = waits || row.copied?.older || (!inner && row.group === 'documents') ? copyable(row, answer) : null

  return (
    <div className="flex flex-wrap gap-1.5 empty:hidden">
      {(inner ? [] : behind(row)).map(at => (
        <Button
          disabled={isBusy(at)}
          key={at.location_id}
          onClick={() => void pull(answer.project_id, at)}
          size="xs"
          type="button"
          variant="outline"
        >
          {BRING_TEXT.pull[at.place]}
        </Button>
      ))}
      {copy ? (
        <Button
          disabled={isBusy(copy.at)}
          onClick={() => void copyHere(answer.project_id, copy.at, copy.path)}
          size="xs"
          type="button"
          variant="outline"
        >
          {BRING_TEXT.copyHere}
        </Button>
      ) : null}
      {move && moveFrom(bring, move.at)?.state !== 'moving' ? (
        <Button onClick={() => onMove(row, move.at, move.path)} size="xs" type="button" variant="outline">
          {BRING_TEXT.move}
        </Button>
      ) : null}
      {!inner && row.git?.compared.some(({ state }) => state === 'both') ? (
        <Button
          onClick={() => void newProjectChat(row.at.find(isHere)?.path ?? bring.folder)}
          size="xs"
          type="button"
          variant="outline"
        >
          {BRING_TEXT.openChat}
        </Button>
      ) : null}
    </div>
  )
}

const LABEL = 'text-label break-words text-(--ui-text-tertiary)'

/** Under what the row says. `inner`: a file of an open folder, which has less to say. */
export function BringPart({ bring, inner = false, row }: { bring: Bring; inner?: boolean; row: FileRow }) {
  const { answer, moves, results } = bring
  const waits = waiting(row, bring)
  const [wait] = row.kind === 'file' ? waits : []
  const here = moves.find(({ at, state, to }) => state === 'moved' && row.at.some(({ path }) => path === to) && answer.now - Date.parse(at) / 1000 < MOVED_SECONDS)
  const from = row.at.map(at => moveFrom(bring, at)).find(move => move?.state === 'stopped')

  return (
    <>
      {row.copied && row.kind !== 'file' ? <p className={LABEL}>{copiedWords(row.copied, false, false)}</p> : null}
      {wait ? <p className={LABEL}>{waitWords(wait.wait!, wait.size, results!.rule.maxMb)}</p> : null}
      {row.kind !== 'file' && waits.length > 0 ? <p className={LABEL}>{waitingInside(waits.length)}</p> : null}
      {here ? <p className={LABEL}>{movedWords(here, answer.now)}</p> : null}
      {from?.problem ? (
        <p className="text-label break-words text-(--status-danger)" role="alert">
          {moveProblemWords(from.problem)}
        </p>
      ) : null}
      {row.at.map(at => (
        <Told at={at} folder={bring.folder} key={fileKey(at)} />
      ))}
      <Buttons bring={bring} inner={inner} row={row} waits={wait !== undefined} />
    </>
  )
}
