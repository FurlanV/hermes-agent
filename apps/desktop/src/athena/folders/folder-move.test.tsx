// F18 slice 32: moving a chat into a folder. In the Athena build with row F18 on, the chat's menu reads "Move to
// folder" and no text of the move says "project"; before the menu, a drag (both `moveSessionToProject`) or the
// composer's folder picker (`changeSessionCwd`) moves a chat into a managed folder, the backend is asked for the
// folder's files (which writes its context file again), and a folder whose disk folder is gone is refused with slice
// 30's message, the chat staying where it was. A project made from an existing disk folder moves as today. With row
// F18 off, or in a stock build, everything is upstream's.
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { type MutableRefObject, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SessionActionsMenu } from '@/app/chat/sidebar/session-actions-menu'
import { useCwdActions } from '@/app/session/hooks/use-cwd-actions'
import { TRANSLATIONS } from '@/i18n'
import { errorCardText } from '@/lib/error-surface-copy'
import { $notifications } from '@/store/notifications'
import { moveSessionToProject } from '@/store/projects'
import { $sessions } from '@/store/session'

import { GONE_TEXT } from './folder-gone'
import { answerFolderRpcs, folderDisk, LAB_ID, LAB_PATH, mine, MINE_ID, resetFolderTree } from './folder-tree-fixture'
import { applyFoldersConfig, type FoldersConfigOptions } from './folders-fixture'
import { MOVE_TEXT, MOVE_WORDS, moveTextNow, useFolderI18n } from './move-words'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true),
  ensureActiveGatewayOpen: vi.fn()
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const gw = await import('@/store/gateway')
const activeGateway = vi.mocked(gw.activeGateway)
const en = TRANSLATIONS.en

let restore: () => void = () => {}
let request: ReturnType<typeof answerFolderRpcs>

const OUTSIDE = '/Users/someone/scratch'

beforeEach(() => {
  resetFolderTree()
  request = answerFolderRpcs(activeGateway)
  // `folders.prepare` answers as `folders.files.list` does (the fixture's fake backend knows the latter).
  const answer = request.getMockImplementation()!
  request.mockImplementation(async (method, params) =>
    answer(method === 'folders.prepare' ? 'folders.files.list' : method, params)
  )
  $sessions.set([{ cwd: OUTSIDE, id: 'chat-1', title: 'A chat' } as never])
})

afterEach(() => {
  cleanup()
  restore()
  $sessions.set([])
})

const methods = () => request.mock.calls.map(([method]) => method)
const errors = () => $notifications.get().map(n => `${n.title ?? ''} ${n.message ?? ''}`)

function openSessionMenu() {
  render(
    <SessionActionsMenu sessionId="chat-1" title="A chat">
      <button aria-label="Session actions" type="button">
        ⋮
      </button>
    </SessionActionsMenu>
  )

  const trigger = screen.getByRole('button', { name: 'Session actions' })
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.pointerUp(trigger, { button: 0, pointerType: 'mouse' })
  fireEvent.click(trigger)
}

/** The composer's folder picker on the open chat `chat-1`. */
function folderPicker() {
  const requestGateway = vi.fn(async (method: string, params?: Record<string, unknown>) =>
    method === 'session.cwd.set' ? { branch: '', cwd: params?.cwd } : {}
  )

  let change: ((cwd: string) => Promise<void>) | null = null
  const activeSessionIdRef: MutableRefObject<null | string> = { current: 'chat-1' }

  function Harness() {
    const { changeSessionCwd } = useCwdActions({
      activeSessionIdRef,
      requestGateway: requestGateway as never
    })

    useEffect(() => {
      change = changeSessionCwd
    }, [changeSessionCwd])

    return null
  }

  render(<Harness />)

  return { change: (cwd: string) => change!(cwd), requestGateway }
}

