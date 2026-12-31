/**
 * A job in the project's folder on the HPC that was not started from here (F39 slice 22): the user's two answers, for
 * the rows of the Overview and the Inbox, and the part at the right of its ticket.
 *
 * "I started it" is the plugin's to keep. "Cancel it" is main's: it cancels the job and takes the project's level back,
 * and the plugin reads that from main's record. Nothing here says that the job is cancelled: Slurm says how it ended.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { $hpcConnection } from '../managed/hpc-connection'
import { HPC_JOBS } from '../managed/hpc-jobs-section'

import { refusalWords } from './backlog-words'
import { endedWords, folderWords, FOREIGN_TEXT, sinceRow, sizeWords } from './foreign-words'
import { Row } from './next-run'
import { answerAsk, cancelForeign } from './store'
import { refreshAnswered } from './summary'
import { cancelRefusal, NEEDS_YOU_TEXT, TICKET_TEXT } from './words'
import { asksWhose, type ForeignJob, isBeingCancelled, type WorkItem } from './work-types'

/** The plugin's id of "I started it". */
export const FOREIGN_MINE = 'mine'

/** The job is not the user's. One that had ended meanwhile is no failure: the ticket then says so. */
async function disown(item: WorkItem, job: ForeignJob): Promise<void> {
  const answer = await cancelForeign(job.token)
  const refusal = answer.status === 'already_ended' || answer.status === 'not_found' ? null : cancelRefusal(answer)

  await refreshAnswered(item.project_id)

  if (refusal) {
    throw new Error(refusal)
  }
}

const Failure = ({ children }: { children: string }) => (
  <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
    {children}
  </p>
)

/** Its two answers. `main`: the first one is the page's main button. */
export function ForeignAnswers({
  busy = false,
  item,
  job,
  main = false,
  onMine
}: {
  busy?: boolean
  item: WorkItem
  job: ForeignJob
  main?: boolean
  onMine: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const size = main ? 'default' : 'sm'
  const over = job.state === 'ended'
  const other = over ? FOREIGN_TEXT.notMine : FOREIGN_TEXT.cancel

  // There is nothing left to cancel, so there is nothing to warn of.
  const sayNotMine = async () => {
    setSending(true)
    setFailure(null)

    try {
      await disown(item, job)
    } catch (error) {
      setFailure((error as Error).message)
    }

    setSending(false)
  }

  return (
    <>
      <Button
        aria-label={NEEDS_YOU_TEXT.label(FOREIGN_TEXT.mine, item.title)}
        disabled={busy || sending}
        onClick={onMine}
        size={size}
        type="button"
        variant={main ? 'default' : 'outline'}
      >
        {FOREIGN_TEXT.mine}
      </Button>
      <Button
        aria-label={NEEDS_YOU_TEXT.label(other, item.title)}
        disabled={busy || sending}
        onClick={() => (over ? void sayNotMine() : setAsking(true))}
        size={size}
        type="button"
        variant="outline"
      >
        {other}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
      <ConfirmDialog
        busyLabel={HPC_JOBS.cancelling}
        cancelLabel={HPC_JOBS.cancelKeep}
        confirmLabel={HPC_JOBS.cancelConfirm}
        description={[job.state === 'ended' ? '' : FOREIGN_TEXT.confirm[job.state], job.tasks === null ? '' : FOREIGN_TEXT.array, FOREIGN_TEXT.thenAsks]
          .filter(Boolean)
          .join(' ')}
        destructive
        dismissOnConfirm
        onClose={() => setAsking(false)}
        onConfirm={() => disown(item, job)}
        open={asking}
        title={FOREIGN_TEXT.title(job.job_id)}
      />
    </>
  )
}

/** What became of it, once the user has answered. "I started it" is said above, with its Undo. */
const afterWords = (item: WorkItem, job: ForeignJob): null | string =>
  isBeingCancelled(item)
    ? FOREIGN_TEXT.cancelling
    : job.cancel === 'over'
      ? FOREIGN_TEXT.over
      : job.cancel === 'cancelled' && job.state === 'ended'
        ? FOREIGN_TEXT.ended(endedWords(job))
        : null

const STATES: Readonly<Record<'running' | 'waiting', string>> = { running: 'Running', waiting: 'Waiting in the queue' }

/** The part at the right of the ticket. */
export function ForeignJobPart({ item, job }: { item: WorkItem; job: ForeignJob }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { username } = useStore($hpcConnection)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)
  const asks = asksWhose(item)
  const after = afterWords(item, job)
  const since = sinceRow(job)

  // The button that had the focus is gone.
  useEffect(() => {
    if (document.activeElement === document.body) {
      heading.current?.focus()
    }
  }, [asks])

  const mine = async () => {
    setBusy(true)
    setFailure(null)

    try {
      await answerAsk(item, item.ask!.id, FOREIGN_MINE)
    } catch (error) {
      setFailure(refusalWords(error))
    }

    setBusy(false)
  }

  return (
    <section
      aria-labelledby="athena-ticket-foreign"
      className="grid min-w-0 content-start gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-ticket-foreign"
    >
      <h2 className="text-section text-foreground outline-none" id="athena-ticket-foreign" ref={heading} tabIndex={-1}>
        {asks ? item.ask?.question : FOREIGN_TEXT.theJob}
      </h2>
      <dl className="m-0 border-t border-(--ui-stroke-tertiary)">
        <Row label={FOREIGN_TEXT.job}>{[job.name, job.job_id].filter(Boolean).join(', ')}</Row>
        <Row label={TICKET_TEXT.runsOn}>{TICKET_TEXT.runsOnAs(username)}</Row>
        <Row label={TICKET_TEXT.folder} mono>
          {folderWords(job.folder)}
        </Row>
        {job.partition ? <Row label={TICKET_TEXT.partition}>{job.partition}</Row> : null}
        <Row label={TICKET_TEXT.asksFor}>{sizeWords(job)}</Row>
        <Row label={since.label}>{since.time}</Row>
        <Row label={FOREIGN_TEXT.state}>{job.state === 'ended' ? endedWords(job) : STATES[job.state]}</Row>
      </dl>
      {/* Always there, so that what appears in it is read aloud. */}
      <p className={after ? 'text-body text-pretty text-(--ui-text-secondary)' : 'sr-only'} role="status">
        {after}
      </p>
      {asks ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <ForeignAnswers busy={busy} item={item} job={job} main onMine={() => void mine()} />
            {failure ? <Failure>{failure}</Failure> : null}
          </div>
          <p className="text-label text-pretty text-(--ui-text-tertiary)">{FOREIGN_TEXT.hint}</p>
        </>
      ) : null}
    </section>
  )
}
