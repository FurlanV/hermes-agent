/**
 * The user's jobs, where they are shown (F20 slice 06):
 *
 * - **The "Jobs" section of the HPC page** (`registerHpcPageSection`, order 10): a table of the user's jobs in the
 *   queue and of those that ended in the last 7 days, running and waiting first, with Refresh and "Only from
 *   Athena". A job submitted from a chat is marked, and "Open chat" opens that chat. The table shows a page of
 *   the jobs at a time (F25, hpc-pager.tsx), 10, 15 or 25 at the user's choice, kept on this computer: the list
 *   is cut here, and everything else reads all of it. While the page is open the list is read once a minute
 *   (`watchHpcJobsPage`); not connected, the section says in one line that it needs the connection and reads
 *   nothing (the page's own notice has the Connect button).
 * - **One job (slice 07)**, in the last cell of its row (`HpcJobRowActions`): "Output" opens a dialog with the end
 *   of the job's output file, as main read it, with Refresh; "Cancel", on a job that runs or waits, asks once and
 *   has main cancel that job. Each sends the job's id only. The output is shown in the dialog and kept nowhere.
 *   The two dialogs are the section's, not the row's (F25 slice 01): the section knows which job's output is open
 *   and which job is being asked about, so a dialog stays when its job's row leaves the table.
 * - **"Cancel all Athena jobs"** (F19 slice 30, `HpcAthenaJobsRow`) is under the table, moved here from Settings.
 * - **The status item**: "· 2 jobs" after the label while the user has jobs running or waiting
 *   (`HPC_STATUS_AREAS.detail`), and up to five of them in the popover (`HPC_STATUS_AREAS.sections`).
 * - A job's state is a mark with Slurm's word (F36 slice 17, job-state-mark.tsx). The row's buttons stay at the right
 *   edge while the table scrolls sideways, and a narrow table leaves out the Partition and Chat columns.
 *
 * All of it reads one store (hpc-jobs-view.ts), is there only while rows F19 and F20 are on in the Athena build
 * (`installHpcJobsView`, from boot.ts), and edits no upstream file.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { sessionRoute } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { registry } from '@/contrib/registry'
import { requestRoute } from '@/store/recovery-requests'

import {
  HPC_VIEW_JOBS_DAYS,
  HPC_VIEW_OUTPUT_BYTES,
  type HpcViewJobOutputFailure
} from '../../../electron/athena/hpc-view-types'
import { useAthenaLook } from '../look/look'

import { HpcAthenaJobsRow } from './hpc-athena-jobs'
import {
  $hpcActiveJobs,
  $hpcJobsPageSize,
  $hpcJobsReadable,
  $hpcJobsView,
  cancelHpcViewJob,
  followHpcJobsView,
  HPC_JOBS_PAGE_SIZES,
  hpcJobCount,
  type HpcViewJob,
  type HpcViewJobCancelResult,
  type HpcViewJobOutputResult,
  type HpcViewJobsFailure,
  readHpcJobOutput,
  readHpcJobsView,
  watchHpcJobsPage
} from './hpc-jobs-view'
import { $hpcPageOn, type HpcPageSectionProps, registerHpcPageSection } from './hpc-page'
import { hpcPageOf, HpcPager } from './hpc-pager'
import { HPC_STATUS_AREAS } from './hpc-status-item'
import { JobStateMark, JobStateTag, slurmJobLook, slurmJobWord } from './job-state-mark'
import { JobsRefreshButton, JobTable, JobTableBody, JobTableRow } from './job-table'
import { hpcJobTime } from './job-time'

/** The id of the section and of its contributions to the status item. */
export const HPC_JOBS_ID = 'jobs'

/**
 * How many jobs a page of the table holds unless the user chose 15 or 25 (F25, `$hpcJobsPageSize`). A job and the
 * sentence under it are one. With no more jobs than this there is no pager: no choice would make a second page.
 */
export const HPC_JOBS_PAGE_SIZE = HPC_JOBS_PAGE_SIZES[0]

/** The most jobs the status item's popover lists. */
export const HPC_STATUS_JOBS_SHOWN = 5

