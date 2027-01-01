/**
 * When the user came to a project's page, and when they were there before (F39 slice 06): what "Since you left" and the
 * rows answered on this visit are measured from.
 *
 * - The plugin keeps one time for a project, the last one it was told (`visit`), and answers with the one before. So
 *   the answer is kept here: a second call would give the time of the first.
 * - A visit is one sitting. A ticket or a chat that is opened from the page and left again, and a look at another
 *   window, are part of it. After half an hour away the next look is a new visit.
 * - The time the user leaves is told too, at most every five minutes: each telling makes every window read again.
 *
 * Times of the plugin are in seconds, by the clock of this computer.
 */

import { atom } from 'nanostores'

import { foldersRequest } from '../folders/store'

export const VISIT_RPC = 'plugin.athena_projects.visit'

/** Away for longer than this, the next look is a new visit. */
export const SITTING_MS = 30 * 60_000
const TELL_AGAIN_MS = 5 * 60_000

export interface Visit {
  opened: number
  /** When the user was there before; null for the first time, or when the plugin did not say. */
  since: null | number
}

/** The visit of each project's page; none until the plugin answered. */
export const $visits = atom<Readonly<Record<string, Visit>>>({})

/** When each page was last looked at, and when the plugin was last told, in ms. */
const looked = new Map<string, number>()
const told = new Map<string, number>()
const asking = new Map<string, Promise<void>>()

/** It only feeds "since you left": a page must not fail without it. */
async function tell(projectId: string): Promise<{ now?: number; seen_at?: null | number } | null> {
  told.set(projectId, Date.now())

  return foldersRequest<{ now?: number; seen_at?: null | number }>(VISIT_RPC, { project_id: projectId }).catch(() => null)
}

/** The user looks at the page. Whether this is a new visit; its answer is awaited by `visitOf`. */
export function comeTo(projectId: string): boolean {
  const last = looked.get(projectId)

  looked.set(projectId, Date.now())

  if (asking.has(projectId) || ($visits.get()[projectId] && last !== undefined && Date.now() - last < SITTING_MS)) {
    return false
  }

  const mine = tell(projectId).then(answer => {
    asking.delete(projectId)
    $visits.set({
      ...$visits.get(),
      [projectId]: { opened: answer?.now ?? Math.floor(Date.now() / 1000), since: answer?.seen_at ?? null }
    })
  })

  asking.set(projectId, mine)

  return true
}

/** The user looks away, or leaves the page. */
export function leave(projectId: string): void {
  looked.set(projectId, Date.now())

  if (!asking.has(projectId) && Date.now() - (told.get(projectId) ?? 0) > TELL_AGAIN_MS) {
    void tell(projectId)
  }
}

/** The visit the page is in, once it is known; null when no page of the project was opened. */
export async function visitOf(projectId: string): Promise<null | Visit> {
  await asking.get(projectId)

  return $visits.get()[projectId] ?? null
}

/** For the tests: no page was opened yet. */
export function forgetVisits(): void {
  $visits.set({})
  looked.clear()
  told.clear()
  asking.clear()
}
