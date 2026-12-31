/**
 * Test fixture for F39 slice 09: `fakeBacklog` with plans. The stand-in keeps the versions of each plan and moves a
 * ticket as the plugin does, with just enough of its rules for the pages: the rules, the checks and the requests to a
 * model are tested in the plugin (athena: tests/client/test_projects_plans.py).
 *
 * Nothing is written by itself: `read(…)` says which files are read, `write(…)` ends it with a version, and `fail(…)`
 * without one. The window hears of it as it does of any change, by its next look.
 */

import { type FakeBacklog, fakeBacklog } from './backlog-fixture'
import { NO_WORST, type Plan, type PlanSlice, type PlanSource, type TypedPlan, type Worst } from './plan-store'
import { refusedBy, undoOf } from './work-fixture'
import type { WorkItem, WorkPlan } from './work-types'

export const sliceOf = (position: number, over: Partial<PlanSlice> = {}): PlanSlice => ({
  code_can_judge: false,
  data: 'data/visits.csv, one site of 2023',
  how: over.place && over.place !== 'hpc' ? 'chat' : 'job',
  id: `s_${position}`,
  place: 'hpc',
  position,
  script: 'scripts/count.R',
  shows: 'A table with one row for each week',
  status: 'waiting',
  test: 'The sum is the number you know',
  title: position === 1 ? 'One site, one year' : 'Every site',
  work: null,
  worst: { cpus: 4, gpus: 0, memory_mb: 16_384, minutes: 120 },
  worst_from: { elapsed: 4800, job_id: '4101', kind: 'run', used_mb: 9_216 },
  ...over
})

export const sourceOf = (path: string, over: Partial<PlanSource> = {}): PlanSource => ({
  found: null,
  means: null,
  path,
  place: 'laptop',
  sent: 'text',
  state: 'same',
  ...over
})

export const planOf = (over: Partial<Plan> = {}): Plan => ({
  asked: null,
  author: 'athena',
  blocks: [],
  commit: '0123456789abcdef',
  file: `backlog/plans/P1-v${over.version ?? 1}.md`,
  file_state: 'ok',
  goal: 'Know how many visits each site had.',
  hash: `hash of ${over.version ?? 1}`,
  id: `p_${over.version ?? 1}`,
  model: 'gpt-6-sol',
  not_read: [{ place: 'hpc', why: 'no_model', words: 'no model that can be asked now may be given what is there' }],
  places: [],
  problems: [],
  question: { default: 'Count them once', options: ['Count them once', 'Leave them out'], text: 'What about visits with two dates?' },
  settled: null,
  slices: [sliceOf(1), sliceOf(2)],
  sources: [
    sourceOf('data/visits.csv', { means: 'It has a site and a date for each visit.', sent: 'table' }),
    sourceOf('scripts/count.R'),
    sourceOf('README.md')
  ],
  status: 'in_review',
  stops: true,
  unchecked: [],
  version: 1,
  ...over
})

type Failed = NonNullable<WorkPlan['failed']>

const COUNTS = ['in_review', 'approved', 'rejected'] as const

export interface FakePlans extends FakeBacklog {
  /** `sent`: what had gone to the model by then; null when nothing was. */
  fail: (id: string, why: string, words: string, sent?: Failed['sent'] | null) => void
  /** What the next "Check again" finds. */
  finds: Partial<Plan>
  /** An administrator chose a model. */
  model: boolean
  /** The one a plan would be sent to. */
  uses: string
  /** Of each ticket, the newest first. */
  plans: Map<string, Plan[]>
  read: (id: string, files: string[]) => void
  write: (id: string, over?: Partial<Plan>) => void
}

