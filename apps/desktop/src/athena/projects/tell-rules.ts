/**
 * What this window tells main for the rules of a project (F39 slice 05, electron/athena/project-rules.ts): that the user
 * opened a chat, so main knows the chat's project from then on, before the agent does anything in it; and that the user
 * removed a project, so main stops counting it. Main looks both up by itself and takes neither as said. Nothing is told
 * while row F39 is off and outside Electron.
 */

import { computed } from 'nanostores'

import type { ProjectRulesApi } from '../../../electron/athena/project-rule-types'
import { PROJECTS_FEATURE } from '../../../electron/athena/project-run-types'
import { $selectedStoredSessionId } from '../../store/session'
import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

const $on = computed($clientConfig, snapshot => rowIsOn(snapshot, PROJECTS_FEATURE))
const $opened = computed([$on, $selectedStoredSessionId], (on, chat) => (on ? chat : null))

const api = (): Partial<ProjectRulesApi> | undefined =>
  (window as { athenaDesktop?: { projects?: Partial<ProjectRulesApi> } }).athenaDesktop?.projects

/** Tell main of each chat that is opened. Returns the unsubscribe. */
export const connectOpenedChats = (): (() => void) =>
  $opened.subscribe(chat => {
    if (chat) {
      void api()
        ?.chatOpened?.({ chat })
        .catch(() => {})
    }
  })

/** The user removed a project, and Hermes has it no more. */
export function tellProjectRemoved(project: string): void {
  if ($on.get()) {
    void api()
      ?.forget?.({ project })
      .catch(() => {})
  }
}
