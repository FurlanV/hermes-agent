/**
 * The user's jobs, where they are shown (F20 slice 06):
 *
 * - **The "Jobs" section of the HPC page** (`registerHpcPageSection`, order 10): a table of the user's jobs in the
 *   queue and of those that ended in the last 7 days, running and waiting first, with Refresh and "Only from
 *   Athena". A job submitted from a chat is marked, and "Open chat" opens that chat. While the page is open the
 *   list is read once a minute (`watchHpcJobsPage`); not connected, the section offers Connect and reads nothing.
 * - **The status item**: "· 2 jobs" after the label while the user has jobs running or waiting
 *   (`HPC_STATUS_AREAS.detail`), and up to five of them in the popover (`HPC_STATUS_AREAS.sections`).
 *
 * All of it reads one store (hpc-jobs-view.ts), is there only while rows F19 and F20 are on in the Athena build
 * (`installHpcJobsView`, from boot.ts), and edits no upstream file.
 *
 * Slice 07 adds "Output" and "Cancel" in `HpcJobRowActions`.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { sessionRoute } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { registry } from '@/contrib/registry'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_VIEW_JOBS_DAYS } from '../../../electron/athena/hpc-view-types'

import { connectToHpc } from './hpc-connection'
import {
  $hpcActiveJobs,
  $hpcJobsReadable,
  $hpcJobsView,
  followHpcJobsView,
  hpcJobCount,
  type HpcViewJob,
  type HpcViewJobsFailure,
  readHpcJobsView,
  watchHpcJobsPage
} from './hpc-jobs-view'
import { $hpcPageOn, type HpcPageSectionProps, registerHpcPageSection } from './hpc-page'
import { HPC_STATUS, HPC_STATUS_AREAS } from './hpc-status-item'

/** The id of the section and of its contributions to the status item. */
export const HPC_JOBS_ID = 'jobs'

/** The most jobs the status item's popover lists. */
export const HPC_STATUS_JOBS_SHOWN = 5

export const HPC_JOBS = {
  athena: 'Athena',
  athenaHint: 'Submitted by Athena',
  columns: { chat: 'Chat', elapsed: 'Elapsed', id: 'ID', name: 'Name', partition: 'Partition', state: 'State' },
  empty: `You have no jobs in the queue, and none ended in the last ${HPC_VIEW_JOBS_DAYS} days.`,
  emptyAthena: 'No job here was submitted by Athena.',
  loading: 'Reading your jobs…',
  noAccounting: 'The cluster did not list the jobs that ended. Only the queue is shown.',
  noQueue: 'The cluster did not answer for the queue. Only the jobs that ended are shown.',
  notConnected: 'Connect to the HPC to see your jobs.',
  onlyAthena: 'Only from Athena',
  openChat: 'Open chat',
  refresh: 'Refresh',
  title: 'Jobs',
  waiting: 'Waiting'
} as const

export const HPC_JOBS_FAILURES: Readonly<Record<HpcViewJobsFailure, string>> = {
  bad_request: 'Athena could not read your jobs. Try again.',
  failed: 'Athena could not read your jobs. Try again.',
  not_configured: 'The HPC cluster is not set up yet.',
  not_signed_in: 'You are not connected to the HPC.',
  slurm_unavailable: 'Slurm did not answer on the cluster. Try again in a moment.'
}

/** How long a job has run, or why it waits: "5:00 of 2:00:00", "Waiting: Priority". */
export function hpcJobProgress(job: Pick<HpcViewJob, 'elapsed' | 'phase' | 'reason' | 'timeLimit'>): string {
  if (job.phase === 'waiting') {
    return job.reason ? `${HPC_JOBS.waiting}: ${job.reason}` : HPC_JOBS.waiting
  }

  return job.phase === 'running' && job.elapsed && job.timeLimit ? `${job.elapsed} of ${job.timeLimit}` : job.elapsed
}

/** Open the chat that submitted a job. */
export const openHpcJobChat = (chat: string): void => requestRoute(sessionRoute(chat))

// ── The section of the HPC page ─────────────────────────────────────────────

