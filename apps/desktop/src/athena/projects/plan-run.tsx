/**
 * A plan that runs (F39 slice 11), on its page: Start and Stop, "Stop for my check after each slice", and under the
 * slices the one at hand. That is, in turn: its job to submit, the chat that works on it, its job that runs, and what it
 * made beside its test, with the user's word on it.
 *
 * Start names the version by its hash, so a version that was not approved yet is approved by it. The plugin checks what a
 * start needs and says why it did not; main sends the job. Nothing here permits anything.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { EXPEDITION_TEXT, jobPlace } from './expedition-job'
import { $planningOn } from './gate'
import { usePause } from './pause'
import { Failure, useAct } from './plan-part'
import type { Plan, PlanSlice } from './plan-store'
import { RefusalNote } from './refusal'
import { openSliceChat } from './slice-chats'
import { SliceResultPart } from './slice-result'
import {
  checkSlice,
  endAtSlice,
  jobOf,
  nextSlice,
  setPace,
  type ShownScript,
  sliceAtHand,
  sliceReady,
  type Started,
  startSlice,
  stopSlice,
  waitsForSubmit
} from './slice-store'
import { hasWays, SliceSubmit } from './slice-submit'
import { changedWords, SLICE_TEXT, startRefusal } from './slice-words'
import { NotAsked, SMALL_START_WORDS, type SmallStartShown, useJustShown } from './small-jobs'
import { $smallStarts, startSmallSlice } from './small-store'
import { SMALL_TEXT } from './small-words'
import { itemNow } from './store'
import { TICKET_TEXT } from './words'
import type { WorkItem } from './work-types'

/** The plan that counts, and the ticket of it, while the user may run it. */
export interface Running {
  item: WorkItem
  /** Whether the project is paused: nothing starts. */
  paused: boolean
  plan: Plan
}

const OVER = new Set(['decided_against', 'done', 'dropped', 'merged', 'planning'])

/** Null: this version does not run, or row F39c is off. */
export function useRunning(item: WorkItem, plan: Plan): null | Running {
  const on = useStore($planningOn)
  const paused = usePause(item.project_id) !== null
  const counts = plan.id === item.plan?.id && !item.plan.now && (plan.status === 'approved' || plan.status === 'in_review')

  return on && counts ? { item, paused, plan } : null
}

/** One start on its way, and why the last one did not happen. */
export function useStart(item: WorkItem): {
  busy: boolean
  failure: ReactNode
  /** `script`: the one on the screen, which main may then submit without the form (slice 17). */
  start: (plan: Plan, slice: PlanSlice, script?: ShownScript) => Promise<void>
} {
  const { busy, failure, run } = useAct()
  const [answer, setAnswer] = useState<null | Started>(null)

  const start = async (plan: Plan, slice: PlanSlice, script?: ShownScript) => {
    setAnswer(null)

    await run(async () => {
      const started = await (script ? startSmallSlice(itemNow(item), plan, slice, script) : startSlice(itemNow(item), plan, slice))

      setAnswer(started)

      if (started.status === 'started' && started.how === 'chat') {
        await openSliceChat(item, started.plan, started.plan.slices.find(({ id }) => id === slice.id) ?? slice)
      }
    })
  }

  return {
    busy,
    failure: failure ? (
      <Failure>{failure}</Failure>
    ) : answer?.status === 'refused' ? (
      <RefusalNote words={startRefusal(answer.refusal, jobPlace(answer))} />
    ) : answer?.status === 'changed' ? (
      <Failure>{changedWords(answer.changed)}</Failure>
    ) : null,
    start
  }
}

/** The switch. What it does while it is off is said beside it. */
function Pace({ item, plan }: Running) {
  const id = useId()
  const { busy, failure, run } = useAct()

  return (
    <div className="grid max-w-prose gap-1">
      <label className="flex items-center gap-2 text-label text-(--ui-text-secondary)" htmlFor={id}>
        <Checkbox
          aria-describedby={plan.stops ? undefined : `${id}-off`}
          checked={plan.stops}
          disabled={busy}
          id={id}
          onCheckedChange={value => void run(async () => void (await setPace(item, value === true)))}
        />
        {SLICE_TEXT.stops}
      </label>
      {plan.stops ? null : (
        <p className="text-label text-(--ui-text-tertiary)" id={`${id}-off`}>
          {SLICE_TEXT.judgeOff}
        </p>
      )}
      {failure ? <Failure>{failure}</Failure> : null}
    </div>
  )
}

