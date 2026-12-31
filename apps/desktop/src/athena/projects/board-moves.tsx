/**
 * A move on the board (F39 slice 14), however it is made: by the mouse, the keyboard, the menu or Start.
 *
 * It shows at once, and goes back with the reason when the plugin refused it or could not be asked. A move that means
 * something asks first (`meaningOf`): to Working is a start, and nothing is submitted from the board, so the ticket is
 * opened. Out of Working with a job that is not over, the user says what happens to the job. Main cancels it, and only
 * what Slurm says then counts.
 */

import { useRef, useState } from 'react'

import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { HPC_JOBS } from '../managed/hpc-jobs-section'

import { moveOnBoard } from './backlog-store'
import { refusalWords } from './backlog-words'
import { type ColumnId, columnsOf, meaningOf, type Moving, type Whose } from './board-columns'
import { BOARD_TEXT, jobWords, MOVE_ASKS, NOT_MOVED, SAID } from './board-words'
import { jobPlace } from './expedition-job'
import { cancelRun, itemNow } from './store'
import { cancelRefusal } from './words'
import { activeRun, type WorkItem } from './work-types'

/** `after`: the ticket it goes behind; null for the first place; left out, the last place. */
export type Go = (item: WorkItem, to: string, after?: null | string) => void

interface Asking {
  after?: null | string
  item: WorkItem
  meaning: 'asks' | 'blocked' | 'reruns' | 'runs'
  to: string
}

export interface BoardMoves {
  asking: Asking | null
  /** The job of the ticket that is asked about is cancelled first. */
  cancelJob: () => Promise<void>
  failure: null | string
  go: Go
  moving: readonly Moving[]
  /** The user leaves the ticket where it is. */
  onLeave: () => void
  /** What is said aloud. */
  said: string
  say: (words: string) => void
  send: Go
}

export function useBoardMoves(items: readonly WorkItem[], whose: Whose): BoardMoves {
  const [moving, setMoving] = useState<readonly Moving[]>([])
  const [asking, setAsking] = useState<Asking | null>(null)
  const [failure, setFailure] = useState<null | string>(null)
  const [said, say] = useState('')
  /** One after another: a second move of a ticket names the state after the first. */
  const last = useRef<Promise<unknown>>(Promise.resolve())
  /** The dialog closes after an answer too. */
  const answered = useRef(false)

  const send: Go = (item, to, after) => {
    const all = columnsOf(items, 'all', new Date(), moving)
    const place = after === undefined && to in all && to !== 'done' ? endOf(all[to as ColumnId], item) : after
    const mine: Moving = { after: place, id: item.id, to: to as ColumnId }
    const now = [...moving, mine]

    answered.current = true
    setFailure(null)
    // A place beside the board, such as Later, shows when the plugin has it.
    setMoving(now.filter(one => one.to in all))
    say(to in all ? SAID.put(columnsOf(items, whose, new Date(), now), item) : '')

    const sent = last.current.then(() => moveOnBoard(itemNow(item), to, place))
    last.current = sent.catch(() => undefined)

    void sent
      .catch((error: unknown) => setFailure(BOARD_TEXT.notMoved(item.title, refusalWords(error))))
      .finally(() => setMoving(before => before.filter(one => one !== mine)))
  }

  const go: Go = (item, to, after) => {
    const meaning = meaningOf(item, to)

    switch (meaning) {
      case 'goes':
        return send(item, to, after)

      case 'job_not_known':

      case 'job_not_over':

      case 'not_by_hand':
        return setFailure(BOARD_TEXT.notMoved(item.title, NOT_MOVED[meaning]))

      default:
        answered.current = false
        setFailure(null)

        return setAsking({ after, item, meaning, to })
    }
  }

  const onLeave = () => {
    if (asking && !answered.current) {
      say(SAID.stays(asking.item))
    }

    setAsking(null)
  }

  const cancelJob = async () => {
    await cancelAndMove(asking!)
    answered.current = true
    say(SAID.moved(asking!.item, asking!.to))
  }

  return { asking, cancelJob, failure, go, moving, onLeave, said, say, send }
}

const endOf = (column: readonly WorkItem[], item: WorkItem): null | string =>
  column.filter(({ id }) => id !== item.id).at(-1)?.id ?? null

/** Main cancels the job, and the ticket then goes where the user put it. */
async function cancelAndMove({ after, item, to }: Asking): Promise<void> {
  const run = activeRun(item)!
  const refusal = cancelRefusal(await cancelRun(run.token), jobPlace(run))

  if (refusal) {
    throw new Error(refusal)
  }

  await moveOnBoard(itemNow(item), to, after === undefined ? null : after).catch((error: unknown) => {
    throw new Error(MOVE_ASKS.runs.cancelledOnly(refusalWords(error)))
  })
}

/** What a move asks before it is made. */
export function MoveDialog({ moves, onOpen }: { moves: BoardMoves; onOpen: (ticket: string) => void }) {
  const { asking, cancelJob, onLeave, send } = moves

  if (!asking) {
    return null
  }

  const { after, item, meaning, to } = asking
  const sendIt = () => send(item, to, after)
  const leave = item.status === 'working' ? MOVE_ASKS.stay : MOVE_ASKS.leave

  switch (meaning) {
    case 'asks':

    case 'reruns':
      return (
        <ConfirmDialog
          cancelLabel={leave}
          confirmLabel={MOVE_ASKS[meaning].confirm}
          description={MOVE_ASKS[meaning].text}
          dismissOnConfirm
          onClose={onLeave}
          onConfirm={() => onOpen(item.id)}
          open
          secondaryAction={meaning === 'reruns' ? { label: MOVE_ASKS.myself, onClick: sendIt } : undefined}
          title={MOVE_ASKS[meaning].title(item.title)}
        />
      )

    case 'blocked':
      return (
        <ConfirmDialog
          cancelLabel={leave}
          confirmLabel={MOVE_ASKS.blocked.confirm}
          description={MOVE_ASKS.blocked.text(item)}
          dismissOnConfirm
          onClose={onLeave}
          onConfirm={sendIt}
          open
          title={MOVE_ASKS.blocked.title(item.title)}
        />
      )

    case 'runs':
      return (
        <ConfirmDialog
          busyLabel={HPC_JOBS.cancelling}
          cancelLabel={leave}
          confirmLabel={MOVE_ASKS.runs.cancel}
          description={jobWords(item)}
          destructive
          doneLabel={HPC_JOBS.cancelDone}
          onClose={onLeave}
          onConfirm={cancelJob}
          open
          secondaryAction={{ label: MOVE_ASKS.runs.let, onClick: sendIt }}
          title={MOVE_ASKS.runs.title(item.title)}
        />
      )
  }
}
