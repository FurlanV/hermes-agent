/**
 * The trash of the agent's deletes on the workbench, as the window shows it (F28 slice 26, decision 8): the Trash row of
 * Settings › Expedition, the twin of the HPC's Trash row and section (hpc-trash.tsx, hpc-trash-section.tsx).
 *
 * - What main lists (`athena:expedition:trash:list`, electron/athena/expedition-trash.ts): the trash of each project a
 *   session was accepted in since Athena started, newest first, at most 200 items. One row per item: its project,
 *   where it was, when it was deleted and its size, with "Restore". A restored item leaves the list; a restore main
 *   refused is said in words on the row, and the item stays.
 * - "Empty trash" asks once ("Delete for good"), then main removes every item of those trashes for good. It is the one
 *   delete Athena sends on the workbench, and only the window can ask for it.
 * - The window sends back the id main gave an item, never a place: main puts it where the trash itself recorded.
 * - Under level `read` (`canChange` false in main's answer) there is no Restore and no "Empty trash": main refuses
 *   both anyway.
 * - The list is read when the row shows with a key Athena may send, on Refresh and after an act here: never on a
 *   timer. Nothing of it is kept outside this component.
 *
 * `ExpeditionTrashList` is the list itself, for the Expedition page's Trash section too (slice 36).
 */

import { useEffect, useRef, useState } from 'react'

import { ListRow } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { relativeTime } from '@/lib/time'

import type {
  AthenaExpeditionTrashApi,
  ExpeditionTrashEmptyResult,
  ExpeditionTrashItem,
  ExpeditionTrashListResult,
  ExpeditionTrashRestoreFailure,
  ExpeditionTrashRestoreResult
} from '../../../electron/athena/expedition-trash-types'

import type { ExpeditionState } from './expedition'
import { hpcTrashSize } from './hpc-trash'
import { JobsRefreshButton } from './job-table'

export const EXPEDITION_TRASH = {
  cannotChange: 'Your role in Athena can see the trash but not restore or empty it. An administrator sets this.',
  deleted: 'Deleted',
  emptied: (count: number) => `Removed ${count} item${count === 1 ? '' : 's'} for good.`,
  emptyFailed: 'Athena could not empty the trash. Try again.',
  emptyPartly: (count: number) =>
    `Athena could not remove ${count} item${count === 1 ? '' : 's'}: ${count === 1 ? 'it stays' : 'they stay'} in the trash. Try again.`,
  emptyTrash: 'Empty trash',
  emptyTrashCancel: 'Keep',
  emptyTrashConfirm: 'Delete for good',
  emptyTrashQuestion: 'Delete everything in the trash for good? It cannot be restored.',
  failed: 'Athena could not look at the trash. Try again.',
  failedKeyRefused: 'The workbench refused the saved key. Save a new key, or test the connection, to see the trash.',
  failedUnreachable: 'Athena could not reach the workbench. It is reached only from the hospital network or its VPN.',
  folder: 'Folder',
  hint: "Files the agent deletes on the workbench go to the project's trash (.athena/trash), where they can be restored. They take space in the project until you empty the trash. This lists the trash of each project a session was accepted in since Athena started.",
  loading: 'Looking at the trash…',
  more: 'The trash holds more items than are listed here.',
  needsKey: 'Save your key to see the trash.',
  noProjects: 'No session was accepted since Athena started, so there is no trash to show.',
  refresh: 'Refresh',
  restore: 'Restore',
  restoring: 'Restoring…',
  title: 'Trash',
  trashEmpty: 'The trash is empty.',
  unknownPlace: 'Athena does not know where this was.',
  unknownTime: 'Unknown time',
  unread: (names: string) => `Athena could not read the trash of ${names}.`
} as const

/** Why an item was not put back, in words. */
export const EXPEDITION_TRASH_RESTORE_FAILURES: Readonly<Record<ExpeditionTrashRestoreFailure, string>> = {
  exists: 'Something is at that path now. Nothing was overwritten, and the item stays in the trash.',
  failed: 'Athena could not restore this. Try again.',
  key_refused: 'The workbench refused the saved key. Save a new key to restore this.',
  no_key: 'Save your key to restore this.',
  not_configured: 'Expedition is not set up in Athena.',
  not_in_trash: 'This item is no longer in the trash. Refresh the list.',
  not_permitted: 'The workbench does not let you change this project. The item stays in the trash.',
  unreachable: 'Athena could not reach the workbench. Try again on the hospital network or its VPN.'
}

const trashApi = (): AthenaExpeditionTrashApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionTrash?: AthenaExpeditionTrashApi } }).athenaDesktop?.expeditionTrash

/** The items of the trash, as main lists them; null when main did not answer. */
export async function expeditionTrashList(): Promise<ExpeditionTrashListResult | null> {
  try {
    return (await trashApi()?.list()) ?? null
  } catch {
    return null
  }
}

/** Put back the item main gave this id; null when main did not answer. */
export async function expeditionTrashRestore(item: string): Promise<ExpeditionTrashRestoreResult | null> {
  try {
    return (await trashApi()?.restore(item)) ?? null
  } catch {
    return null
  }
}

