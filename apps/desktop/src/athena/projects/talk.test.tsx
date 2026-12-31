// F39 slice 16: "Talk it through" opens the ticket's chat or a new one, the new chat is connected with the ticket before
// its first message is sent, and the line under the chat's name leads to the ticket.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { announceNewSessionDraftKey, rotateFreshDraftKey } from '@/store/composer'
import { $notifications } from '@/store/notifications'
import { $projects, $startWorkSessionRequest } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { $selectedStoredSessionId, $sessions, setNewChatWorkspaceTarget } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'
import { makeSessionInfo } from '@/test/session-info'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $projectTreeOwner } from '../folders/new-chat-scope'

import { sent } from './backlog-fixture'
import { $openTalk, $talk, installTicketChats, talkThrough } from './talk'
import { DraftTicketName, TicketLine } from './ticket-line'
import { asksToMove, type FakeAthena, fakeAthena, PROJECT, question, refusedBy, renderProject, settle, setUpProject } from './work-fixture'
import type { WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))
vi.mock('../folders/folder-gone', () => ({ folderGone: vi.fn(async () => false) }))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const { activeGateway } = await import('@/store/gateway')
const { folderGone } = await import('../folders/folder-gone')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39b: 'on', F39f: 'on' } as const

let restore = () => {}

let tidy = () => {}

let off = () => {}
let fake: FakeAthena
let path = ''

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
  path = $projects.get()[0]!.primary_path!
  $projectTreeOwner.set({ connectionId: null, profile: 'default' })
  $startWorkSessionRequest.set(null)
  $selectedStoredSessionId.set(null)
  fake = fakeAthena(activeGateway, [question()])
  off = installTicketChats()
})

afterEach(() => {
  cleanup()
  off()
  restore()
  tidy()
  $talk.set(null)
  $sessions.set([])
  $projectTreeOwner.set(null)
  $selectedStoredSessionId.set(null)
  $notifications.set([])
  announceNewSessionDraftKey(null)
  setNewChatWorkspaceTarget(undefined)
  vi.clearAllMocks()
})

/** What hermes does with the request: a new draft in that folder. */
const openDraft = (folder = path) =>
  act(async () => {
    rotateFreshDraftKey()
    setNewChatWorkspaceTarget(folder)
  })

/** The first message is sent: the draft gets its chat, and only then is the message sent. */
const send = (chat = 'new-1', cwd = path) =>
  act(async () => {
    $sessions.set([makeSessionInfo({ cwd, id: chat, message_count: 1, title: '' }), ...$sessions.get()])
    announceNewSessionDraftKey(chat)
    setNewChatWorkspaceTarget(undefined)
    $selectedStoredSessionId.set(chat)
    void fake.request('prompt.submit', { session_id: chat })
  })

const start = async (item = question()) => {
  await act(() => talkThrough(item))
  await openDraft()
}

const methods = () => fake.request.mock.calls.map(([method]) => method)

describe('Talk it through', () => {
  test('on the Overview opens a new chat in the project’s folder', async () => {
    renderProject()
    await settle()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Talk it through/ })))

    expect($startWorkSessionRequest.get()?.path).toBe(path)
    // Nothing is stored before the user has said something.
    expect(sent(fake, 'item.talk')).toEqual([])
  })

  test('is on the ticket’s own page too, and not there with row F39b off', async () => {
    renderProject('w_question')
    await settle()
    expect(screen.getByRole('button', { name: /^Talk it through/ })).toBeTruthy()
    cleanup()

    restore()
    restore = applyFoldersConfig({ ...ON, F39b: 'off' })
    renderProject('w_question')
    await settle()
    expect(screen.queryByRole('button', { name: /^Talk it through/ })).toBeNull()
  })

  test('is not there for a move that a job’s end asks for', async () => {
    fake.items = [asksToMove()]
    renderProject()
    await settle()

    expect(screen.getByRole('button', { name: 'Move to Needs you' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Talk it through/ })).toBeNull()
  })

  test('opens the ticket’s chat when it has one', async () => {
    await act(() => talkThrough(question({ talk: { name: 'The table', session_id: 'old-1' } })))

    expect($routeRequest.get()?.path).toBe('/old-1')
    expect($startWorkSessionRequest.get()).toBeNull()
  })

  test('a second time before anything was sent goes back to the same draft', async () => {
    await start()
    $startWorkSessionRequest.set(null)
    await act(() => talkThrough(question()))

    expect($startWorkSessionRequest.get()).toBeNull()
    expect($routeRequest.get()?.path).toBe('/')
  })

  test('starts nothing in a folder that is gone', async () => {
    vi.mocked(folderGone).mockResolvedValueOnce(true)
    await act(() => talkThrough(question()))
    await openDraft('/elsewhere')

    expect($talk.get()).toBeNull()
  })
})

