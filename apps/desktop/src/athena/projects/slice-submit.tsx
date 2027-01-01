/**
 * The Submit of a slice's job, and of a script that Athena changed for a job that stopped (F39 slice 11).
 *
 * - `useShownScript(ask)`: what main would send, read on the HPC or on Expedition (slice 18). It is asked again once that
 *   is connected.
 * - `SliceSubmit`: the form under the plan. The user sees the script and the numbers, and presses Submit: that is the
 *   approval of both. Main compares the script with the one that was shown (`scriptSha256`) and the numbers with the
 *   slice's worst case. More than that is told first, and sent only by another press.
 * - A slice whose job stopped is started again by the Submit: first the start, with all its checks, then the job.
 */

import { useStore } from '@nanostores/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'

import { hpcScriptForeign, hpcScriptJoined } from '../../../electron/athena/hpc-job-types'
import type { ProjectRunSubmit, ProjectRunValues } from '../../../electron/athena/project-run-types'
import type { ProjectScriptAsk } from '../../../electron/athena/project-slice-types'
import { $expedition } from '../managed/expedition'
import { expeditionItemState } from '../managed/expedition-status-item'
import { $hpcConnection } from '../managed/hpc-connection'

import { refusalWords } from './backlog-words'
import { EXPEDITION_TEXT, jobPlace, type JobPlaceName, mostOnExpedition } from './expedition-job'
import { NextRunForm, usableFixes } from './next-run'
import type { Plan, PlanSlice } from './plan-store'
import { Refusal, RefusalNote } from './refusal'
import { ScriptShown } from './script-shown'
import { editSliceScript } from './slice-chats'
import { scriptAsk, type ScriptRefusal, type ShownScript, startSlice } from './slice-store'
import { changedWords, mostWords, SLICE_TEXT, startRefusal } from './slice-words'
import { putSmallStart, whyNotSent } from './small-store'
import { SMALL_WHY } from './small-words'
import { itemNow, readScript, refreshWork, submitRun } from './store'
import { submitRefusal, TICKET_TEXT } from './words'
import type { SubmitRefusal, WorkFix, WorkItem, WorkOffer, WorkRun } from './work-types'

export interface ScriptLook {
  again: () => void
  /** Why there is none to show. */
  refusal: null | ScriptRefusal
  /** Null until main answered. */
  shown: null | ShownScript
}

/** `ask` null: nothing is asked. */
export function useShownScript(ask: null | ProjectScriptAsk): ScriptLook {
  const { state } = useStore($hpcConnection)
  const workbench = useStore($expedition)
  const [look, setLook] = useState<Pick<ScriptLook, 'refusal' | 'shown'> & { of: string }>({ of: '', refusal: null, shown: null })
  const [asked, setAsked] = useState(0)
  const key = ask === null ? '' : JSON.stringify(ask)
  const connected = state === 'connected'
  // A key that was saved, or refused, since: the script may be read now.
  const keyed = workbench ? expeditionItemState(workbench) === 'connected' : false

  useEffect(() => {
    if (!key) {
      return
    }

    let there = true

    void readScript(JSON.parse(key) as ProjectScriptAsk).then(answer => {
      if (there) {
        setLook(
          answer.status === 'ok'
            ? { of: key, refusal: null, shown: answer }
            : { of: key, refusal: answer.status === 'chat' ? null : answer, shown: null }
        )
      }
    })

    return () => {
      there = false
    }
  }, [asked, connected, key, keyed])

  // What was read for another choice is not this one's.
  return { again: () => setAsked(count => count + 1), ...(look.of === key ? look : { refusal: null, shown: null }) }
}

/** The script, or why there is none, in the form of a Submit. */
export function ScriptPart({ look: { again, refusal, shown }, place = 'hpc' }: { look: ScriptLook; place?: JobPlaceName }) {
  if (shown) {
    return (
      <div className="grid gap-2">
        {/* Another script is another one to read: it opens as such. */}
        <ScriptShown key={shown.sha256} shown={shown} />
        {place === 'hpc' && hpcScriptForeign(shown.text) ? (
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-script-lines">
            {SLICE_TEXT.linesIgnored}
          </p>
        ) : null}
        {place === 'hpc' && hpcScriptJoined(shown.text) ? (
          <p className="max-w-prose text-label text-(--status-warning)" data-testid="athena-script-joined">
            {SLICE_TEXT.linesRead}
          </p>
        ) : null}
      </div>
    )
  }

  return refusal ? (
    <div className="grid justify-items-start gap-2">
      <RefusalNote words={startRefusal(refusal, place)} />
      <Button onClick={again} size="sm" type="button" variant="outline">
        {SLICE_TEXT.tryAgain}
      </Button>
    </div>
  ) : (
    <p className="text-body text-(--ui-text-secondary)" role="status">
      {place === 'expedition' ? SLICE_TEXT.loadingExpedition : SLICE_TEXT.loading}
    </p>
  )
}

