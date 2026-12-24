/**
 * F37 slice 24: the project of a new chat.
 *
 * `$newChatFolder` is the folder the chat's session is made in. The button in the message box reads it to say the
 * project, and the send takes the same value (`folderForSend`), so the two cannot differ. It is what was chosen for
 * this chat, or the default directory of Settings; never the folder of the chat that was open before, nor the one
 * hermes remembers from the last run.
 */

import { computed } from 'nanostores'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { activeGateway } from '@/store/gateway'
import { notifyError } from '@/store/notifications'
import {
  $activeGatewayProfile,
  $newChatConnectionId,
  $newChatProfile,
  $newChatRoute,
  normalizeProfileKey
} from '@/store/profile'
import {
  $activeProjectId,
  $projectDialog,
  $projects,
  $projectTree,
  openProjectCreate,
  projectIdForCwd,
  projectRootCwd
} from '@/store/projects'
import {
  $activeSessionId,
  $connection,
  $currentCwd,
  $newChatWorkspaceTarget,
  $newChatWorkspaceTargetGeneration,
  $selectedStoredSessionId,
  type NewChatWorkspaceTarget,
  sessionMatchesStoredId,
  setCurrentBranch,
  setCurrentCwdExplicit,
  setCurrentCwdTransient,
  setNewChatWorkspaceTarget,
  setSessions,
  workspaceCwdForNewSession
} from '@/store/session'
import { ambientRequestFor } from '@/store/session-gone-latch'
import { $sessionStates, knownOwnerForSession, requestForOwnedSession, writeSessionState } from '@/store/session-states'

import { folderGone } from './folder-gone'
import { afterFolderMoveCheck } from './move-words'
import { $newChatProjectOn, $projectTreeOwner, newChatIsHere, openProjectPage, projectsAreOf } from './new-chat-scope'

/** The folder the next new chat is made in; empty for none. */
export const $newChatFolder = computed(
  // The generation and the live folder also say when the default directory was read again.
  [$newChatWorkspaceTarget, $newChatProfile, $activeGatewayProfile, $newChatWorkspaceTargetGeneration, $currentCwd],
  (target, pinned, active) =>
    target === undefined ? workspaceCwdForNewSession((pinned || active).trim()) : (target ?? '').trim()
)

/** The project the left panel lists a chat made in `folder` under, if any. */
function projectAt(folder: string): null | SidebarProjectTree {
  const id = folder ? projectIdForCwd(folder) : null
  const project = id ? $projectTree.get().find(node => node.id === id) : undefined

  return project && !project.isNoProject ? project : null
}

/** Where the next new chat is made: what its project button says. */
export const $newChatPlace = computed(
  [
    $newChatFolder,
    $projectTree,
    $projectTreeOwner,
    $newChatRoute,
    $newChatConnectionId,
    $newChatProfile,
    $activeGatewayProfile
  ],
  folder => ({ folder, project: newChatIsHere() ? projectAt(folder) : null })
)

/** Whether a chat that has its session is one of the profile whose projects are loaded. */
export function chatIsHere(runtimeId: string): boolean {
  const owner = knownOwnerForSession(runtimeId)

  return typeof owner === 'string' ? projectsAreOf(owner) : projectsAreOf(owner?.profile, owner?.connectionId)
}

/** The project of a chat that has its session. */
export const projectOfChat = (runtimeId: string, cwd: string) => (chatIsHere(runtimeId) ? projectAt(cwd.trim()) : null)

/** The folder of the session a send makes. `upstream` is hermes's own answer, for while the button is off. */
export function folderForSend(upstream: string): string {
  if (!$newChatProjectOn.get()) {
    return upstream
  }

  const { folder, project } = $newChatPlace.get()

  if (project) {
    // Else a profile with a folder of its own takes the chat there, and not to the project the button names.
    setCurrentCwdExplicit(true)
  }

  return folder
}

/**
 * A new chat's options, with its project: the one whose page is open, else none. A chat that keeps its unsent text
 * keeps its project too. Options that name a folder are left as they are.
 */
export function withNewChatProject<T extends { rotateFreshDraftKey?: boolean; workspaceTarget?: NewChatWorkspaceTarget }>(
  options: T
): T {
  if (!$newChatProjectOn.get() || options.workspaceTarget !== undefined) {
    return options
  }

  const page = newChatIsHere() ? openProjectPage() : null
  const opened = page && projectRootCwd($projectTree.get().find(node => node.id === page))
  const kept = options.rotateFreshDraftKey === false ? $newChatWorkspaceTarget.get() : undefined
  const workspaceTarget = opened || kept

  return workspaceTarget === undefined ? options : { ...options, workspaceTarget }
}

