/**
 * The jobs Athena starts without asking (F39 slice 17), where the user sees them:
 *
 * - `SmallJobs`: under the level on the Compute tab. The limits, what is left of them, what is not covered, and each job
 *   that ran in the project without a question, with Cancel, and "Cancel all" while more than one goes.
 * - `useSmallStart` and `SmallStart`: on a plan's page, before Start. The script of the slice, open, with what Start lets
 *   Athena do with it. Start submits the job only while it is there, says so on the button, and takes no press in the first
 *   half second after it appeared (`useJustShown`): that press was meant for the page of before.
 * - `NotAsked`: beside a job that nobody was asked about.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import type { SmallJobLimits, SmallJobRan, SmallJobWhy } from '../../../electron/athena/project-small-job-types'
import { scriptAsks } from '../../../electron/athena/project-small-script'
import { HPC_JOBS } from '../managed/hpc-jobs-section'
import { JobStateMark } from '../managed/job-state-mark'

import { CancelJob } from './cancel-job'
import { stateOf, worstRowWords } from './compute-words'
import { $smallJobsOn } from './gate'
import { useProjectLevel } from './level'
import type { Plan, PlanSlice } from './plan-store'
import { ScriptShown } from './script-shown'
import { scriptAsk, type ShownScript } from './slice-store'
import { useShownScript } from './slice-submit'
import { useSmallJobs } from './small-store'
import { leftWords, limitsWords, linesWords, SMALL_TEXT, SMALL_WHY, stoppedWords } from './small-words'
import { $projectRuns, cancelRun, useProjectWork } from './store'
import { cancelRefusal } from './words'
import { jobValues, type WorkItem, type WorkRun } from './work-types'

const asRun = ({ at, end, jobId, slice, state, token, values }: SmallJobRan): WorkRun => ({
  asked_for: values,
  end_state: end,
  ended_at: null,
  job_id: jobId,
  place: 'hpc',
  previous: null,
  slice_id: slice,
  state,
  submitted_at: Date.parse(at) / 1000 || null,
  token,
  used: true
})

/** "31 Dec, 10:20" */
const startedWords = (at: string): string =>
  new Date(at).toLocaleString(undefined, { day: 'numeric', hour: '2-digit', minute: '2-digit', month: 'short' })

/** Whether it can be cancelled. */
const goes = ({ jobId, state }: SmallJobRan): boolean => jobId !== null && (state === 'submitted' || state === 'running')

function Ran({ cancelled, job, onCancelled, title }: { cancelled: boolean; job: SmallJobRan; onCancelled: () => void; title: string }) {
  const [, setParams] = useSearchParams()
  const run = asRun(job)
  const values = jobValues(job.values)
  const { look, state } = stateOf(run, undefined, Date.now())

  const openTicket = () =>
    setParams(now => {
      const next = new URLSearchParams(now)

      next.set('item', job.item)

      return next
    })

  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-(--ui-stroke-tertiary) py-2.5 text-label"
      data-testid="athena-small-job"
    >
      <div className="grid min-w-0 gap-0.5">
        <button
          className="cursor-pointer text-left font-medium break-words text-foreground outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={openTicket}
          type="button"
        >
          {title}
        </button>
        <span className="text-(--ui-text-tertiary)">
          {[job.jobId ? `Job ${job.jobId}` : '', values && worstRowWords(values), startedWords(job.at)].filter(Boolean).join(', ')}
        </span>
        <span className="text-(--ui-text-secondary)">
          <JobStateMark look={look} text={cancelled ? 'Being cancelled' : state} />
        </span>
      </div>
      {!cancelled && goes(job) ? (
        <CancelJob label={SMALL_TEXT.cancelOf(title)} onCancelled={onCancelled} run={run} size="sm" />
      ) : null}
    </li>
  )
}

/**
 * While more than one of `jobs` goes. Each is asked for, also when one before it was not cancelled. The question stays with
 * the jobs it was asked about: one that was not cancelled is said there.
 */
