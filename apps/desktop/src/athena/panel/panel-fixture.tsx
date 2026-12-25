/**
 * Test fixture for F24's tests: Hermes's whole left panel with two projects (Lab, a managed folder, and Mine, from an
 * existing disk folder), the Home bucket, and chats in each.
 */

import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'

import { ChatSidebar } from '@/app/chat/sidebar'
import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { SidebarProvider } from '@/components/ui/sidebar'
import type { SessionInfo } from '@/hermes'
import {
  $pinnedSessionIds,
  $sidebarProjectOrderIds,
  $sidebarRecentsOpen,
  $sidebarSessionOrderIds,
  $sidebarSessionOrderManual,
  $sidebarWorkspaceNodeOpen,
  resetSidebarView
} from '@/store/layout'
import { $profiles } from '@/store/profile'
import { exitProjectScope } from '@/store/project-scope'
import { $activeProjectId, $projectTree } from '@/store/projects'
import { $sessions, $sessionsLoading } from '@/store/session'
import { $removedSessionIds } from '@/store/session-removal'
import { makeSessionInfo } from '@/test/session-info'

import { lab, LAB_PATH, mine, resetFolderTree } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { $projectsSectionOpen } from './layout'

export const MINE_PATH = mine.path as string
export const HOME_PATH = '/Users/someone'

const now = Math.floor(Date.now() / 1000)

/** A chat `minutes` old in the folder `cwd`. */
export const chat = (id: string, cwd: null | string, minutes = 1, patch: Partial<SessionInfo> = {}): SessionInfo =>
  makeSessionInfo({
    cwd,
    id,
    last_active: now - minutes * 60,
    message_count: 2,
    profile: 'default',
    source: 'desktop',
    started_at: now - minutes * 60,
    title: `Chat ${id}`,
    ...patch
  })

export const CHATS = [
  chat('lab-1', LAB_PATH, 1),
  chat('free-1', HOME_PATH, 2),
  chat('mine-1', MINE_PATH, 3),
  chat('lab-2', LAB_PATH, 4),
  chat('free-2', HOME_PATH, 5)
]

/** The tree the gateway would send for `chats`: Home first, then Lab and Mine. */
export function treeFor(chats: SessionInfo[]): SidebarProjectTree[] {
  const node = (base: Partial<SidebarProjectTree>, cwd: string) => {
    const own = chats.filter(session => session.cwd === cwd)

    return {
      ...base,
      lastActive: own[0]?.last_active ?? 0,
      previewSessions: own.slice(0, 3),
      repos: base.path ? [{ groups: [], id: cwd, label: base.label, path: cwd, sessionCount: own.length }] : [],
      sessionCount: own.length,
      sessionIds: own.map(session => session.id)
    } as SidebarProjectTree
  }

  return [
    node({ id: '__no_project__', isNoProject: true, label: 'Home', path: null }, HOME_PATH),
    node(lab, LAB_PATH),
    node(mine, MINE_PATH)
  ]
}

/** Put the stores in place; returns the cleanup of the config. */
export function preparePanel(chats: SessionInfo[] = CHATS, features: Record<string, 'off' | 'on'> = {}): () => void {
  resetFolderTree()
  exitProjectScope()
  resetSidebarView()
  $activeProjectId.set(null)
  $profiles.set([])
  $sessions.set(chats)
  $sessionsLoading.set(false)
  $removedSessionIds.set(new Set())
  $projectTree.set(treeFor(chats))
  $pinnedSessionIds.set([])
  $sidebarProjectOrderIds.set([])
  $sidebarSessionOrderIds.set([])
  $sidebarSessionOrderManual.set(false)
  $sidebarWorkspaceNodeOpen.set({})
  $sidebarRecentsOpen.set(true)
  $projectsSectionOpen.set(true)

  return applyFoldersConfig(features)
}

const noop = () => {}

export function renderPanel(handlers: Partial<React.ComponentProps<typeof ChatSidebar>> = {}, at = '/') {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <SidebarProvider>
        <ChatSidebar
          currentView="chat"
          onArchiveSession={noop}
          onBranchSession={noop}
          onDeleteSession={noop}
          onLoadMoreSessions={noop}
          onManageCronJob={noop}
          onNavigate={noop}
          onNewSessionInWorkspace={noop}
          onNewSessionSplit={noop}
          onResumeSession={noop}
          onRetrySessions={async () => {}}
          onTriggerCronJob={async () => {}}
          {...handlers}
        />
      </SidebarProvider>
    </MemoryRouter>
  )
}

/** The sections' headings, in order. */
export const headings = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-slot="sidebar-panel-label"]')].map(label => label.textContent ?? '')

/** One section, by its heading. */
export function section(name: string) {
  const heading = screen
    .getAllByText(name)
    .map(label => label.closest('[data-slot="sidebar-panel-label"]'))
    .find(Boolean)

  return within(heading!.closest('[data-slot="sidebar-group"]') as HTMLElement)
}

/** The chats a section lists, by title. */
export const chatsIn = (name: string): string[] =>
  section(name)
    .queryAllByText(/^Chat /)
    .map(title => title.textContent ?? '')
