/**
 * The plan of a ticket (F39 slice 09), at `/folder?id=<project>&item=<ticket>&plan=now`: its slices, the files it was
 * checked against, the one thing to settle, and a change in words. `plan=<number>` is one version, `plan=write` the form
 * for a version of the user's own (plan-form.tsx).
 *
 * The plugin writes and checks a plan, and says why it cannot be approved yet. Approve names the version by its hash:
 * what the user saw is what they approve. Nothing runs by it. Start is the approval too, and runs the first slice
 * (plan-run.tsx, slice 11).
 *
 * With row F39c off a plan can only be read.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CheckIcon } from '@/lib/icons'

import { PLAN_NOW, PLAN_PARAM, PLAN_WRITE } from './address'
import { $planningOn } from './gate'
import { Paused } from './pause'
import { PlanChecked } from './plan-checked'
import { PlanForm } from './plan-form'
import { Failure, Planning, PlanPart, useAct, useOpenPlan } from './plan-part'
import { RunBar, shownSlice, SlicePart, startable, useChosenSlice, useRunning } from './plan-run'
import { NextSendsNote, SentBefore } from './plan-sent'
import { PlanSlices } from './plan-slices'
import { approvePlan, type Plan, type PlanVersion, rejectPlan, revisePlan, usePlan } from './plan-store'
import { PLAN_TEXT, statusWords, versionWhy, versionWords } from './plan-words'
import { sliceAtHand } from './slice-store'
import { type Look, runWords } from './slice-words'
import { SmallStart, useSmallStart } from './small-jobs'
import { $planningModel } from './store'
import { LastAnswer } from './undo-answer'
import type { WorkItem } from './work-types'

const LINK = 'text-label text-primary hover:text-primary'

/** From where the plugin takes a next version. The last three: of a plan that was started, while nothing of it runs. */
const CHANGED_FROM = new Set(['backlog', 'needs_you', 'plan_review', 'ready', 'todo', 'working'])

/** What the user may do with the version on the page. */
interface May {
  /** Approve or reject it, and set its worst cases. */
  answer: boolean
  /** Ask for the next version, or write it. */
  change: boolean
  /** Have its files looked at again. */
  check: boolean
}

function mayDo(item: WorkItem, plan: Plan, on: boolean): May {
  const counts = on && plan.id === item.plan?.id && !item.plan.now

  return {
    answer: counts && plan.status === 'in_review' && item.status === 'plan_review',
    change: counts && CHANGED_FROM.has(item.status) && sliceAtHand(plan) === null,
    check: counts && (item.status === 'plan_review' || item.status === 'ready') && plan.status !== 'rejected'
  }
}

function Section({ children, id, title }: { children: ReactNode; id: string; title: string }) {
  return (
    <section aria-labelledby={id} className="grid content-start gap-2.5" data-testid={id}>
      <h2 className="min-h-6 border-b border-(--ui-stroke-tertiary) pb-2 text-section text-foreground" id={id}>
        {title}
      </h2>
      {children}
    </section>
  )
}

const Words = ({ words }: { words: readonly string[] }) => (
  <ul className="grid list-disc gap-1 pl-4 text-body break-words text-(--ui-text-secondary)">
    {words.map(text => (
      <li key={text}>{text}</li>
    ))}
  </ul>
)

/** Where the plan can be started from here, that is the main button, and an approval alone stands beside it. */
function Answer({ item, plan, starts }: { item: WorkItem; plan: Plan; starts: boolean }) {
  const { busy, failure, run } = useAct()

  return (
    <div className="flex flex-wrap items-center gap-2 @min-[44rem]/ticket:justify-end">
      <Button disabled={busy} onClick={() => void run(() => rejectPlan(item, plan))} type="button" variant="outline">
        {PLAN_TEXT.reject}
      </Button>
      <Button
        disabled={busy || plan.blocks.length > 0}
        onClick={() => void run(() => approvePlan(item, plan))}
        type="button"
        variant={starts ? 'outline' : 'default'}
      >
        {PLAN_TEXT.approve}
      </Button>
      {failure ? <Failure>{failure}</Failure> : null}
    </div>
  )
}