/** The id of the choice that is the script Athena changed. */
export const OFFER = 'offer'

/** The changed script as one of the ways to fix a job. Its numbers are those of the job that stopped. */
export const offerFix = (offer: WorkOffer, run: WorkRun): WorkFix => ({
  id: OFFER,
  text: offer.reason,
  title: SLICE_TEXT.proposed,
  values: run.asked_for
})

/**
 * What main told of the last Submits of one form, and the next press says yes to: that the script is another one, and that
 * the numbers are more than the plan's. Main tells one of them at a time, so both are kept. `forget`: the user changed a
 * number or their choice, and what was told is not of this one.
 */
export function useTold(look: ScriptLook): {
  forget: () => void
  hear: (refusal: SubmitRefusal) => void
  /** For the next Submit. A script that is shown is the one it sends, and no other. */
  said: () => Partial<ProjectRunSubmit>
} {
  const told = useRef<Partial<ProjectRunSubmit>>({})

  return {
    forget: () => {
      told.current = {}
    },
    hear: refusal => {
      if (refusal.status === 'over_plan') {
        told.current = { ...told.current, above: true }
      } else if (refusal.status === 'script_changed') {
        told.current = { ...told.current, scriptSha256: refusal.sha256 }

        // The user reads the new one before they press again.
        if (look.shown) {
          look.again()
        }
      }
    },
    said: () => ({ ...told.current, ...(look.shown ? { scriptSha256: look.shown.sha256 } : {}) })
  }
}

export const submitLabel = (refusal: null | SubmitRefusal, place: JobPlaceName = 'hpc'): string =>
  refusal?.status === 'script_changed'
    ? TICKET_TEXT.submitChanged
    : refusal?.status === 'over_plan'
      ? SLICE_TEXT.above
      : place === 'expedition'
        ? EXPEDITION_TEXT.submit
        : TICKET_TEXT.submit

/** Its own next job, where there is nothing to choose. */
const OWN = 'own'

/** A run of the form before main has one. */
const asRun = (values: ProjectRunValues, token: null | string, slice: PlanSlice): WorkRun => ({
  asked_for: values,
  end_state: null,
  ended_at: null,
  job_id: null,
  place: slice.place,
  previous: null,
  slice_id: slice.id,
  state: 'not_submitted',
  submitted_at: null,
  token: token ?? '',
  used: true
})

/** The ways a slice that did not work can go on: the fixes code knows for its job, and the script Athena changed. */
function waysOf(item: WorkItem, slice: PlanSlice): readonly WorkFix[] {
  const run = item.runs.find(({ token }) => token === slice.work?.run?.token)
  const offer = item.offer?.slice_id === slice.id && item.offer.previous ? item.offer : null

  return run && (slice.status === 'failed' || slice.status === 'stopped')
    ? [...usableFixes(item.fixes), ...(offer ? [offerFix(offer, run)] : [])]
    : []
}

export const hasWays = (item: WorkItem, slice: PlanSlice): boolean => waysOf(item, slice).length > 0

