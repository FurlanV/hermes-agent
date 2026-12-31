/**
 * Test fixture for F39 slice 08: `fakeBacklog` with suggestions. The stand-in answers the plugin's calls about them, and
 * an undo of one, with just enough of its rules for the pages: the rules themselves are tested in the plugin.
 */

import { type FakeBacklog, fakeBacklog } from './backlog-fixture'
import { refusedBy, ticket, undoOf } from './work-fixture'
import type { WorkItem, WorkQuote } from './work-types'

export const quoteOf = (over: Partial<WorkQuote> = {}): WorkQuote => ({
  chat: 'Maps of the sites',
  gone: false,
  id: 'q_1',
  quote: 'the legend is still missing',
  session_id: 'chat-1',
  ...over
})

export const suggestion = (over: Partial<WorkItem> = {}): WorkItem =>
  ticket({
    chat: null,
    expires_at: 1_800_000_000,
    group: null,
    id: 'w_legend',
    kind: 'suggestion',
    origin: 'chat',
    quotes: [quoteOf()],
    status: 'suggested',
    title: 'Add a legend to the map',
    ...over
  })

/** Three that wait, from two chats. The last one overlaps with a ticket of `tickets()`. */
export const threeSuggestions = (): WorkItem[] => [
  suggestion(),
  suggestion({
    id: 'w_names',
    quotes: [quoteOf({ chat: null, id: 'q_2', quote: 'two sites have the same name', session_id: 'chat-2' })],
    title: 'Give each site its own name'
  }),
  suggestion({
    id: 'w_again',
    overlaps: { item_id: 'w_ready', ref: 'P1', status: 'backlog', title: 'Count the samples' },
    quotes: [quoteOf({ id: 'q_3', quote: 'did anyone count these?' })],
    title: 'Count all samples'
  })
]

export function fakeSuggestions(activeGateway: unknown, items: WorkItem[]): FakeBacklog {
  const fake = fakeBacklog(activeGateway, items)
  const others = fake.request.getMockImplementation()!
  /** Each suggestion before its answer. */
  const before = new Map<number, WorkItem>()

  const change = (params: Record<string, unknown> | undefined, over: Partial<WorkItem>): WorkItem => {
    const item = fake.items.find(({ id }) => id === params?.item_id)

    if (!item || item.rev !== params?.rev) {
      throw refusedBy('stale: This ticket changed since you opened it.')
    }

    const next = { ...item, rev: item.rev + 1, ...over }
    fake.items = fake.items.map(old => (old === item ? next : old))

    if (over.undo) {
      before.set(over.undo.event_id, item)
    }

    return next
  }

  const answered = (kind: string, to: string) =>
    undoOf({ event_id: before.size + 100, from: 'suggested', kind, to })

  fake.request.mockImplementation(async (method, params) => {
    switch (method.replace('plugin.athena_projects.', '')) {
      case 'event.undo': {
        const was = before.get(params?.event_id as number)

        return was ? change({ ...params, item_id: was.id }, { ...was, rev: was.rev + 2 }) : others(method, params)
      }

      case 'suggestion.drop':
        return change(params, { status: 'dropped', undo: answered('dropped', 'dropped') })

      case 'suggestion.keep':
        return change(params, { group: 'ready', kind: 'ticket', status: 'backlog', undo: answered('kept', 'backlog') })
      case 'suggestion.merge': {
        const into = fake.items.find(({ id }) => id === params?.into)!

        return change(params, {
          merged_into: { item_id: into.id, ref: into.ref, status: into.status, title: into.title },
          overlaps: null,
          status: 'merged',
          undo: answered('merged', 'merged')
        })
      }

      case 'suggestion.place': {
        const quote = fake.items.flatMap(({ quotes }) => quotes).find(({ id }) => id === params?.quote_id)!

        return { row: 7, session_id: quote.session_id }
      }

      default:
        return others(method, params)
    }
  })

  return fake
}
