/**
 * What a ticket shows of its plan away from the plan's own page (F39 slice 09): "Plan this", what is being read with
 * Stop, why there is none, and the way to the plan. On the ticket, in the Backlog tab and on the Overview.
 *
 * With row F39c off only a plan that exists shows, and only to be read.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'

import { PLAN_WRITE, planParams } from './address'
import { refusalWords } from './backlog-words'
import { jobPlace } from './expedition-job'
import { $planningOn } from './gate'
import { usePause } from './pause'
import { SentBefore, usePlanModel } from './plan-sent'
import { startPlan, stopPlan } from './plan-store'
import { nowWords, PLAN_TEXT, planLine, SENT_TEXT } from './plan-words'
import { RefusalNote } from './refusal'
import { openSliceChat } from './slice-chats'
import { startApproved, type Started } from './slice-store'
import { asksOfPlan, SLICE_TEXT, sliceName, startRefusal } from './slice-words'
import type { WorkItem } from './work-types'

/** One change on its way, and why the last one did not happen. */
export function useAct(): { busy: boolean; failure: null | string; run: (act: () => Promise<void>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<null | string>(null)

  const run = async (act: () => Promise<void>) => {
    setBusy(true)
    setFailure(null)

    try {
      await act()

      return true
    } catch (error) {
      setFailure(refusalWords(error))

      return false
    } finally {
      setBusy(false)
    }
  }

  return { busy, failure, run }
}

export const Failure = ({ children }: { children: ReactNode }) => (
  <p className="basis-full text-label break-words text-(--status-danger)" role="alert">
    {children}
  </p>
)

/** To the plan of a ticket, from any page of its project. `plan`: a version, or the form. */
export function useOpenPlan(): (ticket: string, plan?: number | string) => void {
  const [, setParams] = useSearchParams()

  return (ticket, plan) => setParams(now => planParams(now, ticket, plan))
}

/** Where the user may ask for a first plan. */
const canPlan = ({ kind, plan, status }: WorkItem): boolean =>
  kind === 'ticket' && (status === 'backlog' || status === 'later') && !plan?.version

/** Whether a list has a "Plan this", so that it says where that sends (`SendsNote`). */
export const somePlan = (items: readonly WorkItem[]): boolean => items.some(canPlan)

/** "Plan this" in a list. `note`: the id of the words that say where it sends. Null for a ticket that has a plan, that is being planned, or that is not there to be planned. */
export function PlanThis({ item, note }: { item: WorkItem; note?: string }) {
  const on = useStore($planningOn)
  const { busy, failure, run } = useAct()

  return on && canPlan(item) ? (
    <>
      <Button
        aria-describedby={note}
        aria-label={PLAN_TEXT.planThisOf(item.title)}
        disabled={busy}
        onClick={() => void run(() => startPlan(item))}
        size="sm"
        type="button"
        variant="outline"
      >
        {PLAN_TEXT.planThis}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
    </>
  ) : null
}

/** While one is being written. */
function StopPlan({ item }: { item: WorkItem }) {
  const on = useStore($planningOn)
  const { busy, failure, run } = useAct()

  return on && item.plan?.now ? (
    <>
      <Button
        aria-label={PLAN_TEXT.stopOf(item.title)}
        disabled={busy}
        onClick={() => void run(() => stopPlan(item))}
        size="sm"
        type="button"
        variant="outline"
      >
        {PLAN_TEXT.stop}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
    </>
  ) : null
}

function OpenPlan({ item, main = false }: { item: WorkItem; main?: boolean }) {
  const open = useOpenPlan()
  const label = main ? PLAN_TEXT.review : PLAN_TEXT.open

  return item.plan?.version ? (
    <Button
      aria-label={PLAN_TEXT.labelOf(label, item.title)}
      onClick={() => open(item.id)}
      size="sm"
      type="button"
      variant={main ? 'default' : 'outline'}
    >
      {label}
    </Button>
  ) : null
}

/**
 * Start of an approved plan from a list (slice 11). The plan's page opens with it: the job to submit is there, and so is
 * what the start needs and does not have. A version that was not approved is started where the user sees it.
 */
function StartPlan({ item }: { item: WorkItem }) {
  const on = useStore($planningOn)
  const paused = usePause(item.project_id)
  const open = useOpenPlan()
  const { busy, failure, run } = useAct()
  const [refusal, setRefusal] = useState<Extract<Started, { status: 'refused' }> | null>(null)
  const next = item.plan?.slices.find(({ status }) => status !== 'passed')

  const start = () =>
    run(async () => {
      setRefusal(null)

      const started = await startApproved(item)

      if (started?.status === 'refused') {
        setRefusal(started)

        return
      }

      open(item.id)

      if (started?.status === 'started' && started.how === 'chat') {
        await openSliceChat(item, started.plan, started.plan.slices.find(({ position }) => position === next?.position)!)
      }
    })

  return on && item.plan?.status === 'approved' && !item.plan.now && item.status === 'ready' && next?.status === 'waiting' ? (
    <>
      <Button
        aria-label={PLAN_TEXT.labelOf(SLICE_TEXT.start(next.position), item.title)}
        disabled={busy || paused !== null}
        onClick={() => void start()}
        size="sm"
        type="button"
      >
        {busy ? SLICE_TEXT.starting : SLICE_TEXT.start(next.position)}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
      {refusal ? (
        <div className="basis-full">
          <RefusalNote words={startRefusal(refusal.refusal, jobPlace(refusal))} />
        </div>
      ) : null}
    </>
  ) : null
}

/** What a row of the Backlog tab has for the ticket's plan. */
export const PlanActions = ({ item, note }: { item: WorkItem; note?: string }) => (
  <>
    <StopPlan item={item} />
    <StartPlan item={item} />
    <OpenPlan item={item} />
    {item.group === 'ready' ? <PlanThis item={item} note={note} /> : null}
  </>
)

/** What is being read now, with Stop. Said aloud as it changes. */
export function Planning({ item }: { item: WorkItem }) {
  const now = item.plan?.now

  return (
    <div className={now ? 'flex flex-wrap items-center gap-x-4 gap-y-2' : 'sr-only'}>
      <p className="min-w-0 text-body break-words text-(--ui-text-secondary)" data-testid="athena-plan-now" role="status">
        {now ? nowWords(now) : null}
      </p>
      <StopPlan item={item} />
    </div>
  )
}

/** Whether a ticket's page has the part about its plan. */
export const hasPlanPart = (item: WorkItem, on: boolean): boolean =>
  Boolean(item.plan?.version) || (on && (canPlan(item) || item.status === 'planning'))

/** The part of a ticket's page about its plan. */
export function PlanPart({ item }: { item: WorkItem }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const on = useStore($planningOn)
  const model = usePlanModel()
  const open = useOpenPlan()
  const { busy, failure, run } = useAct()
  const { plan } = item
  const writing = Boolean(plan?.now)
  const line = asksOfPlan(item) ? item.ask!.question : planLine(item)

  // The button that had the focus is gone.
  useEffect(() => {
    if (document.activeElement === document.body) {
      heading.current?.focus()
    }
  }, [writing])

  return (
    <section
      aria-labelledby="athena-ticket-plan"
      className="grid min-w-0 content-start gap-3 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-ticket-plan"
    >
      <h2 className="text-section text-foreground outline-none" id="athena-ticket-plan" ref={heading} tabIndex={-1}>
        {PLAN_TEXT.title}
      </h2>
      {line && !writing ? (
        <p className="text-body break-words text-(--ui-text-secondary)" role="status">
          {line}
        </p>
      ) : null}
      {plan?.failed && !writing ? <SentBefore failed={plan.failed} /> : null}
      <Planning item={item} />
      {plan?.version ? (
        <>
          <ol className="grid gap-1 text-label text-(--ui-text-secondary)">
            {plan.slices.map(slice => (
              <li className="break-words" key={slice.position}>
                {sliceName(slice)}
              </li>
            ))}
          </ol>
          <div>
            <OpenPlan item={item} main={on && (item.status === 'plan_review' || asksOfPlan(item))} />
          </div>
        </>
      ) : canPlan(item) ? (
        <>
          <p className="text-body text-(--ui-text-secondary)">{model ? PLAN_TEXT.what : `${PLAN_TEXT.noModel}.`}</p>
          {model ? (
            <p className="text-body break-words text-(--ui-text-secondary)" id="athena-ticket-plan-sends">
              {SENT_TEXT.plan(model)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {model ? (
              <Button
                aria-describedby="athena-ticket-plan-sends"
                disabled={busy}
                onClick={() => void run(() => startPlan(item))}
                type="button"
              >
                {plan?.failed ? PLAN_TEXT.tryAgain : PLAN_TEXT.planThis}
              </Button>
            ) : null}
            <Button onClick={() => open(item.id, PLAN_WRITE)} type="button" variant="outline">
              {PLAN_TEXT.writeYourself}
            </Button>
            {failure ? <Failure>{failure}</Failure> : null}
          </div>
          <p className="text-label text-(--ui-text-tertiary)">{model ? PLAN_TEXT.nothingRuns : PLAN_TEXT.noModelHint}</p>
        </>
      ) : null}
    </section>
  )
}
