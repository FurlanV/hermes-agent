/**
 * F39 slice 01: a project's tickets in the window. The plugin `athena_projects` keeps them and decides every move; main
 * submits and cancels the jobs. This file asks and caches.
 *
 * - `$projectWork`: the tickets by project, from `work.get`. That call first takes over main's record of runs, so it is
 *   the only one needed to stay up to date.
 * - `refreshWork(id)`: asks again. One call is under way at a time; calls made meanwhile become one more.
 * - `useProjectWork(id)`: what a page shows, asked when it opens, when the window gets the focus, when `projects.db`
 *   changed (hermes's `projects.changed`) and when main's record of runs changed.
 * - `$projectDays`: what the Overview starts with, from the same answer: the news and the plugin's order of what the user
 *   can do. It is measured from the visit (visit.ts), which the call waits for.
 * - `$projectBoards`: the last moves and what Athena proposes (slice 14), from the same answer.
 * - `$workMissing`: the gateway has no such plugin (an older one, or it is off). The page is then as it was, and nothing
 *   is asked until a page opens again.
 * - `submitRun`, `cancelRun`, `readRunLog` and, for a run nobody has confirmed (slice 02), `readCandidates` and
 *   `settleRun` ask main, `readScript` and `readResultFile` for the job of a slice (slice 11), and `cancelForeign` for a job that was not started from here (slice 22). They never reject: no
 *   answer is the refusal `no_answer`.
 */

import { JSON_RPC_METHOD_NOT_FOUND, JsonRpcGatewayError } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect, useState } from 'react'

import { $projectsChangeTick } from '@/store/live-sync'

import type { ProjectForeignJobsApi } from '../../../electron/athena/project-foreign-job-types'
import type {
  AthenaProjectsApi,
  ProjectRunCancelResult,
  ProjectRunCandidatesResult,
  ProjectRunLogResult,
  ProjectRunSettle,
  ProjectRunSettleResult,
  ProjectRunSubmit,
  ProjectRunSubmitResult,
  ProjectRunView
} from '../../../electron/athena/project-run-types'
import type {
  ProjectResultAsk,
  ProjectResultFile,
  ProjectScriptAsk,
  ProjectScriptResult,
  ProjectSlicesApi
} from '../../../electron/athena/project-slice-types'
import { foldersRequest } from '../folders/store'

import { $projectWorkOn } from './gate'
import { VISIT_RPC, visitOf } from './visit'
import type { NoAnswer, ProjectBoard, ProjectDay, WorkItem } from './work-types'

export const WORK_RPC = {
  answer: 'plugin.athena_projects.ask.answer',
  get: 'plugin.athena_projects.work.get',
  proposal: 'plugin.athena_projects.proposal.answer',
  proposalUndo: 'plugin.athena_projects.proposal.undo',
  summary: 'plugin.athena_projects.work.summary',
  talk: 'plugin.athena_projects.item.talk',
  undo: 'plugin.athena_projects.event.undo',
  visit: VISIT_RPC
} as const

/** A change the plugin refused, by its code. */
export class WorkRefusal extends Error {
  constructor(
    readonly code: 'bad_input' | 'not_allowed' | 'not_found' | 'stale',
    message: string
  ) {
    super(message)
    this.name = 'WorkRefusal'
  }
}

export const $projectWork = atom<Readonly<Record<string, readonly WorkItem[]>>>({})
export const $projectDays = atom<Readonly<Record<string, ProjectDay>>>({})
export const $projectBoards = atom<Readonly<Record<string, ProjectBoard>>>({})
/** Whether an administrator chose a model for plans (slice 09), as the plugin last said. */
export const $planningModel = atom(false)
/** The id of the model a plan would be sent to now; null when none is chosen. */
export const $planningUses = atom<null | string>(null)
export const $workMissing = atom(false)
/** Main's runs by token: the folder and the script of a job. */
export const $projectRuns = atom<ReadonlyMap<string, ProjectRunView>>(new Map())

type ProjectsApi = AthenaProjectsApi & ProjectForeignJobsApi & ProjectSlicesApi

