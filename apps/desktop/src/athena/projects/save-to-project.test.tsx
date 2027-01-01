// F39 slice 16 (F38's slice 06): a message of a project's chat is saved as a line of the project's brief in two clicks.
import { JsonRpcGatewayError } from '@hermes/shared'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubThreadEnvironment, stubThreadViewportSize } from '@/components/assistant-ui/test-utils'
import { $routeRequest } from '@/store/recovery-requests'
import { $selectedStoredSessionId } from '@/store/session'
import { stubMenuDomApis } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $projectOverviews } from '../folders/overview'
import { line, overviewAnswer } from '../folders/overview-fixture'

import { Chat, CHAT, openProjectChat, said } from './chat-fixture'
import { type FakeAthena, fakeAthena, PROJECT, PROJECT_NAME, settle, setUpProject } from './work-fixture'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F37d: 'on', F39: 'on', F39b: 'on' } as const

let restore = () => {}

let tidy = () => {}

let close = () => {}
let fake: FakeAthena

beforeEach(() => {
  stubThreadEnvironment()
  stubThreadViewportSize()
  stubMenuDomApis()
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
  close = openProjectChat()
  fake = fakeAthena(activeGateway, [])
  add(params => overviewAnswer({ [String(params.section)]: [line(3, String(params.text))] }))
})

afterEach(() => {
  cleanup()
  restore()
  close()
  tidy()
  $projectOverviews.set({})
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** What `overview.add` answers. */
function add(answer: (params: Record<string, unknown>) => unknown): void {
  const others = fake.request.getMockImplementation()!

  fake.request.mockImplementation(async (method, params) =>
    method === 'overview.add' ? answer(params ?? {}) : others(method, params)
  )
}

const refuse = (reason: string, message: string) =>
  add(() => {
    throw new JsonRpcGatewayError(message, { code: 5063, data: { reason, section: 'decided' } })
  })

const added = () => fake.request.mock.calls.filter(([method]) => method === 'overview.add').map(([, params]) => params)

const QUESTION = said({ role: 'user', row: 11, text: 'Is the copy good enough? I think so.' })
const ANSWER = said({ role: 'assistant', row: 12, text: 'We keep a copy. It is read each month.' })

async function show(...messages: Parameters<typeof said>[0][]): Promise<void> {
  render(<Chat messages={messages.length > 0 ? messages.map(said) : [QUESTION, ANSWER]} />)
  await settle()
}

const actions = () => screen.queryAllByRole('button', { name: 'Save to project' })
const box = () => screen.getByRole('dialog', { name: 'Save to project' })
const text = () => within(box()).getByRole<HTMLTextAreaElement>('textbox', { name: 'Line' })

const click = async (button: HTMLElement) => {
  await act(async () => void fireEvent.click(button))
  await settle()
}

const save = () => click(within(box()).getByRole('button', { name: 'Save' }))

describe('two clicks', () => {
  test('save the first sentence of an answer under Decided, with its message', async () => {
    await show()
    await click(actions()[1]!)
    expect(text().value).toBe('We keep a copy.')
    await save()

    expect(added()).toMatchObject([
      { id: PROJECT, row_id: 12, section: 'decided', session_id: CHAT, text: 'We keep a copy.' }
    ])
    expect(within(box()).getByRole('status').textContent).toBe(`Saved to ${PROJECT_NAME}`)
    await click(within(box()).getByRole('button', { name: `Open the project ${PROJECT_NAME}` }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}`)
  })

  test('save the user’s own message too', async () => {
    await show()
    await click(actions()[0]!)
    await save()

    expect(added()).toMatchObject([{ row_id: 11, text: 'Is the copy good enough?' }])
  })
})

test('a message written since the chat was opened is named by its words', async () => {
  await show({ role: 'user', row: 1, text: 'And then?' }, { role: 'assistant', text: 'Then it is read again.' })
  await click(actions()[1]!)
  await save()

  expect(added()).toMatchObject([{ newest_role: 'assistant', starts: 'Then it is read again.' }])
  expect(added()[0]).not.toHaveProperty('row_id')
})

test('the words that are marked in the message are the line; those marked elsewhere are not', async () => {
  await show()
  const node = screen.getByText(/We keep a copy/).firstChild!
  const range = globalThis.document.createRange()

  range.setStart(node, 16)
  range.setEnd(node, 38)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent.pointerDown(actions()[1]!)
  await click(actions()[1]!)
  expect(text().value).toBe('It is read each month.')
  fireEvent.keyDown(text(), { key: 'Escape' })
  await settle()

  fireEvent.pointerDown(actions()[0]!)
  await click(actions()[0]!)
  expect(text().value).toBe('Is the copy good enough?')
  selection.removeAllRanges()
})

test('another part, other words, and Enter', async () => {
  await show()
  await click(actions()[1]!)
  await click(within(box()).getByRole('button', { name: 'Open' }))
  fireEvent.change(text(), { target: { value: '  Who reads\nthe copy?  ' } })
  await act(async () => void fireEvent.keyDown(text(), { key: 'Enter' }))
  await settle()

  expect(added()).toMatchObject([{ section: 'open', text: 'Who reads the copy?' }])
})

test('a line that is too long is not sent', async () => {
  await show()
  await click(actions()[1]!)
  fireEvent.change(text(), { target: { value: 'a'.repeat(501) } })

  expect(box().textContent).toContain('501 of 500 characters')
  expect(within(box()).getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
})

test('a line from a chat that used the HPC says who is told it', async () => {
  add(() => overviewAnswer({ decided: [line(3, 'x', { places: ['hpc'] })] }))
  await show()
  await click(actions()[1]!)
  await save()

  expect(box().textContent).toContain('Only chats that used the HPC are told this line.')
})

describe('what cannot be saved is said, and the words stay', () => {
  test('a part with no room offers the page', async () => {
    refuse('overview_too_many', 'Decided has 10 lines, which is the most it can have.')
    await show()
    await click(actions()[1]!)
    await save()

    expect(within(box()).getByRole('alert').textContent).toBe(
      'Not saved. Decided has 10 lines, which is the most it can have. Take one out first.'
    )
    expect(text().value).toBe('We keep a copy.')
    await click(within(box()).getByRole('button', { name: 'Open the brief' }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}`)
  })

  test('a line that is there already', async () => {
    refuse('overview_there', 'Decided has this line already.')
    await show()
    await click(actions()[1]!)
    await save()

    expect(within(box()).getByRole('alert').textContent).toBe('Not saved. Decided has this line already.')
  })
})

describe('there is no such action', () => {
  test('under a message Athena is still writing', async () => {
    await show({ role: 'user', row: 1, text: 'Go on' }, { role: 'assistant', running: true, text: 'We keep' })
    expect(actions()).toHaveLength(1)
  })

  test('in a chat of no project', async () => {
    $selectedStoredSessionId.set('free')
    await show()
    expect(actions()).toEqual([])
  })

  test.each([
    ['F39b', { F39b: 'off' }],
    ['F37d', { F37d: 'off' }],
    ['F39', { F39: 'off' }]
  ] as const)('with row %s off', async (_row, rows) => {
    restore()
    restore = applyFoldersConfig({ ...ON, ...rows })
    await show()
    expect(actions()).toEqual([])
  })
})