/**
 * What can be done with one job, in the last cell of its row. "Open chat" for a job submitted from a chat; slice 07
 * adds "Output" and "Cancel" here.
 */
export function HpcJobRowActions({ job }: { job: HpcViewJob }) {
  return (
    <div className="flex items-center justify-end gap-1.5" data-testid={`athena-hpc-job-actions-${job.id}`}>
      {job.chat ? (
        <Button onClick={() => openHpcJobChat(job.chat!)} size="sm" variant="outline">
          {HPC_JOBS.openChat}
        </Button>
      ) : null}
    </div>
  )
}

const CELL = 'px-2 py-1.5 align-middle'
const HEAD = 'px-2 py-1.5 text-left font-normal text-(--ui-text-tertiary)'

function HpcJobRow({ job }: { job: HpcViewJob }) {
  const more = [job.account ? `Account ${job.account}` : '', job.nodes ? `Nodes ${job.nodes}` : '']
    .filter(Boolean)
    .join(' · ')

  return (
    <tr
      className="border-t border-(--ui-stroke-tertiary)"
      data-athena-hpc-job-phase={job.phase}
      data-testid={`athena-hpc-job-${job.id}`}
    >
      <td className={`${CELL} whitespace-nowrap tabular-nums text-foreground`}>
        {job.id}
        {job.array ? <span className="text-(--ui-text-tertiary)"> (array)</span> : null}
      </td>
      <td className={`${CELL} max-w-56 truncate text-foreground`} title={job.name}>
        {job.name}
      </td>
      <td className={`${CELL} whitespace-nowrap text-(--ui-text-secondary)`}>{job.state}</td>
      <td className={`${CELL} whitespace-nowrap tabular-nums text-(--ui-text-secondary)`}>{hpcJobProgress(job)}</td>
      <td className={`${CELL} whitespace-nowrap text-(--ui-text-secondary)`} title={more || undefined}>
        {job.partition}
      </td>
      <td className={`${CELL} whitespace-nowrap text-(--ui-text-secondary)`}>
        {job.athena ? (
          <span data-testid={`athena-hpc-job-athena-${job.id}`} title={HPC_JOBS.athenaHint}>
            {HPC_JOBS.athena}
          </span>
        ) : null}
      </td>
      <td className={CELL}>
        <HpcJobRowActions job={job} />
      </td>
    </tr>
  )
}

/** The section. It asks the cluster nothing while not connected. */
export function HpcJobsSection({ connected }: HpcPageSectionProps) {
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const [onlyAthena, setOnlyAthena] = useState(false)
  const reads = connected && readable

  // While the section is on the screen the list is read once a minute.
  useEffect(() => (reads ? watchHpcJobsPage() : undefined), [reads])

  if (!reads) {
    return (
      <div className="flex flex-wrap items-center gap-3" data-testid="athena-hpc-jobs-not-connected">
        <p className="text-sm text-(--ui-text-secondary)">{HPC_JOBS.notConnected}</p>
        <Button onClick={connectToHpc} size="sm" variant="outline">
          {HPC_STATUS.connect}
        </Button>
      </div>
    )
  }

  const jobs = onlyAthena ? view.jobs.filter(job => job.athena) : view.jobs
  const listed = view.at !== null

  return (
    <div className="grid gap-2" data-testid="athena-hpc-jobs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={onlyAthena}
            data-testid="athena-hpc-jobs-only-athena"
            onCheckedChange={value => setOnlyAthena(value === true)}
          />
          {HPC_JOBS.onlyAthena}
        </label>
        <Button
          data-testid="athena-hpc-jobs-refresh"
          disabled={view.loading}
          onClick={() => void readHpcJobsView({ refresh: true })}
          size="sm"
          variant="outline"
        >
          {HPC_JOBS.refresh}
        </Button>
      </div>
      {view.failure ? (
        <p className="text-xs text-destructive" data-testid="athena-hpc-jobs-failure" role="alert">
          {HPC_JOBS_FAILURES[view.failure]}
        </p>
      ) : null}
      {listed && !view.queueRead ? <p className="text-xs text-(--ui-text-tertiary)">{HPC_JOBS.noQueue}</p> : null}
      {listed && !view.accountingRead ? (
        <p className="text-xs text-(--ui-text-tertiary)">{HPC_JOBS.noAccounting}</p>
      ) : null}
      {jobs.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-(--ui-stroke-tertiary)">
          <table className="w-full border-collapse text-xs" data-testid="athena-hpc-jobs-table">
            <thead>
              <tr>
                <th className={HEAD}>{HPC_JOBS.columns.id}</th>
                <th className={HEAD}>{HPC_JOBS.columns.name}</th>
                <th className={HEAD}>{HPC_JOBS.columns.state}</th>
                <th className={HEAD}>{HPC_JOBS.columns.elapsed}</th>
                <th className={HEAD}>{HPC_JOBS.columns.partition}</th>
                <th className={HEAD}>{HPC_JOBS.columns.chat}</th>
                <th className={HEAD} />
              </tr>
            </thead>
            <tbody>
              {jobs.map(job => (
                <HpcJobRow job={job} key={job.id} />
              ))}
            </tbody>
          </table>
        </div>
      ) : listed ? (
        <p className="text-sm text-(--ui-text-secondary)" data-testid="athena-hpc-jobs-empty">
          {onlyAthena && view.jobs.length > 0 ? HPC_JOBS.emptyAthena : HPC_JOBS.empty}
        </p>
      ) : view.loading ? (
        <p className="text-sm text-(--ui-text-tertiary)">{HPC_JOBS.loading}</p>
      ) : null}
    </div>
  )
}

