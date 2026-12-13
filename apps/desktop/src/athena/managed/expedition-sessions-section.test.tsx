// F28 slice 36: the Expedition page's Agent sessions and Trash sections (expedition-sessions-section.tsx).
// - Agent sessions: each chat with an accepted session, by its title, with its project, End (asks once, then main ends
//   it) and "Open chat" (opens that chat). The Profile's session has no Open chat.
// - Trash: the settings row's own list, so the two show the same items; under level `read` (main's `canChange` false)
//   there is no Restore and no "Empty trash".
// Main is a stand-in (`window.athenaDesktop.expeditionView`, `.expeditionTrash`); electron covers main
// (expedition-view-sessions.test.ts, expedition-trash.test.ts).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { sessionRoute } from '@/app/routes'
import { $routeRequest } from '@/store/recovery-requests'
import { $sessions } from '@/store/session'
import type { SessionInfo } from '@/types/hermes'

import type { ExpeditionTrashItem, ExpeditionTrashListResult } from '../../../electron/athena/expedition-trash-types'

import { $expedition, type ExpeditionState } from './expedition'
import { $expeditionChatSessions } from './expedition-session'
import { EXPEDITION_SESSIONS, ExpeditionSessionsSection, ExpeditionTrashSection } from './expedition-sessions-section'
import { EXPEDITION_TRASH, ExpeditionTrashRow } from './expedition-trash'

const STATE: ExpeditionState = {
  baseUrl: 'https://research.apps.dap.sickkids.ca',
  key: { canSave: true, saved: true }
}

const item = (name: string, minutes: number): ExpeditionTrashItem => ({
  deletedAt: Date.now() - minutes * 60_000,
  id: `id-${name}`,
  kind: 'file',
  originalPath: `scripts/${name}`,
  projectId: 'p1',
  projectName: 'Pipelines',
  size: 2048,
  trashPath: `.athena/trash/20261213T040000Z-abcdef/${name}`
})

const listed = (canChange: boolean): ExpeditionTrashListResult => ({
  canChange,
  items: [item('a.py', 5), item('b.py', 60)],
  more: false,
  ok: true,
  projects: 1,
  unread: []
})

let view: { end: ReturnType<typeof vi.fn> }
let trash: { empty: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn>; restore: ReturnType<typeof vi.fn> }

function fakeMain(canChange = true) {
  view = { end: vi.fn(async () => ({ ok: true })) }
  trash = {
    empty: vi.fn(async () => ({ emptied: 2, failed: 0, ok: true })),
    list: vi.fn(async () => listed(canChange)),
    restore: vi.fn(async () => ({ ok: true, path: 'scripts/a.py', projectName: 'Pipelines' }))
  }
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expeditionTrash: trash, expeditionView: view }
}

const flush = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

const pressIn = (row: HTMLElement, name: string) =>
  act(async () => void fireEvent.click(within(row).getByRole('button', { name })))

beforeEach(() => {
  $sessions.set([{ id: 'chat-1', title: 'Monthly numbers' } as SessionInfo])
  $expeditionChatSessions.set([
    { chat: 'chat-1', projectName: 'Strategic projects' },
    { chat: null, projectName: 'Pipelines' }
  ])
  $expedition.set(STATE)
})

