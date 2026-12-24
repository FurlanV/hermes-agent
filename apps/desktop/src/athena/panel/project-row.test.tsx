import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { activeGateway } from '@/store/gateway'
import {
  $pinnedSessionIds,
  $sidebarWorkspaceNodeOpen,
  setSidebarShowAllSessions,
  setWorkspaceNodeOpen
} from '@/store/layout'
import { $projectTree } from '@/store/projects'
import { $sessions } from '@/store/session'
import { $removedSessionIds } from '@/store/session-removal'

import { LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $jobFailures } from '../managed/job-attention-store'

import { chat, CHATS, chatsIn, HOME_PATH, MINE_PATH, preparePanel, renderPanel, treeFor } from './panel-fixture'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null)
}))

let restore = () => {}

beforeEach(() => {
  restore = preparePanel()
})

afterEach(() => {
  cleanup()
  restore()
  $jobFailures.set({ seen: [], unseen: [] })
  $sidebarWorkspaceNodeOpen.set({})
  $sessions.set([])
  $projectTree.set([])
  vi.mocked(activeGateway).mockReturnValue(null)
})

const row = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-sessions-project="${id}"]`) as HTMLElement

const count = (container: HTMLElement, id: string) => within(row(container, id)).getByText(/^\d+ chats?$/).textContent

const toggle = (container: HTMLElement, id: string) => row(container, id).querySelector('button[aria-expanded]')!

const show = (chats: ReturnType<typeof chat>[]) => {
  $sessions.set(chats)
  $projectTree.set(treeFor(chats))
}

const five = Array.from({ length: 5 }, (_, i) => chat(`lab-${i}`, LAB_PATH, i + 1))

/** The gateway as the row's "Show all" asks it. */
const answerShowAll = (chats: ReturnType<typeof chat>[]) =>
  vi.mocked(activeGateway).mockReturnValue({
    connectionState: 'open',
    request: vi.fn(async (method: string) =>
      method === 'projects.project_sessions'
        ? {
            project: {
              ...treeFor(chats)[1],
              repos: [{ groups: [{ id: 'g', sessions: chats }], id: LAB_PATH, path: LAB_PATH, sessionCount: chats.length }]
            }
          }
        : { projects: treeFor(chats) }
    )
  } as never)

describe("a project's row (F24 slice 06)", () => {
  it.each([
    ['on', '.tabler-icon-folder-open', '.tabler-icon-folder'],
    ['off', '.codicon-folder-opened', '.codicon-folder']
  ] as const)('has a caret, a folder, its name and how many chats it has (F37 %s)', (look, open, closed) => {
    restore()
    restore = preparePanel(CHATS, { F37: look })
    const { container } = renderPanel()

    expect(count(container, LAB_ID)).toBe('2 chats')
    expect(count(container, MINE_ID)).toBe('1 chat')
    expect(within(row(container, LAB_ID)).getByText('Lab')).toBeTruthy()
    expect(row(container, LAB_ID).querySelector(open)).toBeTruthy()

    fireEvent.click(toggle(container, LAB_ID))
    expect(toggle(container, LAB_ID).getAttribute('aria-expanded')).toBe('false')
    expect(row(container, LAB_ID).querySelector(closed)).toBeTruthy()
    expect(chatsIn('Projects')).toEqual(['Chat mine-1'])
    // Kept in the store that a restart reads.
    expect($sidebarWorkspaceNodeOpen.get()[LAB_ID]).toBe(false)
  })

  it('keeps the icon the user chose', () => {
    act(() => $projectTree.set($projectTree.get().map(node => ({ ...node, icon: 'beaker' }))))
    const { container } = renderPanel()

    expect(row(container, LAB_ID).querySelector('.codicon-beaker')).toBeTruthy()
  })

  it('counts a pinned chat, a deleted one and a new one as the open list does', () => {
    show([...five, chat('mine-1', MINE_PATH, 9)])
    const { container } = renderPanel()
    expect(count(container, LAB_ID)).toBe('5 chats')

    act(() => $pinnedSessionIds.set(['lab-4']))
    expect(count(container, LAB_ID)).toBe('4 chats')

    act(() => {
      $removedSessionIds.set(new Set(['lab-3']))
      $sessions.set($sessions.get().filter(session => session.id !== 'lab-3'))
    })
    expect(count(container, LAB_ID)).toBe('3 chats')

    act(() => $sessions.set([chat('new', LAB_PATH, 0), ...$sessions.get()]))
    expect(count(container, LAB_ID)).toBe('4 chats')
  })

  it('is closed with no chat, and opens to a line that says so', () => {
    show(CHATS.filter(session => session.cwd !== MINE_PATH))
    const { container } = renderPanel()

    expect(count(container, MINE_ID)).toBe('0 chats')
    expect(screen.queryByText('No chats yet')).toBeNull()
    fireEvent.click(toggle(container, MINE_ID))
    expect(within(row(container, MINE_ID)).getByText('No chats yet')).toBeTruthy()
  })

  it('offers the rest when the newest ones are all pinned', () => {
    show(five)
    $pinnedSessionIds.set(['lab-0', 'lab-1', 'lab-2'])
    $sessions.set(five.slice(0, 3))
    const { container } = renderPanel()

    expect(within(row(container, LAB_ID)).getByRole('button', { name: 'Show all 2 sessions' })).toBeTruthy()
  })

  it('shows them all without date labels, and drops one that was moved away since', async () => {
    const old = Array.from({ length: 5 }, (_, i) => chat(`lab-${i}`, LAB_PATH, i * 60 * 24 * 9 + 1))
    show(old)
    answerShowAll(old)
    const { container } = renderPanel()

    fireEvent.click(within(row(container, LAB_ID)).getByRole('button', { name: 'Show all 5 sessions' }))
    await waitFor(() => expect(chatsIn('Projects')).toHaveLength(5))
    act(() => setSidebarShowAllSessions(true))
    expect(row(container, LAB_ID).querySelector('[data-slot="sidebar-date-divider"]')).toBeNull()

    const moved = old.map(session => (session.id === 'lab-4' ? { ...session, cwd: HOME_PATH } : session))
    answerShowAll(moved)
    act(() => show(moved))
    expect(chatsIn('Projects')).toEqual(['Chat lab-0', 'Chat lab-1', 'Chat lab-2', 'Chat lab-3'])
    expect(chatsIn('Chats')).toEqual(['Chat lab-4'])
    expect(count(container, LAB_ID)).toBe('4 chats')
    act(() => setSidebarShowAllSessions(false))
  })

  it("is upstream's row with the layout off", () => {
    restore()
    restore = applyFoldersConfig({ F24: 'off' })
    const { container } = renderPanel()

    expect(screen.queryByText('2 chats')).toBeNull()
    expect(container.querySelector('.codicon-folder-library')).toBeTruthy()
  })
})

describe("a closed project's failed job (F24 slice 06, F37 slice 22)", () => {
  const failedIn = (id: string) =>
    $jobFailures.set({ seen: [], unseen: [{ chat: id, key: `hpc:${id}`, place: 'hpc', state: 'failed' }] })

  const mark = (container: HTMLElement) =>
    within(row(container, LAB_ID)).queryByRole('img', { name: 'A job failed in a chat of this project' })

  it('is told on the row while it is closed, also for a chat that is not loaded', () => {
    failedIn('lab-2')
    $sessions.set(CHATS.filter(session => session.id !== 'lab-2'))
    const { container } = renderPanel()

    expect(mark(container)).toBeNull()
    act(() => setWorkspaceNodeOpen(LAB_ID, false))
    expect(mark(container)?.getAttribute('data-athena-job-mark')).toBe('failed')
    act(() => $jobFailures.set({ seen: ['hpc:lab-2'], unseen: [] }))
    expect(mark(container)).toBeNull()
  })

  it('is not told for a chat that is under Pinned, nor with the look off', () => {
    failedIn('lab-2')
    $pinnedSessionIds.set(['lab-2'])
    $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: false })
    const { container } = renderPanel()

    expect(mark(container)).toBeNull()
    act(() => $pinnedSessionIds.set([]))
    expect(mark(container)).toBeTruthy()

    act(() => {
      restore()
      restore = applyFoldersConfig({ F37: 'off' })
    })
    expect(mark(container)).toBeNull()
  })
})