// ── The status item ─────────────────────────────────────────────────────────

/** "· 2 jobs" after the item's label, while the user has jobs running or waiting. */
function HpcStatusJobCount() {
  const count = useStore($hpcActiveJobs).length

  if (!useStore($hpcJobsReadable) || count === 0) {
    return null
  }

  return <span data-testid="athena-hpc-status-jobs-count">· {hpcJobCount(count)}</span>
}

/** The jobs that run or wait, in the item's popover: five at most, and a count of the rest. */
function HpcStatusJobs() {
  const jobs = useStore($hpcActiveJobs)

  if (!useStore($hpcJobsReadable) || jobs.length === 0) {
    return null
  }

  const rest = jobs.length - HPC_STATUS_JOBS_SHOWN

  return (
    <div className="grid gap-1" data-testid="athena-hpc-status-jobs">
      <p className="text-(--ui-text-tertiary)">{HPC_JOBS.title}</p>
      {jobs.slice(0, HPC_STATUS_JOBS_SHOWN).map(job => (
        <div className="flex items-baseline justify-between gap-3" key={job.id}>
          <span className="truncate text-foreground">
            <span className="tabular-nums">{job.id}</span> {job.name}
          </span>
          <span className="shrink-0 text-(--ui-text-tertiary)">
            {job.state} · {job.phase === 'waiting' ? job.reason || HPC_JOBS.waiting : job.elapsed}
          </span>
        </div>
      ))}
      {rest > 0 ? <p className="text-(--ui-text-tertiary)">and {rest} more</p> : null}
    </div>
  )
}

// ── Where it is ─────────────────────────────────────────────────────────────

function register(): () => void {
  const removeSection = registerHpcPageSection({
    id: HPC_JOBS_ID,
    order: 10,
    Section: HpcJobsSection,
    title: HPC_JOBS.title
  })

  const removeStatus = registry.registerMany([
    { area: HPC_STATUS_AREAS.detail, id: HPC_JOBS_ID, render: () => <HpcStatusJobCount />, source: 'athena' },
    { area: HPC_STATUS_AREAS.sections, id: HPC_JOBS_ID, render: () => <HpcStatusJobs />, source: 'athena' }
  ])

  const unfollow = followHpcJobsView()

  return () => {
    removeSection()
    removeStatus()
    unfollow()
  }
}

/**
 * Put the Jobs section on the HPC page and the jobs in the status item, and keep the list up to date, while rows
 * F19 and F20 are on; take them out when one goes off. Called once at boot. Returns the removal.
 */
export function installHpcJobsView(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcPageOn.subscribe(on => {
    if (on && !remove) {
      remove = register()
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
