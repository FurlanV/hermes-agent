/**
 * F37 slice 24: where a new chat starts while the message box has a project button (rows F37 and F18 on).
 *
 * A new chat starts with no project, unless a project's page is open. The project the left panel was last opened in
 * does not count, as nothing on the screen says it. With either row off, `newChatScope()` is that project, as before.
 *
 * This module stays light: `store/projects.ts` imports it.
 */

import { atom, computed } from 'nanostores'

import { activeGatewayConnectionId } from '@/store/gateway'
import { $activeGatewayProfile, $newChatProfile, normalizeProfileKey, resolveNewChatOwnerRoute } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'

import { FOLDER_PAGE_ROUTE } from '../../../electron/athena/project-folders-types'
import { $athenaLook } from '../look/look'

import { $athenaFoldersOn } from './gate'

/** A new chat's message box has a project button, and what the button says decides where the chat is made. */
export const $newChatProjectOn = computed([$athenaLook, $athenaFoldersOn], (look, folders) => look && folders)

export interface ProjectTreeOwner {
  connectionId: null | string
  /** Null in the view of all profiles: its projects belong to several. */
  profile: null | string
}

/** Whose projects `$projectTree` holds. Null until the first answer. */
export const $projectTreeOwner = atom<null | ProjectTreeOwner>(null)

export function setProjectTreeOwner({ connectionId, profile }: { connectionId: null | string; profile?: string }): void {
  $projectTreeOwner.set({ connectionId, profile: profile ? normalizeProfileKey(profile) : null })
}

/** The legacy door has no connection id, and leads to this computer's own gateway. */
const connectionKey = (id: null | string | undefined) => (id && id !== 'local' ? id : null)

/** Whether the loaded projects are those of `profile`; the one in use when not given. A chat goes in no other's. */
export function projectsAreOf(profile?: null | string, connectionId?: null | string): boolean {
  const owner = $projectTreeOwner.get()
  const active = normalizeProfileKey($activeGatewayProfile.get())

  return (
    !owner ||
    (normalizeProfileKey(profile || active) === (owner.profile ?? active) &&
      connectionKey(connectionId ?? activeGatewayConnectionId()) === connectionKey(owner.connectionId))
  )
}

/** The same, of the profile the next new chat is made in. */
export function newChatIsHere(profile?: string): boolean {
  const route = resolveNewChatOwnerRoute(profile)

  return projectsAreOf(profile || route?.profile || $newChatProfile.get(), route?.connectionId)
}

/** The project whose page is open, by its address. */
export function openProjectPage(): null | string {
  const [path, query] = window.location.hash.replace(/^#/, '').split('?')

  return path === FOLDER_PAGE_ROUTE ? new URLSearchParams(query).get('id') : null
}

/** The project a new chat starts in, as upstream's scope: a project's id, or `ALL_PROJECTS` for none. */
export function newChatScope(profile?: string): string {
  // The folders first: without them the look is not asked, and hermes' tests have no window to ask it of.
  if (!$athenaFoldersOn.get() || !$newChatProjectOn.get()) {
    return $projectScope.get()
  }

  return (newChatIsHere(profile) && openProjectPage()) || ALL_PROJECTS
}