const isDraft = () => !$activeSessionId.get() && !$selectedStoredSessionId.get()

function setDraftFolder(folder: null | string): void {
  setCurrentCwdTransient(folder ?? '')
  setCurrentCwdExplicit(folder !== null)
  setCurrentBranch('')
  setNewChatWorkspaceTarget(folder)
}

/** A new chat in a tab or a split has its session from the start, so choosing moves it. */
async function moveEmptyChat(runtimeId: string, folder: null | string): Promise<void> {
  const gateway = activeGateway()

  if (!gateway) {
    throw new Error('Not connected')
  }

  const request = <T>(method: string, params: Record<string, unknown>) =>
    requestForOwnedSession<T>(runtimeId, ambientRequestFor(gateway), method, params)

  const owner = knownOwnerForSession(runtimeId)
  const profile = typeof owner === 'string' ? owner : (owner?.profile ?? normalizeProfileKey($activeGatewayProfile.get()))
  // With no project: the folder the gateway gives a chat that names none.
  const target = folder ?? (await request<{ cwd: string }>('config.get', { key: 'project', profile })).cwd

  const info = await afterFolderMoveCheck(target, () =>
    request<{ branch?: string; cwd?: string }>('session.cwd.set', { cwd: target, session_id: runtimeId })
  )

  const cwd = info.cwd || target
  const storedId = $sessionStates.get()[runtimeId]?.storedSessionId

  writeSessionState(runtimeId, state => ({ ...state, branch: info.branch || '', cwd }))

  if (storedId) {
    setSessions(rows => rows.map(row => (sessionMatchesStoredId(row, storedId) ? { ...row, cwd, git_repo_root: null } : row)))
  }
}

export const MOVE_FAILED = 'Could not change the project'

/** Put a chat with nothing sent yet in the project at `folder`, or in none. `runtimeId` is null before it has a session. */
export async function chooseProject(runtimeId: null | string, folder: null | string): Promise<void> {
  if (runtimeId) {
    await moveEmptyChat(runtimeId, folder).catch((error: unknown) => notifyError(error, MOVE_FAILED))

    return
  }

  setDraftFolder(folder)

  // The folder may be gone from the disk. That says so, and no chat starts there.
  if (folder && (await folderGone(folder)) && isDraft() && $newChatWorkspaceTarget.get() === folder) {
    setDraftFolder(null)
  }
}

/** Open the dialog that makes a project. The chat then goes in it, if nothing was sent meanwhile. */
export function startProject(runtimeId: null | string): void {
  const before = new Set($projects.get().map(project => project.id))

  openProjectCreate()

  if (!$projectDialog.get()) {
    return
  }

  const off = $projectDialog.listen(open => {
    if (open) {
      return
    }

    off()

    const made = $projects.get().find(project => project.id === $activeProjectId.get() && !before.has(project.id))
    const folder = made?.primary_path ?? made?.folders?.[0]?.path
    const unsent = runtimeId ? $sessionStates.get()[runtimeId]?.messages.length === 0 : isDraft()

    if (folder && unsent && (runtimeId ? chatIsHere(runtimeId) : newChatIsHere())) {
      void chooseProject(runtimeId, folder)
    }
  })
}

/**
 * Keep an unsent chat in step. Its project was deleted: it has none, and does not stay behind in the folder. And the
 * rest of the window (files, git) shows the folder the button says, not the one hermes remembers. Called once at boot.
 */
export function installNewChatProject(): () => void {
  const sync = () => {
    // A remote gateway's own folder is browsed there with no chat in it.
    if ($newChatProjectOn.get() && isDraft() && $connection.get()?.mode !== 'remote') {
      const folder = $newChatFolder.get()

      if ($currentCwd.get() !== folder) {
        setCurrentCwdTransient(folder)
      }
    }
  }

  let queued = false

  // What moves a chat sets its folder in several steps. Wait for the last.
  const syncSoon = () => {
    if (!queued) {
      queued = true
      queueMicrotask(() => {
        queued = false
        sync()
      })
    }
  }

  const offs = [
    $newChatPlace.listen((place, before) => {
      const gone =
        before?.project && newChatIsHere() && !$projectTree.get().some(node => node.id === before.project?.id)

      if (gone && place.folder === before.folder && $newChatWorkspaceTarget.get() && $newChatProjectOn.get()) {
        setNewChatWorkspaceTarget(null)
        setCurrentCwdExplicit(false)
      }

      syncSoon()
    }),
    ...[$currentCwd, $activeSessionId, $selectedStoredSessionId, $newChatProjectOn].map(store => store.listen(syncSoon))
  ]

  return () => offs.forEach(off => off())
}
