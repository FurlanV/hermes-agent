/**
 * Test fixture for F39 slice 11: `fakePlans` with slices that run. The stand-in moves a slice as the plugin does, with
 * just enough of its rules for the pages: what a start needs, what each event does to a ticket and when code may judge
 * are tested in the plugin (athena: tests/client/test_projects_slices.py), and what main lets through in
 * electron/athena/project-slices.test.ts.
 *
 * A Submit of the window starts the slice's job; `jobEnds(…)` ends it, and `made(…)` is a chat that is done.
 */

import { type FakePlans, fakePlans } from './plan-fixture'
import type { Plan, PlanSlice, SliceDone, SliceFile } from './plan-store'
import type { SliceResult } from './slice-store'
import { NEW_TOKEN, refusedBy, undoOf } from './work-fixture'
import type { WorkAsk, WorkItem } from './work-types'

const now = () => Math.floor(Date.now() / 1000)

export const doneOf = (over: Partial<SliceDone> = {}): SliceDone => ({
  chat: null,
  ended_at: null,
  files: null,
  happened: null,
  judged_by: null,
  marks: [],
  names: ['weeks.csv'],
  run: null,
  said: null,
  started_at: now() - 60,
  test_says: null,
  ...over
})

export const fileOf = (over: Partial<SliceFile> = {}): SliceFile => ({
  lines: 53,
  name: 'weeks.csv',
  old: false,
  path: '/hpf/projects/lab/cohort/weeks.csv',
  place: 'hpc',
  size: 2048,
  ...over
})

/** The question of a slice, with the answers of the plugin. */
export const askOf = (slice: PlanSlice, kind: 'check' | 'choose' | 'next', question: string): WorkAsk => {
  const options = {
    check: [
      ['passed', 'Looks right, continue'],
      ['failed', 'It does not work']
    ],
    choose: [
      ['rerun', 'Run the slice again'],
      ['revise', 'Change the plan'],
      ['end', 'Stop here']
    ],
    next: [['next', `Start slice ${slice.position}`]]
  }[kind]

  return {
    id: `a_${slice.id}_${kind}`,
    kind: 'slice',
    minutes: 5,
    options: options.map(([id, label]) => ({ id: id!, label: label!, position: slice.position, slice: slice.id })),
    question,
    state: 'open'
  }
}

export interface FakeSlices extends FakePlans {
  /** The files that changed on this computer since the slice at hand started. */
  changed: string[]
  /** How many files of the plan the next start finds changed. */
  changes: number
  /** The slice's job has ended. `end`: Slurm's word. */
  jobEnds: (id: string, end?: string, files?: SliceFile[]) => void
  /** The chat of the slice at hand made its files. */
  made: (id: string, files?: SliceFile[]) => void
  /** The next start is refused with these words. */
  refuses: null | string
  /** What `slice.result` answers beside the files. */
  says: SliceResult['test_says']
}

const UNDER_WAY = new Set(['checking', 'running', 'starting'])