function CancelAll({ jobs, onCancelled }: { jobs: readonly SmallJobRan[]; onCancelled: (token: string) => void }) {
  const [asked, setAsked] = useState<readonly SmallJobRan[]>([])
  const [asking, setAsking] = useState(false)

  const ask = () => {
    setAsked(jobs)
    setAsking(true)
  }

  return (
    <>
      {jobs.length > 1 ? (
        <div>
          <Button onClick={ask} size="sm" type="button" variant="outline">
            {SMALL_TEXT.cancelAll(jobs.length)}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        busyLabel={HPC_JOBS.cancelling}
        cancelLabel={SMALL_TEXT.cancelAllKeep}
        confirmLabel={SMALL_TEXT.cancelAllConfirm}
        destructive
        doneLabel={HPC_JOBS.cancelDone}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          const refused: string[] = []

          for (const { jobId, token } of asked) {
            const refusal = cancelRefusal(await cancelRun(token))

            if (refusal) {
              refused.push(`${SMALL_TEXT.cancelFailed(jobId)}. ${refusal}`)
            } else {
              onCancelled(token)
            }
          }

          if (refused.length > 0) {
            throw new Error(refused.join(' '))
          }
        }}
        open={asking}
        title={SMALL_TEXT.cancelAllTitle(asked.length)}
      />
    </>
  )
}