export const HPC_JOBS = {
  athena: 'Athena',
  athenaHint: 'Submitted by Athena',
  cancel: 'Cancel',
  cancelArray: 'Every task of the array is cancelled.',
  cancelConfirm: 'Cancel job',
  cancelDone: 'Cancelled',
  cancelKeep: 'Keep it',
  cancelTitle: (id: string) => `Cancel job ${id}?`,
  cancelling: 'Cancelling…',
  columns: { chat: 'Chat', elapsed: 'Elapsed', id: 'ID', name: 'Name', partition: 'Partition', state: 'State' },
  empty: `You have no jobs in the queue, and none ended in the last ${HPC_VIEW_JOBS_DAYS} days.`,
  emptyAthena: 'No job here was submitted by Athena.',
  loading: 'Reading your jobs…',
  noAccounting: 'The cluster did not list the jobs that ended. Only the queue is shown.',
  noQueue: 'The cluster did not answer for the queue. Only the jobs that ended are shown.',
  notConnected: 'Connect to the HPC to see your jobs.',
  onlyAthena: 'Only from Athena',
  openChat: 'Open chat',
  output: 'Output',
  outputLook: 'See output',
  outputCut: `The file is longer: this is its last ${HPC_VIEW_OUTPUT_BYTES / 1024} KiB.`,
  outputEmpty: 'The output file is empty.',
  outputReading: 'Reading the output…',
  outputTitle: (id: string) => `Output of job ${id}`,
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

const NOT_SET_UP = 'The HPC cluster is not set up yet.'
const NOT_CONNECTED = 'You are not connected to the HPC.'
const NO_SLURM = 'Slurm did not answer on the cluster. Try again in a moment.'
const NOT_FOUND = 'Slurm no longer knows this job.'

/** Why a job's output is not shown, in words. */
export const HPC_JOB_OUTPUT_FAILURES: Readonly<Record<HpcViewJobOutputFailure, string>> = {
  bad_request: 'Athena could not read the output. Try again.',
  denied_path: "The output file is in a folder that your lab's administrator keeps Athena out of.",
  failed: 'Athena could not read the output. Try again.',
  file_missing: 'The output file is not there. A job that has not started has written nothing yet.',
  no_output_file: 'Athena does not know where this job writes its output.',
  not_configured: NOT_SET_UP,
  not_found: NOT_FOUND,
  not_signed_in: NOT_CONNECTED,
  not_text: 'The end of the output file is not text, so it is not shown.',
  other_user: "This job is another user's. Athena shows only the output of your own jobs.",
  slurm_unavailable: NO_SLURM,
  unreadable: 'Athena could not read the output file with your account.'
}

/** Why a job was not cancelled, in words. */
export function hpcJobCancelFailure(result: Extract<HpcViewJobCancelResult, { ok: false }>): string {
  switch (result.failure) {
    case 'already_ended':
      return `The job has already ended${result.state ? ` (${result.state})` : ''}.`

    case 'not_configured':
      return NOT_SET_UP

    case 'not_found':
      return NOT_FOUND

    case 'not_signed_in':
      return NOT_CONNECTED

    case 'other_user':
      return "This job is another user's. Athena cancels only your own jobs."

    case 'slurm_unavailable':
      return NO_SLURM

    default:
      return result.message
        ? `Slurm did not cancel the job: ${result.message}`
        : 'Athena could not cancel the job. Try again.'
  }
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
 * The end of a job's output file, in a dialog (slice 07). Main reads it for the job's id when the dialog opens and at
 * each Refresh; the text is kept here only, and goes when the dialog closes.
 */
/** What the dialog shows. `words`: of a job in another place, why there is none (F39 slice 18). */
export type JobOutputAnswer = { words?: string } & HpcViewJobOutputResult

export function HpcJobOutputDialog({
  job,
  onClose,
  read: readOutput = () => readHpcJobOutput(job.id),
  title = HPC_JOBS.outputTitle(job.id)
}: {
  job: Pick<HpcViewJob, 'id' | 'name'> & Partial<Pick<HpcViewJob, 'state'>>
  onClose: () => void
  /** Asks main for the text another way than by the job's id: a project's run has a token (F39 slice 01). */
  read?: () => Promise<JobOutputAnswer>
  title?: string
}) {
  const look = useAthenaLook()
  const [result, setResult] = useState<JobOutputAnswer | null>(null)
  const [reading, setReading] = useState(false)
  const scroll = useRef<HTMLPreElement>(null)
  // An answer to a request that was asked again since is dropped.
  const asked = useRef(0)

  const read = async () => {
    const mine = (asked.current += 1)

    setReading(true)

    const answer = await readOutput()

    if (mine === asked.current) {
      setResult(answer)
      setReading(false)
    }
  }

  useEffect(() => {
    void read()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read when the dialog opens; Refresh reads again
  }, [job.id])

  // The end is what the user came for.
  useEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
    }
  }, [result])

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-3" data-testid="athena-hpc-job-output">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {look && job.state ? `${job.name} · ${slurmWord(job.state)}` : job.name}
          </DialogDescription>
        </DialogHeader>
        {result?.ok ? (
          <>
            {result.truncated ? <p className="text-label text-(--ui-text-tertiary)">{HPC_JOBS.outputCut}</p> : null}
            {result.text === '' ? (
              <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-job-output-empty">
                {HPC_JOBS.outputEmpty}
              </p>
            ) : (
              <pre
                className="min-h-24 flex-1 overflow-auto rounded-lg border border-(--ui-stroke-tertiary) p-3 font-mono text-label whitespace-pre-wrap break-all text-foreground"
                data-testid="athena-hpc-job-output-text"
                ref={scroll}
                tabIndex={0}
              >
                {result.text}
              </pre>
            )}
          </>
        ) : result ? (
          <p className="text-body was-14px text-destructive" data-testid="athena-hpc-job-output-failure" role="alert">
            {result.words ?? HPC_JOB_OUTPUT_FAILURES[result.failure] ?? HPC_JOB_OUTPUT_FAILURES.failed}
          </p>
        ) : (
          <p className="text-body was-14px text-(--ui-text-tertiary)">{HPC_JOBS.outputReading}</p>
        )}
        <DialogFooter>
          <Button
            data-testid="athena-hpc-job-output-refresh"
            disabled={reading}
            onClick={() => void read()}
            size="sm"
            variant="outline"
          >
            {HPC_JOBS.refresh}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Have main cancel the job; a refusal is thrown in words, for the dialog to show. */