export function fakeSlices(activeGateway: unknown, items: WorkItem[], plans: Record<string, Plan[]>): FakeSlices {
  const fake = Object.assign(fakePlans(activeGateway, items, plans), {
    changed: ['plots/draft.txt'],
    changes: 0,
    refuses: null,
    says: null
  }) as unknown as FakeSlices

  const others = fake.request.getMockImplementation()!
  const submits = fake.projects.submit.getMockImplementation()!
  let events = 900

  const planOfItem = (id: string): Plan => fake.plans.get(id)!.find(({ status }) => status === 'approved' || status === 'in_review')!

  const put = (id: string, over: Partial<WorkItem>, plan = planOfItem(id)): WorkItem => {
    fake.plans.set(id, fake.plans.get(id)!.map(old => (old.id === plan.id ? plan : old)))
    fake.items = fake.items.map(item =>
      item.id === id
        ? {
            ...item,
            ...over,
            plan: {
              ...item.plan!,
              slices: plan.slices.map(({ id: slice, position, shows, status, title }) => ({ id: slice, position, shows, status, title })),
              status: plan.status as 'approved'
            },
            rev: item.rev + 1
          }
        : item
    )

    return fake.items.find(item => item.id === id)!
  }

  const set = (id: string, slice: string, over: Partial<PlanSlice>, item: Partial<WorkItem> = {}): WorkItem => {
    const plan = planOfItem(id)

    return put(id, item, { ...plan, slices: plan.slices.map(one => (one.id === slice ? { ...one, ...over } : one)) })
  }

  const atHand = (id: string): PlanSlice => planOfItem(id).slices.find(({ status }) => UNDER_WAY.has(status))!

  const toCheck = (id: string, over: Partial<SliceDone>, item: Partial<WorkItem> = {}) => {
    const slice = atHand(id)

    set(id, slice.id, { status: 'checking', work: { ...slice.work!, ended_at: now(), ...over } }, {
      ask: askOf(slice, 'check', `Does slice ${slice.position} work: ${slice.title}?`),
      status: 'needs_you',
      ...item
    })
  }

  fake.jobEnds = (id, end = 'COMPLETED', files = [fileOf()]) => {
    const slice = atHand(id)
    const runs = fake.items.find(item => item.id === id)!.runs.map(run => ({ ...run, end_state: end, state: 'ended' as const }))
    const run = { ...slice.work!.run!, state: 'ended' }

    if (end === 'COMPLETED') {
      toCheck(id, { files, happened: 'Finished after 12 min', run }, { runs })

      return
    }

    const memory = { id: 'memory', text: '8 GB instead of 4 GB.', title: 'More memory', values: { ...runs[0]!.asked_for, memory: '8G' } }
    const ask = askOf(slice, 'choose', `The job of slice ${slice.position} stopped: ${slice.title}. What now?`)

    set(
      id,
      slice.id,
      {
        status: 'failed',
        work: { ...slice.work!, ended_at: now(), happened: 'Ran out of memory at 4 GB', judged_by: 'job', run, said: 'Ran out of memory at 4 GB.' }
      },
      {
        ask: { ...ask, kind: 'fix', options: [{ id: 'memory', label: 'More memory' }, ...ask.options.slice(1)] },
        fixes: [memory],
        happened: { raw: 'OUT_OF_MEMORY', words: 'Ran out of memory at 4 GB' },
        runs,
        status: 'needs_you'
      }
    )
  }

  fake.made = (id, files = [fileOf({ path: '/Users/someone/weeks.csv', place: 'laptop' })]) => toCheck(id, { files })

  fake.projects.submit.mockImplementation(async request => {
    const answer = await submits(request)
    const plan = fake.plans.get(request.item) && planOfItem(request.item)
    const slice = plan?.slices.find(({ status }) => status === 'starting')

    if (answer.status === 'submitted' && slice) {
      set(request.item, slice.id, {
        status: 'running',
        work: { ...slice.work!, run: { job_id: answer.jobId, state: 'submitted', token: NEW_TOKEN } }
      }, {
        fixes: [],
        offer: null,
        runs: fake.items.find(({ id }) => id === request.item)!.runs.map(run => (run.token === NEW_TOKEN ? { ...run, place: slice.place, slice_id: slice.id } : run)),
        undo: null
      })
    }

    return answer
  })

  const start = (item: WorkItem, params: Record<string, unknown>) => {
    const plan = planOfItem(item.id)
    const slice = plan.slices.find(({ position }) => position === params.position)!

    if (fake.refuses) {
      throw refusedBy(fake.refuses)
    }

    if (params.hash !== plan.hash) {
      throw refusedBy('stale: This plan changed since you opened it.')
    }

    if (fake.changes > 0) {
      const next = { ...plan, sources: plan.sources.map((one, at) => (at === 0 ? { ...one, found: 'It has 12 more lines. Slice 1 reads it.', state: 'changed' as const } : one)), status: 'in_review' as const }

      return { changed: fake.changes, how: null, item: put(item.id, { status: 'plan_review' }, next), plan: next, started: false }
    }

    const next = {
      ...plan,
      slices: plan.slices.map(one => (one.id === slice.id ? { ...one, status: 'starting' as const, work: { ...doneOf({ started_at: now() }), chat: one.work?.chat ?? null, run: one.work?.run ?? null } } : one)),
      status: 'approved' as const
    }

    return { changed: 0, how: slice.how, item: put(item.id, { ask: null, fixes: [], status: 'working', undo: null }, next), plan: next, started: true }
  }

  const ofSlice = (params: Record<string, unknown>): { item: WorkItem; slice: PlanSlice } => {
    const id = [...fake.plans.keys()].find(key => planOfItem(key).slices.some(slice => slice.id === params.slice_id))!

    return { item: fake.items.find(item => item.id === id)!, slice: planOfItem(id).slices.find(slice => slice.id === params.slice_id)! }
  }

  const check = (item: WorkItem, slice: PlanSlice, passed: boolean): WorkItem => {
    const next = planOfItem(item.id).slices.find(({ position }) => position === slice.position + 1)
    const kind = passed ? 'slice_passed' : 'slice_failed'

    return set(
      item.id,
      slice.id,
      { status: passed ? 'passed' : 'failed', work: { ...slice.work!, judged_by: 'user' } },
      {
        ask: passed
          ? next
            ? askOf(next, 'next', `Start slice ${next.position}: ${next.title}?`)
            : null
          : askOf(slice, 'choose', `Slice ${slice.position} did not work: ${slice.title}. What now?`),
        status: passed && !next ? 'done' : 'needs_you',
        undo: undoOf({ event_id: ++events, kind, to: 'needs_you' })
      }
    )
  }

  const step = (name: string, params: Record<string, unknown>): WorkItem => {
    const { item, slice } = ofSlice(params)

    switch (name) {
      case 'slice.check':
        return check(item, slice, params.passed === true)

      case 'slice.ready':
        fake.made(item.id)

        return fake.items.find(({ id }) => id === item.id)!

      case 'slice.end':
        return set(item.id, slice.id, {}, { ask: null, status: 'todo', undo: undoOf({ event_id: ++events, kind: 'slice_ended', to: 'todo' }) })

      default:
        return set(item.id, slice.id, { status: 'stopped', work: { ...slice.work!, ended_at: now() } }, {
          ask: askOf(slice, 'choose', `You stopped slice ${slice.position}: ${slice.title}. What now?`),
          status: 'needs_you'
        })
    }
  }

  fake.request.mockImplementation(async (method, params = {}) => {
    const name = method.replace('plugin.athena_projects.', '')

    if (!name.startsWith('slice.')) {
      return others(method, params)
    }

    if (name === 'slice.result') {
      const { slice } = ofSlice(params)
      const files = (slice.work!.files ?? []).map(file => (file.place === 'laptop' && file.size !== null ? { text: 'week,visits\n1,12\n', ...file } : file))

      return { changed: fake.changed, files, looked: slice.work!.files !== null, more_changed: false, slice_id: slice.id, test: slice.test, test_says: fake.says }
    }

    if (name === 'slice.link') {
      const { item, slice } = ofSlice(params)

      return set(item.id, slice.id, {
        status: slice.place === 'laptop' ? 'running' : slice.status,
        work: { ...slice.work!, chat: { name: null, session_id: params.session_id as string } }
      })
    }

    const item = fake.items.find(({ id }) => id === (params.item_id ?? (params.plan_id ? [...fake.plans].find(([, all]) => all.some(plan => plan.id === params.plan_id))?.[0] : ofSlice(params).item.id)))!

    if (params.rev !== item.rev) {
      throw refusedBy('stale: This ticket changed since you opened it.')
    }

    if (name === 'slice.start') {
      return start(item, params)
    }

    const next = name === 'slice.pace' ? put(item.id, {}, { ...planOfItem(item.id), stops: params.stops === true }) : step(name, params)

    return { item: next, plan: planOfItem(item.id) }
  })

  return fake
}