/** A slice with a job stops after a question: the job is cancelled. */
function Stop({ item, slice }: { item: WorkItem; slice: PlanSlice }) {
  const [asking, setAsking] = useState(false)
  const { busy, failure, run } = useAct()

  return (
    <>
      <Button
        disabled={busy}
        onClick={() => (jobOf(slice) ? setAsking(true) : void run(() => stopSlice(item, slice)))}
        type="button"
        variant="outline"
      >
        {SLICE_TEXT.stop}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
      <ConfirmDialog
        cancelLabel={SLICE_TEXT.stopKeep}
        confirmLabel={SLICE_TEXT.stopConfirm}
        description={SLICE_TEXT.stopJob}
        destructive
        doneLabel={SLICE_TEXT.stopped}
        onClose={() => setAsking(false)}
        onConfirm={() => stopSlice(itemNow(item), slice)}
        open={asking}
        title={SLICE_TEXT.stopTitle(slice.position)}
      />
    </>
  )
}

/** The slice that the button beside the title starts; null while there is none. */
export function startable({ item, plan }: Running): null | PlanSlice {
  const next = sliceAtHand(plan) ? null : nextSlice(plan)

  // One that did not work, or was stopped, goes on by one of the three choices beside its result.
  return next?.status === 'waiting' && !OVER.has(item.status) ? next : null
}

/** What is beside the title. `small`: the script on the page that Start lets Athena submit. `answer`: Approve and Reject, while the version waits for them. */
export function RunBar({ children, running, small }: { children?: ReactNode; running: Running; small: null | SmallStartShown }) {
  const { item, paused, plan } = running
  const { busy, failure, start } = useStart(item)
  const now = sliceAtHand(plan)
  const starts = startable(running)
  const goesOn = now ?? nextSlice(plan)
  const submits = small?.asks === null && small.slice.id === starts?.id ? small : null
  const justShown = useJustShown(submits)

  return goesOn && !OVER.has(item.status) ? (
    <div className="grid min-w-0 flex-[1_1_20rem] gap-3 @min-[44rem]/ticket:max-w-lg @min-[44rem]/ticket:justify-items-end">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 @min-[44rem]/ticket:justify-end">
        {plan.slices.length > 1 ? <Pace {...running} /> : null}
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {starts ? (
            <Button
              aria-describedby={submits ? SMALL_START_WORDS : undefined}
              disabled={busy || paused || plan.blocks.length > 0}
              onClick={() => (submits && justShown ? undefined : void start(plan, starts, submits?.shown))}
              type="button"
            >
              {busy ? SLICE_TEXT.starting : submits ? SLICE_TEXT.startSubmits(starts.position) : SLICE_TEXT.start(starts.position)}
            </Button>
          ) : null}
          {now ? <Stop item={item} slice={now} /> : null}
        </div>
      </div>
      {failure}
    </div>
  ) : null
}

/** The user's word on a result, in the slice's row. */
export function Check({ item, last, slice }: { item: WorkItem; last: boolean; slice: PlanSlice }) {
  const { busy, failure, run } = useAct()
  const say = (passed: boolean) => void run(async () => void (await checkSlice(item, slice, passed)))

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {slice.status === 'checking' ? (
        <Button disabled={busy} onClick={() => say(true)} size="sm" type="button">
          {last ? SLICE_TEXT.checkLast : SLICE_TEXT.check}
        </Button>
      ) : null}
      <Button disabled={busy} onClick={() => say(false)} size="sm" type="button" variant="ghost">
        {SLICE_TEXT.no}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
    </div>
  )
}

/** A slice that did not work, or that was stopped. */
function Choices({ item, onChange, paused, plan, slice }: Running & { onChange: () => void; slice: PlanSlice }) {
  const { busy, failure, start } = useStart(item)
  const end = useAct()

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="athena-slice-choices">
      <Button
        disabled={busy || paused}
        onClick={() => void start(plan, slice)}
        type="button"
        // With a fix under it, the Submit of the fix is the first thing to press.
        variant={hasWays(item, slice) ? 'outline' : 'default'}
      >
        {busy ? SLICE_TEXT.starting : SLICE_TEXT.rerun}
      </Button>
      <Button disabled={busy} onClick={onChange} type="button" variant="outline">
        {SLICE_TEXT.changePlan}
      </Button>
      {item.status === 'needs_you' ? (
        <Button
          disabled={busy || end.busy}
          onClick={() => void end.run(async () => void (await endAtSlice(item, slice)))}
          type="button"
          variant="ghost"
        >
          {SLICE_TEXT.end}
        </Button>
      ) : null}
      {failure}
      {end.failure ? <Failure>{end.failure}</Failure> : null}
    </div>
  )
}

