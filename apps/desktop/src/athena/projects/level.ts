/**
 * F39 slice 05: how far Athena may go in a project, as the window shows it. Main keeps it and holds every job and every
 * write to it (electron/athena/project-rules.ts): this file asks, caches and hands over the user's choice.
 *
 * - `useProjectLevel(id)`: what main says, asked when a page opens and when a level or the admin's highest changed. Null
 *   before the first answer.
 * - `chooseLevel(id, level)`: answers whether main took it. What is shown is always main's answer, never the choice.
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

/** Takes over what main says; false when it said nothing of the level. */
function keep(projectId: string, answer: ProjectLevelResult): boolean {
  if (answer.status !== 'ok') {
    return false
  }

  const { back, level, off, problem } = answer

  $projectLevels.set({
    ...$projectLevels.get(),
    [projectId]: { ...(back ? { back } : {}), level, off, ...(problem ? { problem } : {}) }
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