async function cancelOrSay(id: string): Promise<void> {
  const result = await cancelHpcViewJob(id)

  if (!result.ok) {
    throw new Error(hpcJobCancelFailure(result))
  }
}

/** The job a dialog is about: what the dialog shows of it, kept from when it was opened. */
export type HpcJobAsked = Pick<HpcViewJob, 'array' | 'id' | 'name' | 'state'>

/** What a row tells the section: which job's output to show, and which job to ask about. */
export interface HpcJobRowHandlers {
  onCancel: (job: HpcJobAsked) => void
  onOutput: (job: HpcJobAsked) => void
}

const asked = (job: HpcJobAsked): HpcJobAsked => ({
  array: job.array,
  id: job.id,
  name: job.name,
  state: job.state
})

/**
 * "Cancel" for a job that runs or waits (slice 07): it tells the section, which asks once before main cancels that
 * job and nothing else. In the job's row, and beside the sentence of a job whose dependency failed (F23 slice 08).
 */
export function HpcJobCancel({ job, onCancel }: { job: HpcJobAsked; onCancel: HpcJobRowHandlers['onCancel'] }) {
  return (
    <Button onClick={() => onCancel(asked(job))} size="sm" variant="outline">
      {HPC_JOBS.cancel}
    </Button>
  )
}

/**
 * The question before one job is cancelled (slice 07), held by the section: one for the table. It stays, and
 * reaches "Cancelled", when the job is no longer in the list.
 */
export function HpcJobCancelConfirm({
  job,
  onClose,
  open
}: {
  job: Omit<HpcJobAsked, 'state'>
  onClose: () => void
  open: boolean
}) {
  return (
    <ConfirmDialog
      busyLabel={HPC_JOBS.cancelling}
      cancelLabel={HPC_JOBS.cancelKeep}
      confirmLabel={HPC_JOBS.cancelConfirm}
      description={job.array ? `${job.name}\n${HPC_JOBS.cancelArray}` : job.name}
      destructive
      doneLabel={HPC_JOBS.cancelDone}
      onClose={onClose}
      onConfirm={() => cancelOrSay(job.id)}
      open={open}
      title={HPC_JOBS.cancelTitle(job.id)}
    />
  )
}

