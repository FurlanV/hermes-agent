/**
 * "Cancel all Athena jobs" (F19 slice 30): how many jobs Athena submitted are in the user's queue, and a button that
 * asks once more before main cancels them. Main counts and cancels (`athena:hpc:jobs`, hpc-job-list.ts): Athena's
 * jobs only, from every chat, and never another of the user's jobs. Jobs a workflow run submitted itself are not
 * covered, and the row says so.
 *
 * One row, in one of two places:
 * - the Jobs section of the HPC page, while the page is there (F20 slice 07, hpc-jobs-section.tsx);
 * - "Access" in Settings › HPC cluster, while it is not (row F20 off; hpc-settings.tsx).
 */

import { useEffect, useState } from 'react'

import { ListRow } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { hpcClusterJobs } from './hpc-cluster'

export const HPC_ATHENA_JOBS = {
  cancelJobs: 'Cancel all Athena jobs',
  cancelJobsConfirm: (count: number) => `Cancel ${count === 1 ? 'the job' : `${count} jobs`}`,
  cancelJobsKeep: 'Keep them',
  jobs: 'Athena jobs',
  jobsCancelled: (cancelled: number, left: number) =>
    `Cancelled ${cancelled === 1 ? '1 job' : `${cancelled} jobs`}.` +
    (left > 0 ? ` ${left === 1 ? '1 job is' : `${left} jobs are`} still in the queue.` : ''),
  jobsCount: (count: number) =>
    count === 0
      ? 'No job Athena submitted is in your queue.'
      : `${count === 1 ? '1 job' : `${count} jobs`} Athena submitted ${count === 1 ? 'is' : 'are'} in your queue.`,
  jobsFailed: 'Athena could not read your queue on the cluster. Try again.',
  jobsHint:
    'Cancels every job Athena submitted for you that is still waiting or running, from every chat, and none of your other jobs. Jobs that a Snakemake or Nextflow run submitted itself are not covered: stop the run, then cancel them on the cluster.',
  jobsSignIn: 'Test the connection to see your jobs.'
} as const

export interface HpcAthenaJobsRowProps {
  className?: string
  /** One line, and none while there is nothing to cancel or to say (the HPC page in the Athena look). */
  compact?: boolean
  /** Told after main cancelled: the list of jobs on the screen is out of date. */
  onCancelled?: () => void
  /** Whether main is signed in to the cluster; while it is not the row says so and asks nothing. */
  signedIn: boolean
  /**
   * What the screen knows of Athena's queued jobs (the HPC page: their ids). When it changes the count is asked
   * again, so the row agrees with the list beside it.
   */
  watch?: string
}

/** The row. With no sign-in it says so. */
export function HpcAthenaJobsRow({
  className = 'border-t border-(--ui-stroke-tertiary)',
  compact = false,
  onCancelled,
  signedIn,
  watch
}: HpcAthenaJobsRowProps) {
  const [count, setCount] = useState<'failed' | 'unknown' | number>('unknown')
  // What the last cancel did, and how many it left: said until the count is another.
  const [cancelled, setCancelled] = useState<null | { left: number; n: number }>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const ask = async (action: 'cancel' | 'count') => {
    setBusy(true)
    const result = await hpcClusterJobs(action)
    const next = result?.ok ? result.count : result && result.failure !== 'failed' ? 'unknown' : 'failed'

    setBusy(false)
    setConfirming(false)
    setCount(next)

    if (action === 'cancel') {
      setCancelled(result?.ok ? { left: result.count, n: result.cancelled } : null)
      onCancelled?.()
    } else {
      setCancelled(last => (last && last.left === next ? last : null))
    }
  }

  // Asked when the row shows and main is signed in, and again when the list beside the row changed.
  useEffect(() => {
    if (signedIn) {
      void ask('count')
    } else {
      setCount('unknown')
      setCancelled(null)
      setConfirming(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked on a sign-in and on a change of the list only
  }, [signedIn, watch])

  const text =
    count === 'failed'
      ? HPC_ATHENA_JOBS.jobsFailed
      : count === 'unknown'
        ? signedIn
          ? null
          : HPC_ATHENA_JOBS.jobsSignIn
        : cancelled !== null
          ? HPC_ATHENA_JOBS.jobsCancelled(cancelled.n, count)
          : HPC_ATHENA_JOBS.jobsCount(count)

  const action =
    confirming && typeof count === 'number' ? (
      <span className="flex items-center gap-2">
        <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" type="button" variant="ghost">
          {HPC_ATHENA_JOBS.cancelJobsKeep}
        </Button>
        <Button
          data-testid="athena-hpc-jobs-confirm"
          disabled={busy}
          onClick={() => void ask('cancel')}
          size="sm"
          type="button"
          variant="destructive"
        >
          {HPC_ATHENA_JOBS.cancelJobsConfirm(count)}
        </Button>
      </span>
    ) : (
      <Button
        data-testid="athena-hpc-jobs-cancel"
        disabled={busy || !signedIn || typeof count !== 'number' || count === 0}
        onClick={() => setConfirming(true)}
        size="sm"
        type="button"
        variant={compact ? 'ghost' : 'outline'}
      >
        {HPC_ATHENA_JOBS.cancelJobs}
      </Button>
    )

  const said = text ? (
    <p
      className={cn(
        'text-label',
        !compact && 'mt-1',
        count === 'failed' ? 'text-destructive' : 'text-muted-foreground'
      )}
      data-testid="athena-hpc-jobs-count"
      role={count === 'failed' ? 'alert' : 'status'}
    >
      {text}
    </p>
  ) : null

  if (compact) {
    const asks = typeof count === 'number' && count > 0

    return asks || count === 'failed' || cancelled !== null ? (
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {said}
          {asks ? action : null}
        </div>
        {confirming ? <p className="max-w-prose text-label text-muted-foreground">{HPC_ATHENA_JOBS.jobsHint}</p> : null}
      </div>
    ) : null
  }

  return (
    <ListRow
      action={action}
      below={said}
      className={className}
      description={HPC_ATHENA_JOBS.jobsHint}
      title={HPC_ATHENA_JOBS.jobs}
    />
  )
}
