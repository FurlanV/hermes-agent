/**
 * Test fixture for F39 slice 14: `fakeBacklog` with the board. The stand-in keeps the tickets in their order, tells each
 * move as the plugin does, and takes back one of them, with just enough of its rules for the page: the rules themselves
 * are tested in the plugin (athena: tests/client/test_projects_board.py).
 */

import { backlogTicket, type FakeBacklog, fakeBacklog } from './backlog-fixture'
import { outOfMemory, question, refusedBy, undoOf, working } from './work-fixture'
import type { WorkItem, WorkMove, WorkProposal } from './work-types'

export interface FakeBoard extends FakeBacklog {
  /** The gateway is gone: no call is answered. */
  gone: boolean
  /** The newest first. */
  moves: WorkMove[]
  proposal: null | WorkProposal
}

export const onBoard = (id: string, title: string, over: Partial<WorkItem> = {}): WorkItem =>
  backlogTicket({ group: 'in_work', id, status: 'todo', title, ...over })

const thisWeek = (): number => Math.floor(Date.now() / 1000)

/** Two and a blocked one to do, one that runs, two that wait for the user, and one done now. */
export const boardTickets = (): WorkItem[] => [
  onBoard('w_poster', 'Print the poster', { due_at: 1_800_000_000, minutes: 20 }),
  onBoard('w_names', 'Clean the site names', { doer: 'user' }),
  onBoard('w_plot', 'Plot the counts', {
    doer: 'athena',
    waits_for: [{ id: 'l_1', item_id: 'w_question', ref: null, text: 'the table' }]
  }),
  running(),
  question(),
  outOfMemory({ title: 'Align the reads' }),
  onBoard('w_map', 'Draw the map', { created_at: 1, done_at: thisWeek(), status: 'done' }),
  onBoard('w_old', 'The first table', { created_at: 1, done_at: 2, status: 'done' })
]

export function running(over: Partial<WorkItem> = {}): WorkItem {
  const item = working()

  return { ...item, runs: [{ ...item.runs[0]!, state: 'running' }, ...item.runs.slice(1)], title: 'Count the cells', ...over }
}

export const moveOf = (over: Partial<WorkMove> = {}): WorkMove => ({
  actor: 'user',
  at: thisWeek(),
  count: 1,
  from: 'todo',
  id: 1,
  item_id: 'w_poster',
  job: null,
  proposal: null,
  title: 'Print the poster',
  to: 'working',
  undo: null,
  what: 'moved',
  why: null,
  ...over
})

export const proposalOf = (over: Partial<WorkProposal> = {}): WorkProposal => ({
  at: 1,
  id: 'm_1',
  item_id: 'w_names',
  items: [],
  kind: 'first',
  reason: 'The plot waits for it.',
  status: 'todo',
  to: null,
  ...over
})

export function fakeBoard(activeGateway: unknown, items: WorkItem[]): FakeBoard {
  const fake = Object.assign(fakeBacklog(activeGateway, items), { gone: false, moves: [], proposal: null }) as FakeBoard
  const others = fake.request.getMockImplementation()!
  /** Where each ticket was before a move: its state, and the ticket above it. */
  const before = new Map<number, { above: null | string; item: WorkItem }>()
  let events = 100

  const above = (item: WorkItem): null | string => {
    const list = fake.items.filter(({ status }) => status === item.status)

    return list[list.indexOf(item) - 1]?.id ?? null
  }

  /** Behind a ticket of its list; null for the first place, and left out it stays in the row. */
  const put = (item: WorkItem, after: null | string | undefined) => {
    const old = fake.items.findIndex(({ id }) => id === item.id)
    const rest = fake.items.filter(({ id }) => id !== item.id)

    const at = after
      ? rest.findIndex(({ id }) => id === after) + 1
      : after === null
        ? Math.max(0, rest.findIndex(({ status }) => status === item.status))
        : old

    fake.items = [...rest.slice(0, at), item, ...rest.slice(at)]
  }

  const undoIn = (item: WorkItem): void => {
    fake.moves = fake.moves.map(move =>
      move.item_id === item.id && move.undo ? { ...move, undo: { ...move.undo, refused: 'It was moved again after this. Undo that first.' } } : move
    )
  }

  const move = (item: WorkItem, to: string, after: null | string | undefined, over: Partial<WorkMove> = {}): WorkItem => {
    const event = ++events
    const undo = undoOf({ event_id: event, from: item.status, kind: 'moved', to })

    const next: WorkItem = {
      ...item,
      ask: null,
      done_at: to === 'done' ? thisWeek() : null,
      group: to === 'backlog' ? 'ready' : to === 'later' ? 'later' : 'in_work',
      rev: item.rev + 1,
      status: to,
      undo
    }

    before.set(event, { above: above(item), item })
    undoIn(item)
    put(next, after)
    fake.moves = [
      moveOf({
        from: item.status,
        id: event,
        item_id: item.id,
        title: item.title,
        to,
        undo,
        what: item.status === to ? 'ordered' : 'moved',
        ...over
      }),
      ...fake.moves
    ]

    return next
  }

  const named = (params: Record<string, unknown> | undefined): WorkItem => {
    const item = fake.items.find(({ id }) => id === params?.item_id)

    if (!item || item.rev !== params?.rev) {
      throw refusedBy('stale: This ticket changed since you opened it.')
    }

    return item
  }

  fake.request.mockImplementation(async (method, params) => {
    if (fake.gone && method.startsWith('plugin.')) {
      throw new Error('The connection was lost')
    }

    switch (method.replace('plugin.athena_projects.', '')) {
      case 'event.undo': {
        const event = params?.event_id as number
        const was = before.get(event)

        if (!was) {
          return others(method, params)
        }

        const item = fake.items.find(({ id }) => id === was.item.id)!
        const next = { ...was.item, rev: item.rev + 1 }

        put(next, was.above)
        fake.moves = [
          moveOf({ from: item.status, id: ++events, item_id: item.id, title: item.title, to: next.status, what: 'undone' }),
          ...fake.moves.map(one => (one.id === event ? { ...one, undo: null } : one))
        ]

        return next
      }

      case 'item.move':
        return move(named(params), params!.to as string, params!.after as null | string | undefined)
      case 'proposal.answer': {
        const { id, item_id, items: order, kind, to } = fake.proposal!

        fake.proposal = null

        if (params?.accept && kind === 'order') {
          order.forEach((entry, at) => move(fake.items.find(one => one.id === entry.item_id)!, 'backlog', order[at - 1]?.item_id ?? null))
          fake.moves = [{ ...fake.moves[0]!, count: order.length, proposal: id }]
        } else if (params?.accept) {
          const item = fake.items.find(one => one.id === item_id)!

          move(item, to ?? item.status, null, { proposal: id })
        }

        return { accepted: params?.accept, id }
      }

      case 'work.get':
        return { ...((await others(method, params)) as object), moves: structuredClone(fake.moves), proposal: fake.proposal }

      default:
        return others(method, params)
    }
  })

  return fake
}