/** Empty the trash for good; null when main did not answer. */
export async function expeditionTrashEmpty(): Promise<ExpeditionTrashEmptyResult | null> {
  try {
    return (await trashApi()?.empty()) ?? null
  } catch {
    return null
  }
}

/** A size in plain words, from bytes. */
const sizeOf = (bytes: number): string => hpcTrashSize(Math.ceil(bytes / 1024))

export interface ExpeditionEmptyTrashProps {
  /** Nothing to empty, or the trash is being looked at: the button does not take a press. */
  disabled: boolean
  /** Told what main answered once it was asked to empty the trash; null when main did not answer. */
  onAnswer: (result: ExpeditionTrashEmptyResult | null) => void
}

/** "Empty trash": the first press only asks, and "Delete for good" has main empty the trash. */
export function ExpeditionEmptyTrash({ disabled, onAnswer }: ExpeditionEmptyTrashProps) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const empty = async () => {
    setBusy(true)
    const result = await expeditionTrashEmpty()
    setBusy(false)
    setConfirming(false)
    onAnswer(result)
  }

  return confirming ? (
    <span className="flex flex-wrap items-center gap-2" data-testid="athena-expedition-trash-confirming">
      <span className="text-label text-(--ui-text-secondary)">{EXPEDITION_TRASH.emptyTrashQuestion}</span>
      <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" type="button" variant="ghost">
        {EXPEDITION_TRASH.emptyTrashCancel}
      </Button>
      <Button
        data-testid="athena-expedition-trash-confirm"
        disabled={busy}
        onClick={() => void empty()}
        size="sm"
        type="button"
        variant="destructive"
      >
        {EXPEDITION_TRASH.emptyTrashConfirm}
      </Button>
    </span>
  ) : (
    <Button
      data-testid="athena-expedition-trash-empty"
      disabled={busy || disabled}
      onClick={() => setConfirming(true)}
      size="sm"
      type="button"
      variant="outline"
    >
      {EXPEDITION_TRASH.emptyTrash}
    </Button>
  )
}

