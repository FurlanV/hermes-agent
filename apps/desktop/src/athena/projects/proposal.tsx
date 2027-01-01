/**
 * What Athena would move (F39 slice 14), above the columns of the board; an order of "Ready to start" is above that
 * list, on the Backlog tab. One at a time. Nothing moves before the user accepts it, and what they leave is not
 * proposed again for a week.
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'

import { refusalWords } from './backlog-words'
import { PROPOSAL_TEXT, proposalWords } from './board-words'
import { answerProposal } from './store'
import type { WorkItem, WorkProposal } from './work-types'

/** Whether it is about the lists of the Backlog tab. A move from there to the board is the board's. */
export const isOfBacklog = ({ kind, status }: WorkProposal): boolean =>
  kind !== 'move' && ['backlog', 'later', 'ready'].includes(status)

export function Proposal({
  items,
  onAnswered,
  projectId,
  proposal
}: {
  items: readonly WorkItem[]
  /** Its buttons are gone then. */
  onAnswered: (accepted: boolean) => void
  projectId: string
  proposal: WorkProposal
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const { accept, title } = proposalWords(proposal, items.find(({ id }) => id === proposal.item_id))

  const answer = async (yes: boolean) => {
    setBusy(true)
    setFailure(null)

    try {
      await answerProposal(projectId, proposal.id, yes)
      onAnswered(yes)
    } catch (error) {
      setFailure(refusalWords(error))
      setBusy(false)
    }
  }

  return (
    <section
      aria-label={title}
      className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5 rounded-xl bg-(--ui-bg-quinary) py-3 ps-4 pe-3"
      data-testid="athena-proposal"
    >
      <div className="grid min-w-0 flex-[1_1_22rem] gap-2">
        <p className="text-body text-pretty break-words text-(--ui-text-secondary)">
          <span className="font-medium text-foreground">{title}</span> {proposal.reason}
        </p>
        {proposal.items.length > 0 ? (
          <ol className="grid list-decimal gap-1 ps-5 text-body text-(--ui-text-tertiary)">
            {proposal.items.map(({ item_id, why }) => (
              <li className="break-words" key={item_id}>
                <span className="text-foreground">{items.find(({ id }) => id === item_id)?.title ?? PROPOSAL_TEXT.gone}</span>{' '}
                <span className="text-label">{why}</span>
              </li>
            ))}
          </ol>
        ) : null}
        {failure ? (
          <p className="text-label break-words text-(--status-danger)" role="alert">
            {failure}
          </p>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void answer(true)} size="sm" type="button">
          {accept}
        </Button>
        <Button disabled={busy} onClick={() => void answer(false)} size="sm" type="button" variant="outline">
          {PROPOSAL_TEXT.leave}
        </Button>
      </div>
    </section>
  )
}
