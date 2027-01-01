/** Why main did not submit a job, with the one thing that helps (F39 slice 01). On the ticket and on the Overview. */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import { openExpeditionSettings } from '../managed/expedition-settings-page'
import { $hpcConnection, connectToHpc } from '../managed/hpc-connection'
import { openHpcJobChat } from '../managed/hpc-jobs-section'

import { EXPEDITION_TEXT, jobPlace } from './expedition-job'
import { $projectRuns, refreshWork } from './store'
import { UnsettledRun } from './unsettled'
import { type RefusalWords, submitRefusal, TICKET_TEXT } from './words'
import type { SubmitRefusal, WorkItem, WorkRun } from './work-types'

/** Words about what was not done, with the button that helps. `chat`: where to ask for it. */
export function RefusalNote({ chat = null, words: { action, text } }: { chat?: null | string; words: RefusalWords }) {
  const connecting = useStore($hpcConnection).state === 'connecting'

  return (
    <div className="grid justify-items-start gap-2" data-testid="athena-ticket-refusal" role="alert">
      <p className="text-label break-words text-(--status-danger)">{text}</p>
      {action === 'connect' ? (
        <Button disabled={connecting} onClick={() => connectToHpc()} size="sm" type="button" variant="outline">
          {connecting ? TICKET_TEXT.connecting : TICKET_TEXT.connect}
        </Button>
      ) : action === 'expedition' ? (
        <Button onClick={() => openExpeditionSettings()} size="sm" type="button" variant="outline">
          {EXPEDITION_TEXT.settings}
        </Button>
      ) : action === 'hpc' ? (
        <Button onClick={() => requestRoute(HPC_PAGE_ROUTE)} size="sm" type="button" variant="outline">
          {TICKET_TEXT.openHpc}
        </Button>
      ) : action === 'chat' && chat ? (
        <Button onClick={() => openHpcJobChat(chat)} size="sm" type="button" variant="outline">
          {TICKET_TEXT.openChat}
        </Button>
      ) : null}
    </div>
  )
}

/** Why main did not submit, with what to do about it. `onSettled`: a run that was in the way is not any more. */
export function Refusal({
  item,
  onSettled,
  refusal,
  run
}: {
  item: WorkItem
  onSettled: () => void
  refusal: SubmitRefusal
  run: WorkRun
}) {
  const kept = useStore($projectRuns)
  const other = refusal.status === 'checking' ? kept.get(refusal.token) : undefined

  // The ticket's own is settled in place of the form.
  if (other?.state === 'unknown' && !item.runs.some(({ token }) => token === other.token)) {
    return (
      <>
        <p
          className="text-label break-words text-(--status-danger)"
          data-testid="athena-ticket-refusal"
          role="alert"
        >
          {TICKET_TEXT.otherUnknown}
        </p>
        <UnsettledRun
          onSettled={async settled => {
            await refreshWork(item.project_id).catch(() => undefined)

            if (settled) {
              onSettled()
            }
          }}
          run={other}
        />
      </>
    )
  }

  return <RefusalNote chat={item.chat} words={submitRefusal(refusal, kept.get(run.token)?.folder ?? null, jobPlace(run))} />
}
