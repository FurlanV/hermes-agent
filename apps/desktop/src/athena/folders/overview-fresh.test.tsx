// F37 slice 28: the overview on the page follows what Athena writes in the background, without the page moving.
import { JSON_RPC_METHOD_NOT_FOUND, JsonRpcGatewayError, type OverviewResult } from '@hermes/shared'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { $projects, $projectTree } from '@/store/projects'
import { $sessions } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { applyFoldersConfig } from './folders-fixture'
import {
  $projectOverviews,
  forgetChatLines,
  OVERVIEW_GET_RPC,
  OVERVIEW_UNDO_RPC,
  refreshOverview,
  undoOverview
} from './overview'
import { OVERVIEW_ID as ID, line, overviewAnswer, writer } from './overview-fixture'
import { OVERVIEW_EVERY_MS, OVERVIEW_WORKING_MS } from './overview-fresh'
import { ProjectOverviewSection, OVERVIEW_TEXT as TEXT } from './project-overview'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  ensureActiveGatewayOpen: vi.fn()
}))

const gw = await import('@/store/gateway')

let stored: OverviewResult

let restore = () => {}
let visibility: DocumentVisibilityState = 'visible'

const request = vi.fn(async (_method: string, _params?: unknown): Promise<unknown> => structuredClone(stored))
const asked = () => request.mock.calls.filter(([method]) => method === OVERVIEW_GET_RPC).length

beforeEach(() => {
  vi.useFakeTimers()
  stored = overviewAnswer({ now: [line(1, 'Rates match')] })
  request.mockImplementation(async () => structuredClone(stored))
  visibility = 'visible'
  vi.spyOn(window.document, 'visibilityState', 'get').mockImplementation(() => visibility)
  $projectOverviews.set({})
  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request } as never)
  restore = applyFoldersConfig()
})

afterEach(() => {
  cleanup()
  restore()
  $projectTree.set([])
  $sessionStates.set({})
  vi.useRealTimers()
  vi.restoreAllMocks()
  request.mockReset()
})

const pass = (ms: number) => act(async () => await vi.advanceTimersByTimeAsync(ms))

const show = async () => {
  const page = render(<ProjectOverviewSection projectId={ID} />)
  await pass(0)

  return page
}

test('it asks every 15 seconds, and every 4 while Athena reads', async () => {
  await show()
  expect(asked()).toBe(1)
  await pass(OVERVIEW_EVERY_MS)
  expect(asked()).toBe(2)

  stored = overviewAnswer({ writer: writer({ working: true }) })
  await pass(OVERVIEW_EVERY_MS)
  expect(asked()).toBe(3)
  expect(screen.getByText(TEXT.working)).toBeTruthy()
  await pass(3 * OVERVIEW_WORKING_MS)
  expect(asked()).toBe(6)

  stored = overviewAnswer({ now: [line(1, 'Rates match'), line(2, 'Both annotated')] })
  await pass(OVERVIEW_WORKING_MS)
  expect(screen.getByText('Both annotated')).toBeTruthy()
  await pass(OVERVIEW_WORKING_MS)
  expect(asked()).toBe(7)
})

test('an answer that says nothing new draws nothing again', async () => {
  await show()

  const before = $projectOverviews.get()

  await pass(OVERVIEW_EVERY_MS)
  expect(asked()).toBe(2)
  expect($projectOverviews.get()).toBe(before)
})

test('it asks when the window gets focus, and not while the page cannot be seen', async () => {
  await show()
  act(() => void window.dispatchEvent(new Event('focus')))
  await pass(0)
  expect(asked()).toBe(2)

  visibility = 'hidden'
  await pass(4 * OVERVIEW_EVERY_MS)
  expect(asked()).toBe(2)

  visibility = 'visible'
  act(() => void window.document.dispatchEvent(new Event('visibilitychange')))
  await pass(0)
  expect(asked()).toBe(3)
})

