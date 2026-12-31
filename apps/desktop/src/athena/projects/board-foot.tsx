/**
 * The last moves of a project's tickets (F39 slice 14), at the foot of the board: who, where to, why, and Undo. The
 * moves before are behind a button. An undo takes back only its own move, also after others; the plugin says when that
 * cannot be, and why. What one accepted proposal moved goes back together.
 */

import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'

import { refusalWords } from './backlog-words'
import { asSentence, BOARD_TEXT, moveWords, whenWords } from './board-words'
import { UNDO_TEXT } from './day-words'
import { undoProposal } from './store'
import { UndoAnswer } from './undo-answer'
import type { WorkItem, WorkMove } from './work-types'

/** Undo of all that a proposal moved. */
function UndoProposal({ move, projectId }: { move: WorkMove; projectId: string }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)

  if (move.undo?.refused) {
    return <p className="basis-full text-label break-words text-(--ui-text-tertiary)">{move.undo.refused}</p>
  }

  const undo = async () => {
    setBusy(true)
    setFailure(null)

    try {
      await undoProposal(projectId, move.proposal!)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setBusy(false)
  }

  return (
    <>
      <Button
        aria-label={UNDO_TEXT.undoOf(moveWords(move))}
        className="-my-1 -mr-2 text-label text-primary hover:text-primary"
        disabled={busy}
        onClick={() => void undo()}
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
    </>
  )
}

/** One move, with its undo while it has one. */
export function MoveLine({ items, last = false, move, projectId }: { items: readonly WorkItem[]; last?: boolean; move: WorkMove; projectId: string }) {
  const item = items.find(({ id }) => id === move.item_id)
  const words = moveWords(move)

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
      <p className="min-w-0 flex-[1_1_16rem] text-label break-words text-(--ui-text-secondary)">
        {last ? `${BOARD_TEXT.lastMove} ${words}` : asSentence(words)}{' '}
        <span className="text-(--ui-text-tertiary)">{whenWords(move.at)}.</span>
      </p>
      {!move.undo ? null : move.count > 1 ? (
        <UndoProposal move={move} projectId={projectId} />
      ) : item ? (
        <UndoAnswer item={item} undo={move.undo} />
      ) : null}
    </div>
  )
}

export function LastMoves({ items, moves, projectId }: { items: readonly WorkItem[]; moves: readonly WorkMove[]; projectId: string }) {
  const [open, setOpen] = useState(false)
  const list = useId()
  const [last, ...earlier] = moves

  return (
    <footer
      className="sticky bottom-0 mt-auto -mb-7 grid gap-1.5 border-t border-(--ui-stroke-tertiary) bg-[var(--athena-sheet,var(--dt-background))] pt-3 pb-4"
      data-testid="athena-board-moves"
    >
      <div role="status">
        {last ? (
          <MoveLine items={items} key={last.id} last move={last} projectId={projectId} />
        ) : (
          <p className="text-label text-(--ui-text-tertiary)">{BOARD_TEXT.noMoves}</p>
        )}
      </div>
      {earlier.length > 0 ? (
        <>
          <button
            aria-controls={list}
            aria-expanded={open}
            className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-label text-(--ui-text-tertiary) outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => setOpen(!open)}
            type="button"
          >
            <DisclosureCaret open={open} />
            {BOARD_TEXT.earlier}
          </button>
          <ol className="grid max-h-48 gap-1.5 overflow-y-auto pe-2" hidden={!open} id={list}>
            {earlier.map(move => (
              <li key={move.id}>
                <MoveLine items={items} move={move} projectId={projectId} />
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </footer>
  )
}