/**
 * What can be done with one job, in the last cell of its row: "Output" for a job that has started (slice 07),
 * "Cancel" for one that runs or waits (the section asks once), and "Open chat" for a job submitted from a chat.
 */
export function HpcJobRowActions({ job, onCancel, onOutput }: HpcJobRowHandlers & { job: HpcViewJob }) {
  const look = useAthenaLook()

  const output =
    job.phase !== 'waiting' ? (
      <Button
        onClick={() => onOutput(asked(job))}
        size="sm"
        variant={look && job.phase !== 'ended' ? 'ghost' : 'outline'}
      >
        {look ? HPC_JOBS.outputLook : HPC_JOBS.output}
      </Button>
    ) : null

  const cancel = job.phase !== 'ended' ? <HpcJobCancel job={job} onCancel={onCancel} /> : null

  const openChat = job.chat ? (
    <Button onClick={() => openHpcJobChat(job.chat!)} size="sm" variant={look ? 'ghost' : 'outline'}>
      {HPC_JOBS.openChat}
    </Button>
  ) : null

  return (
    <div className="flex items-center justify-end gap-1.5" data-testid={`athena-hpc-job-actions-${job.id}`}>
      {/* In the look the row's main button is the last one, at the table's edge, and the others are quiet. */}
      {look ? openChat : null}
      {output}
      {cancel}
      {look ? null : openChat}
    </div>
  )
}

const CELL = 'px-2 py-1.5 align-middle'
const HEAD = 'px-2 py-1.5 text-left font-normal text-(--ui-text-tertiary)'

/** The last column stays in view over what scrolls under it (`data-glass-opaque` keeps it filled on a glass window). */
const ACTIONS = 'sticky right-0 bg-(--ui-chat-surface-background)'

/** A column left out when the table has less than 700 pixels. */
const WIDE_ONLY = '@max-[43.75rem]:hidden'

/** The most columns either table has, for a line that spans it. */
const COLUMNS = 7

/**
 * Under a waiting job's row, what its reason means (F23 slice 08): main's sentence, with row F23 on and a reason on
 * main's list (electron/athena/hpc-wait-reasons.ts). Slurm's word stays in the row. For a dependency that failed,
 * the row's Cancel is beside it: nothing is cancelled without the user.
 */
function HpcJobWaitLine({
  className = 'px-2 pb-1.5',
  job,
  onCancel
}: Pick<HpcJobRowHandlers, 'onCancel'> & { className?: string; job: HpcViewJob }) {
  if (job.phase !== 'waiting' || !job.reasonSentence) {
    return null
  }

  return (
    <tr data-testid={`athena-hpc-job-wait-${job.id}`}>
      <td className={className} colSpan={COLUMNS}>
        <div className="flex flex-wrap items-center gap-2 text-(--ui-text-secondary)">
          <span data-testid={`athena-hpc-job-wait-sentence-${job.id}`}>{job.reasonSentence}</span>
          {job.reasonKind === 'dependency' ? <HpcJobCancel job={job} onCancel={onCancel} /> : null}
        </div>
      </td>
    </tr>
  )
}

/** "Account lab_acct · Nodes 1", the tooltip of the partition. */
const hpcJobMore = (job: HpcViewJob): string =>
  [job.account ? `Account ${job.account}` : '', job.nodes ? `Nodes ${job.nodes}` : ''].filter(Boolean).join(' · ')

function HpcJobRow({ job, onCancel, onOutput }: HpcJobRowHandlers & { job: HpcViewJob }) {
  const more = hpcJobMore(job)

  return (
    <>
      <tr
        className="border-t border-(--ui-stroke-tertiary)"
        data-athena-hpc-job-phase={job.phase}
        data-testid={`athena-hpc-job-${job.id}`}
      >
        <td className={`${CELL} whitespace-nowrap tabular-nums text-foreground`}>
          {job.id}
          {job.array ? <span className="text-(--ui-text-tertiary)"> (array)</span> : null}
        </td>
        <td
          className={`${CELL} max-w-56 truncate text-foreground @max-[43.75rem]:max-w-32`}
          title={job.partition ? `${job.name}\n${HPC_JOBS.columns.partition}: ${job.partition}` : job.name}
        >
          {job.name}
        </td>
        <td className={`${CELL} text-(--ui-text-secondary)`}>
          <JobStateMark look={slurmJobLook(job.state)} text={job.state} />
        </td>
        <td className={`${CELL} whitespace-nowrap tabular-nums text-(--ui-text-secondary)`}>{hpcJobProgress(job)}</td>
        <td className={`${CELL} ${WIDE_ONLY} whitespace-nowrap text-(--ui-text-secondary)`} title={more || undefined}>
          {job.partition}
        </td>
        <td className={`${CELL} ${WIDE_ONLY} whitespace-nowrap text-(--ui-text-secondary)`}>
          {job.athena ? (
            <span data-testid={`athena-hpc-job-athena-${job.id}`} title={HPC_JOBS.athenaHint}>
              {HPC_JOBS.athena}
            </span>
          ) : null}
        </td>
        <td className={`${CELL} ${ACTIONS}`} data-glass-opaque="">
          <HpcJobRowActions job={job} onCancel={onCancel} onOutput={onOutput} />
        </td>
      </tr>
      <HpcJobWaitLine job={job} onCancel={onCancel} />
    </>
  )
}

