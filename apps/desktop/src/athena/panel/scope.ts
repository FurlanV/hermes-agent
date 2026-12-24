/**
 * F24: the project the user is in, for the three-section panel.
 *
 * Hermes keeps one value for two things (`$projectScope`): the project its panel shows alone, and the project a new
 * chat starts in (`resolveNewSessionCwd`). This panel always shows everything, so it reads the value only for the
 * second (`usePanelScope`) and leaves it where Hermes leaves it with its "back" row: when the user starts a chat with no
 * project, or opens one that is not in the project (`leaveProjectOf`). A project that is entered from elsewhere (the
 * command palette, a new project, an agent that moved) is shown by opening its row (`useProjectEntered`).
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef } from 'react'

import { sessionBucketId, type SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import type { SessionInfo } from '@/hermes'
import { setWorkspaceNodeOpen } from '@/store/layout'
import { $projectScope, ALL_PROJECTS, exitProjectScope } from '@/store/project-scope'
import { $projectOwnerBySessionId, $projects } from '@/store/projects'

import { isManagedFolder } from '../folders/store'

import { $projectsSectionOpen } from './layout'

/** The project Hermes's panel shows alone. The three-section panel shows none alone. */
export function usePanelScope(sections: boolean): string {
  const scope = useStore($projectScope)

  return sections ? ALL_PROJECTS : scope
}

/** The user opens `session`, or starts a chat with no project: out of the project they were in, unless it is its. */
export function leaveProjectOf(session?: SessionInfo): void {
  const scope = $projectScope.get()

  if (
    scope !== ALL_PROJECTS &&
    !(session && sessionBucketId(session, $projects.get(), $projectOwnerBySessionId.get()) === scope)
  ) {
    exitProjectScope()
  }
}

/** `run`, which starts a chat with no project, as the panel does it: the next one is not in the project left either. */
export const withoutProject =
  <Args extends unknown[]>(sections: boolean, run: (...args: Args) => void) =>
  (...args: Args): void => {
    if (sections) {
      leaveProjectOf()
    }

    run(...args)
  }

/**
 * The click on a project's name. `enter` is Hermes's enter, which opens the page of a project that has one; the panel
 * then stays as it is. A project with no page opens in place.
 */
export function useProjectEntered(
  projects: SidebarProjectTree[],
  enter: ((id: string) => void) | undefined
): (id: string) => void {
  const clicked = useRef(false)

  useEffect(
    () =>
      $projectScope.listen(id => {
        if (!clicked.current && id !== ALL_PROJECTS) {
          $projectsSectionOpen.set(true)
          setWorkspaceNodeOpen(id, true)
        }
      }),
    []
  )

  // A stored project that is gone (removed, or of another profile) must not get the next chat.
  const scope = useStore($projectScope)
  const gone = scope !== ALL_PROJECTS && projects.length > 0 && !projects.some(project => project.id === scope)

  useEffect(() => {
    if (gone) {
      exitProjectScope()
    }
  }, [gone])

  return id => {
    clicked.current = true
    enter?.(id)
    clicked.current = false

    if (!isManagedFolder(id)) {
      setWorkspaceNodeOpen(id, true)
    }
  }
}