export const projectsApi = (): ProjectsApi | undefined =>
  (window as { athenaDesktop?: { projects?: ProjectsApi } }).athenaDesktop?.projects

/** The plugin's `ValueError("<code>: <words>")`, which the gateway sends as the detail of `plugin_rpc_failed`. */
function refusal(error: unknown): unknown {
  const detail = error instanceof JsonRpcGatewayError ? (error.data as { detail?: unknown } | undefined)?.detail : null
  const match = typeof detail === 'string' ? /\b(bad_input|not_allowed|not_found|stale): (.*)$/.exec(detail) : null

  return match ? new WorkRefusal(match[1] as WorkRefusal['code'], match[2]!) : error
}

/** The gateway has no call of this name. */
export const noSuchCall = (error: unknown): boolean =>
  error instanceof JsonRpcGatewayError && error.code === JSON_RPC_METHOD_NOT_FOUND

/** A call of the plugin. It rejects with a `WorkRefusal` when the plugin refused. */
export async function askPlugin<T>(method: string, params: Record<string, unknown>): Promise<T> {
  try {
    return await foldersRequest<T>(method, params)
  } catch (error) {
    if (noSuchCall(error)) {
      $workMissing.set(true)
    }

    throw refusal(error)
  }
}

const list = <T>(value: readonly T[] | undefined): readonly T[] => (Array.isArray(value) ? value : [])

/** The parts of a ticket that a gateway older than this app does not send are empty. */
export const readItem = (item: WorkItem): WorkItem => ({
  ...item,
  ask: item.ask ? { ...item.ask, options: list(item.ask.options) } : null,
  checks: list(item.checks),
  created_at: item.created_at ?? null,
  decided: item.decided ?? null,
  decision: item.decision ? { ...item.decision, unblocked: list(item.decision.unblocked) } : null,
  doer: item.doer ?? 'both',
  done_at: item.done_at ?? null,
  due_at: item.due_at ?? null,
  expires_at: item.expires_at ?? null,
  file: item.file ?? null,
  fixes: list(item.fixes),
  foreign_job: item.foreign_job ?? null,
  group: item.group ?? null,
  happened: item.happened ?? null,
  merged_into: item.merged_into ?? null,
  offer: item.offer ?? null,
  overlaps: item.overlaps ?? null,
  proposal: item.proposal ?? null,
  plan: item.plan ? { ...item.plan, slices: list(item.plan.slices) } : null,
  quotes: list(item.quotes),
  reason: item.reason ?? null,
  ref: item.ref ?? null,
  runs: list(item.runs).map(run => ({ ...run, used: run.used ?? true })),
  talk: item.talk ?? null,
  unblocked: item.unblocked ?? null,
  unblocks: list(item.unblocks),
  undo: item.undo ?? null,
  waits_for: list(item.waits_for)
})

/** Keeps the object of a ticket that did not change, and a ticket that a later answer has already moved on. */
function keep(projectId: string, answer: readonly WorkItem[]): void {
  const last = $projectWork.get()[projectId]
  const known = new Map(last?.map(item => [item.id, item]))

  const next = answer.map(readItem).map(item => {
    const old = known.get(item.id)

    return old && (old.rev > item.rev || JSON.stringify(old) === JSON.stringify(item)) ? old : item
  })

  if (!last || last.length !== next.length || last.some((item, at) => item !== next[at])) {
    $projectWork.set({ ...$projectWork.get(), [projectId]: next })
  }
}

export function keepOne(item: WorkItem): void {
  const others = $projectWork.get()[item.project_id] ?? []

  keep(item.project_id, others.some(other => other.id === item.id) ? others.map(old => (old.id === item.id ? item : old)) : [...others, item])
}

/** The ticket as the window has it now, for what is done after a wait. */
export const itemNow = (item: WorkItem): WorkItem =>
  $projectWork.get()[item.project_id]?.find(({ id }) => id === item.id) ?? item

