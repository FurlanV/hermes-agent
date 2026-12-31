/**
 * F39 slice 11: the slices of an approved plan, as the user runs them. The plugin decides every state and checks each
 * start; main submits and cancels the jobs. This file asks both, in the order that leaves nothing half done:
 *
 * - `startSlice`: for a slice on the HPC, or on Expedition (slice 18), main is asked first for the script it would send. Without a connection, or
 *   without the script, nothing is started. Then the plugin starts the slice, which approves the version on the screen
 *   when that was not done; main hears of that approval first. A job is sent by a Submit after that (slice-submit.tsx).
 * - `stopSlice`: main cancels the job first, and only then the plugin hears of the stop.
 */

import type { ProjectScriptAsk, ProjectScriptResult } from '../../../electron/athena/project-slice-types'

import { jobPlace } from './expedition-job'
import { askPlan, type Plan, PLAN_RPC, type PlanAnswer, type PlanSlice, type SliceFile, type SlicePlace, tellApproved, type TestSays } from './plan-store'
import { askPlugin, cancelRun, itemNow, readScript, refreshWork, WorkRefusal } from './store'
import { cancelRefusal } from './words'
import type { NoAnswer, WorkItem } from './work-types'

export const SLICE_RPC = {
  check: 'plugin.athena_projects.slice.check',
  end: 'plugin.athena_projects.slice.end',
  link: 'plugin.athena_projects.slice.link',
  pace: 'plugin.athena_projects.slice.pace',
  ready: 'plugin.athena_projects.slice.ready',
  result: 'plugin.athena_projects.slice.result',
  start: 'plugin.athena_projects.slice.start',
  stop: 'plugin.athena_projects.slice.stop'
} as const

export type ShownScript = Extract<ProjectScriptResult, { status: 'ok' }>
export type ScriptRefusal = Exclude<NoAnswer | ProjectScriptResult, { status: 'chat' | 'ok' }>

/** What a start came to. */
export type Started =
  /** Files of the plan changed: it was checked again, and nothing started. */
  | { changed: number; status: 'changed' }
  | { how: 'chat' | 'job'; plan: Plan; status: 'started' }
  | { place: SlicePlace; refusal: ScriptRefusal; status: 'refused' }

/** What main is asked about the slice's next job: the script Athena offered, else that of its last run, else the plan's. */
export const scriptAsk = ({ id, offer, project_id }: WorkItem, slice: PlanSlice): ProjectScriptAsk => {
  const offered = offer?.slice_id === slice.id ? offer : null
  const run = slice.work?.run
  const previous = offered ? offered.previous : run && run.state !== 'not_submitted' ? run.token : null

  return {
    item: id,
    ...(offered ? { offer: offered.id } : {}),
    ...(previous ? { previous } : { slice: slice.id }),
    project: project_id
  }
}

const begin = (item: WorkItem, plan: Plan, position: number) =>
  askPlan<{ changed: number; how: 'chat' | 'job' | null; item: WorkItem; plan: Plan; started: boolean }>(item, SLICE_RPC.start, {
    hash: plan.hash,
    plan_id: plan.id,
    position
  })

/** `ask`: the job the user chose for it, when it is not the slice's own next one. */
export async function startSlice(item: WorkItem, plan: Plan, slice: PlanSlice, ask = scriptAsk(item, slice)): Promise<Started> {
  if (slice.place !== 'laptop') {
    const script = await readScript(ask)

    if (script.status !== 'ok' && script.status !== 'chat') {
      return { place: slice.place, refusal: script, status: 'refused' }
    }
  }

  if (plan.status === 'in_review') {
    await tellApproved(item, plan)
  }

  const { changed, how, plan: next, started } = await begin(itemNow(item), plan, slice.position)

  return started ? { how: how ?? 'chat', plan: next, status: 'started' } : { changed, status: 'changed' }
}

/** From the Backlog tab: the version that counts, once it is approved. `null`: it is not, so its page is opened. */
export async function startApproved(item: WorkItem): Promise<null | Started> {
  const { plan } = await askPlugin<PlanAnswer>(PLAN_RPC.get, { item_id: item.id })
  const next = plan?.status === 'approved' ? nextSlice(plan) : null

  return plan && next ? startSlice(item, plan, next) : null
}

const step = async (item: WorkItem, method: string, params: Record<string, unknown>): Promise<Plan> =>
  (await askPlan<{ item: WorkItem; plan: Plan }>(item, method, params)).plan

/** The user's word on what a slice made. */
export const checkSlice = (item: WorkItem, slice: PlanSlice, passed: boolean): Promise<Plan> =>
  step(item, SLICE_RPC.check, { passed, slice_id: slice.id })

/** What the slice's chat made is there, whatever the chat says. */
export const sliceReady = (item: WorkItem, slice: PlanSlice): Promise<Plan> => step(item, SLICE_RPC.ready, { slice_id: slice.id })

export const endAtSlice = (item: WorkItem, slice: PlanSlice): Promise<Plan> => step(item, SLICE_RPC.end, { slice_id: slice.id })

/** `stops`: Athena waits for the user's check after each slice. */
export const setPace = (item: WorkItem, stops: boolean): Promise<Plan> => step(item, SLICE_RPC.pace, { item_id: item.id, stops })

/** The job of the slice that is not over. */
export const jobOf = ({ work }: PlanSlice): null | string =>
  work?.run && (work.run.state === 'submitted' || work.run.state === 'running') ? work.run.token : null

/** Main is not asked where the slice has no job. */
export async function stopSlice(item: WorkItem, slice: PlanSlice): Promise<void> {
  const token = jobOf(slice)

  if (token) {
    const refusal = cancelRefusal(await cancelRun(token), jobPlace(slice))

    if (refusal) {
      await refreshWork(item.project_id).catch(() => undefined)

      throw new Error(refusal)
    }
  }

  const stop = () => step(itemNow(item), SLICE_RPC.stop, { slice_id: slice.id, ...(token ? { job_cancelled: true } : {}) })

  await stop().catch((error: unknown) => {
    // The job may have moved the ticket while main asked for its cancel. A refusal has read the ticket again.
    if (token && error instanceof WorkRefusal && error.code === 'stale') {
      return stop()
    }

    throw error
  })
}

export interface SliceResult {
  /** The files of the project on this computer that were written since the slice started. */
  changed: readonly string[]
  files: readonly SliceFile[]
  /** Whether anybody has looked for the files yet. */
  looked: boolean
  more_changed: boolean
  test: string
  test_says: null | TestSays
}

export const readResult = (slice: PlanSlice): Promise<SliceResult> =>
  askPlugin<SliceResult>(SLICE_RPC.result, { slice_id: slice.id })

// ── reading a plan ──────────────────────────────────────────────────────────

const UNDER_WAY: ReadonlySet<string> = new Set(['checking', 'running', 'starting'])

/** The slice that works or waits for the user's check; null when none does. */
export const sliceAtHand = ({ slices }: Pick<Plan, 'slices'>): null | PlanSlice =>
  slices.find(({ status }) => UNDER_WAY.has(status)) ?? null

/** The first that has not passed; null when all have. */
export const nextSlice = ({ slices }: Pick<Plan, 'slices'>): null | PlanSlice =>
  slices.find(({ status }) => status !== 'passed') ?? null

/** Its job waits for the user's Submit. */
export const waitsForSubmit = ({ how, status, work }: PlanSlice): boolean =>
  status === 'starting' && how === 'job' && (!work?.run || work.run.state === 'ended' || work.run.state === 'not_submitted')
