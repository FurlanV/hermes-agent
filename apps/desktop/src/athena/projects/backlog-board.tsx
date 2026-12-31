/**
 * What the Backlog tab has for the board (F39 slice 14): put a ticket on it, and let Athena propose an order for "Ready
 * to start". For the order a chat of the project is opened with a request, and nothing else is sent: the chat's own
 * rules say what Athena may read. What it proposes shows above the list.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'

import { startProjectChat } from '../folders/project-chat-start'

import { moveOnBoard } from './backlog-store'
import { refusalWords } from './backlog-words'
import { MoveLine } from './board-foot'
import { BOARD_TEXT, PROPOSAL_TEXT } from './board-words'
import { isOfBacklog, Proposal } from './proposal'
import { $projectBoards } from './store'
import { UndoAnswer } from './undo-answer'
import type { WorkItem } from './work-types'

const LINK = 'text-label text-primary hover:text-primary'

export function AddToBoard({ item, onAdded, onFailure }: { item: WorkItem; onAdded: () => void; onFailure: (words: string) => void }) {
  const [busy, setBusy] = useState(false)

  const add = async () => {
    setBusy(true)

    try {
      await moveOnBoard(item, 'todo')
      onAdded()
    } catch (error) {
      onFailure(refusalWords(error))
      setBusy(false)
    }
  }

  return (
    <Button
      aria-label={BOARD_TEXT.addToBoardOf(item.title)}
      className={LINK}
      disabled={busy}
      onClick={() => void add()}
      size="xs"
      type="button"
      variant="ghost"
    >
      {BOARD_TEXT.addToBoard}
    </Button>
  )
}

/** The ticket that was put on the board last, with Undo while it is there. */
export function Added({ item }: { item: undefined | WorkItem }) {
  return item?.status === 'todo' ? (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="athena-backlog-added">
      <p className="min-w-0 text-body break-words text-(--ui-text-secondary)">{BOARD_TEXT.added(item.title)}</p>
      <UndoAnswer item={item} />
    </div>
  ) : null
}

/** `path`: the project's folder, where its chats are. */
export function AskToRank({ path }: { path: string }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const ask = async () => {
    setBusy(true)
    setFailed(!(await startProjectChat(path, PROPOSAL_TEXT.rankMessage)))
    setBusy(false)
  }

  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      {failed ? (
        <span className="text-label text-(--status-danger)" role="alert">
          {PROPOSAL_TEXT.rankFailed}
        </span>
      ) : null}
      <Button className={`-my-1 -mr-2 ${LINK}`} disabled={busy} onClick={() => void ask()} size="xs" type="button" variant="ghost">
        {PROPOSAL_TEXT.rank}
      </Button>
    </span>
  )
}

/** The order Athena proposes for a list of this tab; once it is accepted, what moved, with Undo. */
export function ProposedOrder({ items, onAnswered, projectId }: { items: readonly WorkItem[]; onAnswered: () => void; projectId: string }) {
  const board = useStore($projectBoards)[projectId]
  const [accepted, setAccepted] = useState<null | string>(null)
  const proposal = board?.proposal
  const last = board?.moves[0]

  return proposal && isOfBacklog(proposal) ? (
    <Proposal
      items={items}
      key={proposal.id}
      onAnswered={yes => {
        setAccepted(yes ? proposal.id : null)
        onAnswered()
      }}
      projectId={projectId}
      proposal={proposal}
    />
  ) : accepted && last?.proposal === accepted ? (
    <div role="status">
      <MoveLine items={items} move={last} projectId={projectId} />
    </div>
  ) : null
}
