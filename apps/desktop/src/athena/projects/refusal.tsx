/** Why main did not submit a job, with the one thing that helps (F39 slice 01). On the ticket and on the Overview. */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import { $hpcConnection, connectToHpc } from '../managed/hpc-connection'
import { openHpcJobChat } from '../managed/hpc-jobs-section'

import { $projectRuns } from './store'
import { submitRefusal, TICKET_TEXT } from './words'
import type { SubmitRefusal, WorkRun } from './work-types'

export function Refusal({ chat, refusal, run }: { chat: null | string; refusal: SubmitRefusal; run: WorkRun }) {
  const connecting = useStore($hpcConnection).state === 'connecting'
  const folder = useStore($projectRuns).get(run.token)?.folder ?? null
  const { action, text } = submitRefusal(refusal, folder)

  return (
    <div className="grid justify-items-start gap-2" data-testid="athena-ticket-refusal" role="alert">
      <p className="text-label break-words text-(--status-danger)">{text}</p>
      {action === 'connect' ? (
        <Button disabled={connecting} onClick={() => connectToHpc()} size="sm" type="button" variant="outline">
          {connecting ? TICKET_TEXT.connecting : TICKET_TEXT.connect}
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
