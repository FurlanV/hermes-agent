/**
 * "Checked against your project" on a plan (F39 slices 09 and 10): each file it rests on, where it is and what it means
 * for the plan, what of it was sent and to which model, and the places that were not looked at. Whether a file changed
 * is the plugin's look at it: here with each look at the page, on the HPC and Expedition when the user asks.
 */

import { Button } from '@/components/ui/button'

import { ActionButton, useReach } from './location-list'
import { placeStatus } from './location-words'
import { Failure, useAct } from './plan-part'
import { SentFirst, usePlanModelWords } from './plan-sent'
import { checkPlan, type PlaceTrouble, type Plan, type PlanSource } from './plan-store'
import { comparedWords, placeWords, PLAN_TEXT, sentLine, sentWords } from './plan-words'
import type { WorkItem } from './work-types'

const STATES: Readonly<Record<PlanSource['state'], null | string>> = {
  changed: PLAN_TEXT.changed,
  gone: PLAN_TEXT.gone,
  same: null,
  unknown: PLAN_TEXT.unknown
}

const isScript = ({ slices }: Plan, { path }: PlanSource): boolean => slices.some(({ script }) => script === path)

/** Sent, and nothing more to say of it. One that is not on this computer is always said with its place. */
const isOnlySent = (plan: Plan, source: PlanSource): boolean =>
  source.place === 'laptop' && source.sent !== null && !source.means && !source.found && source.state === 'same' && !isScript(plan, source)

/** What it is for the plan; null when all there is to say is that it was sent. */
const meansWords = (plan: Plan, source: PlanSource): null | string =>
  source.means ?? (source.sent === null || isScript(plan, source) ? PLAN_TEXT.isUsed : null)

function Source({ plan, source }: { plan: Plan; source: PlanSource }) {
  const state = STATES[source.state]
  const means = meansWords(plan, source)
  const compared = comparedWords(source)

  return (
    <li className="border-b border-(--ui-stroke-tertiary) py-2.5" data-testid="athena-plan-source">
      <p className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 text-body font-medium break-all text-foreground">{source.path}</span>
        <span className="shrink-0 text-label text-(--ui-text-tertiary)">{placeWords(source)}</span>
      </p>
      {means ? <p className="text-label break-words text-(--ui-text-secondary)">{means}</p> : null}
      {source.columns?.length ? (
        <p className="text-label break-words text-(--ui-text-secondary)">{PLAN_TEXT.columns(source.columns)}</p>
      ) : null}
      <p className="text-label break-words text-(--ui-text-tertiary)">{sentLine(source.sent)}</p>
      {compared ? <p className="text-label break-words text-(--ui-text-tertiary)">{compared}</p> : null}
      {state ? <p className="text-label text-(--status-warning)">{state}</p> : null}
      {source.found ? <p className="text-label break-words text-(--ui-text-secondary)">{source.found}</p> : null}
    </li>
  )
}

const AWAY = new Set(['not_connected', 'signed_out'])

/** A place that did not answer when the files were last checked, with what can be done about it. */
function NotChecked({ checks, trouble }: { checks: boolean; trouble: PlaceTrouble }) {
  const { action, look } = placeStatus({ place: trouble.place, state: 'ok' }, useReach())

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-(--ui-stroke-tertiary) py-2.5">
      <p className="min-w-0 text-label break-words text-(--status-warning)">{PLAN_TEXT.notChecked(trouble)}</p>
      {checks && action ? <ActionButton action={action} /> : null}
      {checks && look === 'good' && AWAY.has(trouble.why) ? (
        <p className="text-label text-(--ui-text-secondary)">{PLAN_TEXT.nowConnected}</p>
      ) : null}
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
      <div data-testid="athena-plan-unchecked" role="status">
        {plan.unchecked.length > 0 && plan.status !== 'superseded' ? (
          <ul>
            {plan.unchecked.map(trouble => (
              <NotChecked checks={checks} key={trouble.place} trouble={trouble} />
            ))}
          </ul>
        ) : null}
      </div>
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
                <li className="break-words" key={path}>
                  {`${path}: ${sentWords(sent!)}`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {plan.model ? <p data-testid="athena-plan-model">{PLAN_TEXT.sentTo(model)}</p> : null}
        {plan.asked_before?.map(asked => <SentFirst asked={asked} key={asked.model} />)}
        {plan.not_read.map(trouble => (
          <p key={trouble.place}>{PLAN_TEXT.notRead(trouble)}</p>
        ))}
        {plan.places.length > 0 ? <p>{PLAN_TEXT.keptWith(plan.places)}</p> : null}
        {plan.sources.length > 0 ? <p>{`${plan.commit ? PLAN_TEXT.commit(plan.commit) : ''}${PLAN_TEXT.ifChange}`}</p> : null}
      </div>
    </section>
  )
}
