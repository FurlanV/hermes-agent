/**
 * Undo of the last thing the user did to a ticket (F39 slice 06), as the plugin offers it in `item.undo`. One button for
 * every place that has one: the Overview, the ticket, and the board (slice 14).
 *
 * - The plugin says whether it can be undone, and why not in words.
 * - When the answer started a job, a dialog says first what an undo does about it. A job that is not over is cancelled
 *   by main, and only what Slurm says then counts: the ticket follows its job until that has ended.
 * - The job could not be cancelled: the answer stays, and the dialog says why. When it has ended meanwhile, the dialog
 *   says what an undo can still do.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { HPC_JOBS } from '../managed/hpc-jobs-section'
import { $hpcJobsView } from '../managed/hpc-jobs-view'

import { refusalWords } from './backlog-words'
import { decidedWords, UNDO_TEXT, undoWords } from './day-words'
import { jobPlace } from './expedition-job'
import { jobClock } from './job-clock'
import { cancelRun, itemNow, refreshWork, undoAnswer, WorkRefusal } from './store'
import { cancelRefusal } from './words'
import type { WorkItem, WorkUndo } from './work-types'

/** The job is cancelled at Slurm: write the undo down. The ticket may have moved while main asked. */
async function undoCancelled(item: WorkItem, undo: WorkUndo): Promise<void> {
  try {
    await undoAnswer(itemNow(item), undo.event_id, true)
  } catch (error) {
    // The refusal has read the ticket again.
    if (!(error instanceof WorkRefusal && error.code === 'stale')) {
      throw error
    }

    await undoAnswer(itemNow(item), undo.event_id, true)
  }
}

async function undoWithJob(item: WorkItem, undo: WorkUndo, token: string): Promise<void> {
  if (undo.job === 'ended') {
    return undoAnswer(item, undo.event_id)
  }

  const run = item.runs.find(other => other.token === token)
  const refusal = cancelRefusal(await cancelRun(token), run && jobPlace(run))

  if (refusal) {
    // It may have ended: then the dialog says what an undo still does.
    await refreshWork(item.project_id).catch(() => undefined)

    throw new Error(refusal)
  }

  await undoCancelled(item, undo).catch((error: unknown) => {
    throw new Error(UNDO_TEXT.cancelledOnly(refusalWords(error)))
  })
}

function UndoDialog({ item, onClose, undo }: { item: WorkItem; onClose: () => void; undo: WorkUndo }) {
  const view = useStore($hpcJobsView)
  const run = item.runs.find(({ token }) => token === undo.run)
  const job = undo.job ?? 'ended'

  return (
    <ConfirmDialog
      busyLabel={job === 'ended' ? undefined : HPC_JOBS.cancelling}
      cancelLabel={UNDO_TEXT.keep}
      confirmLabel={UNDO_TEXT.confirm[job]}
      description={undoWords(job, run?.job_id ?? null, run ? jobClock(run, view).ran : null, run && jobPlace(run))}
      destructive={job !== 'ended'}
      doneLabel={UNDO_TEXT.undone}
      onClose={onClose}
      onConfirm={() =>
        undoWithJob(item, undo, undo.run!).catch((error: unknown) => {
          throw error instanceof WorkRefusal ? new Error(refusalWords(error)) : error
        })
      }
      open
      title={UNDO_TEXT.title[job]}
    />
  )
}

/** `busy`: the answer itself is still on its way. `undo`: another change than the last, from the board's last moves. */
export function UndoAnswer({ busy = false, item, undo = item.undo }: { busy?: boolean; item: WorkItem; undo?: null | WorkUndo }) {
  /** The event whose undo is asked about. Once it is undone, `item.undo` is the change before it. */
  const [asking, setAsking] = useState<null | number>(null)
  const [undoing, setUndoing] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)

  if (undo?.asked) {
    return <p className="basis-full text-label text-(--ui-text-tertiary)">{UNDO_TEXT.asked}</p>
  }

  if (undo?.refused && !busy) {
    return <p className="basis-full text-label break-words text-(--ui-text-tertiary)">{undo.refused}</p>
  }

  const run = async () => {
    if (!undo) {
      return
    }

    if (undo.job && undo.run) {
      setAsking(undo.event_id)

      return
    }

    setUndoing(true)
    setFailure(null)

    try {
      await undoAnswer(item, undo.event_id)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setUndoing(false)
  }

  return (
    <>
      <Button
        aria-label={UNDO_TEXT.undoOf(item.title)}
        className="-my-1 -mr-2 text-label text-primary hover:text-primary"
        data-undo={item.id}
        disabled={busy || undoing || !undo}
        onClick={() => void run()}
        size="xs"
        type="button"
        variant="ghost"
      >
        {UNDO_TEXT.undo}
      </Button>
      {failure ? (
        <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
          {failure}
        </p>
      ) : null}
      {undo && undo.event_id === asking ? (
        <UndoDialog item={item} onClose={() => setAsking(null)} undo={undo} />
      ) : null}
    </>
  )
}

/** What the user did last with a ticket, with Undo, on the ticket's own page. Nothing when it cannot be undone. */
export function LastAnswer({ item }: { item: WorkItem }) {
  const { undo } = item

  return undo && !undo.refused ? (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="athena-ticket-undo">
      <p className="min-w-0 text-body break-words text-(--ui-text-secondary)">{decidedWords(item, undo)}</p>
      <UndoAnswer item={item} />
    </div>
  ) : null
}