/** Slurm's own word for a state, for its tooltip and the output's dialog (F37: the row says it in plain words). */
const slurmWord = (state: string): string => `Slurm: ${state}`

/** A job's row in the new look (F37 slice 09). */
function HpcJobTableRow({ job, onCancel, onOutput }: HpcJobRowHandlers & { job: HpcViewJob }) {
  return (
    <>
      <JobTableRow
        actions={<HpcJobRowActions job={job} onCancel={onCancel} onOutput={onOutput} />}
        data-athena-hpc-job-phase={job.phase}
        data-testid={`athena-hpc-job-${job.id}`}
        extra={job.partition}
        extraTitle={hpcJobMore(job) || undefined}
        name={job.name}
        nameTitle={job.partition ? `${job.name}\n${HPC_JOBS.columns.partition}: ${job.partition}` : job.name}
        number={
          <>
            {job.id}
            {job.array ? ' (array)' : null}
            {job.athena ? (
              <span data-testid={`athena-hpc-job-athena-${job.id}`} title={HPC_JOBS.athenaHint}>
                {' · '}
                {HPC_JOBS.athena}
              </span>
            ) : null}
          </>
        }
        state={
          <JobStateTag look={slurmJobLook(job.state)} text={slurmJobWord(job.state)} title={slurmWord(job.state)} />
        }
        time={hpcJobTime(job)}
        timeTitle={job.phase === 'waiting' ? undefined : hpcJobProgress(job)}
      />
      <HpcJobWaitLine className="pb-2.5" job={job} onCancel={onCancel} />
    </>
  )
}

