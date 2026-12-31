/**
 * Test fixture for F39 slice 07: `fakeAthena` with a backlog folder. The stand-in answers the plugin's calls about files
 * and tickets with just enough of its rules for the pages: the rules themselves are tested in the plugin.
 */

import type { BacklogFile, BacklogPick, NewTicket, TicketText } from './backlog-store'
import { asked, fakeAthena, type FakeAthena, refusedBy, ticket } from './work-fixture'
import type { BacklogGroup, WorkItem } from './work-types'

const STATUS: Readonly<Record<BacklogGroup, string>> = {
  blocked: 'backlog',
  decided_against: 'decided_against',
  done: 'done',
  later: 'later',
  ready: 'backlog'
}

export const file = (ref: string, title: string, group: BacklogGroup, over: Partial<BacklogFile> = {}): BacklogFile => ({
  checks: 0,
  group,
  item: null,
  notes: [],
  outside: [],
  path: `backlog/${ref}.md`,
  ref,
  sentence: '',
  sha256: `hash of ${ref}`,
  title,
  waits_for: [],
  where: 'status',
  words: '',
  ...over
})

/** A file of each group. */
export const fiveFiles = (): BacklogFile[] => [
  file('P1', 'Count the samples', 'ready', { sentence: 'not started', words: 'not started' }),
  file('P2', 'Plot the counts', 'blocked', {
    sentence: 'P1 Count the samples',
    waits_for: [{ path: 'backlog/P1.md', ref: 'P1', title: 'Count the samples' }],
    where: 'waits'
  }),
  file('L1', 'A map of the sites', 'later', { where: 'nothing' }),
  file('L2', 'A score for each site', 'decided_against', {
    sentence: 'Assessed, not recommended',
    where: 'readme',
    words: 'not recommended'
  }),
  file('L3', 'The first table', 'done', { sentence: 'live since May', words: 'live' })
]

/** A ticket of the backlog. */
export const backlogTicket = (over: Partial<WorkItem>): WorkItem =>
  ticket({ chat: null, group: 'ready', id: 'w_backlog', origin: 'user', status: 'backlog', title: 'Count the samples', ...over })

/** One of each group, and one in work. */
export const tickets = (): WorkItem[] => [
  backlogTicket({ id: 'w_ready', ref: 'P1', unblocks: [{ item_id: 'w_blocked', ref: 'P2', title: 'Plot the counts' }] }),
  backlogTicket({
    group: 'blocked',
    id: 'w_blocked',
    ref: 'P2',
    title: 'Plot the counts',
    waits_for: [
      { id: 'l_1', item_id: 'w_ready', ref: 'P1', text: 'Count the samples' },
      { id: 'l_2', item_id: null, ref: null, text: 'access to the scans' }
    ]
  }),
  backlogTicket({ group: 'later', id: 'w_later', ref: 'L1', status: 'later', title: 'A map of the sites' }),
  backlogTicket({
    group: 'decided_against',
    id: 'w_against',
    reason: 'Marked not recommended',
    ref: 'L2',
    status: 'decided_against',
    title: 'A score for each site'
  }),
  backlogTicket({ group: 'done', id: 'w_done', ref: 'L3', status: 'done', title: 'The first table' }),
  backlogTicket({ group: 'in_work', id: 'w_work', status: 'working', title: 'Clean the names' })
]

export interface FakeBacklog extends FakeAthena {
  /** The files, as the folder has them now. */
  files: BacklogFile[]
  /** More of the answer of `backlog.scan`. */
  folder: Record<string, unknown>
  /** What `item.get` says beside the ticket. */
  text: Partial<TicketText>
}

export function fakeBacklog(activeGateway: unknown, items: WorkItem[] = [], files: BacklogFile[] = []): FakeBacklog {
  const fake = Object.assign(fakeAthena(activeGateway, items), {
    files,
    folder: { folder: 'backlog', left_out: [], more: false, most: 500, there: true },
    text: { file_says: null, goal: null, goal_from: null }
  }) as FakeBacklog

  const others = fake.request.getMockImplementation()!

  /** Change a ticket as the plugin does: by the revision the window saw. */
  const change = (params: Record<string, unknown> | undefined, over: (item: WorkItem) => Partial<WorkItem>): WorkItem => {
    const item = fake.items.find(({ id }) => id === params?.item_id)

    if (!item || item.rev !== params?.rev) {
      throw refusedBy('stale: This ticket changed since you opened it.')
    }

    const next = { ...item, ...over(item), rev: item.rev + 1 }
    fake.items = fake.items.map(old => (old === item ? next : old))

    return next
  }

  fake.request.mockImplementation(async (method, params) => {
    switch (method.replace('plugin.athena_projects.', '')) {
      case 'backlog.import': {
        const imported = (params!.rows as BacklogPick[]).map(({ group, path }, at) => {
          const { ref, title } = fake.files.find(row => row.path === path)!
          const id = `w_new_${at}`

          fake.items = [...fake.items, backlogTicket({ file: path, group, id, origin: 'import', ref, status: STATUS[group], title })]
          fake.files = fake.files.map(row => (row.path === path ? { ...row, item: { id, says: [] } } : row))

          return id
        })

        return { imported, left: [] }
      }

      case 'backlog.scan':
        return { ...fake.folder, rows: structuredClone(fake.files) }

      case 'backlog.settle':
        fake.text = { ...fake.text, file_says: { ...fake.text.file_says!, says: [], state: 'same' } }

        return change(params, () => ({}))
      case 'item.add': {
        const { answers, goal, title } = params as unknown as NewTicket

        const item = backlogTicket({
          goal: goal ?? null,
          id: 'w_added',
          title,
          ...(answers
            ? {
                ask: {
                  id: 'a_added',
                  kind: 'decide',
                  minutes: null,
                  options: answers.map((label, at) => ({ id: String(at + 1), label })),
                  question: title,
                  state: 'open'
                },
                group: 'in_work',
                status: 'needs_you'
              }
            : {})
        })

        fake.items = [...fake.items, item]

        return item
      }

      case 'item.check':
        return change(params, ({ checks }) => ({
          checks: checks.map(check => (check.id === params!.check_id ? { ...check, done: params!.done as boolean } : check))
        }))

      case 'item.edit':
        return change(params, ({ title }) => ({ title: (params!.title as string | undefined) ?? title }))

      case 'item.get':
        return { ...fake.items.find(({ id }) => id === params?.item_id), ...fake.text, events: [] }

      case 'item.link':
        return change(params, ({ waits_for }) => {
          const left = waits_for.filter(({ id }) => id !== params!.clear)

          return { group: left.length > 0 ? 'blocked' : 'ready', waits_for: left }
        })
      case 'item.move': {
        const to = params!.to as string

        return change(params, () => ({
          group: to === 'backlog' ? 'ready' : (to as BacklogGroup),
          reason: (params!.reason as string | undefined) ?? null,
          status: to
        }))
      }

      default:
        return others(method, params)
    }
  })

  return fake
}

/** What the plugin was asked by `name`, without the profile that goes with each call. */
export const sent = (fake: FakeBacklog, name: string): unknown[] =>
  asked(fake, name).map(params => Object.fromEntries(Object.entries(params as object).filter(([key]) => key !== 'profile')))
