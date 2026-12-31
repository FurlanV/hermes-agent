/**
 * F39 slice 17: the jobs Athena starts without asking, as the window asks main for them. Main decides each one again
 * (electron/athena/project-small-jobs.ts): nothing here lets a job go.
 *
 * - `useSmallJobs(id)`: what ran in the project without asking, and what is left.
 * - `startSmallSlice(…)`: the Start of a slice whose script is on the screen. Main is told that the user saw it, then the
 *   slice starts, then main is asked to send its job. When main does not, `$smallStarts` has why, and the usual form of a
 *   Submit is there (slice-submit.tsx).
 * - `connectSmallJobs()`: a toast in every window for each such job. It stays until it is closed.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useCallback, useEffect, useState } from 'react'

import { notify } from '@/store/notifications'
import { requestRoute } from '@/store/recovery-requests'

import type { SmallJobNotice, SmallJobsApi, SmallJobsResult } from '../../../electron/athena/project-small-job-types'
import { routeAction } from '../managed/entry-points'

import { ticketPath } from './address'
import { $smallJobsOn } from './gate'
import { type Plan, type PlanSlice, tellApproved } from './plan-store'
import { type ShownScript, type Started, startSlice } from './slice-store'
import { noticeWords, SMALL_TEXT } from './small-words'
import { cancelRun, projectsApi, refreshWork } from './store'
import { cancelRefusal, TICKET_TEXT } from './words'
import type { SubmitRefusal, WorkItem } from './work-types'

export type SmallView = Extract<SmallJobsResult, { status: 'ok' }>

const smallApi = (): Partial<SmallJobsApi> | undefined => projectsApi() as Partial<SmallJobsApi> | undefined

/** What became of the last start, by the slice: on its way to main, or why the user submits it. */
export const $smallStarts = atom<Readonly<Record<string, 'sending' | SubmitRefusal>>>({})

export function putSmallStart(slice: string, state: 'sending' | null | SubmitRefusal): void {
  const { [slice]: _last, ...rest } = $smallStarts.get()

  $smallStarts.set(state === null ? rest : { ...rest, [slice]: state })
}

/** Why main did not send the slice's job by itself; null when it was not asked. */
export function whyNotSent(slice: string): null | SubmitRefusal {
  const state = $smallStarts.get()[slice]

  return state === undefined || state === 'sending' ? null : state
}

export async function startSmallSlice(item: WorkItem, plan: Plan, slice: PlanSlice, shown: ShownScript): Promise<Started> {
  const { id: ticket, project_id: project } = item

  putSmallStart(slice.id, 'sending')

  try {
    // A version that was approved before is approved with the script that is on the screen now. Another one by the start.
    if (plan.status !== 'in_review') {
      await tellApproved(item, plan, [slice])
    }

    // Without an answer main has nothing the user allowed, and asks.
    await smallApi()?.allowSmallJobs?.({ item: ticket, project, scripts: { [slice.id]: shown.sha256 } }).catch(() => undefined)

    const started = await startSlice(item, plan, slice)
    let why: null | SubmitRefusal = null

    if (started.status === 'started' && started.how === 'job') {
      const answer = await smallApi()?.runSmallJob?.({ item: ticket, project, slice: slice.id }).catch(() => undefined)

      why = answer?.status === 'submitted' ? null : (answer ?? { status: 'no_answer' })
      await refreshWork(project).catch(() => undefined)
    }

    putSmallStart(slice.id, why)

    return started
  } catch (error) {
    putSmallStart(slice.id, null)

    throw error
  }
}

export interface SmallJobsShown {
  failed: boolean
  view: null | SmallView
}

/** Asked again with each change of main's record. `key`: another one asks again, such as the project's level. */
export function useSmallJobs(project: string, key = ''): SmallJobsShown {
  const on = useStore($smallJobsOn)
  const [shown, setShown] = useState<{ of: string } & SmallJobsShown>({ failed: false, of: '', view: null })

  const load = useCallback(async (): Promise<SmallJobsShown> => {
    const answer = await smallApi()?.smallJobs?.({ project }).catch(() => undefined)

    return answer?.status === 'ok' ? { failed: false, view: answer } : { failed: answer?.status !== 'off', view: null }
  }, [project])

  useEffect(() => {
    if (!on || project === '') {
      return
    }

    let there = true
    const ask = () => void load().then(next => there && setShown({ ...next, of: project }))

    ask()

    const off = projectsApi()?.onChanged(ask)

    return () => {
      there = false
      off?.()
    }
  }, [key, load, on, project])

  return on && shown.of === project ? shown : { failed: false, view: null }
}

async function cancelFromToast({ jobId, token }: SmallJobNotice): Promise<void> {
  const refusal = cancelRefusal(await cancelRun(token))

  notify(
    refusal
      ? { kind: 'error', message: refusal, title: SMALL_TEXT.cancelFailed(jobId) }
      : { kind: 'success', message: SMALL_TEXT.cancelled(jobId) }
  )
}

function tell(notice: SmallJobNotice): void {
  const path = ticketPath(notice.project.id, notice.item)

  notify({
    action: routeAction(path, { label: SMALL_TEXT.open, onClick: () => requestRoute(path) }),
    durationMs: 0,
    id: `athena-small-job-${notice.token}`,
    kind: 'info',
    message: noticeWords(notice),
    // The next turn of a chat does not take it away.
    persistent: true,
    title: SMALL_TEXT.ran,
    ...(notice.jobId === null
      ? {}
      : { secondaryAction: { label: TICKET_TEXT.cancelJob, onClick: () => void cancelFromToast(notice) } })
  })
}

export const connectSmallJobs = (): (() => void) => smallApi()?.onSmallJob?.(tell) ?? (() => {})
