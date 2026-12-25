/**
 * The "Trash" section of the HPC page (F20 slice 11): what the agent deleted on the cluster, as main lists it
 * (`athena:hpc:trash`, hpc-trash.ts in main), over every trash folder the Trash row of the settings covers.
 *
 * - One row per item, newest first: where it was, when it was deleted and its size, with "Restore". A restored
 *   item leaves the list; a restore main refused is said in words on the row, and the item stays.
 * - The size of the trash together, Refresh, and "Empty trash", which is the button of the settings row
 *   (hpc-trash.tsx) and asks once.
 * - The list is read when the page opens with the HPC connected, on Refresh and after an act here: never on a
 *   timer. Nothing of it is kept outside this section.
 * - The window sends back the item main named, never a place: main checks it and puts it where the trash itself
 *   says it was. It is the user's own act, so it works while the agent is paused.
 * - Not connected, the section says in one line that it needs the connection (the page's own notice has the Connect
 *   button).
 *
 * It is there only while rows F19 and F20 are on in the Athena build (`installHpcTrashSection`, from boot.ts), and
 * edits no upstream file.
 */

import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { relativeTime } from '@/lib/time'

import type {
  HpcTrashListItem,
  HpcTrashListResult,
  HpcTrashRestoreFailure
} from '../../../electron/athena/hpc-cluster-types'
import { useAthenaLook } from '../look/look'

import { hpcClusterTrashList, hpcClusterTrashRestore } from './hpc-cluster'
import { $hpcPageOn, type HpcPageSectionProps, registerHpcPageSection } from './hpc-page'
import { HPC_TRASH, HpcEmptyTrash, hpcTrashSize } from './hpc-trash'
import { JobsRefreshButton } from './job-table'

/** The id of the section. */
export const HPC_TRASH_ID = 'trash'

export const HPC_TRASH_SECTION = {
  deleted: 'Deleted',
  empty: HPC_TRASH.trashEmpty,
  emptyLook: 'Empty. Files the agent deletes stay here until you empty it.',
  emptyFailed: 'Athena could not empty the trash. Try again.',
  failed: HPC_TRASH.trashFailed,
  folder: 'Folder',
  hint: HPC_TRASH.trashHint,
  loading: 'Looking at the trash…',
  more: 'The trash holds more items than are listed here.',
  notConnected: 'Connect to the HPC to see the trash.',
  refresh: 'Refresh',
  restore: 'Restore',
  restoring: 'Restoring…',
  size: HPC_TRASH.trashSize,
  title: HPC_TRASH.trash,
  unknownPlace: 'Athena does not know where this was.',
  unknownTime: 'Unknown time'
} as const

/** Why an item was not put back, in words. */
export const HPC_TRASH_RESTORE_FAILURES: Readonly<Record<HpcTrashRestoreFailure, string>> = {
  athena_folder: "That path is inside Athena's own folder (.athena). The item stays in the trash.",
  denied_path: 'Your administrator does not allow Athena in that folder. The item stays in the trash.',
  exists: 'Something is at that path now. Nothing was overwritten.',
  failed: 'Athena could not restore this. Try again.',
  not_configured: 'Connect to the HPC to restore this.',
  not_in_trash: 'This item is no longer in the trash. Refresh the list.',
  not_signed_in: 'Connect to the HPC to restore this.',
  outside_write_folders: 'That path is outside the folder this trash belongs to. The item stays in the trash.'
}

/** What is said when main did not answer a restore at all. */
export const HPC_TRASH_NO_ANSWER = HPC_TRASH_RESTORE_FAILURES.failed

type Listed = Extract<HpcTrashListResult, { ok: true }>

