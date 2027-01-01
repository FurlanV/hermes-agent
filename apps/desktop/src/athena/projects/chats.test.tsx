// F39 slice 03: the Chats tab. It has the chats the left panel's tree has under the project with row F39 off, each
// opens from it, and a project with hundreds of them is read once and shown a page at a time.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { openSession } from '@/app/open-session'
import type { SessionInfo } from '@/hermes'
import { activeGateway } from '@/store/gateway'
import { $pinnedSessionIds } from '@/store/layout'
import { $projectTree, $startWorkSessionRequest } from '@/store/projects'
import { requestRoute } from '@/store/recovery-requests'
import { $sessions } from '@/store/session'
import { $removedSessionIds } from '@/store/session-removal'
import { type SessionTileDelegate, sessionTileDelegate, setSessionTileDelegate } from '@/store/session-states'

import { answerFolderRpcs, folderDisk, LAB_ID, LAB_PATH } from '../folders/folder-tree-fixture'
import { $jobFailures } from '../managed/job-attention-store'
import { chat, CHATS, MINE_PATH, preparePanel, renderPanel, treeFor } from '../panel/panel-fixture'

import { ChatCount, CHATS_TAB, ChatsTab } from './chats'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(async () => null)
}))

vi.mock('@/app/open-session', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openSession: vi.fn()
}))

let restore = () => {}
let request: ReturnType<typeof answerFolderRpcs>
/** What the backend says of the project's chats. */
let all: SessionInfo[] = []
let failing = false

const show = (chats: SessionInfo[], loaded = chats) => {
  all = chats
  $sessions.set(loaded)
  $projectTree.set(treeFor(chats))
}

const renderTab = () =>
  render(
    <MemoryRouter>
      <p data-testid="count">
        <ChatCount projectId={LAB_ID} />
      </p>
      <ChatsTab onRemoveFile={() => {}} projectId={LAB_ID} view={null} />
    </MemoryRouter>
  )

const rows = () => screen.queryAllByTestId('athena-project-chat')
const titles = () => rows().map(row => within(row).getAllByRole('button')[0]!.textContent)
const count = () => Number(screen.getByTestId('count').textContent)
const reads = () => request.mock.calls.filter(([method]) => method === 'projects.project_sessions').length
const named = (title: string) => within(rows().find(row => row.textContent?.includes(title))!)

beforeEach(() => {
  restore = preparePanel(CHATS, { F19: 'on', F20: 'on', F39: 'on' })
  failing = false
  all = CHATS
  request = answerFolderRpcs(vi.mocked(activeGateway))
  const answer = request.getMockImplementation()!
  request.mockImplementation(async (method, params) => {
    if (method !== 'projects.project_sessions') {
      return answer(method, params)
    }

    if (failing) {
      throw new Error('the database is busy')
    }

    const node = treeFor(all).find(({ id }) => id === LAB_ID) as SidebarProjectTree
    const sessions = all.filter(({ cwd }) => cwd?.startsWith(LAB_PATH))

    return { project: { ...node, repos: [{ groups: [{ id: 'g', sessions }], id: LAB_PATH, path: LAB_PATH }] } }
  })
})

afterEach(() => {
  cleanup()
  restore()
  $sessions.set([])
  $projectTree.set([])
  $removedSessionIds.set(new Set())
  $pinnedSessionIds.set([])
  $jobFailures.set({ seen: [], unseen: [] })
  $startWorkSessionRequest.set(null)
  vi.mocked(openSession).mockClear()
  vi.mocked(activeGateway).mockReturnValue(null)
})

