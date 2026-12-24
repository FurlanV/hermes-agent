import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NotificationStack } from '@/components/notifications'
import { getSession } from '@/hermes'
import { TRANSLATIONS } from '@/i18n'
import { activeGateway } from '@/store/gateway'
import { $pinnedSessionIds, $sidebarSessionOrderIds, $sidebarSessionOrderManual, $sidebarWorkspaceNodeOpen } from '@/store/layout'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $projectTree, moveSessionToProject } from '@/store/projects'
import { $sessions } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { answerFolderRpcs, LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { sayMove } from './moved'
import { CHATS, chatsIn, HOME_PATH, MINE_PATH, preparePanel, renderPanel, treeFor } from './panel-fixture'
import { removeFromProject } from './remove'
import { MOVED_TEXT } from './text'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null)
}))
vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSession: vi.fn()
}))

let restore = () => {}
let request: ReturnType<typeof answerFolderRpcs>
let working = false

beforeEach(() => {
  restore = preparePanel()
  $sidebarWorkspaceNodeOpen.set({ [LAB_ID]: true, [MINE_ID]: true })
  working = false

  let chats = CHATS
  request = answerFolderRpcs(vi.mocked(activeGateway))
  const answer = request.getMockImplementation()!
  request.mockImplementation(async (method, params) => {
    if (method === 'config.get') {
      return { branch: '', cwd: HOME_PATH }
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

    return answer(method === 'folders.prepare' ? 'folders.files.list' : method, params)
  })
})

afterEach(() => {
  cleanup()
  restore()
  clearNotifications()
  $sessionStates.set({})
  $sidebarWorkspaceNodeOpen.set({})
  $sidebarSessionOrderIds.set([])
  $sidebarSessionOrderManual.set(false)
  $sessions.set([])
  $projectTree.set([])
})

const into = (id: string, project: string) =>
  sayMove(id, 'default', project, () => moveSessionToProject(id, project, 'default'))

const says = () => $notifications.get().map(note => note.message)
const cwds = () => request.mock.calls.filter(([m]) => m === 'session.workspace.move').map(([, p]) => p?.cwd)
const lists = () => [chatsIn('Projects'), chatsIn('Chats')]
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))))