test('it asks when a turn of one of the project’s chats ends', async () => {
  $sessions.set([])
  $projects.set([])
  $projectTree.set([{ id: ID, label: 'x', path: '/x', repos: [], sessionCount: 1, sessionIds: ['mine'] }])

  const turn = (chat: string, busy: boolean) =>
    act(() => $sessionStates.set({ [`run-${chat}`]: { busy, storedSessionId: chat } as never }))

  await show()
  turn('mine', true)
  await pass(0)
  expect(asked()).toBe(1)
  turn('mine', false)
  await pass(0)
  expect(asked()).toBe(2)

  turn('elsewhere', true)
  turn('elsewhere', false)
  await pass(0)
  expect(asked()).toBe(2)
})

test('it asks when lines were taken out with a deleted chat', async () => {
  await show()
  request.mockResolvedValueOnce({ lines: 1 })
  await act(async () => void (await forgetChatLines({ id: 'mine' }, false)))
  expect(asked()).toBe(1)
  request.mockResolvedValueOnce({ lines: 1 })
  await act(async () => void (await forgetChatLines({ id: 'mine' }, true)))
  expect(asked()).toBe(2)
})

test('it does not ask while the user writes', async () => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: TEXT.editLabel }))
  act(() => void window.dispatchEvent(new Event('focus')))
  await pass(4 * OVERVIEW_EVERY_MS)
  expect(asked()).toBe(1)

  fireEvent.click(screen.getByRole('button', { name: TEXT.cancel }))
  await pass(OVERVIEW_EVERY_MS)
  expect(asked()).toBe(2)
})

test('it does not ask while a call is under way, and an answer that a later one overtook is left out', async () => {
  const answers: ((value: unknown) => void)[] = []

  request.mockImplementation(() => new Promise(resolve => answers.push(resolve)))

  const old = refreshOverview(ID)

  await refreshOverview(ID)
  expect(request).toHaveBeenCalledTimes(1)

  const undone = undoOverview(ID, 7)

  await pass(0)
  await refreshOverview(ID)
  expect(request.mock.calls.map(([method]) => method)).toEqual([OVERVIEW_GET_RPC, OVERVIEW_UNDO_RPC])

  answers[1]!(overviewAnswer({ now: [line(1, 'New')] }))
  await undone
  answers[0]!(overviewAnswer({ now: [line(1, 'Old')] }))
  await old
  expect($projectOverviews.get()[ID]!.now[0]!.text).toBe('New')
})

test('changes of a project go one after the other, also after one that failed', async () => {
  const answers: { reject: (error: unknown) => void; resolve: (value: unknown) => void }[] = []

  request.mockImplementation(() => new Promise((resolve, reject) => answers.push({ reject, resolve })))

  const first = undoOverview(ID, 1).catch((error: Error) => error.message)
  const second = undoOverview(ID, 2)

  await pass(0)
  expect(request).toHaveBeenCalledTimes(1)
  answers[0]!.reject(new Error('no'))
  expect(await first).toBe('no')
  await pass(0)
  expect(request).toHaveBeenLastCalledWith(OVERVIEW_UNDO_RPC, { id: ID, profile: 'default', update: 2 })
  answers[1]!.resolve(stored)
  await second
})

test('a backend that does not know the method is asked once; after another failure it is asked again', async () => {
  request.mockRejectedValueOnce(new Error('Not connected'))
  await show()
  expect(screen.queryByRole('heading')).toBeNull()
  await pass(OVERVIEW_EVERY_MS)
  expect(screen.getByRole('heading')).toBeTruthy()
  cleanup()

  request.mockClear()
  request.mockRejectedValue(new JsonRpcGatewayError('unknown', { code: JSON_RPC_METHOD_NOT_FOUND }))
  await show()
  await pass(4 * OVERVIEW_EVERY_MS)
  expect(asked()).toBe(1)
})

test('with row F37d off nothing is asked, ever', async () => {
  restore()
  restore = applyFoldersConfig({ F37d: 'off' })
  await show()
  act(() => void window.dispatchEvent(new Event('focus')))
  await pass(4 * OVERVIEW_EVERY_MS)
  expect(request).not.toHaveBeenCalled()
})