describe('in the Athena build with row F18 on', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({})
  })

  test('the chat menu reads "Move to folder" and its submenu lists the folders', async () => {
    openSessionMenu()
    await screen.findByRole('menu')
    expect(screen.queryByRole('menuitem', { name: en.sidebar.projects.moveToProject })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: MOVE_WORDS.moveToProject }))
    expect(await screen.findByRole('menuitem', { name: 'Lab' })).toBeTruthy()
  })

  test('no text of the move says "project"', () => {
    const { t } = renderHook(() => useFolderI18n()).result.current

    for (const text of [
      t.sidebar.projects.moveToProject,
      t.sidebar.projects.moveNoProjects,
      moveTextNow('moveNoFolder')
    ]) {
      expect(text).not.toMatch(/project/i)
    }

    const card = errorCardText(en.assistant.thread, { code: 'workspace_unavailable', layer: 'local' } as never)
    expect(card.body).toBe(MOVE_TEXT.workspaceGone)
    expect(`${card.title} ${card.body}`).not.toMatch(/project/i)
  })

  test('a move into a managed folder asks for its files first, then moves', async () => {
    await moveSessionToProject('chat-1', LAB_ID, 'default')
    expect(methods()).toContain('session.workspace.move')
    expect(methods().indexOf('folders.prepare')).toBeLessThan(methods().indexOf('session.workspace.move'))
    expect(request).toHaveBeenCalledWith('session.workspace.move', expect.objectContaining({ cwd: LAB_PATH }))
  })

  test('a move into a folder whose disk folder is gone is refused with slice 30’s message', async () => {
    folderDisk.status = 'missing'
    await expect(moveSessionToProject('chat-1', LAB_ID, 'default')).rejects.toThrow(GONE_TEXT.missing(LAB_PATH))
    expect(methods()).not.toContain('session.workspace.move')
    expect($sessions.get()[0]).toMatchObject({ cwd: OUTSIDE })
  })

  test('the menu says so when the folder is gone, and the chat stays', async () => {
    folderDisk.status = 'missing'
    openSessionMenu()
    await screen.findByRole('menu')
    fireEvent.click(screen.getByRole('menuitem', { name: MOVE_WORDS.moveToProject }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Lab' }))
    await waitFor(() => expect(errors().join('\n')).toContain(GONE_TEXT.missing(LAB_PATH)))
    expect(methods()).not.toContain('session.workspace.move')
  })

  test('the folder picker on an open chat checks a managed folder the same way', async () => {
    const picker = folderPicker()
    folderDisk.status = 'missing'
    await picker.change(LAB_PATH)
    expect(picker.requestGateway).not.toHaveBeenCalledWith('session.cwd.set', expect.anything())
    await waitFor(() => expect(errors().join('\n')).toContain(GONE_TEXT.missing(LAB_PATH)))

    folderDisk.status = 'ok'
    await picker.change(LAB_PATH)
    expect(methods()).toContain('folders.prepare')
    expect(picker.requestGateway).toHaveBeenCalledWith('session.cwd.set', { cwd: LAB_PATH, session_id: 'chat-1' })
  })

  test('a project made from an existing disk folder moves as today, with no folder RPC', async () => {
    await moveSessionToProject('chat-1', MINE_ID, 'default')
    expect(methods().filter(m => m === 'folders.prepare')).toEqual([])
    expect(request).toHaveBeenCalledWith('session.workspace.move', expect.objectContaining({ cwd: mine.path }))
  })
})

const OFF_BUILDS: readonly (readonly [string, Record<string, 'off' | 'on'>, FoldersConfigOptions])[] = [
  ['the Athena build with row F18 off', { F18: 'off' }, {}],
  ['a stock build', {}, { variant: 'stock' }]
]

describe.each(OFF_BUILDS)('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('the menu reads "Move to project" and a move asks the backend nothing first', async () => {
    openSessionMenu()
    await screen.findByRole('menu')
    expect(screen.getByRole('menuitem', { name: en.sidebar.projects.moveToProject })).toBeTruthy()
    cleanup()

    folderDisk.status = 'missing'
    await moveSessionToProject('chat-1', LAB_ID, 'default')
    expect(methods()).toContain('session.workspace.move')
    expect(methods().filter(m => m.startsWith('folders.'))).toEqual([])
    expect(moveTextNow('moveNoFolder')).toBe(en.sidebar.projects.moveNoFolder)

    const card = errorCardText(en.assistant.thread, { code: 'workspace_unavailable', layer: 'local' } as never)
    expect(card.body).toBe(en.assistant.thread.errorCodes.workspace_unavailable.body)
  })
})
