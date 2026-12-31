/**
 * "Checked against your project" on a plan (F39 slice 09): each file it rests on, where it is and what it means for the
 * plan, what of it was sent and to which model, and the places it did not look at. Whether a file changed is the plugin's look at it.
 */

import { Button } from '@/components/ui/button'

import { Failure, useAct } from './plan-part'
import { usePlanModelWords } from './plan-sent'
import { checkPlan, type Plan, type PlanSource } from './plan-store'
import { PLACES, PLAN_TEXT, sentLine, sentWords } from './plan-words'
import type { WorkItem } from './work-types'

const STATES: Readonly<Record<PlanSource['state'], null | string>> = {
  changed: PLAN_TEXT.changed,
  gone: PLAN_TEXT.gone,
  same: null,
  unknown: PLAN_TEXT.unknown
}

const isScript = ({ slices }: Plan, { path }: PlanSource): boolean => slices.some(({ script }) => script === path)

/** Sent, and nothing more to say of it. */
const isOnlySent = (plan: Plan, source: PlanSource): boolean =>
  source.sent !== null && !source.means && !source.found && source.state === 'same' && !isScript(plan, source)

/** What it is for the plan; null when all there is to say is that it was sent. */
const meansWords = (plan: Plan, source: PlanSource): null | string =>
  source.means ?? (source.sent === null || isScript(plan, source) ? PLAN_TEXT.isUsed : null)

function Source({ plan, source }: { plan: Plan; source: PlanSource }) {
  const state = STATES[source.state]
  const means = meansWords(plan, source)

  return (
    <li className="border-b border-(--ui-stroke-tertiary) py-2.5" data-testid="athena-plan-source">
      <p className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 text-body font-medium break-all text-foreground">{source.path}</span>
        <span className="shrink-0 text-label text-(--ui-text-tertiary)">{PLACES[source.place]}</span>
      </p>
      {means ? <p className="text-label break-words text-(--ui-text-secondary)">{means}</p> : null}
      <p className="text-label break-words text-(--ui-text-tertiary)">{sentLine(source.sent)}</p>
      {state ? <p className="text-label text-(--status-warning)">{state}</p> : null}
      {source.found ? <p className="text-label break-words text-(--ui-text-secondary)">{source.found}</p> : null}
    </li>
  )
}

/** `checks`: the user can ask for another look at the files. */
export function PlanChecked({ checks, item, plan }: { checks: boolean; item: WorkItem; plan: Plan }) {
  const { busy, failure, run } = useAct()
  const model = usePlanModelWords(plan.model)
  const only = plan.sources.filter(source => isOnlySent(plan, source))
  const rows = plan.sources.filter(source => !only.includes(source))

  return (
    <section aria-labelledby="athena-plan-checked" data-testid="athena-plan-checked">
      <div className="flex min-h-6 items-baseline justify-between gap-4 border-b border-(--ui-stroke-tertiary) pb-2">
        <h2 className="text-section text-foreground" id="athena-plan-checked">
          {PLAN_TEXT.checked}
        </h2>
        {checks && plan.sources.length > 0 ? (
          <Button
            className="-my-1 -mr-2 text-label text-primary hover:text-primary"
            disabled={busy}
            onClick={() => void run(() => checkPlan(item, plan))}
            size="xs"
            type="button"
            variant="ghost"
          >
            {busy ? PLAN_TEXT.checking : PLAN_TEXT.check}
          </Button>
        ) : null}
      </div>
      {failure ? <Failure>{failure}</Failure> : null}
      {rows.length > 0 ? (
        <ul>
          {rows.map(source => (
            <Source key={`${source.place} ${source.path}`} plan={plan} source={source} />
          ))}
        </ul>
      ) : null}
      <div className="grid gap-1.5 pt-2.5 text-label break-words text-(--ui-text-tertiary)">
        {plan.sources.length === 0 ? <p>{PLAN_TEXT.noSources}</p> : null}
        {only.length > 0 ? (
          <div>
            <p>{`${PLAN_TEXT.alsoSent}:`}</p>
            <ul className="grid list-disc gap-0.5 pl-4">
              {only.map(({ path, sent }) => (
                <li className="break-all" key={path}>
                  {`${path}: ${sentWords(sent!)}`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {plan.model ? <p data-testid="athena-plan-model">{PLAN_TEXT.sentTo(model)}</p> : null}
        {plan.places_not_read.length > 0 ? <p>{PLAN_TEXT.notRead(plan.places_not_read)}</p> : null}
        {plan.sources.length > 0 ? <p>{`${plan.commit ? PLAN_TEXT.commit(plan.commit) : ''}${PLAN_TEXT.ifChange}`}</p> : null}
      </div>
    </section>
  )
}
