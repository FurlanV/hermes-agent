// F37 slice 23: a chat started in a project from a place that is not a chat. The message is sent once the new chat is
// the page, as the app drops a send that began on another one.
import { act, cleanup, render } from '@testing-library/react'
import { MemoryRouter, type NavigateFunction, useNavigate } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import type { SubmitTextOptions } from '@/app/session/hooks/use-prompt-actions/utils'
import { clearSessionDraft, stashSessionDraft, takeSessionDraft } from '@/store/composer'

import { startProjectChat, useProjectChatStart } from './project-chat-start'

vi.mock('./folder-gone', () => ({ folderGone: vi.fn(async () => false) }))

const PATH = '/Users/someone/Documents/Athena/Grant 2027'
const startSessionInWorkspace = vi.fn()
const submitText = vi.fn(async (_text: string, _options?: SubmitTextOptions): Promise<unknown> => true)

let go: NavigateFunction

function Wiring() {
  go = useNavigate()
  useProjectChatStart({ startSessionInWorkspace, submitText })

  return null
}

const wire = () =>
  render(
    <MemoryRouter initialEntries={['/project']}>
      <Wiring />
    </MemoryRouter>
  )

const turn = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))
const FILE = { id: 'a', kind: 'file', label: 'table.csv' } as const

afterEach(() => {
  cleanup()
  clearSessionDraft(null)
  clearSessionDraft('new-chat')
  vi.clearAllMocks()
  submitText.mockImplementation(async () => true)
})

test('it sends when the new chat is open, not before, with the files', async () => {
  wire()
  const opened = startProjectChat(PATH, 'Compare', { attachments: [FILE], submissionId: 's1' })

  await turn()
  expect(startSessionInWorkspace).toHaveBeenCalledExactlyOnceWith(PATH)
  expect(submitText).not.toHaveBeenCalled()

  act(() => void go('/'))
  expect(await opened).toBe(true)
  expect(submitText).toHaveBeenCalledExactlyOnceWith(
    'Compare',
    expect.objectContaining({ attachments: [FILE], submission_id: 's1' })
  )
})

test('the user opened something else first: nothing is sent, and the caller keeps the words', async () => {
  wire()
  const opened = startProjectChat(PATH, 'Compare')

  await turn()
  act(() => void go('/some-other-chat'))
  expect(await opened).toBe(false)
  act(() => void go('/'))
  await turn()
  expect(submitText).not.toHaveBeenCalled()
})

test('two at once: the second one is refused', async () => {
  wire()
  const first = startProjectChat(PATH, 'One')

  await turn()
  expect(await startProjectChat(PATH, 'Two')).toBe(false)
  act(() => void go('/'))
  expect(await first).toBe(true)
  expect(submitText.mock.calls.map(([text]) => text)).toEqual(['One'])
})

test('a send that fails leaves the words in the chat, after what was typed there', async () => {
  submitText.mockImplementation(async (_text, options) => {
    options!.onComposerScopeAssigned!('new-chat')
    stashSessionDraft('new-chat', 'And this', [])

    throw new Error('offline')
  })
  wire()
  const opened = startProjectChat(PATH, 'Compare', { attachments: [FILE] })

  await turn()
  act(() => void go('/'))
  expect(await opened).toBe(true)
  expect(takeSessionDraft('new-chat')).toMatchObject({ attachments: [FILE], text: 'And this\n\nCompare' })
})
