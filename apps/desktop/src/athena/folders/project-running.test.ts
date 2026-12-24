// F37 slice 23: a click on a running job opens its chat at the job's card, once the chat is drawn.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { ChatMessage } from '@/lib/chat-messages'
import { $routeRequest } from '@/store/recovery-requests'
import { setMessages } from '@/store/session'

import type { HpcViewJob } from '../../../electron/athena/hpc-view-types'
import { showJobCard } from '../managed/chat-jobs'
import { hpcCallFixture, overviewFixture } from '../managed/job-card-fixture'
import { hpcJobKey } from '../managed/job-output-seen'
import { RUN_CURRENT_MS } from '../managed/job-records'

import { applyFoldersConfig } from './folders-fixture'
import { openProjectJob, projectJobs } from './project-running'

vi.mock('../managed/chat-jobs', async importOriginal => ({
  ...(await importOriginal<object>()),
  showJobCard: vi.fn(async () => true)
}))

const KEY = hpcJobKey('4103')

const messages = [
  { id: 'u1', parts: [{ text: 'Run it', type: 'text' }], role: 'user' },
  { id: 'a1', parts: [{ ...hpcCallFixture(), toolCallId: 't1', type: 'tool-call' }], role: 'assistant' }
] as unknown as ChatMessage[]

let restore: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  $routeRequest.set(null)
  setMessages([])
})

afterEach(() => {
  restore()
  setMessages([])
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const draw = () => {
  document.body.innerHTML = '<div data-composer-target="main"><div data-slot="aui_thread-viewport"></div></div>'
  setMessages(messages)
}

test('it waits for the chat, then goes to the card', async () => {
  restore = applyFoldersConfig({ F37c: 'on' })
  openProjectJob({ chat: 'chat-1', key: KEY })
  expect($routeRequest.get()?.path).toBe('/chat-1')

  await vi.advanceTimersByTimeAsync(1000)
  expect(showJobCard).not.toHaveBeenCalled()

  draw()
  await vi.advanceTimersByTimeAsync(1000)
  expect(showJobCard).toHaveBeenCalledExactlyOnceWith(
    document.querySelector('[data-composer-target="main"]'),
    expect.objectContaining({ key: KEY, turn: expect.objectContaining({ id: 'u1' }) })
  )
})

test('a second click takes the place of the first, and it stops looking', async () => {
  restore = applyFoldersConfig({ F37c: 'on' })
  openProjectJob({ chat: 'chat-1', key: KEY })
  openProjectJob({ chat: 'chat-2', key: 'hpc:9' })
  draw()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(showJobCard).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('with no cards in chats (row F37c off) the chat opens and nothing more', async () => {
  restore = applyFoldersConfig({ F37c: 'off' })
  openProjectJob({ chat: 'chat-1', key: KEY })
  draw()
  await vi.advanceTimersByTimeAsync(1000)
  expect($routeRequest.get()?.path).toBe('/chat-1')
  expect(showJobCard).not.toHaveBeenCalled()
})

test('a list that is out of date is not shown', () => {
  const now = Date.now()
  const read = overviewFixture({ started_at: new Date(now).toISOString(), state: 'running' }, now)
  const overview = { ...read, jobs: read.jobs.map(job => ({ ...job, chat: 'chat-1' })) }

  const hpcJob = { array: true, chat: 'chat-1', elapsed: '5:00', id: '1', name: 'many', phase: 'running' } as HpcViewJob
  const view = { accountingRead: true, at: now, failure: null, jobs: [hpcJob], loading: false, queueRead: true }

  const names = (readable: boolean, at: number) =>
    projectJobs(() => true, { readable, view }, overview, at).map(job => `${job.name}: ${job.time}`)

  // An array's tasks each have their own time.
  expect(names(true, now)).toEqual(['many: running', expect.stringMatching(/^fit-model: .* so far$/)])
  expect(names(false, now)).toHaveLength(1)
  expect(names(false, now + RUN_CURRENT_MS + 1)).toEqual([])
})
