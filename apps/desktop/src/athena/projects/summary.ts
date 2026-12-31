/**
 * One line of work for every project (F39 slice 03), from one call of the plugin: `work.summary`. The left panel says
 * it on the projects' rows (row-line.ts).
 *
 * `$workSummary` asks while something shows it: at once, when the gateway opens, when `projects.db` changed, when
 * main's record of runs changed and when the window gets the focus. One call is under way at a time; what happens
 * meanwhile asks once more. Null: not known yet. A gateway without the call has no tickets to tell: an empty map.
 */

import { atom, onMount } from 'nanostores'
import { useEffect } from 'react'

import { $projectsChangeTick } from '@/store/live-sync'
import { $gatewayState } from '@/store/session'

import { $projectTreeOwner } from '../folders/new-chat-scope'
import { foldersRequest } from '../folders/store'

import { $projectTabsOn } from './gate'
import { noSuchCall, projectsApi, refreshWork, WORK_RPC } from './store'
import { comeTo, leave } from './visit'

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

let asking = false
let again = false

export async function refreshSummary(): Promise<void> {
  if (!$projectTabsOn.get() || $gatewayState.get() !== 'open') {
    return
  }

  if (asking) {
    again = true

    return
  }

  asking = true

  try {
    const { projects } = await foldersRequest<{ projects?: WorkSummary[] }>(WORK_RPC.summary)

    $workSummary.set(new Map((projects ?? []).map(project => [project.project_id, project])))
  } catch (error) {
    // Any other failure keeps what is known: the next change asks again.
    if (noSuchCall(error)) {
      $workSummary.set(NOTHING)
    }
  } finally {
    asking = false
  }

  if (again) {
    again = false
    await refreshSummary()
  }
}

onMount($workSummary, () => {
  const ask = () => void refreshSummary()
  let profile = $projectTreeOwner.get()?.profile

  // The projects of another profile have their own tickets: what was known says nothing about them.
  const askOther = (owner: ReturnType<typeof $projectTreeOwner.get>) => {
    if (owner?.profile !== profile) {
      profile = owner?.profile
      $workSummary.set(null)
      ask()
    }
  }

  const off = [
    $projectTabsOn.subscribe(ask),
    $gatewayState.listen(ask),
    $projectTreeOwner.listen(askOther),
    $projectsChangeTick.listen(ask),
    projectsApi()?.onChanged(ask)
  ]

  window.addEventListener('focus', ask)

  return () => {
    off.forEach(stop => stop?.())
    window.removeEventListener('focus', ask)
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
