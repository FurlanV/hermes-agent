/**
 * Test fixture for F39 slice 17: the small jobs beside `fakeSlices`. The stand-in of main lets a job go when the window
 * said that the user saw its script, unless `asks` says why not. What main really lets go is tested in
 * electron/athena/project-small-jobs.test.ts and project-small-jobs-main.test.ts.
 */

import { vi } from 'vitest'

import {
  SMALL_JOB_LIMITS,
  type SmallJobNotice,
  type SmallJobRan,
  type SmallJobsApi,
  type SmallJobsResult,
  type SmallJobWhy
} from '../../../electron/athena/project-small-job-types'

import type { FakeAthena } from './work-fixture'
import { NEW_TOKEN, PROJECT, PROJECT_NAME, values } from './work-fixture'

export const ranOf = (over: Partial<SmallJobRan> = {}): SmallJobRan => ({
  at: new Date().toISOString(),
  end: null,
  item: 'w_ready',
  jobId: '4210',
  slice: 's_1',
  state: 'submitted',
  token: NEW_TOKEN,
  values: values({ cpus_per_task: 4, memory: '16G', time: '00:20:00' }),
  ...over
})

export const noticeOf = (over: Partial<SmallJobNotice> = {}): SmallJobNotice => ({
  item: 'w_ready',
  jobId: '4210',
  left: { now: 1, today: 19 },
  project: { id: PROJECT, name: PROJECT_NAME },
  token: NEW_TOKEN,
  ...over
})

export interface FakeSmall {
  api: { [Call in keyof SmallJobsApi]: ReturnType<typeof vi.fn<SmallJobsApi[Call]>> }
  /** Why main asks for the next one. */
  asks: null | SmallJobWhy
  /** Main sent one: every window hears of it. */
  ran: (notice?: SmallJobNotice) => void
  view: Extract<SmallJobsResult, { status: 'ok' }>
}

/** Main has the small jobs, and the project is at "Runs small jobs". */
export function fakeSmall(fake: FakeAthena): FakeSmall {
  const listeners = new Set<(notice: SmallJobNotice) => void>()
  let seen: Readonly<Record<string, string>> = {}

  const small: FakeSmall = {
    api: {
      allowSmallJobs: vi.fn(async ({ scripts }) => {
        seen = scripts

        return { allowed: Object.keys(scripts), status: 'ok' as const }
      }),
      onSmallJob: vi.fn(listener => {
        listeners.add(listener)

        return () => void listeners.delete(listener)
      }),
      runSmallJob: vi.fn(async ({ item, project, slice }) => {
        const why = small.asks ?? (Object.hasOwn(seen, slice) ? null : ('not_allowed' as const))

        if (why) {
          return { status: 'asks' as const, why }
        }

        const answer = await fake.projects.submit({ item, project, slice, values: values({ memory: '16G' }) })

        fake.kept = [...fake.kept, { asked: false, token: NEW_TOKEN }]
        small.view = { ...small.view, jobs: [ranOf({ item, slice }), ...small.view.jobs], left: { now: 1, today: 19 } }
        fake.mainChanged()

        return answer
      }),
      smallJobs: vi.fn(async () => small.view)
    },
    asks: null,
    ran: (notice = noticeOf()) => listeners.forEach(listener => listener(notice)),
    view: { allowed: [], jobs: [], left: { now: 2, today: 20 }, limits: SMALL_JOB_LIMITS, status: 'ok' }
  }

  fake.level = { level: 'small', off: {} }
  Object.assign(fake.projects, small.api)

  return small
}