describe('the chats', () => {
  test('are as many as the tree counts with row F39 off, the one used last first, and each opens', () => {
    restore()
    restore = preparePanel(CHATS)
    const { container, unmount } = renderPanel()
    const inTree = within(container.querySelector(`[data-sessions-project="${LAB_ID}"]`) as HTMLElement)
    expect(inTree.getByText('2 chats')).toBeTruthy()
    unmount()
    restore()
    restore = preparePanel(CHATS, { F39: 'on' })

    renderTab()
    expect(titles()).toEqual(['Chat lab-1', 'Chat lab-2'])
    expect(count()).toBe(2)
    expect(reads()).toBe(0)

    for (const id of ['lab-1', 'lab-2']) {
      fireEvent.click(named(`Chat ${id}`).getAllByRole('button')[0]!)
      expect(openSession).toHaveBeenLastCalledWith(id, requestRoute, 'in-place')
    }
  })

  test('of a folder below the project’s are there, and a pinned one is, with its pin', () => {
    show([chat('lab-1', LAB_PATH, 1), chat('mine-1', MINE_PATH, 3)])
    $sessions.set([...$sessions.get(), chat('below', `${LAB_PATH}/analysis`, 2)])
    $pinnedSessionIds.set(['lab-1'])
    renderTab()

    expect(titles()).toEqual(['Chat lab-1', 'Chat below'])
    expect(count()).toBe(2)
    expect(named('Chat lab-1').getByRole('img', { name: CHATS_TAB.pinned })).toBeTruthy()
    expect(named('Chat below').queryByRole('img')).toBeNull()
  })

  test('that were archived or deleted are not', () => {
    renderTab()
    act(() => {
      $removedSessionIds.set(new Set(['lab-2']))
      $sessions.set([
        ...$sessions.get().filter(({ id }) => id !== 'lab-1' && id !== 'lab-2'),
        { ...$sessions.get()[0]!, archived: true }
      ])
    })
    expect(titles()).toEqual([])
    expect(screen.getByText(CHATS_TAB.empty)).toBeTruthy()
  })

  test('that moved to another project since they were read are not', async () => {
    const own = Array.from({ length: 6 }, (_, at) => chat(`lab-${at}`, LAB_PATH, at + 1))
    show(own, own.slice(0, 3))
    renderTab()
    await waitFor(() => expect(rows()).toHaveLength(6))

    // One that the window has loaded, and an older one.
    const moved = own.map((row, at) => (at === 1 || at === 4 ? { ...row, cwd: MINE_PATH } : row))
    act(() => show(moved, moved.slice(0, 3)))
    await waitFor(() => expect(titles()).toEqual(['Chat lab-0', 'Chat lab-2', 'Chat lab-3', 'Chat lab-5']))
    expect(count()).toBe(4)
  })

  test('say in words what they are at', () => {
    $jobFailures.set({ seen: [], unseen: [{ chat: 'lab-2', key: 'hpc:1', place: 'hpc', state: 'failed' }] })
    renderTab()
    expect(named('Chat lab-2').getByTestId('athena-chat-mark').textContent).toBe('HPC job failed')
    expect(named('Chat lab-1').queryByTestId('athena-chat-mark')).toBeNull()
  })

  test('have the menu of a chat, under the dots and the right button', async () => {
    const before = sessionTileDelegate()
    const archiveSession = vi.fn(async () => undefined)
    setSessionTileDelegate({ archiveSession } as unknown as SessionTileDelegate)
    renderTab()

    fireEvent.contextMenu(rows()[0]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }))
    expect(archiveSession).toHaveBeenCalledWith('lab-1')
    expect(named('Chat lab-2').getByRole('button', { name: /actions.*Chat lab-2/i })).toBeTruthy()

    if (before) {
      setSessionTileDelegate(before)
    }
  })
})

describe('500 chats', () => {
  const many = Array.from({ length: 500 }, (_, at) => chat(`lab-${at}`, LAB_PATH, at + 1))

  test('are read once, shown 50 at a time and found by name', async () => {
    show(many, many.slice(0, 20))
    renderTab()
    expect(rows()).toHaveLength(20)
    expect(screen.getByRole('status').textContent).toBe(CHATS_TAB.loading)

    await waitFor(() => expect(rows()).toHaveLength(50))
    expect(screen.queryByRole('status')).toBeNull()
    expect(count()).toBe(500)

    fireEvent.click(screen.getByRole('button', { name: CHATS_TAB.more(50) }))
    expect(rows()).toHaveLength(100)

    fireEvent.change(screen.getByLabelText(CHATS_TAB.search), { target: { value: ' CHAT LAB-499 ' } })
    expect(titles()).toEqual(['Chat lab-499'])
    fireEvent.change(screen.getByLabelText(CHATS_TAB.search), { target: { value: 'no such' } })
    expect(screen.getByText(CHATS_TAB.none)).toBeTruthy()
    expect(reads()).toBe(1)
  })

  test('that could not be read leave the loaded ones, and Try again reads them', async () => {
    failing = true
    show(many, many.slice(0, 20))
    renderTab()
    expect((await screen.findByRole('alert')).textContent).toContain(CHATS_TAB.failed)
    expect(rows()).toHaveLength(20)

    failing = false
    fireEvent.click(screen.getByRole('button', { name: CHATS_TAB.tryAgain }))
    await waitFor(() => expect(rows()).toHaveLength(50))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('of which the backend sends only the newest: the tab says that there are more', async () => {
    show(many, many.slice(0, 20))
    all = many.slice(0, 30)
    renderTab()
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(CHATS_TAB.partial))
    expect(rows()).toHaveLength(30)
  })
})

describe('New chat', () => {
  test('starts one in the project', async () => {
    show([])
    renderTab()
    expect(screen.getByText(CHATS_TAB.empty)).toBeTruthy()
    expect(screen.queryByLabelText(CHATS_TAB.search)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: CHATS_TAB.newChat }))
    await waitFor(() => expect($startWorkSessionRequest.get()?.path).toBe(LAB_PATH))
  })

  test('starts none when the project’s folder is gone', async () => {
    folderDisk.status = 'missing'
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: CHATS_TAB.newChat }))
    await act(async () => await new Promise(resolve => setTimeout(resolve, 20)))
    expect($startWorkSessionRequest.get()).toBeNull()
  })
})
