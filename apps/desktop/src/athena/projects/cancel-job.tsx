/** The button that cancels the job of a run, after a question (F39 slice 01). On its ticket, and on the Compute tab. */

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { HPC_JOBS } from '../managed/hpc-jobs-section'

import { jobPlace } from './expedition-job'
import { cancelRun } from './store'
import { cancelRefusal, TICKET_TEXT } from './words'
import type { WorkRun } from './work-types'

/** `label`: what a screen reader says where several of them are in one list. */
export function CancelJob({ label, onCancelled, run, size }: { label?: string; onCancelled: () => void; run: WorkRun; size?: 'sm' }) {
  const [asking, setAsking] = useState(false)

  return (
    <>
      <Button aria-label={label} onClick={() => setAsking(true)} size={size} type="button" variant="outline">
        {TICKET_TEXT.cancelJob}
      </Button>
      <ConfirmDialog
        busyLabel={HPC_JOBS.cancelling}
        cancelLabel={HPC_JOBS.cancelKeep}
        confirmLabel={TICKET_TEXT.cancelConfirm}
        destructive
        doneLabel={HPC_JOBS.cancelDone}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          const refusal = cancelRefusal(await cancelRun(run.token), jobPlace(run))

          if (refusal) {
            throw new Error(refusal)
          }

          onCancelled()
        }}
        open={asking}
        title={TICKET_TEXT.cancelTitle(run.job_id)}
      />
    </>
  )
}