export function SliceSubmit({ children, item, plan, slice }: { children?: ReactNode; item: WorkItem; plan: Plan; slice: PlanSlice }) {
  // A start takes the ticket's question away, and the fixes with it: the user goes on with what they chose from.
  const [ways] = useState(() => waysOf(item, slice))
  const [offer] = useState(item.offer)
  const [chosen, setChosen] = useState(ways[0]?.id ?? OWN)
  // Main was asked first to send it by itself, and did not (slice 17).
  const [refusal, setRefusal] = useState<null | SubmitRefusal>(() => whyNotSent(slice.id))
  const [failure, setFailure] = useState<null | string>(null)
  const [sent, setSent] = useState<null | string>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { state } = useStore($hpcConnection)
  const place = jobPlace(slice)
  const own = scriptAsk(item, slice)

  const ask: ProjectScriptAsk =
    chosen === OWN || (chosen === OFFER && offer)
      ? { ...own, ...(chosen === OFFER ? { offer: offer!.id } : {}) }
      : { item: item.id, previous: slice.work!.run!.token, project: item.project_id }

  // The script of a fix is that of the job that stopped: main says so when it is another one by now.
  const look = useShownScript(chosen === OWN || chosen === OFFER ? ask : null)
  const { shown } = look
  const told = useTold(look)

  useEffect(() => {
    if (state === 'connected') {
      setRefusal(last => (last && submitRefusal(last).action === 'connect' ? null : last))
    }
  }, [state])

  // The form is gone, and the focus with it.
  useEffect(() => {
    if (sent) {
      heading.current?.focus()
    }
  }, [sent])

  const start = async (): Promise<boolean> => {
    if (slice.status === 'starting') {
      return true
    }

    const started = await startSlice(item, plan, slice, ask)

    if (started.status === 'started') {
      return true
    }

    setFailure(started.status === 'changed' ? changedWords(started.changed) : startRefusal(started.refusal, place).text)

    return false
  }

  const submit = async (values: ProjectRunValues) => {
    setFailure(null)

    try {
      if (!(await start())) {
        return
      }

      setRefusal(null)
      putSmallStart(slice.id, null)

      const result = await submitRun({ ...ask, ...told.said(), values })

      if (result.status === 'submitted') {
        setSent(result.jobId)
      } else {
        told.hear(result)
        setRefusal(result)
      }
    } catch (error) {
      setFailure(refusalWords(error))
    }

    await refreshWork(item.project_id).catch(() => undefined)
  }

  const fixes = ways.length > 0 ? ways : shown ? [{ id: OWN, text: '', title: '', values: shown.values }] : []
  const values = fixes[0]?.values ?? {}
  const run = asRun(values, slice.work?.run?.token ?? null, slice)
  const most = shown?.most ? (place === 'expedition' ? mostOnExpedition(shown.most) : mostWords(shown.most)) : null
  const asked = { ...itemNow(item), chat: slice.work?.chat?.session_id ?? null }

  return (
    <section
      aria-labelledby="athena-slice-job"
      className="@container/run grid min-w-0 gap-4 rounded-xl bg-(--ui-bg-quinary) px-5 pt-4.5 pb-5"
      data-testid="athena-slice-job"
    >
      <h2 className="text-section text-foreground outline-none" id="athena-slice-job" ref={heading} tabIndex={-1}>
        {SLICE_TEXT.jobOf(slice.position)}
      </h2>
      {sent ? (
        <p className="text-body font-medium text-(--status-success)" role="status">{`Submitted, as job ${sent}.`}</p>
      ) : fixes.length === 0 ? (
        <>
          <ScriptPart look={look} place={place} />
          {children}
        </>
      ) : (
        <NextRunForm
          about={id =>
            id === OWN || id === OFFER ? (
              <>
                <ScriptPart look={look} place={place} />
                {most ? <p className="text-label text-(--ui-text-tertiary)">{most}</p> : null}
              </>
            ) : null
          }
          fixes={fixes}
          job={shown ? { folder: null, script: shown.script, token: '' } : undefined}
          legend={ways.length > 0 ? undefined : null}
          onChange={() => {
            told.forget()
            setRefusal(null)
          }}
          onChoose={setChosen}
          onSubmit={submit}
          refusal={
            refusal?.status === 'asks' ? (
              <p className="text-label text-(--status-warning)" data-testid="athena-small-asks" role="status">
                {SMALL_WHY[refusal.why]}
              </p>
            ) : refusal ? (
              <Refusal item={asked} onSettled={() => setRefusal(null)} refusal={refusal} run={run} />
            ) : failure ? (
              <RefusalNote words={{ text: failure }} />
            ) : null
          }
          refused={refusal?.status === 'invalid' ? refusal.problems : null}
          run={run}
          submitLabel={submitLabel(refusal, place)}
          then={SLICE_TEXT.submitThen}
        >
          {/* Its changed script would be a new file on the HPC: one on Expedition is changed there, in a chat. */}
          {place === 'hpc' ? (
            <Button
              onClick={() => void editSliceScript(itemNow(item), plan, slice)}
              title={SLICE_TEXT.editScriptHint}
              type="button"
              variant="outline"
            >
              {SLICE_TEXT.editScript}
            </Button>
          ) : null}
          {children}
        </NextRunForm>
      )}
    </section>
  )
}