function ExpeditionTrashItemRow({
  canChange,
  item,
  onRestored
}: {
  canChange: boolean
  item: ExpeditionTrashItem
  onRestored: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const place = item.originalPath

  async function restore() {
    setBusy(true)
    setFailure(null)

    const result = await expeditionTrashRestore(item.id)

    setBusy(false)

    if (result?.ok) {
      onRestored()
    } else {
      setFailure(EXPEDITION_TRASH_RESTORE_FAILURES[result ? result.failure : 'failed'])
    }
  }

  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-(--ui-stroke-tertiary) px-3 py-2 first:border-t-0"
      data-testid="athena-expedition-trash-item"
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        {place ? (
          <p
            className="truncate font-mono text-label text-foreground"
            data-testid="athena-expedition-trash-item-path"
            title={place}
          >
            {place}
          </p>
        ) : (
          <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-expedition-trash-item-path">
            {EXPEDITION_TRASH.unknownPlace}
          </p>
        )}
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-expedition-trash-item-details">
          {item.projectName}
          {' · '}
          {item.deletedAt === null ? (
            EXPEDITION_TRASH.unknownTime
          ) : (
            <span title={new Date(item.deletedAt).toLocaleString()}>
              {EXPEDITION_TRASH.deleted} {relativeTime(item.deletedAt)}
            </span>
          )}
          {item.size === null ? null : ` · ${sizeOf(item.size)}`}
          {item.kind === 'folder' ? ` · ${EXPEDITION_TRASH.folder}` : null}
        </p>
        {failure ? (
          <p className="text-label text-destructive" data-testid="athena-expedition-trash-item-failure" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      {canChange ? (
        <Button
          className="shrink-0"
          data-testid="athena-expedition-trash-restore"
          disabled={busy || !place}
          onClick={() => void restore()}
          size="sm"
          type="button"
          variant="outline"
        >
          {busy ? EXPEDITION_TRASH.restoring : EXPEDITION_TRASH.restore}
        </Button>
      ) : null}
    </li>
  )
}

type Listed = Extract<ExpeditionTrashListResult, { ok: true }>

const LIST_FAILURES: Readonly<Record<Extract<ExpeditionTrashListResult, { ok: false }>['failure'], string>> = {
  failed: EXPEDITION_TRASH.failed,
  key_refused: EXPEDITION_TRASH.failedKeyRefused,
  no_key: EXPEDITION_TRASH.needsKey,
  not_configured: EXPEDITION_TRASH.failed,
  unreachable: EXPEDITION_TRASH.failedUnreachable
}

/**
 * The items of the trash, with Restore, Refresh and "Empty trash". `ready`: main has a key it may send, so the list is
 * read (when it turns true, and on Refresh); not ready, nothing is asked.
 */
export function ExpeditionTrashList({
  notReady = EXPEDITION_TRASH.needsKey,
  ready
}: {
  /** What is said while it is not ready. */
  notReady?: string
  ready: boolean
}) {
  const [listed, setListed] = useState<Listed | null>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const [note, setNote] = useState<null | string>(null)
  const [loading, setLoading] = useState(false)
  // Only the answer to the last question asked is shown.
  const asked = useRef(0)

  const read = async () => {
    const mine = (asked.current += 1)

    setLoading(true)

    const result = await expeditionTrashList()

    if (mine !== asked.current) {
      return
    }

    setLoading(false)

    if (result?.ok) {
      setListed(result)
      setFailure(null)
    } else {
      setListed(null)
      setFailure(result ? LIST_FAILURES[result.failure] : EXPEDITION_TRASH.failed)
    }
  }

  useEffect(() => {
    setListed(null)
    setFailure(null)
    setNote(null)

    if (ready) {
      void read()
    } else {
      // An answer still on its way is shown only once ready again, after the next read: it never is.
      setLoading(false)
    }
  }, [ready])

  if (!ready) {
    return (
      <p className="text-label text-(--ui-text-secondary)" data-testid="athena-expedition-trash-not-ready">
        {notReady}
      </p>
    )
  }

  /** The item left the trash: out of the list at once, and the list is read again. */
  const restored = (item: ExpeditionTrashItem) => {
    setListed(last => (last ? { ...last, items: last.items.filter(other => other.id !== item.id) } : last))
    void read()
  }

  const emptied = (result: ExpeditionTrashEmptyResult | null) => {
    if (!result?.ok) {
      setNote(null)
      setFailure(EXPEDITION_TRASH.emptyFailed)
    } else {
      setFailure(result.failed > 0 ? EXPEDITION_TRASH.emptyPartly(result.failed) : null)
      setNote(EXPEDITION_TRASH.emptied(result.emptied))
    }

    void read()
  }

  const nothing = listed !== null && listed.items.length === 0
  const total = (listed?.items ?? []).reduce((sum, item) => sum + (item.size ?? 0), 0)

  return (
    <div className="grid gap-2" data-testid="athena-expedition-trash">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-(--ui-text-secondary)" data-testid="athena-expedition-trash-total" role="status">
          {note ?? (listed && !nothing && total > 0 ? sizeOf(total) : null)}
        </p>
        <span className="flex flex-wrap items-center gap-2" data-slot="athena-section-tools">
          <JobsRefreshButton
            disabled={loading}
            label={EXPEDITION_TRASH.refresh}
            onClick={() => {
              setNote(null)
              void read()
            }}
            testId="athena-expedition-trash-refresh"
          />
          {listed?.canChange ? <ExpeditionEmptyTrash disabled={loading || nothing} onAnswer={emptied} /> : null}
        </span>
      </div>
      {failure ? (
        <p className="text-label text-destructive" data-testid="athena-expedition-trash-failure" role="alert">
          {failure}
        </p>
      ) : null}
      {listed && listed.unread.length > 0 ? (
        <p className="text-label text-destructive" data-testid="athena-expedition-trash-unread" role="alert">
          {EXPEDITION_TRASH.unread(listed.unread.join(', '))}
        </p>
      ) : null}
      {listed && !listed.canChange ? (
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-expedition-trash-read-only">
          {EXPEDITION_TRASH.cannotChange}
        </p>
      ) : null}
      {listed && listed.items.length > 0 ? (
        <ul
        className="rounded-lg border border-(--ui-stroke-tertiary)"
        data-slot="athena-job-list"
        data-testid="athena-expedition-trash-items"
      >
          {listed.items.map(item => (
            <ExpeditionTrashItemRow
              canChange={listed.canChange}
              item={item}
              key={item.id}
              onRestored={() => restored(item)}
            />
          ))}
        </ul>
      ) : nothing ? (
        <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-expedition-trash-empty-state">
          {listed.projects === 0 ? EXPEDITION_TRASH.noProjects : EXPEDITION_TRASH.trashEmpty}
        </p>
      ) : listed === null && loading ? (
        <p className="text-body was-14px text-(--ui-text-tertiary)">{EXPEDITION_TRASH.loading}</p>
      ) : null}
      {listed?.more ? (
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-expedition-trash-more">
          {EXPEDITION_TRASH.more}
        </p>
      ) : null}
    </div>
  )
}

/** Whether main has a key it may send for the trash: a workbench, a saved key, not refused. */
export const expeditionTrashReady = (state: ExpeditionState): boolean =>
  state.baseUrl !== null && state.key.saved && state.key.refused !== true

/** The Trash row of Settings › Expedition (slice 26). */
export function ExpeditionTrashRow({ state }: { state: ExpeditionState }) {
  return (
    <ListRow
      below={
        <div className="mt-2">
          <ExpeditionTrashList
            notReady={state.key.refused ? EXPEDITION_TRASH.failedKeyRefused : EXPEDITION_TRASH.needsKey}
            ready={expeditionTrashReady(state)}
          />
        </div>
      }
      className="border-t border-(--ui-stroke-tertiary)"
      description={EXPEDITION_TRASH.hint}
      title={EXPEDITION_TRASH.title}
      wide
    />
  )
}