export function fakePlans(activeGateway: unknown, items: WorkItem[], plans: Record<string, Plan[]> = {}): FakePlans {
  const fake = Object.assign(fakeBacklog(activeGateway, items), { finds: {}, model: true, uses: 'gpt-6-sol', plans: new Map(Object.entries(plans)) }) as FakePlans
  const others = fake.request.getMockImplementation()!
  /** Where each ticket was before the planning began, and what was asked. */
  const began = new Map<string, { asked: null | string; from: string; settled: null | string }>()
  let events = 500

  const versions = (id: string): Plan[] => fake.plans.get(id) ?? []

  const counting = (id: string): null | Plan =>
    COUNTS.map(status => versions(id).find(plan => plan.status === status)).find(Boolean) ?? null

  const change = (id: string, over: Partial<WorkItem>, plan: Partial<WorkPlan> = {}): WorkItem => {
    const now = counting(id)

    fake.items = fake.items.map(item =>
      item.id === id
        ? {
            ...item,
            ...over,
            plan: {
              author: now?.author ?? null,
              failed: null,
              id: now?.id ?? null,
              now: null,
              slices: now?.slices.map(({ id: slice, position, shows, status, title }) => ({ id: slice, position, shows, status, title })) ?? [],
              status: (now?.status as WorkPlan['status']) ?? null,
              version: now?.version ?? null,
              ...plan
            },
            rev: item.rev + 1
          }
        : item
    )

    return fake.items.find(item => item.id === id)!
  }

  const undo = (kind: string, from: string, to: string) => undoOf({ event_id: ++events, from, kind, to })

  const put = (id: string, plan: Plan): void => {
    fake.plans.set(id, [
      plan,
      ...versions(id).map(old => (old.status === 'in_review' ? { ...old, status: 'superseded' as const } : old))
    ])
  }

  const replace = (id: string, plan: Plan): void => {
    fake.plans.set(id, versions(id).map(old => (old.id === plan.id ? plan : old)))
  }

  fake.read = (id, files) => void change(id, {}, { now: { files, step: 'reading' } })

  fake.fail = (id, why, words, sent = null) =>
    void change(id, { status: began.get(id)?.from ?? 'backlog' }, { failed: { model: sent ? fake.uses : null, sent: sent ?? [], why, words } })

  fake.write = (id, over = {}) => {
    const { asked = null, settled = null } = began.get(id) ?? {}

    put(id, planOf({ asked, settled, version: (versions(id)[0]?.version ?? 0) + 1, ...over }))
    change(id, { status: 'plan_review' })
  }

  for (const id of fake.plans.keys()) {
    change(id, {})
  }

  const seen = (id: unknown, params: Record<string, unknown>): WorkItem => {
    const item = fake.items.find(one => one.id === id)

    if (!item || item.rev !== params.rev) {
      throw refusedBy('stale: This ticket changed since you opened it.')
    }

    return item
  }

  const begin = (item: WorkItem, asked: null | string, settled: null | string): WorkItem => {
    if (!fake.model) {
      throw refusedBy('not_allowed: No model is chosen for planning.')
    }

    began.set(item.id, { asked, from: item.status, settled })

    return change(item.id, { status: 'planning', undo: null }, { now: { files: [], step: 'waiting' } })
  }

  const save = (item: WorkItem, { goal, slices }: TypedPlan): WorkItem => {
    const version = (versions(item.id)[0]?.version ?? 0) + 1

    put(
      item.id,
      planOf({
        author: 'user',
        blocks: slices.flatMap(({ worst }, at) => (worst ? [] : [`Slice ${at + 1}: It has no worst case.`])),
        goal,
        question: null,
        slices: slices.map(({ worst, ...slice }, at) => ({
          ...slice,
          code_can_judge: false,
          how: slice.script && slice.place === 'hpc' ? ('job' as const) : ('chat' as const),
          id: `s_${version}_${at}`,
          position: at + 1,
          status: 'waiting' as const,
          work: null,
          worst: { ...NO_WORST, ...worst },
          worst_from: worst ? { kind: 'user' } : { kind: 'none' }
        })),
        model: null,
        sources: [],
        version
      })
    )

    return change(item.id, { status: 'plan_review' })
  }

  const setWorst = (item: WorkItem, plan: Plan, params: Record<string, unknown>): WorkItem => {
    const slices = plan.slices.map(slice =>
      slice.position === params.position || (params.all && slice.worst.minutes === null)
        ? { ...slice, worst: { ...NO_WORST, ...(params.worst as Partial<Worst>) }, worst_from: { kind: 'user' as const } }
        : slice
    )

    replace(item.id, {
      ...plan,
      blocks: slices.flatMap(({ position, worst }) => (worst.minutes === null ? [`Slice ${position}: It has no worst case.`] : [])),
      hash: `${plan.hash} again`,
      slices
    })

    return change(item.id, {})
  }

  const answer = (item: WorkItem) => ({ item, plan: counting(item.id) })

  fake.request.mockImplementation(async (method, params = {}) => {
    const name = method.replace('plugin.athena_projects.', '')
    const [id, plan] = [...fake.plans].flatMap(([item, all]) => all.filter(one => one.id === params.plan_id).map(one => [item, one] as const))[0] ?? []

    switch (name) {
      case 'plan.approve':
      case 'plan.reject': {
        const item = seen(id, params)
        const approves = name === 'plan.approve'

        if (approves && params.hash !== plan!.hash) {
          throw refusedBy('stale: This plan changed since you opened it.')
        }

        const to = approves ? 'ready' : 'backlog'

        replace(item.id, { ...plan!, status: approves ? 'approved' : 'rejected' })

        return answer(change(item.id, { status: to, undo: undo(approves ? 'plan_approved' : 'plan_rejected', item.status, to) }))
      }

      case 'plan.check': {
        const item = seen(id, params)

        replace(item.id, {
          ...plan!,
          blocks: [],
          sources: plan!.sources.map(source =>
            source.state === 'changed' ? { ...source, found: 'It has 12 more lines. Slice 1 reads it.', state: 'same' } : source
          ),
          status: 'in_review',
          unchecked: [],
          ...fake.finds
        })

        return answer(change(item.id, { status: 'plan_review' }))
      }

      case 'plan.revise':
        return answer(begin(seen(id, params), (params.asked as string) ?? null, (params.settled as string) ?? null))

      case 'plan.save':
        return answer(save(seen(params.item_id, params), params.plan as TypedPlan))

      case 'plan.start':
        return answer(begin(seen(params.item_id, params), null, null))
      case 'plan.stop': {
        const item = seen(params.item_id, params)

        fake.fail(item.id, 'stopped', 'You stopped this')

        return answer(fake.items.find(one => one.id === item.id)!)
      }

      case 'plan.worst':
        return answer(setWorst(seen(id, params), plan!, params))
      case 'plans.get': {
        const all = versions(params.item_id as string)

        return structuredClone({
          item: fake.items.find(one => one.id === params.item_id),
          plan: params.version === undefined ? counting(params.item_id as string) : (all.find(({ version }) => version === params.version) ?? null),
          versions: all
        })
      }

      case 'work.get':
        return { ...((await others(method, params)) as object), planning: { model: fake.model, on: true, uses: fake.model ? fake.uses : null } }

      default:
        return others(method, params)
    }
  })

  return fake
}