/** Under the level. While the project is at another level, only what ran is there. */
export function SmallJobs({ projectId }: { projectId: string }) {
  const { view: level } = useProjectLevel(projectId)
  const { failed, view } = useSmallJobs(projectId, `${level?.level} ${Boolean(level?.problem)}`)
  const { items } = useProjectWork(projectId)
  const [cancelled, setCancelled] = useState<ReadonlySet<string>>(new Set())
  const small = level?.level === 'small'
  const wasCancelled = (token: string) => setCancelled(before => new Set(before).add(token))

  if (failed && small) {
    return (
      <p className="mt-2 text-label text-(--ui-text-secondary)" role="alert">
        {SMALL_TEXT.failed}
      </p>
    )
  }

  if (!view || (!small && view.jobs.length === 0)) {
    return null
  }

  const going = view.jobs.filter(job => goes(job) && !cancelled.has(job.token))
  const titleOf = (job: SmallJobRan) => items?.find(({ id }) => id === job.item)?.title ?? 'A ticket'

  return (
    <div className="mt-3 mb-4 grid gap-2 text-label" data-testid="athena-small-jobs">
      {small ? (
        <>
          <p className="text-pretty text-(--ui-text-secondary)">{limitsWords(view.limits)}</p>
          <p className="text-pretty text-(--ui-text-secondary)">{SMALL_TEXT.when}</p>
          <p className="text-pretty text-(--ui-text-secondary)">{SMALL_TEXT.setup}</p>
          <p className="text-pretty text-(--status-warning)">{SMALL_TEXT.uncovered}</p>
        </>
      ) : null}
      {small && view.stopped ? (
        <p className="text-pretty text-(--status-warning)" role="status">
          {stoppedWords(view)}
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 className="text-body font-medium text-foreground" id="athena-small-jobs">
          {SMALL_TEXT.ran}
        </h3>
        {small && !view.stopped ? <span className="text-(--ui-text-tertiary)">{leftWords(view.left)}</span> : null}
      </div>
      {view.jobs.length > 0 ? (
        <ul aria-labelledby="athena-small-jobs" className="max-h-96 overflow-y-auto border-t border-(--ui-stroke-tertiary)">
          {view.jobs.map(job => (
            <Ran
              cancelled={cancelled.has(job.token)}
              job={job}
              key={job.token}
              onCancelled={() => wasCancelled(job.token)}
              title={titleOf(job)}
            />
          ))}
        </ul>
      ) : (
        <p className="text-(--ui-text-tertiary)">{SMALL_TEXT.none}</p>
      )}
      <CancelAll jobs={going} onCancelled={wasCancelled} />
    </div>
  )
}

// ── Before a start ──────────────────────────────────────────────────────────

const fits = ({ worst }: PlanSlice, { cpus, memoryMb, minutes }: SmallJobLimits): boolean =>
  [
    [worst.minutes, minutes],
    [worst.cpus, cpus],
    [worst.memory_mb, memoryMb]
  ].every(([value, most]) => typeof value === 'number' && value > 0 && value <= most!) && worst.gpus === 0

export interface SmallStartShown {
  /** Main would ask for this script: Start leads to the form. */
  asks: null | SmallJobWhy
  limits: SmallJobLimits
  shown: ShownScript
  slice: PlanSlice
}

/** The user approved this script by main's own record, or approves it with this Start. */
const PLANNED: ReadonlySet<ShownScript['state']> = new Set(['approved', 'planned'])

/**
 * The slice that Start would start, when its job may go without another question; null when it would be asked for all the
 * same. When only the words of its script are in the way, `asks` says so. `slice` null: nothing starts here.
 */
export function useSmallStart(item: WorkItem, plan: Plan, slice: null | PlanSlice): null | SmallStartShown {
  const on = useStore($smallJobsOn)
  const { view: level } = useProjectLevel(item.project_id)
  const { view } = useSmallJobs(item.project_id, level?.level)

  const may =
    on && level?.level === 'small' && !level.paused && view && !view.stopped && view.left.now > 0 && view.left.today > 0 &&
    plan.blocks.length === 0 && slice?.place === 'hpc' && slice.how === 'job' && slice.script && !slice.work?.run && fits(slice, view.limits)
      ? slice
      : null

  const { shown } = useShownScript(may ? scriptAsk(item, may) : null)

  // Any other script goes to the form: one main cannot confirm too, which may have changed since the user approved it.
  return may && shown && PLANNED.has(shown.state) && !shown.copiesTo
    ? { asks: scriptAsks(shown.text), limits: view!.limits, shown, slice: may }
    : null
}

/** For how long after it appeared Start takes no press, in milliseconds. */
export const SMALL_START_WAIT_MS = 500

/** Whether what Start submits appeared, or changed, just now. */
export function useJustShown(start: null | SmallStartShown): boolean {
  const [seen, setSeen] = useState('')
  const what = start ? `${start.slice.id} ${start.shown.sha256}` : ''

  useEffect(() => {
    const timer = setTimeout(() => setSeen(what), SMALL_START_WAIT_MS)

    return () => {
      clearTimeout(timer)
      setSeen('')
    }
  }, [what])

  return seen !== what
}

/** The id of the words that say what Start does. The button names them. */
export const SMALL_START_WORDS = 'athena-small-start-words'

export function SmallStart({ start: { asks, limits, shown, slice } }: { start: SmallStartShown }) {
  return asks ? (
    <p className="max-w-prose text-label text-pretty text-(--status-warning)" data-testid="athena-small-start-asks">
      {SMALL_WHY[asks]}
    </p>
  ) : (
    <section
      aria-labelledby="athena-small-start"
      className="grid min-w-0 gap-3 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-small-start"
    >
      <h2 className="text-section text-foreground" id="athena-small-start">
        {SMALL_TEXT.startTitle(slice.position)}
      </h2>
      <p className="max-w-prose text-body text-pretty text-(--ui-text-secondary)" id={SMALL_START_WORDS}>
        {`This project runs small jobs. When you press Start, Athena submits this script once, without the form. ${limitsWords(limits)} When something is different by then, it asks you.`}
      </p>
      <p className="max-w-prose text-body text-pretty text-(--ui-text-secondary)">{SMALL_TEXT.setup}</p>
      <ScriptShown opened shown={shown} />
      <p className="text-label text-(--ui-text-secondary)" data-testid="athena-small-lines">
        {linesWords(shown.text)}
      </p>
      <p className="max-w-prose text-label text-pretty text-(--status-warning)">{SMALL_TEXT.uncovered}</p>
    </section>
  )
}

/** By main's record of the run. */
export function NotAsked({ token }: { token: null | string | undefined }) {
  const run = useStore($projectRuns).get(token ?? '')

  return run?.asked === false ? (
    <p className="text-label text-(--ui-text-tertiary)" data-testid="athena-not-asked">
      {SMALL_TEXT.notAsked}
    </p>
  ) : null
}
