/**
 * F39 slice 09: the plan of a ticket, as the plugin `athena_projects` keeps it. The plugin asks the model, checks the
 * plan, writes its file and decides every state; this file asks and caches nothing.
 *
 * - `usePlan(item, version)`: a version and the list of all, read again when the ticket changes and when the window gets
 *   the focus, because the plugin then looks at the plan's files again.
 * - The other functions change the plan. Each names the ticket the user saw (`rev`). One the plugin refuses is read
 *   again and rejects with its words.
 */

import { useEffect, useState } from 'react'

import { askPlugin, keepOne, projectsApi, refreshWork } from './store'
import type { WorkItem } from './work-types'

export const PLAN_RPC = {
  approve: 'plugin.athena_projects.plan.approve',
  check: 'plugin.athena_projects.plan.check',
  get: 'plugin.athena_projects.plans.get',
  reject: 'plugin.athena_projects.plan.reject',
  revise: 'plugin.athena_projects.plan.revise',
  save: 'plugin.athena_projects.plan.save',
  start: 'plugin.athena_projects.plan.start',
  stop: 'plugin.athena_projects.plan.stop',
  worst: 'plugin.athena_projects.plan.worst'
} as const

export type SlicePlace = 'expedition' | 'hpc' | 'laptop'

/** The most a slice may use, per node. What is not known is null. */
export interface Worst {
  cpus: null | number
  gpus: null | number
  memory_mb: null | number
  minutes: null | number
}

export const NO_WORST: Worst = { cpus: null, gpus: null, memory_mb: null, minutes: null }

/** Where a worst case comes from: an earlier run of the same script, the script's own lines, or the user. */
export type WorstFrom =
  | { elapsed: null | number; job_id: null | string; kind: 'run'; used_mb: null | number }
  | { kind: 'none' }
  | { kind: 'script'; path: string }
  | { kind: 'user' }

/** A file a slice said it would make. */
export interface SliceFile {
  /** Null for a file that is no text, or that is too long to count. */
  lines: null | number
  name: string
  /** It was there before the slice started. */
  old: boolean
  /** Null: it is not there. */
  path: null | string
  /** A data URL. */
  picture?: string
  place: SlicePlace
  size: null | number
  text?: string
}

/** What code says of a slice's test. */
export interface TestSays {
  holds: boolean
  words: string
}

/** What a slice that was started did (slice 11). */
export interface SliceDone {
  /** The chat that works on it, or did. */
  chat: { name: null | string; session_id: string } | null
  ended_at: null | number
  /** Null: nobody has looked for them yet. */
  files: null | readonly SliceFile[]
  /** How its job ended, in words. */
  happened: null | string
  /** Who said whether it works. */
  judged_by: 'code' | 'job' | 'user' | null
  /** The places whose data the chat had that made it. */
  marks: readonly SlicePlace[]
  /** The files it was to make. */
  names: readonly string[]
  run: { job_id: null | string; state: string; token: string } | null
  /** Why it does not work, or what code compared. */
  said: null | string
  started_at: number
  test_says: null | TestSays
}

export type SliceStatus = 'checking' | 'failed' | 'passed' | 'running' | 'starting' | 'stopped' | 'waiting'

export interface PlanSlice {
  /** Whether code can say if its test holds. */
  code_can_judge: boolean
  data: string
  /** How it starts: with a job the user submits, or in a chat where Athena does it. */
  how: 'chat' | 'job'
  id: string
  place: SlicePlace
  position: number
  /** Its file in the project; null when it has to be written first. */
  script: null | string
  /** The SHA-256 of that file when the plan was last checked; null when it was not compared by its content. */
  script_sha256?: null | string
  shows: string
  status: SliceStatus
  test: string
  title: string
  /** Null for one that was never started. */
  work: null | SliceDone
  worst: Worst
  worst_from: WorstFrom
}

/** What of a file went to the model: its text, a table's columns and number of rows, or the names of its settings.
 *  `reading`: the text of a script on the HPC or Expedition, in a request of its own that asked what it does. */
export type SentKind = 'keys' | 'reading' | 'table' | 'text'

export interface SentFile {
  path: string
  what: SentKind
}

/** A model that was asked before the one that wrote the plan, and what it got besides the ticket and names of files. */
export interface AskedBefore {
  model: string
  sent: readonly SentFile[]
}

/** A place whose files were not looked at, or not all. `words`: why, such as "it is not connected". */
export interface PlaceTrouble {
  place: SlicePlace
  why: string
  words: string
}

/** A file the plan rests on. */
export interface PlanSource {
  /** Of a table. */
  columns?: null | readonly string[]
  /** What the last look found different, in words. */
  found: null | string
  /** What it means for the plan. */
  means: null | string
  /** What two looks at it are compared by: its content (`sha256`), its size and time (`stat`), or its size and first
   *  part (`start`). */
  method?: string
  path: string
  place: SlicePlace
  /** Null for one that was not sent. */
  sent: null | SentKind
  state: 'changed' | 'gone' | 'same' | 'unknown'
}

