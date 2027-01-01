import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { openSession } from '@/app/open-session'
import { $projects, $projectTree } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { $selectedStoredSessionId, $sessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import { makeSessionInfo } from '@/test/session-info'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $managedFolders } from '../folders/store'

import { type FakeBacklog, sent } from './backlog-fixture'
import { ChatSide } from './chat-side'
import { SENT_TEXT } from './plan-words'
import { $planningModel, $planningUses } from './store'
import { fakeSuggestions, quoteOf, suggestion } from './suggestion-fixture'
import { SUGGESTION_TEXT } from './suggestion-words'
import { PROJECT, settle, setUpProject } from './work-fixture'
import type { WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/app/open-session', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  openSession: vi.fn()
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39b: 'on' } as const

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

/** Five chats of the project, the first used last, and one of no project. */
function chats(): void {
  const path = $projects.get()[0]!.primary_path!

  const all = [1, 2, 3, 4, 5].map(at =>
    makeSessionInfo({ cwd: path, id: `chat-${at}`, last_active: 100 - at, message_count: 2, title: `Chat ${at}` })
  )

  $sessions.set([...all, makeSessionInfo({ cwd: '/Users/someone', id: 'free', message_count: 2, title: 'Free' })])
  $projectTree.set([
    { ...$projectTree.get()[0]!, sessionCount: all.length, sessionIds: all.map(({ id }) => id) },
    { id: '__no_project__', isNoProject: true, label: 'Home', path: null, repos: [], sessionCount: 1, sessionIds: ['free'] }
  ])
}

beforeEach(() => {
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
  chats()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  $sessions.set([])
  $projectTree.set([])
  $selectedStoredSessionId.set(null)
  vi.clearAllMocks()
})

const PICKED = [
  suggestion(),
  suggestion({ id: 'w_scale', quotes: [quoteOf({ id: 'q_4', quote: 'and a scale bar' })], title: 'Add a scale bar' }),
  suggestion({ id: 'w_other', quotes: [quoteOf({ id: 'q_5', session_id: 'chat-2' })], title: 'From another chat' })
]

const mounted = vi.fn()

function Chat() {
  const go = useNavigate()

  return (
    <button onClick={() => go('/settings')} ref={node => void (node && mounted())} type="button">
      the chat
    </button>
  )
}

async function show(chat: string, items: WorkItem[] = PICKED): Promise<FakeBacklog> {
  const fake = fakeSuggestions(activeGateway, items)
  $selectedStoredSessionId.set(chat)
  render(
    <MemoryRouter initialEntries={[`/${chat}`]}>
      <ChatSide>
        <Chat />
      </ChatSide>
    </MemoryRouter>
  )
  await settle()

  return fake
}

const side = () => screen.queryByRole('complementary', { name: 'Cohort study' })
const picked = () => within(screen.getByRole('region', { name: 'Picked up from this chat' }))
const rows = () => picked().queryAllByTestId('athena-suggestion')
const titles = () => rows().map(row => row.querySelector('h3, p')!.textContent)

const press = async (name: string) => {
  await act(async () => void fireEvent.click(picked().getByRole('button', { name })))
  await settle()
}

describe('beside a chat of a project', () => {
  test('are the tasks picked up from this chat only', async () => {
    await show('chat-1')

    expect(titles()).toEqual(['Add a legend to the map', 'Add a scale bar'])
    expect(side()!.textContent).toContain(SUGGESTION_TEXT.later)
    // What was said is in the chat itself.
    expect(side()!.textContent).not.toContain('You said')
  })

  test('Keep says that it starts a plan, and which model gets the files, where one is chosen', async () => {
    await show('chat-1')
    expect(screen.queryByTestId('athena-keep-sends')).toBeNull()

    restore()
    restore = applyFoldersConfig({ ...ON, F39c: 'on' })
    await act(async () => {
      $planningModel.set(true)
      $planningUses.set('gpt-6-sol')
    })
    expect(side()!.textContent).toContain(SENT_TEXT.keep('gpt-6-sol'))
  })

  test('an answered one says what became of it, and an undo makes it a suggestion again', async () => {
    const fake = await show('chat-1')

    await press('Keep: Add a legend to the map')
    expect(sent(fake, 'suggestion.keep')).toEqual([{ item_id: 'w_legend', rev: 1 }])
    expect(rows()[0]!.textContent).toBe('Add a legend to the mapIn the backlogUndo')
    await press('Drop: Add a scale bar')
    expect(rows()[1]!.textContent).toBe('Add a scale barDroppedUndo')

    await press('Undo: Add a legend to the map')
    expect(rows()[0]!.textContent).toBe('Add a legend to the mapKeepDrop')
  })

  test('says that nothing was picked up yet', async () => {
    await show('chat-3')

    expect(rows()).toEqual([])
    expect(side()!.textContent).toContain(SUGGESTION_TEXT.none)
  })

  test('K and D are for the backlog: here the user writes', async () => {
    const fake = await show('chat-1')

    fireEvent.keyDown(document.body, { key: 'k' })
    await settle()
    expect(sent(fake, 'suggestion.keep')).toEqual([])
  })

  test('another chat starts with its own list', async () => {
    await show('chat-1')
    await press('Keep: Add a legend to the map')
    await act(async () => $selectedStoredSessionId.set('chat-2'))
    await settle()

    expect(titles()).toEqual(['From another chat'])
    expect(mounted).toHaveBeenCalledTimes(1)
  })
})

describe('the chats of the project, below', () => {
  const list = () => within(screen.getByRole('region', { name: 'Chats in this project' }))
  const names = () => list().getAllByRole('button').map(({ textContent }) => textContent)

  test('are the last three, with the open one marked, and each opens', async () => {
    await show('chat-2')

    expect(names()).toEqual(['Chat 1', 'Chat 2', 'Chat 3', 'Show all 5 chats'])
    expect(list().getByRole('button', { current: 'page' }).textContent).toBe('Chat 2')
    fireEvent.click(list().getByRole('button', { name: 'Chat 3' }))
    expect(vi.mocked(openSession).mock.calls[0]![0]).toBe('chat-3')
    fireEvent.click(list().getByRole('button', { name: 'Show all 5 chats' }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}&tab=chats`)
  })

  test('have an older open chat among them', async () => {
    await show('chat-5')

    expect(names()).toEqual(['Chat 5', 'Chat 1', 'Chat 2', 'Show all 5 chats'])
  })
})

describe('there is nothing beside', () => {
  test('a chat of no project, a project without a page, and another page', async () => {
    await show('free')
    expect(side()).toBeNull()
    cleanup()

    const managed = $managedFolders.get()
    $managedFolders.set(new Map())
    await show('chat-1')
    expect(side()).toBeNull()

    await act(async () => $managedFolders.set(managed))
    expect(side()).toBeTruthy()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'the chat' })))
    expect(side()).toBeNull()
  })

  test('with row F39b off, nor is anything asked or put around the chat', async () => {
    restore()
    restore = applyFoldersConfig({ ...ON, F39b: 'off' })
    const fake = await show('chat-1')

    expect(side()).toBeNull()
    expect(document.body.firstElementChild!.innerHTML).toBe('<button type="button">the chat</button>')
    expect(fake.request).not.toHaveBeenCalled()
  })
})
