import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startSessionDrag } from '@/app/chat/session-drag'
import { TRANSLATIONS } from '@/i18n'
import { activeGateway } from '@/store/gateway'
import { $sidebarWorkspaceNodeOpen } from '@/store/layout'
import { $notifications } from '@/store/notifications'
import { $projectTree } from '@/store/projects'
import { $sessions } from '@/store/session'

import { answerFolderRpcs, LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { projectOfChat } from './chat-place'
import { CHATS, chatsIn, HOME_PATH, MINE_PATH, preparePanel, renderPanel, section, treeFor } from './panel-fixture'
import { PANEL_TEXT } from './text'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null)
}))

let restore = () => {}
let request: ReturnType<typeof answerFolderRpcs>
let gatewayFolder = HOME_PATH
let gatewayBranch = ''
let working = false

beforeEach(() => {
  restore = preparePanel()
  $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: true, [MINE_ID]: true })
  gatewayFolder = HOME_PATH
  gatewayBranch = ''
  working = false

  // A gateway that keeps the chats, so the tree it sends after a move is the real one.
  let chats = CHATS
  request = answerFolderRpcs(vi.mocked(activeGateway))
  const answer = request.getMockImplementation()!
  request.mockImplementation(async (method, params) => {
    if (method === 'config.get') {
      return { branch: gatewayBranch, cwd: gatewayFolder }
    }

    if (method === 'projects.tree') {
      return { active_id: null, projects: treeFor(chats), scoped_session_ids: [] }
    }

    if (method === 'session.workspace.move') {
      if (working) {
        throw Object.assign(new Error('session_busy'), { data: { reason: 'session_busy' } })
      }

      chats = chats.map(row => (row.id === params?.session_key ? { ...row, cwd: String(params.cwd) } : row))

      return { branch: null, cwd: params?.cwd, git_repo_root: null }
    }

    return answer(method, params)
  })
})

afterEach(() => {
  cleanup()
  restore()
  $sidebarWorkspaceNodeOpen.set({})
  $sessions.set([])
  $projectTree.set([])
})

const openMenu = (title: string) => fireEvent.contextMenu(screen.getByText(title))
const item = () => screen.queryByRole('menuitem', { name: PANEL_TEXT.remove })
const moves = () => request.mock.calls.filter(([method]) => method === 'session.workspace.move')
const says = () => $notifications.get().map(note => `${note.title ?? ''} ${note.message}`)