/** While Athena works on it. */
function AtWork({ item, plan, slice }: { item: WorkItem; plan: Plan; slice: PlanSlice }) {
  const { busy, failure, run } = useAct()
  const { work } = slice
  const job = work?.run && work.run.state !== 'ended' && work.run.state !== 'not_submitted' ? work.run : null

  const words = job
    ? job.state === 'intended'
      ? slice.place === 'expedition'
        ? EXPEDITION_TEXT.checking
        : TICKET_TEXT.checkingWhy
      : job.state === 'unknown'
        ? slice.place === 'expedition'
          ? EXPEDITION_TEXT.unknownWhy
          : TICKET_TEXT.unknownWhy
        : `${job.state === 'running' ? TICKET_TEXT.runningNow : TICKET_TEXT.queued}${job.job_id ? ` It is job ${job.job_id}.` : ''}`
    : SLICE_TEXT.inChat

  return (
    <section
      aria-label={SLICE_TEXT.jobOf(slice.position)}
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-(--ui-bg-quinary) px-5 py-4"
      data-testid="athena-slice-at-work"
    >
      <div className="grid min-w-0 gap-0.5">
        <p className="text-body break-words text-(--ui-text-secondary)" role="status">
          {words}
        </p>
        {job ? <NotAsked token={job.token} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!job || work?.chat ? (
          <Button onClick={() => void openSliceChat(item, plan, slice)} type="button" variant="outline">
            {SLICE_TEXT.openChat}
          </Button>
        ) : null}
        {!job && slice.place === 'laptop' && slice.status === 'running' ? (
          <Button
            disabled={busy}
            onClick={() => void run(async () => void (await sliceReady(item, slice)))}
            type="button"
            variant="ghost"
          >
            {SLICE_TEXT.ready}
          </Button>
        ) : null}
      </div>
      {failure ? <Failure>{failure}</Failure> : null}
    </section>
  )
}

/** The slice whose part is under the table: the one the user chose, the one at hand, or the last that did something. */
export function shownSlice(plan: Plan, chosen: null | number): null | PlanSlice {
  const at = (position: null | number) => plan.slices.find(slice => slice.position === position && slice.work) ?? null

  return at(chosen) ?? sliceAtHand(plan) ?? plan.slices.filter(({ work }) => work).at(-1) ?? null
}

/** Under the slices. `onChange`: to where the plan is changed. `running` null: it is only read. */
export function SlicePart({
  onChange,
  project,
  running,
  slice
}: {
  onChange: () => void
  project: string
  running: null | Running
  slice: PlanSlice
}) {
  const over = slice.status === 'failed' || slice.status === 'stopped'

  // The form stays from before the start until its job is there: it is the same Submit.
  const sending = useStore($smallStarts)[slice.id] === 'sending'
  const submits = running && !running.paused && !sending && (waitsForSubmit(slice) || hasWays(running.item, slice))
  const next = running && nextSlice(running.plan)?.id === slice.id

  return (
    <div className="grid gap-4">
      {slice.work && slice.status !== 'starting' && slice.status !== 'running' ? (
        <SliceResultPart project={project} slice={slice}>
          <NotAsked token={slice.work.run?.token} />
          {running && over && next ? <Choices {...running} onChange={onChange} slice={slice} /> : null}
        </SliceResultPart>
      ) : null}
      {submits ? <SliceSubmit item={running.item} key={slice.id} plan={running.plan} slice={slice} /> : null}
      {sending && waitsForSubmit(slice) ? (
        <p className="text-body text-(--ui-text-secondary)" role="status">
          {SMALL_TEXT.sending}
        </p>
      ) : null}
      {running && !waitsForSubmit(slice) && (slice.status === 'starting' || slice.status === 'running') ? (
        <AtWork item={running.item} plan={running.plan} slice={slice} />
      ) : null}
    </div>
  )
}

/** The choice of a slice in the table goes away when the plan goes on to another. */
export function useChosenSlice(plan: Plan): [null | number, (position: number) => void] {
  const [chosen, setChosen] = useState<null | number>(null)
  const now = sliceAtHand(plan)?.id ?? null

  useEffect(() => setChosen(null), [now, plan.id])

  return [chosen, setChosen]
}
