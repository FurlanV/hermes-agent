/** F24 slice 11: where a chat is, and where a chat with no project is. */

import {
  liveSessionProjectId,
  NO_PROJECT_ID,
  type SidebarProjectTree
} from '@/app/chat/sidebar/projects/workspace-groups'
import { $activeGatewayProfile, normalizeProfileKey } from '@/store/profile'
import { $projectOwnerBySessionId, $projects, $projectTree, projectIdForCwd } from '@/store/projects'
import { $sessions, sessionMatchesStoredId, workspaceCwdForNewSession } from '@/store/session'

import { foldersRequest } from '../folders/store'

import { PANEL_TEXT } from './text'

/** The project the left panel lists a chat under. Null for a chat in none, and for one of another profile. */
export function projectOfChat(sessionId: string): null | SidebarProjectTree {
  const session = $sessions.get().find(row => sessionMatchesStoredId(row, sessionId))
  const owners = $projectOwnerBySessionId.get()

  if (session?.profile && normalizeProfileKey(session.profile) !== normalizeProfileKey($activeGatewayProfile.get())) {
    return null
  }

  const id = session ? liveSessionProjectId(session, $projects.get(), owners) : owners.get(sessionId)

  return (id && id !== NO_PROJECT_ID && $projectTree.get().find(node => node.id === id && !node.isNoProject)) || null
}

/** Where the gateway runs. Not in a git repository: Hermes would list the chat under a project made from it. */
async function gatewayFolder(): Promise<string> {
  const { branch, cwd } = await foldersRequest<{ branch: string; cwd: string }>('config.get', { key: 'project' })

  return branch ? '~' : cwd
}

/** The folder of a new chat with no project: the default one of Settings, else the gateway's own. */
export async function folderWithNoProject(): Promise<string> {
  const folder = workspaceCwdForNewSession($activeGatewayProfile.get()) || (await gatewayFolder())

  const id = projectIdForCwd(folder)
  const project = id && $projectTree.get().find(node => node.id === id && !node.isNoProject)

  if (project) {
    throw new Error(PANEL_TEXT.noFolderOutside(project.label))
  }

  return folder
}
