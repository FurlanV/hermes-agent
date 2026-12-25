/**
 * A job the agent started, as a card where the call is in the chat (F37 slice 20, row F37c; independent of the look).
 *
 * - The call's result names the job (job-calls.ts), and the card shows what was last read of it (job-records.ts):
 *   its name, where it runs, its number, state and time. A running job shows its time limit and no progress bar: the
 *   cluster does not know how much of the work is done. An array is one card that opens to its jobs.
 * - The card reads nothing by itself. It follows the reads there are already; Output, Cancel, Stop and "Read again"
 *   are the user's, and open the dialogs of the HPC and Expedition pages. Not connected, it says when it last knew.
 * - A failed job says why: the state and the exit code Slurm keeps, or the workbench's reason. Once the user has
 *   opened the output, its last line is there too. "Ask Athena to fix it" writes a message in the box and sends
 *   nothing.
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { type ReactNode, useId, useRef, useState } from 'react'

import { requestComposerInsert } from '@/app/chat/composer/focus'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { useAthenaLook } from '../look/look'

import { useCardInView } from './chat-jobs'
import { $expedition } from './expedition'
import {
  EXPEDITION_JOBS,
  EXPEDITION_VIEW_FAILURES,
  ExpeditionRunOutputDialog,
  expeditionStopFailure
} from './expedition-jobs-section'
import { $expeditionPageOn, expeditionPageReady } from './expedition-page'
import {
  $expeditionLevel,
  type ExpeditionViewRun,
  readExpeditionOutput,
  readExpeditionOverview,
  stopExpeditionRun
} from './expedition-view'
import { HpcJobCancelConfirm, HpcJobOutputDialog } from './hpc-jobs-section'
import { $hpcJobsReadable, $hpcJobsView } from './hpc-jobs-view'
import type { JobCall } from './job-calls'
import { fixMessage, JOB_CARD, type JobCardWords, jobCardWords, readWhen, taskNumber, taskTime } from './job-card-words'
import { $jobLastLines, hpcJobKey } from './job-output-seen'
import { $jobRecords, $jobsClock, jobIsCurrent } from './job-records'
import { JobStateMark, JobStateTag, slurmJobLook, slurmJobWord } from './job-state-mark'

/** Whether main may be asked about the workbench's runs. */
export const $expeditionReadable = computed(
  [$expeditionPageOn, $expedition],
  (on, state) => on && expeditionPageReady(state)
)

/** Have the workbench stop the run, then read it again; a refusal is thrown in words, for the dialog to show. */
async function stopRun(run: ExpeditionViewRun): Promise<void> {
  const failure = expeditionStopFailure(await stopExpeditionRun(run))

  void readExpeditionOverview(true)

  if (failure) {
    throw new Error(failure)
  }
}

/** Says a change of state once, to a screen reader: not the state the card was drawn with. */
function Announce({ name, state }: { name: string; state: string }) {
  const [seen, setSeen] = useState(state)
  const [said, setSaid] = useState('')

  if (seen !== state) {
    setSeen(state)
    setSaid(`${name}: ${state}`)
  }

  return (
    <span className="sr-only" role="status">
      {said}
    </span>
  )
}

/** The most jobs of an array the card lists; the failed ones are first. */
const SHOWN = 30

function Tasks({ id, words }: { id: string; words: JobCardWords }) {
  const more = words.tasks.length > SHOWN ? words.tasks.length - SHOWN : 0

  return (
    <ul className="mt-2.5 grid gap-1 border-t border-(--ui-stroke-tertiary) pt-2.5 text-label" id={id}>
      {words.tasks.slice(0, SHOWN).map(task => (
        <li className="flex items-center gap-2" key={task.id}>
          <span className="min-w-16 text-foreground tabular-nums">{taskNumber(task.id)}</span>
          <JobStateMark look={slurmJobLook(task.state)} text={slurmJobWord(task.state)} />
          <span className="text-(--ui-text-secondary)">{taskTime(task)}</span>
        </li>
      ))}
      {more > 0 ? <li className="text-(--ui-text-secondary)">{JOB_CARD.more(more)}</li> : null}
    </ul>
  )
}