/** The section. It asks the cluster nothing while not connected, and has no Connect button of its own. */
export function HpcJobsSection({ connected }: HpcPageSectionProps) {
  const view = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const [onlyAthena, setOnlyAthena] = useState(false)
  // The page asked for (F25). A list that became shorter shows its last page: the page shown is worked out below.
  const [page, setPage] = useState(1)
  const pageSize = useStore($hpcJobsPageSize)
  // The dialogs are the section's (F25 slice 01): a job's row can leave the table while one is open.
  const [output, setOutput] = useState<HpcJobAsked | null>(null)
  // The job last asked about stays after the question closes, so the dialog closes as it always did.
  const [cancelling, setCancelling] = useState<{ job: HpcJobAsked; open: boolean } | null>(null)
  const reads = connected && readable
  const look = useAthenaLook()

  // While the section is on the screen the list is read once a minute.
  useEffect(() => (reads ? watchHpcJobsPage() : undefined), [reads])

  if (!reads) {
    return (
      // One line: the page's own notice, above, has the Connect button.
      <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-jobs-not-connected">
        {HPC_JOBS.notConnected}
      </p>
    )
  }

  const jobs = onlyAthena ? view.jobs.filter(job => job.athena) : view.jobs
  const shown = hpcPageOf(jobs, page, pageSize)
  const listed = view.at !== null
  const askCancel = (job: HpcJobAsked) => setCancelling({ job, open: true })

  return (
    <div className="grid gap-2" data-testid="athena-hpc-jobs">
      <div className="flex flex-wrap items-center justify-between gap-3" data-slot="athena-section-tools">
        <label className="flex items-center gap-2 text-label text-foreground">
          <Checkbox
            checked={onlyAthena}
            data-testid="athena-hpc-jobs-only-athena"
            onCheckedChange={value => {
              setOnlyAthena(value === true)
              // Another list: from its first page.
              setPage(1)
            }}
          />
          {HPC_JOBS.onlyAthena}
        </label>
        <JobsRefreshButton
          disabled={view.loading}
          label={HPC_JOBS.refresh}
          onClick={() => void readHpcJobsView({ refresh: true })}
          testId="athena-hpc-jobs-refresh"
        />
      </div>
      {view.failure ? (
        <p className="text-label text-destructive" data-testid="athena-hpc-jobs-failure" role="alert">
          {HPC_JOBS_FAILURES[view.failure]}
        </p>
      ) : null}
      {listed && !view.queueRead ? <p className="text-label text-(--ui-text-tertiary)">{HPC_JOBS.noQueue}</p> : null}
      {listed && !view.accountingRead ? (
        <p className="text-label text-(--ui-text-tertiary)">{HPC_JOBS.noAccounting}</p>
      ) : null}
      {jobs.length > 0 && look ? (
        <JobTable extra={HPC_JOBS.columns.partition} testId="athena-hpc-jobs-table">
          <JobTableBody>
            {shown.items.map(job => (
              <HpcJobTableRow job={job} key={job.id} onCancel={askCancel} onOutput={setOutput} />
            ))}
          </JobTableBody>
        </JobTable>
      ) : jobs.length > 0 ? (
        <div className="@container overflow-x-auto rounded-lg border border-(--ui-stroke-tertiary)">
          <table className="w-full border-collapse text-label" data-testid="athena-hpc-jobs-table">
            <thead>
              <tr>
                <th className={HEAD}>{HPC_JOBS.columns.id}</th>
                <th className={HEAD}>{HPC_JOBS.columns.name}</th>
                <th className={HEAD}>{HPC_JOBS.columns.state}</th>
                <th className={HEAD}>{HPC_JOBS.columns.elapsed}</th>
                <th className={`${HEAD} ${WIDE_ONLY}`}>{HPC_JOBS.columns.partition}</th>
                <th className={`${HEAD} ${WIDE_ONLY}`}>{HPC_JOBS.columns.chat}</th>
                <th className={`${HEAD} ${ACTIONS}`} data-glass-opaque="" />
              </tr>
            </thead>
            <tbody>
              {shown.items.map(job => (
                <HpcJobRow job={job} key={job.id} onCancel={askCancel} onOutput={setOutput} />
              ))}
            </tbody>
          </table>
        </div>
      ) : listed ? (
        <p className="text-body was-14px text-(--ui-text-secondary)" data-testid="athena-hpc-jobs-empty">
          {onlyAthena && view.jobs.length > 0 ? HPC_JOBS.emptyAthena : HPC_JOBS.empty}
        </p>
      ) : view.loading ? (
        <p className="text-body was-14px text-(--ui-text-tertiary)">{HPC_JOBS.loading}</p>
      ) : null}
      {jobs.length > HPC_JOBS_PAGE_SIZE ? (
        <HpcPager
          onPageChange={setPage}
          onPageSizeChange={size => {
            $hpcJobsPageSize.set(size)
            // Other pages: from the first.
            setPage(1)
          }}
          page={shown.page}
          pageSize={pageSize}
          sizes={HPC_JOBS_PAGE_SIZES}
          total={jobs.length}
        />
      ) : null}
      {/* "Cancel all Athena jobs" (F19 slice 30), moved here from Settings › HPC cluster. It counts every page. */}
      <HpcAthenaJobsRow
        className=""
        compact={look}
        onCancelled={() => void readHpcJobsView({ refresh: true })}
        signedIn
        watch={view.jobs
          .filter(job => job.athena && job.phase !== 'ended')
          .map(job => job.id)
          .join(' ')}
      />
      {output ? <HpcJobOutputDialog job={output} onClose={() => setOutput(null)} /> : null}
      {cancelling ? (
        <HpcJobCancelConfirm
          job={cancelling.job}
          onClose={() => setCancelling(asking => (asking ? { ...asking, open: false } : asking))}
          open={cancelling.open}
        />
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
            <JobStateMark look={slurmJobLook(job.state)} text={job.state} /> ·{' '}
            {job.phase === 'waiting' ? job.reason || HPC_JOBS.waiting : job.elapsed}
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