afterEach(() => {
  cleanup()
  $sessions.set([])
  $expeditionChatSessions.set([])
  $expedition.set(null)
  $routeRequest.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('Agent sessions', () => {
  test('each chat with a session, by its title, with its project; the Profile`s session has no Open chat', () => {
    fakeMain()
    render(<ExpeditionSessionsSection level="full" ready />)

    const one = screen.getByTestId('athena-expedition-session-chat-1')

    expect(within(one).getByTestId('athena-expedition-session-title').textContent).toBe('Monthly numbers')
    expect(within(one).getByTestId('athena-expedition-session-project').textContent).toContain('Strategic projects')

    const profile = screen.getByTestId('athena-expedition-session-profile')

    expect(within(profile).getByTestId('athena-expedition-session-title').textContent).toBe(EXPEDITION_SESSIONS.profile)
    expect(within(profile).queryByRole('button', { name: EXPEDITION_SESSIONS.openChat })).toBeNull()
  })

  test('"Open chat" opens the chat that holds the session', async () => {
    fakeMain()
    render(<ExpeditionSessionsSection level="read" ready />)

    await pressIn(screen.getByTestId('athena-expedition-session-chat-1'), EXPEDITION_SESSIONS.openChat)
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))
  })

  test('End asks once, then main ends that chat`s session; "Keep it" ends nothing', async () => {
    fakeMain()
    render(<ExpeditionSessionsSection level="read" ready />)

    const one = screen.getByTestId('athena-expedition-session-chat-1')

    await pressIn(one, EXPEDITION_SESSIONS.end)
    expect(screen.getByRole('dialog').textContent).toContain(EXPEDITION_SESSIONS.endTitle)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: EXPEDITION_SESSIONS.endKeep })))
    expect(view.end).not.toHaveBeenCalled()

    await pressIn(one, EXPEDITION_SESSIONS.end)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: EXPEDITION_SESSIONS.endConfirm })))
    await flush()

    expect(view.end.mock.calls).toEqual([['chat-1']])
  })

  test('a session that is gone already is said in words', async () => {
    fakeMain()
    view.end.mockImplementation(async () => ({ failure: 'no_session', ok: false }))
    render(<ExpeditionSessionsSection level="full" ready />)

    await pressIn(screen.getByTestId('athena-expedition-session-chat-1'), EXPEDITION_SESSIONS.end)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: EXPEDITION_SESSIONS.endConfirm })))
    await flush()

    expect(screen.getByRole('dialog').textContent).toContain(EXPEDITION_SESSIONS.noSession)
  })

  test('no session: one plain line', () => {
    fakeMain()
    $expeditionChatSessions.set([])
    render(<ExpeditionSessionsSection level="full" ready />)

    expect(screen.getByTestId('athena-expedition-sessions-empty').textContent).toBe(EXPEDITION_SESSIONS.empty)
  })
})

describe('Trash', () => {
  const paths = (container: HTMLElement) =>
    within(container)
      .queryAllByTestId('athena-expedition-trash-item-path')
      .map(node => node.textContent)

  test('the section and the settings row show the same items', async () => {
    fakeMain()

    const section = render(<ExpeditionTrashSection level="full" ready />)

    await flush()

    const row = render(<ExpeditionTrashRow state={STATE} />)

    await flush()

    expect(paths(section.container)).toEqual(['scripts/a.py', 'scripts/b.py'])
    expect(paths(row.container)).toEqual(paths(section.container))
    expect(within(section.container).getAllByTestId('athena-expedition-trash-restore')).toHaveLength(2)
    expect(within(section.container).getByRole('button', { name: EXPEDITION_TRASH.emptyTrash })).toBeTruthy()
  })

  test('under level `read` there is no Restore and no "Empty trash"', async () => {
    fakeMain(false)
    render(<ExpeditionTrashSection level="read" ready />)
    await flush()

    expect(screen.getAllByTestId('athena-expedition-trash-item')).toHaveLength(2)
    expect(screen.queryByTestId('athena-expedition-trash-restore')).toBeNull()
    expect(screen.queryByRole('button', { name: EXPEDITION_TRASH.emptyTrash })).toBeNull()
    expect(screen.getByTestId('athena-expedition-trash-read-only').textContent).toBe(EXPEDITION_TRASH.cannotChange)
  })

  test('with no key it asks nothing', async () => {
    fakeMain()
    render(<ExpeditionTrashSection level="full" ready={false} />)
    await flush()

    expect(trash.list).not.toHaveBeenCalled()
    expect(screen.getByTestId('athena-expedition-trash-not-ready').textContent).toBe(EXPEDITION_TRASH.needsKey)
  })
})