describe('what a move of a chat says (F37 slice 25)', () => {
  it.each([
    ['into a project', 'free-1', () => into('free-1', LAB_ID), MOVED_TEXT.into('Lab'), HOME_PATH],
    ['between projects', 'mine-1', () => into('mine-1', LAB_ID), MOVED_TEXT.into('Lab'), MINE_PATH],
    ['out of a project', 'lab-2', () => removeFromProject('lab-2', 'default'), MOVED_TEXT.out('Lab'), LAB_PATH]
  ])('%s, and Undo puts the chat, its folder and its place in the list back', async (_name, id, move, text, before) => {
    renderPanel()
    render(<NotificationStack />)
    const at = lists()

    await act(async () => void (await move()))
    await waitFor(() => expect(lists()).not.toEqual(at))
    expect(says()).toEqual([text])

    // Read out: the message is a live region. And Undo is a button in the tab order.
    const message = screen.getByText(text).closest('[role="status"]')
    expect(message?.getAttribute('aria-live')).toBe('polite')
    const undo = screen.getByRole('button', { name: MOVED_TEXT.undo })
    expect(undo.tabIndex).toBe(0)

    fireEvent.click(undo)
    await waitFor(() => expect(cwds()).toHaveLength(2))
    await waitFor(() => expect(lists()).toEqual(at))
    expect(cwds()[1]).toBe(before)
    expect($sessions.get().find(row => row.id === id)).toMatchObject({ cwd: before })
  })

  it('keeps the place of an order made by hand', async () => {
    $sidebarSessionOrderManual.set(true)
    $sidebarSessionOrderIds.set(['free-2', 'mine-1', 'free-1', 'lab-1', 'lab-2'])
    renderPanel()
    render(<NotificationStack />)
    const at = lists()
    expect(at[1]).toEqual(['Chat free-2', 'Chat free-1'])

    await act(() => into('free-2', LAB_ID))
    await waitFor(() => expect(chatsIn('Chats')).toEqual(['Chat free-1']))
    fireEvent.click(screen.getByRole('button', { name: MOVED_TEXT.undo }))
    await waitFor(() => expect(lists()).toEqual(at))
  })

  it('leaves a pin as it is', async () => {
    $pinnedSessionIds.set(['lab-1'])
    await removeFromProject('lab-1', 'default')
    expect($pinnedSessionIds.get()).toEqual(['lab-1'])
  })

  it('takes ⌘Z as Undo, but not in a text box', async () => {
    render(<input aria-label="box" />)
    await into('free-1', LAB_ID)

    fireEvent.keyDown(screen.getByLabelText('box'), { key: 'z', metaKey: true })
    await settle()
    expect(cwds()).toHaveLength(1)

    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await waitFor(() => expect(cwds()).toEqual([LAB_PATH, HOME_PATH]))
    await waitFor(() => expect(says()).toEqual([MOVED_TEXT.back()]))

    // Once only.
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await settle()
    expect(cwds()).toHaveLength(2)
  })

  it('undoes the last of two moves', async () => {
    await into('free-1', LAB_ID)
    await into('free-1', MINE_ID)
    expect(says()).toEqual([MOVED_TEXT.into('Mine')])
    fireEvent.keyDown(window, { ctrlKey: true, key: 'z' })
    await waitFor(() => expect(cwds()).toEqual([LAB_PATH, MINE_PATH, LAB_PATH]))
    await waitFor(() => expect(says()).toEqual([MOVED_TEXT.back('Lab')]))
  })

  it('takes Undo away when a message is sent in the chat, and not in another', async () => {
    const send = (id: string) =>
      $sessionStates.set({ ...$sessionStates.get(), [`run-${id}`]: { busy: true, storedSessionId: id } as never })

    await into('free-1', LAB_ID)
    act(() => send('mine-1'))
    expect(says()).toHaveLength(1)
    act(() => send('free-1'))
    expect(says()).toEqual([])
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await settle()
    expect(cwds()).toHaveLength(1)
  })

  it('says nothing changed when the move is refused', async () => {
    working = true
    await expect(into('free-1', LAB_ID)).rejects.toThrow(TRANSLATIONS.en.sidebar.projects.moveBusy)
    expect(says()).toEqual([])
  })

  it('asks for the folder of a chat that is not loaded, and offers no Undo without it', async () => {
    $sessions.set($sessions.get().filter(row => row.id !== 'lab-2'))
    vi.mocked(getSession).mockResolvedValueOnce({ ...CHATS[3], cwd: `${LAB_PATH}/sub` })
    await removeFromProject('lab-2', 'default')
    expect(says()).toEqual([MOVED_TEXT.out('Lab')])
    $notifications.get()[0].action?.onClick()
    await waitFor(() => expect(cwds()).toEqual([HOME_PATH, `${LAB_PATH}/sub`]))

    clearNotifications()
    vi.mocked(getSession).mockRejectedValueOnce(new Error('gone'))
    await into('lab-2', MINE_ID)
    expect(says()).toEqual([MOVED_TEXT.into('Mine')])
    expect($notifications.get()[0].action).toBeUndefined()
  })

  it.each([
    ['F37', { F37: 'off' as const }],
    ['F18', { F18: 'off' as const }]
  ])('says nothing of its own with row %s off', async (_row, features) => {
    restore()
    restore = applyFoldersConfig(features)
    expect(await into('free-1', LAB_ID)).toBe(false)
    expect(cwds()).toEqual([LAB_PATH])
    expect(says()).toEqual([])
  })

  it("writes the owner of the files as English does", () => {
    expect(MOVED_TEXT.out('SHANK3 cohorts')).toBe("Moved to Chats. It no longer uses SHANK3 cohorts' files.")
    expect(MOVED_TEXT.out('Lab')).toBe("Moved to Chats. It no longer uses Lab's files.")
  })
})