/** The question that is left, with the answer Athena took. Another answer is another version. */
function Settle({ change, item, plan }: { change: boolean; item: WorkItem; plan: Plan }) {
  const { busy, failure, run } = useAct()
  const model = useStore($planningModel)
  const { question, settled } = plan

  if (!question) {
    return settled ? (
      <Section id="athena-plan-settled" title={PLAN_TEXT.settled}>
        <p className="text-body break-words text-(--ui-text-secondary)">{PLAN_TEXT.chosen(settled)}</p>
      </Section>
    ) : null
  }

  return (
    <Section id="athena-plan-settle" title={PLAN_TEXT.settle}>
      {settled ? <p className="text-body break-words text-(--ui-text-secondary)">{PLAN_TEXT.chosen(settled)}</p> : null}
      <p className="text-body break-words text-foreground" id="athena-plan-question">
        {question.text}
      </p>
      <div aria-labelledby="athena-plan-question" className="flex flex-wrap gap-2" role="group">
        {question.options.map(option => {
          const taken = option === question.default

          return (
            <Button
              aria-pressed={taken}
              className="h-auto max-w-full whitespace-normal aria-pressed:ring-1 aria-pressed:ring-primary aria-pressed:ring-inset"
              disabled={busy || !change || !model}
              key={option}
              onClick={() => (taken ? undefined : void run(() => revisePlan(item, plan, { settled: option })))}
              type="button"
              variant="outline"
            >
              {taken ? <CheckIcon aria-hidden /> : null}
              {option}
            </Button>
          )
        })}
      </div>
      <p className="text-label break-words text-(--ui-text-tertiary)">{PLAN_TEXT.assumes(question.default)}</p>
      {change ? <NextSendsNote /> : null}
      {failure ? <Failure>{failure}</Failure> : null}
    </Section>
  )
}

/** A change in words, or by hand. `field`: the id of the field for the words. */
function Change({
  field: id,
  item,
  onText,
  plan,
  text
}: {
  field: string
  item: WorkItem
  onText: (text: string) => void
  plan: Plan
  text: string
}) {
  const model = useStore($planningModel)
  const open = useOpenPlan()
  const { busy, failure, run } = useAct()

  const revise = (event: FormEvent) => {
    event.preventDefault()

    if (!busy && text.trim()) {
      void run(() => revisePlan(item, plan, { asked: text.trim() }))
    }
  }

  return (
    <Section id="athena-plan-change" title={PLAN_TEXT.change}>
      {model ? (
        <form className="grid gap-1.5" onSubmit={revise}>
          <label className="text-label text-(--ui-text-secondary)" htmlFor={id}>
            {PLAN_TEXT.changeLabel}
          </label>
          <div className="flex items-center gap-2">
            <Input disabled={busy} id={id} maxLength={2000} onChange={event => onText(event.target.value)} value={text} />
            <Button disabled={busy || !text.trim()} type="submit" variant="outline">
              {PLAN_TEXT.revise}
            </Button>
          </div>
          <NextSendsNote />
        </form>
      ) : (
        <div className="text-body">
          <p className="text-(--ui-text-secondary)">{`${PLAN_TEXT.noModel}.`}</p>
          <p className="text-label text-(--ui-text-tertiary)">{PLAN_TEXT.noModelHint}</p>
        </div>
      )}
      {failure ? <Failure>{failure}</Failure> : null}
      <Button className={`${LINK} -ml-2 justify-self-start`} onClick={() => open(item.id, PLAN_WRITE)} size="xs" type="button" variant="ghost">
        {PLAN_TEXT.changeYourself}
      </Button>
    </Section>
  )
}