export interface Plan {
  asked: null | string
  asked_before?: readonly AskedBefore[]
  author: 'athena' | 'user'
  /** Why it cannot be approved yet. */
  blocks: readonly string[]
  commit: null | string
  file: null | string
  /** Whether the file is still as Athena wrote it. */
  file_state: 'changed' | 'gone' | 'ok'
  goal: string
  hash: null | string
  id: string
  /** The id of the model that wrote it; null for one the user wrote. */
  model: null | string
  /** Where files were not looked at when it was written. */
  not_read: readonly PlaceTrouble[]
  /** The places whose data its words may hold: only a model that may be given that gets them. */
  places: readonly SlicePlace[]
  /** What the checks found. */
  problems: readonly { code: string; slice: null | number; words: string }[]
  question: null | { default: string; options: readonly string[]; text: string }
  settled: null | string
  slices: readonly PlanSlice[]
  sources: readonly PlanSource[]
  status: 'approved' | 'in_review' | 'rejected' | 'stale' | 'superseded'
  /** Each slice waits for the user's check. The last one always does. */
  stops: boolean
  /** The places that did not answer when its files were last looked at. */
  unchecked: readonly PlaceTrouble[]
  version: number
}

export interface PlanVersion {
  asked: null | string
  author: 'athena' | 'user'
  id: string
  settled: null | string
  status: string
  version: number
}

export interface PlanAnswer {
  plan: null | Plan
  versions: readonly PlanVersion[]
}

/** A slice as the user writes it. */
export interface TypedSlice {
  data: string
  place: SlicePlace
  script: null | string
  shows: string
  test: string
  title: string
  worst: null | Partial<Worst>
}

export interface TypedPlan {
  goal: string
  slices: readonly TypedSlice[]
}

export interface PlanLook {
  /** Null until the first answer. */
  answer: null | PlanAnswer
  error: null | string
  reload: () => void
}

/** `version`: null for the one that counts now. */
export function usePlan({ id, rev }: WorkItem, version: null | number): PlanLook {
  const [answer, setAnswer] = useState<null | PlanAnswer>(null)
  const [error, setError] = useState<null | string>(null)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    let there = true
    let last = 0

    const load = () => {
      const mine = ++last

      // A late answer of an older look says nothing about now.
      const current = () => there && mine === last

      askPlugin<PlanAnswer>(PLAN_RPC.get, { item_id: id, ...(version === null ? {} : { version }) }).then(
        next => {
          if (current()) {
            setAnswer(next)
            setError(null)
          }
        },
        (failure: unknown) => current() && setError(failure instanceof Error ? failure.message : String(failure))
      )
    }

    load()
    window.addEventListener('focus', load)

    return () => {
      there = false
      window.removeEventListener('focus', load)
    }
  }, [asked, id, rev, version])

  return { answer, error, reload: () => setAsked(count => count + 1) }
}

/** One change of a plan, or of a slice of it (slice-store.ts). Answers what the plugin said. */
export async function askPlan<T extends { item: WorkItem }>(
  item: WorkItem,
  method: string,
  params: Record<string, unknown>
): Promise<T> {
  try {
    const answer = await askPlugin<T>(method, { ...params, rev: item.rev })

    keepOne(answer.item)

    return answer
  } catch (error) {
    await refreshWork(item.project_id).catch(() => undefined)

    throw error
  }
}

const changePlan = async (item: WorkItem, method: string, params: Record<string, unknown>): Promise<void> =>
  void (await askPlan(item, method, params))

export const startPlan = (item: WorkItem): Promise<void> => changePlan(item, PLAN_RPC.start, { item_id: item.id })

/** An answer of the model that still comes is not used. */
export const stopPlan = (item: WorkItem): Promise<void> => changePlan(item, PLAN_RPC.stop, { item_id: item.id })

/** The next version: a change in words, or the other answer to its question. */
export const revisePlan = (item: WorkItem, plan: Plan, change: { asked: string } | { settled: string }): Promise<void> =>
  changePlan(item, PLAN_RPC.revise, { ...change, plan_id: plan.id })

/** A version the user wrote, from nothing or from the version `from`. */
export const savePlan = (item: WorkItem, plan: TypedPlan, from: null | Plan): Promise<void> =>
  changePlan(item, PLAN_RPC.save, { item_id: item.id, plan, ...(from ? { based_on: from.id } : {}) })

/** `all`: the other slices on its place that have no worst case get it too. */
export const setWorst = (item: WorkItem, plan: Plan, position: number, worst: Partial<Worst>, all: boolean): Promise<void> =>
  changePlan(item, PLAN_RPC.worst, { all, hash: plan.hash, plan_id: plan.id, position, worst })

export const checkPlan = (item: WorkItem, plan: Plan): Promise<void> => changePlan(item, PLAN_RPC.check, { plan_id: plan.id })

/**
 * Main hears what the user approves, as it is on the screen, beside the plugin: the plugin's database is not enough for it
 * (electron/athena/project-small-record.ts). Without an answer nothing is refused: main shows the script and says that it
 * could not confirm the approval.
 */
export async function tellApproved({ id, project_id }: WorkItem, plan: Plan, slices = plan.slices): Promise<void> {
  const withJobs = slices.filter(({ place }) => place !== 'laptop')

  if (withJobs.length > 0) {
    await projectsApi()
      ?.approveSlices?.({
        item: id,
        plan: plan.id,
        project: project_id,
        slices: withJobs.map(({ id: slice, script_sha256, worst }) => ({
          most: { cpus: worst.cpus ?? 0, gpus: worst.gpus ?? 0, memoryMb: worst.memory_mb ?? 0, minutes: worst.minutes ?? 0 },
          sha256: script_sha256 ?? null,
          slice
        }))
      })
      .catch(() => undefined)
  }
}

/** The version the user saw, by its hash. */
export async function approvePlan(item: WorkItem, plan: Plan): Promise<void> {
  await tellApproved(item, plan)
  await changePlan(item, PLAN_RPC.approve, { hash: plan.hash, plan_id: plan.id })
}

export const rejectPlan = (item: WorkItem, plan: Plan): Promise<void> => changePlan(item, PLAN_RPC.reject, { plan_id: plan.id })