function HpcTrashItemRow({ item, onRestored }: { item: HpcTrashListItem; onRestored: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const place = item.originalPath

  async function restore() {
    setBusy(true)
    setFailure(null)

    const result = await hpcClusterTrashRestore(item.item)

    setBusy(false)

    if (result?.ok) {
      onRestored()
    } else {
      setFailure(result ? HPC_TRASH_RESTORE_FAILURES[result.failure] : HPC_TRASH_NO_ANSWER)
    }
  }

  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-(--ui-stroke-tertiary) px-3 py-2 first:border-t-0"
      data-testid="athena-hpc-trash-item"
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        {place ? (
          // One line; all of a long path is in the tooltip.
          <p
            className="truncate font-mono text-label text-foreground"
            data-testid="athena-hpc-trash-item-path"
            title={place}
          >
            {place}
          </p>
        ) : (
          <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-trash-item-path">
            {HPC_TRASH_SECTION.unknownPlace}
          </p>
        )}
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-trash-item-details">
          {item.deletedAt === null ? (
            HPC_TRASH_SECTION.unknownTime
          ) : (
            <span data-testid="athena-hpc-trash-item-deleted" title={new Date(item.deletedAt).toLocaleString()}>
              {HPC_TRASH_SECTION.deleted} {relativeTime(item.deletedAt)}
            </span>
          )}
          {item.kilobytes === null ? null : ` · ${hpcTrashSize(item.kilobytes)}`}
          {item.kind === 'folder' ? ` · ${HPC_TRASH_SECTION.folder}` : null}
        </p>
        {failure ? (
          <p className="text-label text-destructive" data-testid="athena-hpc-trash-item-failure" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      <Button
        className="shrink-0"
        data-testid="athena-hpc-trash-restore"
        disabled={busy || !place}
        onClick={() => void restore()}
        size="sm"
        type="button"
        variant="outline"
      >
        {busy ? HPC_TRASH_SECTION.restoring : HPC_TRASH_SECTION.restore}
      </Button>
    </li>
  )
}

/** The section. It has no Connect button of its own. */
export function HpcTrashSection({ connected }: HpcPageSectionProps) {
  const look = useAthenaLook()
  const [listed, setListed] = useState<Listed | null>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const [loading, setLoading] = useState(false)
  // Only the answer to the last question asked is shown.
  const asked = useRef(0)

  const read = async () => {
    const mine = (asked.current += 1)

    setLoading(true)

    const result = await hpcClusterTrashList()

    if (mine !== asked.current) {
      return
    }

    setLoading(false)

    if (result?.ok) {
      setListed(result)
      setFailure(null)
    } else {
      setFailure(HPC_TRASH_SECTION.failed)
    }
  }

  // Read when the page opens with the HPC connected, and when it connects; nothing is asked while it is not, and
  // what was listed before is not shown again.
  useEffect(() => {
    setListed(null)
    setFailure(null)

    if (connected) {
      void read()
    } else {
      setLoading(false)
    }
  }, [connected])

  if (!connected) {
    return (
      // One line: the page's own notice, above, has the Connect button.
      <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-trash-not-connected">
        {HPC_TRASH_SECTION.notConnected}
      </p>
    )
  }

  /** The item left the trash: out of the list at once, and the list is read again for the size that is left. */
  const restored = (item: HpcTrashListItem) => {
    setListed(last => (last ? { ...last, items: last.items.filter(other => other.item !== item.item) } : last))
    void read()
  }

  const nothing = listed !== null && listed.items.length === 0 && listed.kilobytes === 0

  return (
    <div className="grid gap-2" data-testid="athena-hpc-trash">
      {/* In the look one sentence says it while the trash is empty, and there is nothing to empty. */}
      {look && nothing ? null : (
        <p className="max-w-prose text-label text-(--ui-text-tertiary)">{HPC_TRASH_SECTION.hint}</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-(--ui-text-secondary)" data-testid="athena-hpc-trash-total" role="status">
          {listed && !nothing ? HPC_TRASH_SECTION.size(listed.kilobytes) : null}
        </p>
        <span className="flex items-center gap-2" data-slot="athena-section-tools">
          <JobsRefreshButton
            disabled={loading}
            label={HPC_TRASH_SECTION.refresh}
            onClick={() => void read()}
            testId="athena-hpc-trash-refresh"
          />
          {look && nothing ? null : (
            <HpcEmptyTrash
              disabled={loading || listed === null || nothing}
              onAnswer={result => {
                setFailure(result?.ok ? null : HPC_TRASH_SECTION.emptyFailed)
                void read()
              }}
              signedIn={connected}
            />
          )}
        </span>
      </div>
      {failure ? (
        <p className="text-label text-destructive" data-testid="athena-hpc-trash-failure" role="alert">
          {failure}
        </p>
      ) : null}
      {listed && listed.items.length > 0 ? (
        <ul
          className="rounded-lg border border-(--ui-stroke-tertiary)"
          data-slot="athena-job-list"
          data-testid="athena-hpc-trash-items"
        >
          {listed.items.map(item => (
            <HpcTrashItemRow item={item} key={item.item} onRestored={() => restored(item)} />
          ))}
        </ul>
      ) : nothing ? (
        <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-trash-empty-state">
          {look ? HPC_TRASH_SECTION.emptyLook : HPC_TRASH_SECTION.empty}
        </p>
      ) : listed === null && loading ? (
        <p className="text-body was-14px text-(--ui-text-tertiary)">{HPC_TRASH_SECTION.loading}</p>
      ) : null}
      {listed?.more ? (
        <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-hpc-trash-more">
          {HPC_TRASH_SECTION.more}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Put the section on the HPC page while rows F19 and F20 are on; take it out when one goes off. Called once at
 * boot. Returns the removal.
 */
export function installHpcTrashSection(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcPageOn.subscribe(on => {
    if (on && !remove) {
      remove = registerHpcPageSection({
        id: HPC_TRASH_ID,
        order: 30,
        Section: HpcTrashSection,
        title: HPC_TRASH_SECTION.title
      })
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
