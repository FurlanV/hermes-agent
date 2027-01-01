/**
 * One line of work for every project (F39 slice 03), from one call of the plugin: `work.summary`. The left panel says
 * it on the projects' rows (row-line.ts).
 *
 * `$workSummary` asks while something shows it: at once, when the gateway opens, when `projects.db` changed, when
 * main's record of runs changed and when the window gets the focus. One call is under way at a time; what happens
 * meanwhile asks once more. Null: not known yet. A gateway without the call has no tickets to tell: an empty map.
 *
 * While the Inbox is open (slice 20, inbox.tsx) the same call also brings the questions of all projects,
 * `$openQuestions`: `$inboxOpened` says since when.
 */

import { atom, onMount } from 'nanostores'
import { useEffect } from 'react'

import { $projectsChangeTick } from '@/store/live-sync'
import { $gatewayState } from '@/store/session'

import { $projectTreeOwner } from '../folders/new-chat-scope'
import { foldersRequest } from '../folders/store'

import { $projectTabsOn } from './gate'
import { noSuchCall, projectsApi, readItem, refreshWork, WORK_RPC } from './store'
import { comeTo, leave } from './visit'
import type { DayRow, WorkItem } from './work-types'

/** Jobs of tickets by the place they run on. */
export type JobsByPlace = Readonly<Record<string, number>>

export interface WorkSummary {
  /** When a ticket last changed, in seconds. */
  active_at: null | number
  needs_you: number
  project_id: string
  queued: JobsByPlace
  running: JobsByPlace
}

/** Of the projects that have work; any other has none. */
export const $workSummary = atom<null | ReadonlyMap<string, WorkSummary>>(null)

const NOTHING: ReadonlyMap<string, WorkSummary> = new Map()

/** What waits for the user in all projects, in the plugin's order. */
export interface OpenQuestions {
  /** The tickets of the rows. */
  items: readonly WorkItem[]
  rows: readonly DayRow[]
}

/** When the user came to the Inbox, in seconds; null while it is closed. */
export const $inboxOpened = atom<null | number>(null)
/** As the Inbox had them last; null until the first answer. */
export const $openQuestions = atom<null | OpenQuestions>(null)
/** Why the last call gave nothing. */
export const $summaryError = atom<null | string>(null)

/** The gateway knows tickets and not this part of the answer. */
const OLD_GATEWAY = 'the gateway is older than this app. Update Athena.'

interface SummaryAnswer {
  projects?: WorkSummary[]
  questions?: { items: WorkItem[]; rows: DayRow[] }
}

function keepQuestions({ questions }: SummaryAnswer): void {
  if (!questions) {
    throw new Error(OLD_GATEWAY)
  }

  const next: OpenQuestions = { items: questions.items.map(readItem), rows: questions.rows }

  if (JSON.stringify($openQuestions.get()) !== JSON.stringify(next)) {
    $openQuestions.set(next)
  }
}

async function ask(): Promise<void> {
  if (!$projectTabsOn.get() || $gatewayState.get() !== 'open') {
    return
  }

  const opened = $inboxOpened.get()

  try {
    const answer = await foldersRequest<SummaryAnswer>(WORK_RPC.summary, opened === null ? {} : { opened })

    $workSummary.set(new Map((answer.projects ?? []).map(project => [project.project_id, project])))

    if (opened !== null) {
      keepQuestions(answer)
    }

    $summaryError.set(null)
  } catch (error) {
    if (noSuchCall(error)) {
      $workSummary.set(NOTHING)
      $openQuestions.set({ items: [], rows: [] })
    } else {
      // What is known stays: the next change asks again.
      $summaryError.set(error instanceof Error ? error.message : String(error))
    }
  }
}

let last: Promise<void> = Promise.resolve()
let waiting: null | Promise<void> = null

/** Ask once more. Settled when an answer to it is there. */
export function refreshSummary(): Promise<void> {
  if (!waiting) {
    waiting = last.then(() => {
      waiting = null

      return ask()
    })
    last = waiting
  }

  return waiting
}

/** After the user did something with a ticket: its project anew, and the Inbox where that is open. */
export function refreshAnswered(projectId: string): Promise<unknown> {
  const work = refreshWork(projectId).catch(() => undefined)

  return $inboxOpened.get() === null ? work : Promise.all([work, refreshSummary()])
}

onMount($workSummary, () => {
  const askAgain = () => void refreshSummary()
  let profile = $projectTreeOwner.get()?.profile

  // The projects of another profile have their own tickets: what was known says nothing about them.
  const askOther = (owner: ReturnType<typeof $projectTreeOwner.get>) => {
    if (owner?.profile !== profile) {
      profile = owner?.profile
      $workSummary.set(null)
      $openQuestions.set(null)
      askAgain()
    }
  }

  const off = [
    $projectTabsOn.subscribe(askAgain),
    $gatewayState.listen(askAgain),
    $projectTreeOwner.listen(askOther),
    $projectsChangeTick.listen(askAgain),
    projectsApi()?.onChanged(askAgain)
  ]

  window.addEventListener('focus', askAgain)

  return () => {
    off.forEach(stop => stop?.())
    window.removeEventListener('focus', askAgain)
  }
})

/** Tell the plugin that the user looks at the project (visit.ts). Once when its page opens, whatever the tabs do. */
export function useProjectVisit(projectId: string): void {
  useEffect(() => {
    const look = () => {
      // The tickets were read for the visit before.
      if (comeTo(projectId)) {
        void refreshWork(projectId).catch(() => undefined)
      }
    }

    const away = () => leave(projectId)

    comeTo(projectId)
    window.addEventListener('focus', look)
    window.addEventListener('blur', away)

    return () => {
      window.removeEventListener('focus', look)
      window.removeEventListener('blur', away)
      away()
    }
  }, [projectId])
}
