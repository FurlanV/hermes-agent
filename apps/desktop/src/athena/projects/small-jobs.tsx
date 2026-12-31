/**
 * The jobs Athena starts without asking (F39 slice 17), where the user sees them:
 *
 * - `SmallJobs`: under the level on the Compute tab. The limits, what is left of them, what is not covered, and each job
 *   that ran in the project without a question, with Cancel.
 * - `useSmallStart` and `SmallStart`: on a plan's page, before Start. The script of the slice, open, with what Start lets
 *   Athena do with it. Start allows it only while it is there.
 * - `NotAsked`: beside a job that nobody was asked about.
 */

import { useStore } from '@nanostores/react'
import { useState } from 'react'
import { useSearchParams } from 'react-router'

import type { SmallJobLimits, SmallJobRan } from '../../../electron/athena/project-small-job-types'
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
import { leftWords, limitsWords, SMALL_STOPPED, SMALL_TEXT } from './small-words'
import { $projectRuns, useProjectWork } from './store'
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

function Ran({ job, title }: { job: SmallJobRan; title: string }) {
  const [, setParams] = useSearchParams()
  const [cancelled, setCancelled] = useState(false)
  const run = asRun(job)
  const { look, state } = stateOf(run, undefined, Date.now())
  const goes = !cancelled && job.jobId !== null && (run.state === 'submitted' || run.state === 'running')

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
          {[job.jobId ? `Job ${job.jobId}` : '', worstRowWords(jobValues(job.values)), startedWords(job.at)].filter(Boolean).join(', ')}
        </span>
        <span className="text-(--ui-text-secondary)">
          <JobStateMark look={look} text={cancelled ? 'Being cancelled' : state} />
        </span>
      </div>
      {goes ? (
        <CancelJob label={SMALL_TEXT.cancelOf(title)} onCancelled={() => setCancelled(true)} run={run} size="sm" />
      ) : null}
    </li>
  )
}

/** Under the level. While the project is at another level, only what ran is there. */
export function SmallJobs({ projectId }: { projectId: string }) {
  const { view: level } = useProjectLevel(projectId)
  const { failed, view } = useSmallJobs(projectId, `${level?.level} ${Boolean(level?.problem)}`)
  const { items } = useProjectWork(projectId)
  const small = level?.level === 'small'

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

  const titleOf = (job: SmallJobRan) => items?.find(({ id }) => id === job.item)?.title ?? 'A ticket'

  return (
    <div className="mt-3 mb-4 grid gap-2 text-label" data-testid="athena-small-jobs">
      {small ? (
        <>
          <p className="text-pretty text-(--ui-text-secondary)">{limitsWords(view.limits)}</p>
          <p className="text-pretty text-(--ui-text-secondary)">{SMALL_TEXT.when}</p>
          <p className="text-pretty text-(--status-warning)">{SMALL_TEXT.uncovered}</p>
        </>
      ) : null}
      {small && view.stopped ? (
        <p className="text-pretty text-(--status-warning)" role="status">
          {SMALL_STOPPED[view.stopped]}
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
            <Ran job={job} key={job.token} title={titleOf(job)} />
          ))}
        </ul>
      ) : (
        <p className="text-(--ui-text-tertiary)">{SMALL_TEXT.none}</p>
      )}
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
  limits: SmallJobLimits
  shown: ShownScript
  slice: PlanSlice
}

/** The script is the one the plan was made with. */
const PLANNED: ReadonlySet<ShownScript['state']> = new Set(['approved', 'planned', 'unconfirmed'])

/**
 * The slice that Start would start, when its job may go without another question; null when it would be asked for all the
 * same. `slice` null: nothing starts here.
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

  // Another script than the plan's is one main asks about. With this one on the screen, Start approves it.
  return may && shown && PLANNED.has(shown.state) && !shown.copiesTo ? { limits: view!.limits, shown, slice: may } : null
}

/** The id of the words that say what Start does. The button names them. */
export const SMALL_START_WORDS = 'athena-small-start-words'

export function SmallStart({ start: { limits, shown, slice } }: { start: SmallStartShown }) {
  return (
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
      <ScriptShown opened shown={shown} />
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
