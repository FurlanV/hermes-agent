// F37 slice 23: the text kept for a project's page is not a chat's. What removes the drafts of deleted chats asks the
// backend for each one, is told there is no such chat, and must not take this one with them.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { useBackgroundQueueDrain } from '@/app/session/hooks/use-background-queue-drain'
import { clearSessionDraft, stashSessionDraft, takeSessionDraft } from '@/store/composer'
import { $queuedPromptsBySession, enqueueQueuedPrompt, getQueuedPrompts } from '@/store/composer-queue'
import { __runDeadSessionPrunePass, resetDeadSessionPrune } from '@/store/dead-session-prune'
import { $profiles } from '@/store/profile'
import { setSessionsLoading } from '@/store/session'

import { projectDraftScope } from './project-draft'

const getSession = vi.hoisted(() => vi.fn())

vi.mock('@/hermes', async importOriginal => ({ ...(await importOriginal<object>()), getSession }))

const scope = projectDraftScope('p_1')

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(globalThis.window ?? {}, { hermesDesktop: {} }))
  getSession.mockRejectedValue(new Error('404: {"detail":"Session not found"}'))
  $profiles.set([{ name: 'default' } as never])
  resetDeadSessionPrune()
})

afterEach(() => {
  cleanup()
  clearSessionDraft(scope)
  $queuedPromptsBySession.set({})
  $profiles.set([])
  vi.unstubAllGlobals()
})

test('the draft of a deleted chat goes, and the draft of a project stays', async () => {
  stashSessionDraft('deleted-chat', 'old', [])
  stashSessionDraft(scope, 'Half a thought', [])

  await __runDeadSessionPrunePass()

  expect(takeSessionDraft('deleted-chat').text).toBe('')
  expect(takeSessionDraft(scope).text).toBe('Half a thought')
  expect(getSession.mock.calls.flat()).not.toContain(scope)
})

test('what waits to be sent in a chat is sent, and nothing is sent from the key of a project', async () => {
  const submitText = vi.fn(async (_text: string) => true)

  setSessionsLoading(false)
  enqueueQueuedPrompt('some-chat', { attachments: [], text: 'Next' })
  enqueueQueuedPrompt(scope, { attachments: [], text: 'Not a chat' })
  renderHook(() =>
    useBackgroundQueueDrain({
      enabled: true,
      runtimeIdByStoredSessionIdRef: { current: new Map() },
      selectedStoredSessionId: null,
      submitText
    })
  )
  await act(async () => await new Promise(resolve => setTimeout(resolve, 50)))

  expect(submitText.mock.calls.map(([text]) => text)).toEqual(['Next'])
  expect(getQueuedPrompts(scope)).toHaveLength(1)
})