interface WorkAnswer {
  items?: WorkItem[]
  moves?: ProjectBoard['moves']
  news?: null | string[]
  planning?: { model?: boolean; uses?: null | string }
  proposal?: ProjectBoard['proposal']
  you?: Pick<ProjectDay, 'rows' | 'times'>
}

function keepDay(projectId: string, { news, you }: WorkAnswer): void {
  const next: ProjectDay = { news: news ?? null, rows: list(you?.rows), times: list(you?.times) }
  const days = $projectDays.get()

  if (JSON.stringify(days[projectId]) !== JSON.stringify(next)) {
    $projectDays.set({ ...days, [projectId]: next })
  }
}

function keepBoard(projectId: string, { moves, proposal }: WorkAnswer): void {
  const next: ProjectBoard = { moves: list(moves), proposal: proposal ?? null }
  const boards = $projectBoards.get()

  if (JSON.stringify(boards[projectId]) !== JSON.stringify(next)) {
    $projectBoards.set({ ...boards, [projectId]: next })
  }
}

let last: Promise<unknown> = Promise.resolve()
const waiting = new Map<string, Promise<void>>()

export function refreshWork(projectId: string): Promise<void> {
  const queued = waiting.get(projectId)

  if (queued) {
    return queued
  }

  const mine = last.then(async () => {
    waiting.delete(projectId)

    if ($projectWorkOn.get() && !$workMissing.get()) {
      const visit = await visitOf(projectId)
      const answer = await askPlugin<WorkAnswer>(WORK_RPC.get, { project_id: projectId, ...visit })

      keep(projectId, list(answer.items))
      keepDay(projectId, answer)
      keepBoard(projectId, answer)
      $planningModel.set(answer.planning?.model === true)
      $planningUses.set(answer.planning?.uses ?? null)
    }
  })

  waiting.set(projectId, mine)
  last = mine.catch(() => undefined)

  return mine
}

/** Move a ticket. A refused one is read again: the page may have shown an older state. */
export async function change(item: WorkItem, method: string, params: Record<string, unknown>): Promise<void> {
  try {
    keepOne(await askPlugin<WorkItem>(method, params))
  } catch (error) {
    await refreshWork(item.project_id).catch(() => undefined)

    throw error
  }
}

/** The user's message that settled a question (slice 16): then the project's brief gets the decision too. */
export interface SaidIn {
  message: string
  /** The words in it that settled it. */
  quote: string
  session_id: string
}

export const answerAsk = (item: WorkItem, askId: string, answer: string, said?: SaidIn): Promise<void> =>
  change(item, WORK_RPC.answer, { answer, ask_id: askId, rev: item.rev, ...said })

/**
 * Take back what the user did last. `jobCancelled`: main has cancelled the job it started, and Slurm has yet to say so.
 * What waited for the ticket waits again, so all of them are read again.
 */
export async function undoAnswer(item: WorkItem, eventId: number, jobCancelled = false): Promise<void> {
  await change(item, WORK_RPC.undo, {
    event_id: eventId,
    rev: item.rev,
    ...(jobCancelled ? { job_cancelled: true } : {})
  })
  await refreshWork(item.project_id).catch(() => undefined)
}

/** The user's answer to what Athena proposes, or its undo. The tickets are read again: several may have moved. */
async function onProposal(projectId: string, method: string, params: Record<string, unknown>): Promise<void> {
  try {
    await askPlugin(method, { ...params, project_id: projectId })
  } finally {
    await refreshWork(projectId).catch(() => undefined)
  }
}

export const answerProposal = (projectId: string, id: string, accept: boolean): Promise<void> =>
  onProposal(projectId, WORK_RPC.proposal, { accept, proposal_id: id })

/** Take back all that an accepted proposal moved. */
export const undoProposal = (projectId: string, id: string): Promise<void> =>
  onProposal(projectId, WORK_RPC.proposalUndo, { proposal_id: id })

// ── Main ────────────────────────────────────────────────────────────────────

const NO_ANSWER: NoAnswer = { status: 'no_answer' }