/** "Version 2. Earlier versions are kept.", with the way to each. */
function Versions({ item, plan, versions }: { item: WorkItem; plan: Plan; versions: readonly PlanVersion[] }) {
  const open = useOpenPlan()

  return (
    <section aria-label={PLAN_TEXT.versions} className="grid justify-items-start gap-1.5" data-testid="athena-plan-versions">
      <p className="text-label text-(--ui-text-tertiary)">{PLAN_TEXT.version(plan.version)}</p>
      {versions.length > 1 ? (
        <ul className="grid min-w-0 gap-1">
          {versions.map(version => {
            const why = versionWhy(version)

            return (
              <li className="min-w-0 text-label text-(--ui-text-secondary)" key={version.id}>
                <Button
                  aria-current={version.id === plan.id ? 'true' : undefined}
                  className="-ml-2 text-label text-primary hover:text-primary aria-[current=true]:text-foreground"
                  onClick={() => open(item.id, version.id === item.plan?.id ? PLAN_NOW : version.version)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {versionWords(version)}
                </Button>
                {why ? <p className="break-words">{why}</p> : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}

function FileLine({ plan: { file, file_state, places } }: { plan: Plan }) {
  return file ? (
    <p className="text-label break-words text-(--ui-text-tertiary)">
      {file_state === 'ok' ? (
        places.length > 0 ? (
          PLAN_TEXT.fileShort(file, places)
        ) : (
          PLAN_TEXT.fileOk(file)
        )
      ) : (
        <span className="text-(--status-warning)">
          {file_state === 'gone' ? PLAN_TEXT.fileGone(file) : PLAN_TEXT.fileChanged(file)}
        </span>
      )}
    </p>
  ) : null
}

/** What stands above the slices: why there is no Approve yet, and what else the checks found. */
function Notes({ may, plan }: { may: May; plan: Plan }) {
  // The same words as in the blocks need no second place.
  const problems = plan.problems
    .map(({ slice, words }) => `${slice ? `Slice ${slice}: ` : ''}${words}`)
    .filter(words => !may.answer || !plan.blocks.includes(words))

  return (
    <div className="mt-4 grid gap-4 empty:hidden">
      {may.answer && plan.blocks.length > 0 ? (
        <Section id="athena-plan-blocks" title={PLAN_TEXT.before}>
          <Words words={plan.blocks} />
        </Section>
      ) : null}
      {problems.length > 0 ? (
        <Section id="athena-plan-problems" title={PLAN_TEXT.found}>
          <Words words={problems} />
        </Section>
      ) : null}
    </div>
  )
}

const LOOKS: Readonly<Record<Look, string>> = {
  bad: 'text-(--status-danger)',
  good: 'text-(--status-success)',
  quiet: 'text-(--ui-text-secondary)',
  waiting: 'text-(--status-warning)'
}

function Head({
  children,
  item,
  look = 'quiet',
  words
}: {
  children?: ReactNode
  item: WorkItem
  look?: Look
  words: null | string
}) {
  const title = useRef<HTMLHeadingElement>(null)
  const [, setParams] = useSearchParams()

  useEffect(() => title.current?.focus(), [])

  // An answer takes its button away.
  useEffect(() => {
    if (document.activeElement === document.body) {
      title.current?.focus({ preventScroll: true })
    }
  }, [item.rev, words])

  const openTicket = () =>
    setParams(now => {
      const next = new URLSearchParams(now)

      next.delete(PLAN_PARAM)

      return next
    })

  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-[1_1_20rem]">
        <h1 className="text-page-title break-words text-foreground outline-none" ref={title} tabIndex={-1}>
          {item.title}
        </h1>
        <p className={`text-body break-words ${LOOKS[look]}`} data-testid="athena-plan-status" role="status">
          {words}
        </p>
        <Button className={`${LINK} -ml-2`} onClick={openTicket} size="xs" type="button" variant="ghost">
          {PLAN_TEXT.openTicket}
        </Button>
      </div>
      {children}
    </header>
  )
}

function Version({ item, plan, versions }: { item: WorkItem; plan: Plan; versions: readonly PlanVersion[] }) {
  const on = useStore($planningOn)
  const open = useOpenPlan()
  const may = mayDo(item, plan, on)
  const counts = plan.id === item.plan?.id
  const why = versionWhy(plan)
  /** What the user wrote for the next version. It is still there when none came of it. */
  const [asked, setAsked] = useState({ of: plan.id, text: '' })
  const failed = counts && !item.plan?.now ? item.plan?.failed : null
  const field = useId()
  const running = useRunning(item, plan)
  const small = useSmallStart(item, plan, running && !running.paused ? startable(running) : null)
  const [chosen, choose] = useChosenSlice(plan)
  const slice = shownSlice(plan, chosen)
  const writing = counts && Boolean(item.plan?.now)
  const runs = !writing && plan.status !== 'superseded' && plan.status !== 'stale' ? runWords(plan) : null
  const answer = may.answer ? <Answer item={item} plan={plan} starts={running !== null} /> : null

  /** To where the user says what to change; without a model they write the next version. */
  const toChange = () => {
    const input = document.getElementById(field)

    if (input) {
      input.focus()
    } else {
      open(item.id, PLAN_WRITE)
    }
  }

  return (
    <>
      <Head item={item} look={runs?.look} words={runs?.text ?? statusWords(plan, item.plan?.version ?? plan.version, writing)}>
        {running ? <RunBar running={running} small={small}>{answer}</RunBar> : answer}
        {plan.status === 'superseded' ? (
          <Button onClick={() => open(item.id)} type="button" variant="outline">
            {PLAN_TEXT.newest}
          </Button>
        ) : null}
      </Head>
      {failed ? (
        <div className="mt-2 grid gap-1">
          <p className="text-body break-words text-(--status-warning)" role="status">
            {PLAN_TEXT.noNext(failed.words)}
          </p>
          <SentBefore failed={failed} />
        </div>
      ) : null}
      {counts ? <LastAnswer item={item} /> : null}
      {running?.paused ? (
        <div className="mt-4">
          <Paused projectId={item.project_id} />
        </div>
      ) : null}
      <div className={item.plan?.now && counts ? 'mt-3' : undefined}>{counts ? <Planning item={item} /> : null}</div>
      <Notes may={may} plan={plan} />
      {why || plan.goal ? (
        <div className="mt-4 grid max-w-prose gap-1 text-body break-words text-(--ui-text-secondary)">
          {plan.goal ? <p>{plan.goal}</p> : null}
          {why ? <p className="text-label text-(--ui-text-tertiary)">{why}</p> : null}
        </div>
      ) : null}
      <div className="mt-6 grid gap-8">
        {/* Above the slices, so that it is there to read before Start is pressed. */}
        {small ? <SmallStart start={small} /> : null}
        <PlanSlices item={item} onShow={choose} open={may.answer} plan={plan} running={running} shown={slice} />
        {slice ? <SlicePart onChange={toChange} project={item.project_id} running={running} slice={slice} /> : null}
        <div className="grid items-start gap-x-9 gap-y-8 @min-[52rem]/ticket:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <PlanChecked checks={may.check} item={item} plan={plan} />
          <div className="grid gap-6">
            <Settle change={may.change} item={item} plan={plan} />
            {may.change ? (
              <Change
                field={field}
                item={item}
                onText={text => setAsked({ of: plan.id, text })}
                plan={plan}
                text={asked.of === plan.id ? asked.text : ''}
              />
            ) : null}
            <div className="grid gap-1.5">
              <Versions item={item} plan={plan} versions={versions} />
              <FileLine plan={plan} />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

/** `shows`: `now`, a version's number, or `write`. */
export function PlanPage({ item, shows }: { item: WorkItem; shows: string }) {
  const on = useStore($planningOn)
  const open = useOpenPlan()
  const writes = on && shows === PLAN_WRITE
  const number = /^\d+$/.test(shows) ? Number(shows) : null
  const { answer, error, reload } = usePlan(item, number)

  if (!answer) {
    return (
      <>
        <Head item={item} words={null} />
        {error ? (
          <div className="mt-4 grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
            <p role="alert">{PLAN_TEXT.failed(error)}</p>
            <Button onClick={reload} size="sm" type="button" variant="outline">
              {PLAN_TEXT.tryAgain}
            </Button>
          </div>
        ) : null}
      </>
    )
  }

  const { plan, versions } = answer

  if (writes) {
    return (
      <>
        <Head item={item} words={plan ? PLAN_TEXT.changeYourself : PLAN_TEXT.writeYourself} />
        <PlanForm from={plan} item={item} onDone={() => open(item.id)} version={Math.max(0, ...versions.map(({ version }) => version)) + 1} />
      </>
    )
  }

  if (!plan) {
    return (
      <>
        <Head item={item} words={item.plan?.now ? null : PLAN_TEXT.none} />
        <div className="mt-6 max-w-xl">
          <PlanPart item={item} />
        </div>
      </>
    )
  }

  return <Version item={item} plan={plan} versions={versions} />
}
