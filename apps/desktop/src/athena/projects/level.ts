/**
 * F39 slice 05: how far Athena may go in a project, as the window shows it. Main keeps it and holds every job and every
 * write to it (electron/athena/project-rules.ts): this file asks, caches and hands over the user's choice.
 *
 * - `useProjectLevel(id)`: what main says, asked when a page opens and when a level or the admin's highest changed. Null
 *   before the first answer.
 * - `chooseLevel(id, level)`: answers whether main took it. What is shown is always main's answer, never the choice.
 * - `pauseProject(id, paused)`: the same for the pause of a project (slice 11), which comes with the level.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect, useState } from 'react'

import type {
  ProjectLevel,
  ProjectLevelResult,
  ProjectLevelView,
  ProjectRulesApi
} from '../../../electron/athena/project-rule-types'

import { $projectWorkOn } from './gate'

export const $projectLevels = atom<Readonly<Record<string, ProjectLevelView>>>({})

export const rulesApi = (): ProjectRulesApi | undefined =>
  (window as { athenaDesktop?: { projects?: ProjectRulesApi } }).athenaDesktop?.projects

const NO_ANSWER = { status: 'not_saved' } as const

/** Main has the pause (slice 11). `at`: since when, where it is known. */
export type Pause = null | { at?: string }

/** Takes over what main says; false when it said nothing of the level. */
function keep(projectId: string, answer: ProjectLevelResult): boolean {
  if (answer.status !== 'ok') {
    return false
  }

  const { back, level, off, paused, problem } = answer

  $projectLevels.set({
    ...$projectLevels.get(),
    [projectId]: { ...(back ? { back } : {}), level, off, ...(paused ? { paused } : {}), ...(problem ? { problem } : {}) }
  })

  return true
}

const load = async (projectId: string): Promise<boolean> =>
  keep(projectId, (await rulesApi()?.level({ project: projectId }).catch(() => NO_ANSWER)) ?? NO_ANSWER)

export async function chooseLevel(projectId: string, level: ProjectLevel): Promise<boolean> {
  const answer = await rulesApi()?.setLevel({ level, project: projectId }).catch(() => NO_ANSWER)

  if (keep(projectId, answer ?? NO_ANSWER)) {
    return true
  }

  // Such as one an admin took away meanwhile.
  await load(projectId)

  return false
}

/** The user pauses the project, or lets it go on. Answers whether main took it. */
export async function pauseProject(projectId: string, paused: boolean): Promise<boolean> {
  const answer = (await rulesApi()?.pause({ paused, project: projectId }).catch(() => NO_ANSWER)) ?? NO_ANSWER

  return keep(projectId, answer) && Boolean($projectLevels.get()[projectId]?.paused) === paused
}

export interface ShownLevel {
  /** Main did not say. */
  failed: boolean
  reload: () => void
  view: null | ProjectLevelView
}

export function useProjectLevel(projectId: string): ShownLevel {
  const on = useStore($projectWorkOn)
  const view = useStore($projectLevels)[projectId] ?? null
  const [failed, setFailed] = useState(false)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    if (!on || projectId === '') {
      return
    }

    let there = true
    const ask = () => void load(projectId).then(known => there && setFailed(!known))

    ask()

    const off = rulesApi()?.onLevelChanged(ask)

    return () => {
      there = false
      off?.()
    }
  }, [asked, on, projectId])

  return { failed: failed && view === null, reload: () => setAsked(count => count + 1), view: on ? view : null }
}