async function askMain<T extends { status: string }>(
  call: (api: ProjectsApi) => Promise<T>
): Promise<NoAnswer | T> {
  const api = projectsApi()

  try {
    const answer = api ? await call(api) : null

    return typeof answer?.status === 'string' ? answer : NO_ANSWER
  } catch {
    return NO_ANSWER
  }
}

export const submitRun = (request: ProjectRunSubmit): Promise<NoAnswer | ProjectRunSubmitResult> =>
  askMain(api => api.submit(request))

export const cancelRun = (token: string): Promise<NoAnswer | ProjectRunCancelResult> =>
  askMain(api => api.cancel({ token }))

/** The user did not start this job: main cancels it, and Athena asks before each job of the project from then on. */
export const cancelForeign = (token: string): Promise<NoAnswer | ProjectRunCancelResult> =>
  askMain(api => api.cancelForeign({ token }))

export const readRunLog = (token: string): Promise<NoAnswer | ProjectRunLogResult> =>
  askMain(api => api.log({ token }))

/** The script and the values a Submit would send (slice 11). It submits nothing. */
export const readScript = (ask: ProjectScriptAsk): Promise<NoAnswer | ProjectScriptResult> =>
  askMain(api => api.sliceScript(ask))

/** A file a slice made on the HPC (slice 11). */
export const readResultFile = (ask: ProjectResultAsk): Promise<NoAnswer | ProjectResultFile> =>
  askMain(api => api.sliceResult(ask))

/** The user's jobs that may be a run whose submission is not known. */
export const readCandidates = (token: string): Promise<NoAnswer | ProjectRunCandidatesResult> =>
  askMain(api => api.candidates({ token }))

/** The user's word for a run whose submission is not known. */
export const settleRun = (answer: ProjectRunSettle): Promise<NoAnswer | ProjectRunSettleResult> =>
  askMain(api => api.settle(answer))

export async function refreshRuns(): Promise<void> {
  const runs = await projectsApi()
    ?.runs()
    .catch(() => undefined)

  if (Array.isArray(runs)) {
    $projectRuns.set(new Map(runs.map(run => [run.token, run])))
  }
}

// ── The page ────────────────────────────────────────────────────────────────

export interface ProjectWork {
  /** Why the last call gave nothing. */
  error: null | string
  /** Null until the first answer. */
  items: null | readonly WorkItem[]
  /** Row F39 on, and a gateway that has the plugin. */
  on: boolean
  reload: () => void
}

/** The tickets of a project, kept up to date while the page is there. */
export function useProjectWork(projectId: string): ProjectWork {
  const rowOn = useStore($projectWorkOn)
  const missing = useStore($workMissing)
  const items = useStore($projectWork)[projectId] ?? null
  const [error, setError] = useState<null | string>(null)
  const [asked, setAsked] = useState(0)
  const on = rowOn && !missing && projectId !== ''

  // A gateway that gained the plugin is found when the next page opens.
  useEffect(() => $workMissing.set(false), [projectId])

  useEffect(() => {
    if (!on) {
      return
    }

    let there = true

    const load = () => {
      refreshWork(projectId).then(
        () => there && setError(null),
        (failure: unknown) => there && setError(failure instanceof Error ? failure.message : String(failure))
      )
    }

    const loadAll = () => {
      load()
      void refreshRuns()
    }

    loadAll()

    const offDatabase = $projectsChangeTick.listen(load)
    const offMain = projectsApi()?.onChanged(loadAll)

    window.addEventListener('focus', load)

    return () => {
      there = false
      offDatabase()
      offMain?.()
      window.removeEventListener('focus', load)
    }
  }, [asked, on, projectId])

  return { error, items: on ? items : null, on, reload: () => setAsked(count => count + 1) }
}

/** The tickets that wait for the user, in the plugin's order. One in Working may ask whether it moves (slice 05). */
export const needsYou = (items: null | readonly WorkItem[]): readonly WorkItem[] =>
  (items ?? []).filter(item => item.kind === 'ticket' && (item.status === 'needs_you' || item.ask?.kind === 'move'))
