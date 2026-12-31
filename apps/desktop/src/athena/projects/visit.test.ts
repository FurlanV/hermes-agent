// F39 slice 06: one sitting is one visit. The plugin keeps one time for each project, so a second call would answer with
// the time of the first.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { comeTo, forgetVisits, leave, SITTING_MS, visitOf } from './visit'

const request = vi.fn()

vi.mock('../folders/store', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  foldersRequest: (...args: unknown[]) => request(...args)
}))

const PROJECT = 'p_1'

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  request.mockImplementation(async () => ({ now: Math.floor(Date.now() / 1000), seen_at: 100 }))
})

afterEach(() => {
  forgetVisits()
  vi.useRealTimers()
  request.mockReset()
})

test('a ticket opened from the page and left again is the same visit', async () => {
  expect(comeTo(PROJECT)).toBe(true)
  expect(await visitOf(PROJECT)).toEqual({ opened: 1_800_000_000, since: 100 })

  vi.advanceTimersByTime(60_000)
  leave(PROJECT)
  vi.advanceTimersByTime(60_000)
  expect(comeTo(PROJECT)).toBe(false)
  expect(await visitOf(PROJECT)).toEqual({ opened: 1_800_000_000, since: 100 })
  expect(request).toHaveBeenCalledTimes(1)
})

test('after half an hour away it is another one, and the time the user left was told', async () => {
  comeTo(PROJECT)
  await visitOf(PROJECT)
  vi.advanceTimersByTime(20 * 60_000)
  leave(PROJECT)
  expect(request).toHaveBeenCalledTimes(2)
  // Looking away twice tells it once.
  leave(PROJECT)
  expect(request).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(SITTING_MS)
  expect(comeTo(PROJECT)).toBe(true)
  expect((await visitOf(PROJECT))!.opened).toBe(1_800_000_000 + 50 * 60)
  expect(request).toHaveBeenCalledTimes(3)
})

test('a plugin that does not answer gives a visit without a time before it', async () => {
  request.mockRejectedValue(new Error('gone'))
  comeTo(PROJECT)
  expect(await visitOf(PROJECT)).toEqual({ opened: 1_800_000_000, since: null })
})

test('a project whose page was not opened has no visit', async () => {
  expect(await visitOf('p_2')).toBeNull()
})