describe('the new chat', () => {
  test('is connected with the ticket before its first message is sent', async () => {
    await start()
    await send()

    expect(sent(fake, 'item.talk')).toMatchObject([{ item_id: 'w_question', session_id: 'new-1' }])
    expect(methods().indexOf('plugin.athena_projects.item.talk')).toBeLessThan(methods().indexOf('prompt.submit'))
    await settle()
    expect($talk.get()).toBeNull()
  })

  test('is not, when another chat is opened or another draft is started first', async () => {
    await start()
    // One from the left panel: nothing announced it as the draft's.
    await act(async () => $selectedStoredSessionId.set('other'))
    expect(sent(fake, 'item.talk')).toEqual([])
    await act(async () => $selectedStoredSessionId.set(null))

    await openDraft()
    await send()
    expect(sent(fake, 'item.talk')).toEqual([])
  })

  test('is not, when the user took it out of the project', async () => {
    await start()
    expect($openTalk.get()?.item).toBe('w_question')
    await act(async () => setNewChatWorkspaceTarget(null))
    expect($openTalk.get()).toBeNull()
    await send('new-1', '/Users/someone')

    expect(sent(fake, 'item.talk')).toEqual([])
  })

  test('says so when it could not be connected', async () => {
    const answer = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('item.talk')) {
        throw refusedBy('not_found: The ticket is not there.')
      }

      return answer(method, params)
    })
    await start()
    await send()
    await settle()

    expect(JSON.stringify($notifications.get())).toContain('could not connect this chat with its ticket')
    expect($talk.get()).toBeNull()
  })
})

describe('under the chat’s name', () => {
  const line = () => screen.queryByTestId('athena-ticket-line')

  const show = async (chat: null | string) => {
    render(
      <>
        <DraftTicketName />
        <TicketLine chat={chat} projectId={PROJECT} />
      </>
    )
    await settle()
  }

  const talked = (over = {}) => question({ talk: { name: '', session_id: 's1' }, ...over })

  const named = (title: string) => $sessions.set([makeSessionInfo({ cwd: path, id: 's1', title })])

  test('it says that it is about a ticket, and shows that on the board', async () => {
    fake.items = [talked()]
    named('Where should the table come from?')
    await show('s1')

    expect(line()!.textContent).toBe('Working on a ticket.Show it on the board')
    fireEvent.click(screen.getByRole('button', { name: 'Show it on the board' }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}&tab=board`)
  })

  test('it names the ticket when the chat has another name', async () => {
    fake.items = [talked()]
    named('Sources')
    await show('s1')

    expect(line()!.textContent).toContain('Working on the ticket “Where should the table come from?”.')
  })

  test.each<[string, { F39f?: 'off' }, Partial<WorkItem>]>([
    ['the board is off', { F39f: 'off' }, {}],
    ['the ticket is not on it', {}, { status: 'later' }]
  ])('it opens the ticket when %s', async (_name, rows, item) => {
    restore()
    restore = applyFoldersConfig({ ...ON, ...rows })
    fake.items = [talked(item)]
    named('Sources')
    await show('s1')

    fireEvent.click(screen.getByRole('button', { name: 'Open the ticket' }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}&item=w_question`)
  })

  test('a new chat has the ticket’s name, and keeps the line while it is sent', async () => {
    await start()
    await show(null)
    expect(screen.getAllByText('Where should the table come from?')).toHaveLength(1)
    expect(line()!.textContent).toContain('Working on a ticket.')
  })

  test('there is none for another chat, nor with row F39b off', async () => {
    fake.items = [talked()]
    await show('s2')
    expect(line()).toBeNull()
    cleanup()

    restore()
    restore = applyFoldersConfig({ ...ON, F39b: 'off' })
    await show('s1')
    expect(line()).toBeNull()
  })
})