describe('take a chat out of its project (F24 slice 11)', () => {
  it('is in the menu of a chat in a project, and not in the menu of one in none', async () => {
    renderPanel()
    openMenu('Chat free-1')
    await screen.findByRole('menu')
    expect(item()).toBeNull()
    cleanup()

    renderPanel()
    openMenu('Chat lab-1')
    await screen.findByRole('menu')
    expect(item()).toBeTruthy()
  })

  it('puts the chat under Chats, in the folder of a chat with no project, and one lower is the count', async () => {
    renderPanel()
    expect(section('Projects').getByText(PANEL_TEXT.chatCount(2), { exact: false })).toBeTruthy()
    openMenu('Chat lab-1')
    fireEvent.click(await screen.findByRole('menuitem', { name: PANEL_TEXT.remove }))

    await waitFor(() => expect(chatsIn('Chats')).toEqual(['Chat lab-1', 'Chat free-1', 'Chat free-2']))
    // Mine now has the latest chat of the two, so it is first.
    expect(chatsIn('Projects')).toEqual(['Chat mine-1', 'Chat lab-2'])
    expect(section('Projects').queryByText(PANEL_TEXT.chatCount(2), { exact: false })).toBeNull()

    // One request, about this chat and its folder only: no message, no file, no other chat.
    expect(moves()).toEqual([['session.workspace.move', { cwd: HOME_PATH, profile: 'default', session_key: 'lab-1' }]])
    expect($sessions.get().map(row => [row.id, row.cwd])).toEqual(
      CHATS.map(row => [row.id, row.id === 'lab-1' ? HOME_PATH : row.cwd])
    )
    expect($sessions.get()[0]).toEqual({ ...CHATS[0], cwd: HOME_PATH, git_branch: null, git_repo_root: null })
  })

  it('is refused with a message while the chat is working', async () => {
    working = true
    renderPanel()
    openMenu('Chat lab-1')
    fireEvent.click(await screen.findByRole('menuitem', { name: PANEL_TEXT.remove }))

    await waitFor(() => expect(says()).toHaveLength(1))
    expect(says()[0]).toContain(TRANSLATIONS.en.sidebar.projects.moveBusy)
    expect(chatsIn('Projects')).toContain('Chat lab-1')
  })

  it('says why when the folder of chats with no project is itself in a project', async () => {
    gatewayFolder = `${MINE_PATH}/notes`
    renderPanel()
    openMenu('Chat lab-1')
    fireEvent.click(await screen.findByRole('menuitem', { name: PANEL_TEXT.remove }))

    await waitFor(() => expect(says().join()).toContain(PANEL_TEXT.noFolderOutside('Mine')))
    expect(moves()).toEqual([])
  })

  it('goes to the home folder when the gateway runs in a git repository, which hermes lists as a project', async () => {
    gatewayFolder = '/opt/hermes-agent'
    gatewayBranch = 'main'
    renderPanel()
    openMenu('Chat lab-1')
    fireEvent.click(await screen.findByRole('menuitem', { name: PANEL_TEXT.remove }))

    await waitFor(() => expect(moves()).toEqual([['session.workspace.move', expect.objectContaining({ cwd: '~' })]]))
  })

  it('knows the project of a chat that is only in the tree, and of none of another profile', () => {
    $sessions.set($sessions.get().filter(row => row.id !== 'lab-2'))
    expect(projectOfChat('lab-2')?.id).toBe(LAB_ID)
    $sessions.set($sessions.get().map(row => ({ ...row, profile: 'other' })))
    expect(projectOfChat('lab-1')).toBeNull()
  })

  it.each([
    ['F24', { F24: 'off' as const }],
    ['F18', { F18: 'off' as const }]
  ])('is not there with row %s off', async (_row, features) => {
    restore()
    restore = applyFoldersConfig(features)
    const { container } = renderPanel()
    fireEvent.contextMenu(screen.getAllByText('Chat lab-1')[0])
    await screen.findByRole('menu')
    expect(item()).toBeNull()
    expect(container.querySelector('[data-panel-chats]')).toBeNull()
  })
})

describe('a chat dropped on the Chats section', () => {
  const box = (el: Element, top: number, bottom: number) => {
    el.getBoundingClientRect = () =>
      ({ bottom, height: bottom - top, left: 0, right: 200, top, width: 200, x: 0, y: top }) as DOMRect
  }

  /** Drag the chat `id` from the panel and drop it in the middle of the Chats section. */
  function dropOnChats(container: HTMLElement, id: string) {
    const chats = container.querySelector('[data-panel-chats] > [data-session-unpin-drop]')!
    box(chats, 300, 600)

    const source = screen.getByText(`Chat ${id}`)
    startSessionDrag({ id, profile: 'default', title: id }, {
      button: 0,
      clientX: 0,
      clientY: 0,
      currentTarget: source,
      pointerId: 1
    } as unknown as ReactPointerEvent<HTMLElement>)
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 450 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 450 }))
    })
  }

  it('leaves its project', async () => {
    const { container } = renderPanel()
    dropOnChats(container, 'mine-1')
    await waitFor(() => expect(chatsIn('Chats')).toContain('Chat mine-1'))
    expect(chatsIn('Projects')).toEqual(['Chat lab-1', 'Chat lab-2'])
    expect(moves()).toHaveLength(1)
  })

  it('stays as it is when it is in no project', async () => {
    const { container } = renderPanel()
    dropOnChats(container, 'free-1')
    await act(async () => {})
    expect(request).not.toHaveBeenCalledWith('config.get', expect.anything())
    expect(moves()).toEqual([])
    expect($sessions.get()[0].cwd).toBe(LAB_PATH)
  })
})