export function JobCard({ before, call }: { before?: ReactNode; call: JobCall }) {
  const record = useStore($jobRecords)[call.key]
  const view = useStore($hpcJobsView)
  const hpcReadable = useStore($hpcJobsReadable)
  const expeditionReadable = useStore($expeditionReadable)
  const level = useStore($expeditionLevel)
  const lines = useStore($jobLastLines)

  useStore($jobsClock)

  const [open, setOpen] = useState(false)
  const [output, setOutput] = useState<null | string>(null)
  const [ending, setEnding] = useState(false)
  const [reading, setReading] = useState(false)
  const [readFailure, setReadFailure] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const tasksId = useId()

  useCardInView(root, call.key)

  const { run, where } = call
  const readable = where === 'hpc' ? hpcReadable : expeditionReadable
  const current = jobIsCurrent(call.key, record, { readable, view })
  const words = jobCardWords(call, record, useAthenaLook())
  const { failure, phase } = words
  const outputOf = failure?.task ?? call.id
  const lastLine = failure ? lines[where === 'hpc' ? hpcJobKey(outputOf) : call.key] : undefined

  const canEnd =
    readable && phase !== 'ended' && (where === 'hpc' || (level === 'full' && record?.state !== 'stopping'))

  // A job that waits has written nothing: the HPC page has no Output for it either.
  const hasOutput = readable && phase !== null && phase !== 'waiting'

  const asRead = [
    ...(record && !current ? [JOB_CARD.lastRead(readWhen(record.at))] : []),
    ...(readable ? [] : [JOB_CARD.notConnected[where]])
  ].join('. ')

  const readAgain = async (asked: ExpeditionViewRun) => {
    setReading(true)
    setReadFailure('')

    const result = await readExpeditionOutput(asked)

    setReading(false)

    if (result?.status !== 'run') {
      setReadFailure(EXPEDITION_VIEW_FAILURES[result?.status ?? 'no_answer'] ?? EXPEDITION_VIEW_FAILURES.no_answer)
    }
  }

  return (
    <div className="my-1 min-w-0" data-slot="athena-job">
      {before}
      <div
        aria-label={words.name}
        className="rounded-2xl border border-(--ui-stroke-tertiary) bg-(--ui-widget-surface-background) px-3.5 py-3 outline-hidden focus-visible:ring-2 focus-visible:ring-(--dt-ring)"
        data-athena-job-card={call.key}
        data-slot="athena-job-card"
        ref={root}
        role="group"
        tabIndex={-1}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-48 flex-1">
            <p className="text-body font-medium wrap-anywhere text-foreground" data-slot="athena-job-name">
              {words.name}
            </p>
            <p className="text-label text-(--ui-text-secondary)">{words.meta}</p>
            {asRead ? <p className="text-label text-(--ui-text-secondary)">{asRead}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5" data-slot="athena-job-acts">
            <JobStateTag look={words.look} text={words.state} />
            {words.tasks.length > 0 ? (
              <Button
                aria-controls={open ? tasksId : undefined}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                size="sm"
                variant="ghost"
              >
                {open ? JOB_CARD.hideJobs : JOB_CARD.showJobs}
              </Button>
            ) : null}
            {run && readable && !current && phase !== 'ended' ? (
              <Button loading={reading} onClick={() => void readAgain(run)} size="sm" variant="ghost">
                {JOB_CARD.readAgain}
              </Button>
            ) : null}
            {hasOutput && !failure ? (
              <Button onClick={() => setOutput(call.id)} size="sm" variant="ghost">
                {JOB_CARD.output}
              </Button>
            ) : null}
            {canEnd ? (
              <Button onClick={() => setEnding(true)} size="sm" variant="outline">
                {where === 'hpc' ? JOB_CARD.cancel : JOB_CARD.stop}
              </Button>
            ) : null}
          </div>
        </div>
        {readFailure ? (
          <p className="mt-2 text-label text-(--status-danger)" role="alert">
            {readFailure}
          </p>
        ) : null}
        {failure ? (
          <>
            {failure.why || lastLine ? (
              <div
                className="mt-2.5 grid gap-1 rounded-lg bg-(--ui-bg-quinary) px-3 py-2 text-label text-foreground"
                data-slot="athena-job-why"
              >
                {failure.why ? <p>{failure.why}</p> : null}
                {lastLine ? (
                  <p className="font-mono wrap-anywhere" title={JOB_CARD.lastLine}>
                    {lastLine}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="mt-2.5 flex flex-wrap gap-1.5" data-slot="athena-job-acts">
              <Button
                onClick={() =>
                  requestComposerInsert(fixMessage(call, words, lastLine), {
                    mode: 'block',
                    target:
                      root.current?.closest<HTMLElement>('[data-composer-target]')?.dataset.composerTarget ?? 'active'
                  })
                }
                size="sm"
              >
                {JOB_CARD.ask}
              </Button>
              {hasOutput ? (
                <Button onClick={() => setOutput(outputOf)} size="sm" variant="outline">
                  {JOB_CARD.fullOutput}
                </Button>
              ) : null}
            </div>
          </>
        ) : null}
        {open && words.tasks.length > 0 ? <Tasks id={tasksId} words={words} /> : null}
        <Announce name={words.name} state={words.state} />
      </div>
      {output !== null && where === 'hpc' ? (
        <HpcJobOutputDialog job={{ id: output, name: words.name }} onClose={() => setOutput(null)} />
      ) : null}
      {output !== null && run ? (
        <ExpeditionRunOutputDialog jobName={words.name} onClose={() => setOutput(null)} run={run} />
      ) : null}
      {where === 'hpc' ? (
        <HpcJobCancelConfirm
          job={{ array: call.tasks !== null, id: call.id, name: words.name }}
          onClose={() => setEnding(false)}
          open={ending}
        />
      ) : null}
      {run ? (
        <ConfirmDialog
          busyLabel={EXPEDITION_JOBS.stopping}
          cancelLabel={EXPEDITION_JOBS.stopKeep}
          confirmLabel={EXPEDITION_JOBS.stopConfirm}
          description={`${words.name}\n${EXPEDITION_JOBS.stopDescription}`}
          destructive
          doneLabel={EXPEDITION_JOBS.stopDone}
          onClose={() => setEnding(false)}
          onConfirm={() => stopRun(run)}
          open={ending}
          title={EXPEDITION_JOBS.stopTitle}
        />
      ) : null}
    </div>
  )
}
