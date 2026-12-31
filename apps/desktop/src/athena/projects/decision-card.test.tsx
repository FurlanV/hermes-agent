// F39 slice 16: the card of a decision in its chat, and the same decision on the project's page in another window.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { stubThreadEnvironment, stubThreadViewportSize } from '@/components/assistant-ui/test-utils'
import { $projectsChangeTick } from '@/store/live-sync'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { sent } from './backlog-fixture'
import { Chat, CHAT, openProjectChat, said } from './chat-fixture'
import {
  decisionOf,
  type FakeAthena,
  fakeAthena,
  PROJECT,
  question,
  refusedBy,
  renderProject,
  settle,
  setUpProject,
  ticket,
  undoOf
} from './work-fixture'
import type { WorkDecision, WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F37d: 'on', F39: 'on', F39b: 'on' } as const
const QUOTE = 'keep a copy then'

let restore = () => {}

let tidy = () => {}

let close = () => {}

beforeEach(() => {
  stubThreadEnvironment()
  stubThreadViewportSize()
  stubMenuDomApis()
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
  close = openProjectChat()
})

afterEach(() => {
  cleanup()
  restore()
  close()
  tidy()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const behind = (): WorkItem[] =>
  ['Count the samples', 'Plot the counts'].map((title, at) =>
    ticket({ group: 'blocked', id: `w_${at}`, status: 'backlog', title, waits_for: [{ id: `l_${at}`, item_id: 'w_question', ref: null, text: 'x' }] })
  )

const asked = (over: Partial<WorkItem> = {}) =>
  question({ unblocks: behind().map(({ id, title }) => ({ item_id: id, ref: null, title })), ...over })

/** The ticket once Athena saved the answer from the chat. */
const decided = (over: Partial<WorkDecision> = {}, item: Partial<WorkItem> = {}): WorkItem =>
  asked({
    ask: null,
    decided: 'Keep a copy',
    decision: decisionOf(over),
    status: 'done',
    undo: undoOf({ answer: '1', ask: 'a_question', label: 'Keep a copy' }),
    ...item
  })

const call = (saved = true, more: object = {}) =>
  said({
    parts: [
      {
        args: { answer: '1', quote: QUOTE },
        argsText: '{}',
        result: {
          decision: { answer: '1', ask: 'a_question', message: 'm-1', project: PROJECT, saved, ticket: 'w_question', ...more },
          ok: true
        },
        toolCallId: 'call-1',
        toolName: 'project_decide',
        type: 'tool-call'
      }
    ],
    role: 'assistant',
    row: 2,
    text: 'Agreed.'
  })

async function show(items: WorkItem[], message = call()): Promise<FakeAthena> {
  const fake = fakeAthena(activeGateway, items)

  render(<Chat messages={[said({ role: 'user', row: 1, text: 'Keep a copy then.' }), message]} />)
  await settle()

  return fake
}

const card = () => screen.queryByTestId('athena-decision')
const words = () => card()!.querySelector('[role="status"]')!.textContent

const press = async (name: RegExp | string) => {
  await act(async () => void fireEvent.click(within(card()!).getByRole('button', { name })))
  await settle()
}

/** The ticket as the plugin has it after an answer was given by hand: with what an undo puts back. */
async function showDecided(): Promise<FakeAthena> {
  const fake = await show([asked(), ...behind()], call(false))

  await press('Save as decided')

  return fake
}

test('it says what was saved and what that unblocked, with Undo', async () => {
  await show([decided(), ...behind()])

  expect(words()).toBe(
    'Decision saved: keep a copyThe ticket is done, the brief is updated, and Count the samples and Plot the counts are unblocked.'
  )
  expect(within(card()!).getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Undo'])
  expect(card()!.getAttribute('aria-labelledby')).toBeTruthy()
})

test('after Undo it stays, says what waits again, and saves the decision again with the words of the chat', async () => {
  const fake = await showDecided()

  expect(words()).toContain('Decision saved: keep a copy')
  const undo = within(card()!).getByRole('button', { name: /^Undo/ })
  undo.focus()
  await press(/^Undo/)
  expect(words()).toBe('Decision reopenedThe ticket is back in Needs you, and the two tickets behind it wait again.')
  // The keyboard goes on in the card.
  expect(globalThis.document.activeElement?.textContent).toBe('Save as decided')

  await press('Save as decided')
  expect(sent(fake, 'ask.answer').at(-1)).toMatchObject({
    answer: '1',
    ask_id: 'a_question',
    message: 'm-1',
    quote: QUOTE,
    session_id: CHAT
  })
  expect(words()).toContain('Decision saved: keep a copy')
})

test('an answer that is refused says so, and the card stays as it was', async () => {
  const fake = await show([asked({ decision: decisionOf({ undone: true }) }), ...behind()])
  const answer = fake.request.getMockImplementation()!

  fake.request.mockImplementation(async (method, params) => {
    if (method.endsWith('ask.answer')) {
      throw refusedBy('not_found: This message is no longer in the chat.')
    }

    return answer(method, params)
  })
  await press('Save as decided')
  expect(within(card()!).getByRole('alert').textContent).toBe('This message is no longer in the chat.')
  expect(words()).toContain('Decision reopened')
})

test('where Athena may not save by itself, the card asks first and nothing is saved', async () => {
  const fake = await show([asked(), ...behind()], call(false))

  expect(words()).toBe(
    'Is this decided: keep a copy?Athena took this from what you wrote. Nothing is saved until you press “Save as decided”. If it is wrong, leave it and write on.'
  )
  expect(sent(fake, 'ask.answer')).toEqual([])
})

test('two windows: an Undo on the Overview reopens the card, and an answer there closes it', async () => {
  const fake = await showDecided()

  renderProject()
  await settle()
  const row = () => within(screen.getByTestId('athena-you')).getAllByTestId('athena-you-row')[0]!

  expect(row().textContent).toContain('Decided: Keep a copy')
  await act(async () => void fireEvent.click(within(row()).getByRole('button', { name: /^Undo/ })))
  await settle()
  expect(words()).toContain('Decision reopened')

  // The other window is another process: it is told that the store changed.
  fake.items = fake.items.map(item =>
    item.id === 'w_question' ? { ...item, ask: null, decided: 'Ask each time', rev: item.rev + 1, status: 'done' } : item
  )
  await act(async () => $projectsChangeTick.set($projectsChangeTick.get() + 1))
  await settle()
  expect(words()).toBe('This decision does not count any moreThe ticket now says: Ask each time.')
  expect(within(card()!).queryByRole('button', { name: /Undo|Save/ })).toBeNull()
})

test('a full brief is said, with the way to it', async () => {
  await show([decided({ brief: 'full' }), ...behind()])

  expect(words()).toContain('The brief was not changed')
  await press('Open the brief')
  expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}`)
})

test('a later decision of the same question, and a ticket that is gone', async () => {
  await show([decided({ label: 'Ask each time', message: 'm-9' }, { decided: 'Ask each time' })])
  expect(words()).toBe('This decision does not count any moreThe ticket now says: Ask each time.')
  cleanup()

  await show([])
  expect(words()).toContain('The ticket of this decision is not there any more.')
})

test('there is no card for a call that saved nothing', async () => {
  await show([asked()], said({ parts: [{ args: {}, argsText: '{}', result: { ok: false, text: 'x' }, toolCallId: 'c', toolName: 'project_decide', type: 'tool-call' }], role: 'assistant', text: 'Which one?' }))
  expect(card()).toBeNull()
})

test('with row F39b off there is no card, and nothing is asked', async () => {
  restore()
  restore = applyFoldersConfig({ ...ON, F39b: 'off' })
  const fake = await show([decided(), ...behind()])

  expect(card()).toBeNull()
  expect(sent(fake, 'work.get')).toEqual([])
})
