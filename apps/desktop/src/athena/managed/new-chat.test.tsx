// F37b: with no tabs a new chat takes the place of the one in front. The real session hook over the real stores.

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openNewSessionTab } from '@/app/chat/new-session-tab'
import { openSession } from '@/app/open-session'
import { NEW_CHAT_ROUTE, sessionRoute } from '@/app/routes'
import { useSessionActions } from '@/app/session/hooks/use-session-actions'
import { group } from '@/components/pane-shell/tree/model'
import { $layoutTree } from '@/components/pane-shell/tree/store'
import { createClientSessionState } from '@/lib/chat-runtime'
import {
  $freshDraftKey,
  clearSessionDraft,
  freshDraftScope,
  stashSessionDraft,
  takeSessionDraft
} from '@/store/composer'
import { requestGatewayForAgent } from '@/store/gateway'
import { setInterfaceMode } from '@/store/interface-mode'
import { $activeSessionId, $selectedStoredSessionId, setActiveSessionId, setSessions } from '@/store/session'
import { $sessionStates, $sessionTiles, $workingSessionIds, discardSessionTile, publishSessionState } from '@/store/session-states'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { newChatOptions } from './new-chat'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn(async () => ({ session_id: 'rt-new', stored_session_id: 'new', info: {} })),
  retainGatewayForAgent: vi.fn(async () => () => undefined)
}))

const navigate = vi.fn()
const rpc = vi.fn(async () => ({}) as never)

const answering = (words: string) => ({
  ...createClientSessionState('chat-a'),
  busy: true,
  messages: [{ id: 'a1', parts: [{ text: words, type: 'text' }], role: 'assistant' }] as never
})

function mount() {
  const ref = <T,>(current: T) => ({ current })

  const { result } = renderHook(() =>
    useSessionActions({
      activeSessionId: 'rt-a',
      activeSessionIdRef: ref<string | null>('rt-a'),
      busyRef: ref(true),
      creatingSessionRef: ref(false),
      ensureSessionState: () => createClientSessionState(),
      getRoutedStoredSessionId: () => null,
      getRouteToken: () => 'route',
      navigate,
      requestGateway: rpc,
      resetViewSync: vi.fn(),
      routedSessionId: null,
      runtimeIdByStoredSessionIdRef: ref(new Map()),
      selectedStoredSessionId: 'chat-a',
      selectedStoredSessionIdRef: ref<string | null>('chat-a'),
      sessionStateByRuntimeIdRef: ref(new Map()),
      syncSessionStateToView: vi.fn(),
      updateSessionState: vi.fn()
    } as never)
  )

  const newChat = () => act(() => result.current.selectSidebarItem({ action: 'new-session' }))

  return {
    commandN: () => act(() => result.current.startFreshSessionDraft(newChatOptions())),
    commandT: () => act(async () => openNewSessionTab(result.current.openNewSessionTile, newChat)),
    newChat
  }
}

beforeEach(() => {
  setInterfaceMode('simple')
  $layoutTree.set(group(['workspace'], { active: 'workspace', id: 'main' }))
  setSessions([{ id: 'chat-a', title: 'Chat A' } as never, { id: 'chat-b', title: 'Chat B' } as never])
  $selectedStoredSessionId.set('chat-a')
  setActiveSessionId('rt-a')
  publishSessionState('rt-a', answering('One'))
})

afterEach(() => {
  cleanup()
  $sessionTiles.get().forEach(tile => discardSessionTile(tile.storedSessionId))
  $sessionStates.set({})
  $selectedStoredSessionId.set(null)
  setActiveSessionId(null)
  setSessions([])
  clearSessionDraft(freshDraftScope())
  clearSessionDraft('chat-a')
  setInterfaceMode('advanced')
  $clientConfig.set(null)
  vi.clearAllMocks()
})

describe.each(['simple', 'advanced'] as const)('a new chat in %s mode', mode => {
  // Each mode has its own arrangement.
  beforeEach(() => {
    setInterfaceMode(mode)
    $layoutTree.set(group(['workspace'], { active: 'workspace', id: 'main' }))
  })

  it.each(['newChat', 'commandN', 'commandT'] as const)('%s opens in the same place, and the chat there keeps answering', async door => {
    await mount()[door]()

    expect(navigate).toHaveBeenCalledWith(NEW_CHAT_ROUTE, { replace: false })
    expect([$selectedStoredSessionId.get(), $activeSessionId.get()]).toEqual([null, null])
    expect($sessionTiles.get()).toEqual([])
    expect(requestGatewayForAgent).not.toHaveBeenCalled()

    // Nothing stopped it, more of its answer lands, and the left panel's mark for it is lit.
    expect(rpc).not.toHaveBeenCalled()
    act(() => publishSessionState('rt-a', answering('One two')))
    expect($sessionStates.get()['rt-a']).toMatchObject({ busy: true, messages: [{ parts: [{ text: 'One two' }] }] })
    expect($workingSessionIds.get()).toContain('chat-a')
  })

  it('an unsent draft is still in its chat after going to another and back', () => {
    stashSessionDraft('chat-a', 'half a thought', [])
    mount().newChat()
    openSession('chat-b', navigate, 'in-place')
    openSession('chat-a', navigate, 'in-place')

    expect(navigate).toHaveBeenLastCalledWith(sessionRoute('chat-a'))
    expect(takeSessionDraft('chat-a').text).toBe('half a thought')
  })

  it('text typed in a new chat and not sent is there when New chat is opened again', async () => {
    const doors = mount()
    doors.newChat()
    stashSessionDraft(freshDraftScope(), 'compare the two', [])
    $selectedStoredSessionId.set('chat-b')
    doors.newChat()
    expect(takeSessionDraft(freshDraftScope()).text).toBe('compare the two')

    await doors.commandT()
    expect(takeSessionDraft(freshDraftScope()).text).toBe('compare the two')

    // With nothing typed each new chat is its own.
    clearSessionDraft(freshDraftScope())
    const key = $freshDraftKey.get()
    doors.newChat()
    expect($freshDraftKey.get()).not.toBe(key)
  })

  it('a chat opened from a search or a notification takes the same place', () => {
    openSession('chat-b', navigate, 'stack')

    expect(navigate).toHaveBeenCalledWith(sessionRoute('chat-b'))
    expect($sessionTiles.get()).toEqual([])
  })
})

describe('with the row off', () => {
  it.each(['advanced', 'simple'] as const)('%s: ⌘T and a search stack a tab, and New chat starts blank', async mode => {
    setInterfaceMode(mode)
    $layoutTree.set(group(['workspace'], { active: 'workspace', id: 'main' }))
    setClientConfigSnapshot({ config: { features: { F37b: 'off' } }, source: 'test', variant: 'athena' })

    stashSessionDraft(freshDraftScope(), 'typed', [])
    expect(newChatOptions()).toBeUndefined()

    openSession('chat-b', navigate, 'stack')
    expect($sessionTiles.get().map(tile => tile.storedSessionId)).toEqual(['chat-b'])

    const startNewChat = vi.fn()
    const openTile = vi.fn(async () => undefined)
    openNewSessionTab(openTile, startNewChat)
    expect(openTile).toHaveBeenCalledWith('center', { listed: false })
    expect(startNewChat).not.toHaveBeenCalled()
  })
})
