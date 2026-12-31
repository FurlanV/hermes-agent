import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, type Mock, test, vi } from 'vitest'

import { PRIMARY_SESSION_VIEW } from '@/app/chat/session-view'
import { TIMELINE_REVEAL_EVENT, type TimelineRevealRequest } from '@/components/assistant-ui/thread/timeline-data'
import { $routeRequest } from '@/store/recovery-requests'
import { $messages, $selectedStoredSessionId } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { ProjectLevel } from '../../../electron/athena/project-rule-types'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, projectPagePath } from './address'
import { type FakeBacklog, sent, tickets } from './backlog-fixture'
import { SENT_TEXT } from './plan-words'
import { fakeSuggestions, quoteOf, suggestion, threeSuggestions } from './suggestion-fixture'
import { openQuote } from './suggestion-store'
import { SUGGESTION_TEXT } from './suggestion-words'
import { asked, PROJECT, refusedBy, renderProject, settle, setUpProject } from './work-fixture'
import type { WorkItem } from './work-types'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getGlobalModelInfo: vi.fn(async () => ({ model: 'model-default', provider: 'athena' }))
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39b: 'on' } as const

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig(ON)
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

async function open(items: WorkItem[], tab: string | undefined = BACKLOG_TAB): Promise<FakeBacklog> {
  const fake = fakeSuggestions(activeGateway, items)
  renderProject(undefined, projectPagePath(PROJECT, tab))
  await settle()

  return fake
}

const list = () => screen.queryByTestId('athena-suggestions')
const rows = () => screen.queryAllByTestId('athena-suggestion')
const row = (title: string) => within(rows().find(one => one.textContent!.includes(title))!)
const lines = () => rows().map(one => [...one.querySelectorAll('h3, p')].map(({ textContent }) => textContent).join(' | '))
const ticketNames = () => screen.getAllByTestId('athena-backlog-ticket').map(({ textContent }) => textContent)
const tabNames = () => screen.getAllByRole('tab').map(({ textContent }) => textContent)

async function press(title: string, name: string): Promise<void> {
  const button = row(title).getByRole('button', { name: `${name}: ${title}` })
  button.focus()
  await act(async () => void fireEvent.click(button))
  await settle()
}

async function key(name: string, at: Element = document.activeElement ?? document.body, more: object = {}): Promise<void> {
  await act(async () => void fireEvent.keyDown(at, { key: name, ...more }))
  await settle()
}

/** An administrator chose a model that plans, and the plugin says so with the tickets. */
const plansWith = (fake: FakeBacklog, uses: null | string): void => {
  const answer = fake.request.getMockImplementation()!

  fake.request.mockImplementation(async (method, params) => {
    const said = await answer(method, params)

    return method.endsWith('work.get') ? { ...(said as object), planning: { model: uses !== null, on: true, uses } } : said
  })
}

describe('what Keep starts', () => {
  const KEEPS = SENT_TEXT.keep('gpt-6-sol')

  async function openWith(items: WorkItem[], uses: null | string, level: ProjectLevel = 'asks'): Promise<void> {
    restore()
    restore = applyFoldersConfig({ ...ON, F39c: 'on' })
    const fake = fakeSuggestions(activeGateway, items)
    fake.level = { level, off: {} }
    plansWith(fake, uses)
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await settle()
  }

  const note = () => screen.queryByTestId('athena-keep-sends')?.textContent ?? null

  test('is said before the user keeps one: a plan, the files that are sent, and to which model', async () => {
    await openWith(threeSuggestions(), 'gpt-6-sol')
    expect(note()).toBe(KEEPS)
    expect(KEEPS).toMatch(/^Keep also starts a plan: .+sends them, with the task, to gpt-6-sol/)
  })

  test('is not said where Keep starts none', async () => {
    await openWith(threeSuggestions(), null)
    expect(note()).toBeNull()
    cleanup()
    await openWith(threeSuggestions(), 'gpt-6-sol', 'suggests')
    expect(note()).toBeNull()
    cleanup()
    // Merge starts none.
    await openWith([...tickets(), threeSuggestions()[2]!], 'gpt-6-sol')
    expect(list()).toBeTruthy()
    expect(note()).toBeNull()
  })
})

describe('the suggestions on the Backlog tab', () => {
  test('show what was said, where, and what it overlaps with', async () => {
    await open([...tickets(), ...threeSuggestions()])

    expect(lines()).toEqual([
      'Add a legend to the map | You said: “the legend is still missing”',
      'Give each site its own name | You said: “two sites have the same name”',
      'Count all samples | You said: “did anyone count these?” | Overlaps with Count the samples.'
    ])
    expect(within(list()!).getByRole('status').textContent).toBe('3 to sort, from 2 chats')
    expect(row('Add a legend').getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'Keep',
      'Drop',
      'Maps of the sites'
    ])
    expect(row('Give each site').getByRole('button', { name: 'Open Chat without a name where you said it' })).toBeTruthy()
    expect(row('Count all').getAllByRole('button').slice(0, 2).map(({ textContent }) => textContent)).toEqual([
      'Merge into it',
      'Drop'
    ])
    expect(list()!.textContent).toContain(SUGGESTION_TEXT.hint)
    expect(tabNames()).toContain('Backlog3 new')
  })

  test('are no tickets until they are kept', async () => {
    const fake = await open([...tickets(), ...threeSuggestions()])
    const before = ticketNames()

    expect(before.join()).not.toContain('legend')
    await press('Add a legend to the map', 'Keep')

    expect(sent(fake, 'suggestion.keep')).toEqual([{ item_id: 'w_legend', rev: 1 }])
    expect(lines()[0]).toBe('Add a legend to the map | In the backlog')
    expect(ticketNames()).toHaveLength(before.length + 1)
    expect(tabNames()).toContain('Backlog2 new')

    await press('Add a legend to the map', 'Undo')
    expect(asked(fake, 'event.undo')).toHaveLength(1)
    expect(lines()[0]).toBe('Add a legend to the map | You said: “the legend is still missing”')
    expect(ticketNames()).toEqual(before)
  })

  test('one that is dropped stays with Undo, and the last one says that all is sorted', async () => {
    const fake = await open([suggestion()])

    await press('Add a legend to the map', 'Drop')
    expect(sent(fake, 'suggestion.drop')).toEqual([{ item_id: 'w_legend', rev: 1 }])
    expect(lines()).toEqual(['Add a legend to the map | Dropped'])
    expect(list()!.textContent).toContain('All sorted.')
    expect(list()!.textContent).not.toContain(SUGGESTION_TEXT.hint)
    expect(tabNames()).toContain('Backlog')

    await press('Add a legend to the map', 'Undo')
    expect(list()!.textContent).not.toContain('All sorted.')
    expect(tabNames()).toContain('Backlog1 new')
  })

  test('one that overlaps is merged into its ticket, and says so', async () => {
    const fake = await open([...tickets(), ...threeSuggestions()])
    const reads = asked(fake, 'work.get').length

    await press('Count all samples', 'Merge into it')
    expect(sent(fake, 'suggestion.merge')).toEqual([{ into: 'w_ready', item_id: 'w_again', rev: 1 }])
    expect(lines()[2]).toBe('Count all samples | Merged into Count the samples')
    // The ticket has the words now.
    expect(asked(fake, 'work.get').length).toBeGreaterThan(reads)

    await press('Count all samples', 'Undo')
    expect(lines()[2]).toContain('Overlaps with Count the samples.')
  })

  test('the focus goes on to the next one, and stays in the row after an undo', async () => {
    await open(threeSuggestions())

    await press('Add a legend to the map', 'Keep')
    expect(document.activeElement).toBe(row('Give each site').getByRole('button', { name: /^Keep/ }))

    await press('Add a legend to the map', 'Undo')
    expect(document.activeElement).toBe(row('Add a legend').getByRole('button', { name: /^Keep/ }))
  })

  test('says why an answer did not count, and leaves the suggestion', async () => {
    const fake = await open([suggestion()])
    const rest = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('suggestion.keep')) {
        throw refusedBy('not_allowed: The project is full.')
      }

      return rest(method, params)
    })

    await press('Add a legend to the map', 'Keep')
    expect(row('Add a legend').getByRole('alert').textContent).toBe('The project is full.')
    expect(row('Add a legend').getByRole<HTMLButtonElement>('button', { name: /^Drop/ }).disabled).toBe(false)
  })

  test('a chat that was deleted has no words and no link', async () => {
    await open([suggestion({ quotes: [quoteOf({ chat: null, gone: true, quote: '', session_id: null })] })])

    expect(lines()).toEqual([`Add a legend to the map | ${SUGGESTION_TEXT.gone}`])
    expect(row('Add a legend').getAllByRole('button')).toHaveLength(2)
    expect(within(list()!).getByRole('status').textContent).toBe('1 to sort')
  })

  test('there is no list when nothing was picked up', async () => {
    await open(tickets())

    expect(list()).toBeNull()
    expect(tabNames()).toContain('Backlog')
  })

  test('with row F39b off the tab is as before', async () => {
    restore()
    restore = applyFoldersConfig({ ...ON, F39b: 'off' })
    await open(tickets())
    const before = screen.getByTestId('athena-backlog').outerHTML.replace(/_r_\w+_/g, '')
    cleanup()
    const fake = await open([...tickets(), ...threeSuggestions()])

    expect(list()).toBeNull()
    expect(tabNames()).toContain('Backlog')
    expect(screen.getByTestId('athena-backlog').outerHTML.replace(/_r_\w+_/g, '')).toBe(before)
    await key('k', document.body)
    expect(asked(fake, 'suggestion.keep')).toEqual([])
  })
})

describe('the keys', () => {
  test('K keeps and D drops the first one, or the one that has the focus', async () => {
    const fake = await open(threeSuggestions())

    await key('k', document.body)
    expect(lines()[0]).toContain('In the backlog')
    await key('D', document.body)
    expect(lines()[1]).toContain('Dropped')
    await press('Add a legend to the map', 'Undo')
    row('Count all').getByRole('button', { name: /^Drop/ }).focus()
    await key('k')
    expect(sent(fake, 'suggestion.merge')).toHaveLength(1)
    expect(lines()[0]).toContain('You said')
  })

  test('do nothing with another key held, on an answered row, while the user types, and in a dialog', async () => {
    const fake = await open([...tickets(), ...threeSuggestions()])
    const answers = () => ['keep', 'drop', 'merge'].flatMap(name => asked(fake, `suggestion.${name}`)).length

    for (const held of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }]) {
      await key('d', document.body, held)
    }

    await key('x', document.body)
    expect(answers()).toBe(0)

    await key('k', document.body)
    row('Add a legend').getByRole('button', { name: /^Undo/ }).focus()
    await key('d')
    expect(answers()).toBe(1)

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Add a ticket' })))
    await key('k', screen.getAllByRole('textbox')[0])
    await key('k', document.body)
    expect(answers()).toBe(1)
  })
})

describe('the way to the words', () => {
  const quote = quoteOf()

  afterEach(() => {
    document.querySelector('[data-composer-target="main"]')?.remove()
    $messages.set([])
    $selectedStoredSessionId.set(null)
  })

  /** A chat that draws the message once it is asked to. */
  function chatWith(message: string): Mock {
    const pane = document.createElement('div')
    pane.dataset.composerTarget = 'main'
    pane.innerHTML = `<div data-slot="aui_thread-viewport"><p data-message-id="${message}">said</p></div>`
    document.body.append(pane)
    const asks = vi.fn()
    pane.firstElementChild!.addEventListener(TIMELINE_REVEAL_EVENT, event => {
      const { complete, rowId } = (event as CustomEvent<TimelineRevealRequest>).detail
      asks(rowId)
      complete(message)
    })

    return asks
  }

  test('opens the chat, and shows the message once the chat is there', async () => {
    fakeSuggestions(activeGateway, [suggestion()])
    const asks = chatWith('m-7')
    const message = document.querySelector<HTMLElement>('[data-message-id="m-7"]')!
    message.scrollIntoView = vi.fn()

    await openQuote(quote)
    expect($routeRequest.get()?.path).toBe('/chat-1')
    await new Promise(resolve => setTimeout(resolve, 150))
    // The chat that was open before is still there.
    expect(asks).not.toHaveBeenCalled()

    $selectedStoredSessionId.set('chat-1')
    $messages.set([{ id: 'm-7', parts: [], role: 'user' }] as never)
    expect(PRIMARY_SESSION_VIEW.$storedId.get()).toBe('chat-1')
    await waitFor(() => expect(document.activeElement).toBe(message))
    expect(asks.mock.calls).toEqual([[7]])
    expect(message.scrollIntoView).toHaveBeenCalled()
  })

  test('opens the chat alone when the message cannot be found', async () => {
    const fake = fakeSuggestions(activeGateway, [suggestion()])
    const asks = chatWith('m-7')
    fake.request.mockRejectedValue(refusedBy('not_found: gone'))
    $selectedStoredSessionId.set('chat-1')
    $messages.set([{ id: 'm-7', parts: [], role: 'user' }] as never)

    await openQuote(quote)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect($routeRequest.get()?.path).toBe('/chat-1')
    expect(asks).not.toHaveBeenCalled()
  })
})

describe('elsewhere on the project’s page', () => {
  test('a kept one shows on its ticket what the user said', async () => {
    fakeSuggestions(activeGateway, [
      suggestion({
        group: 'ready',
        kind: 'ticket',
        quotes: [quoteOf(), quoteOf({ chat: null, gone: true, id: 'q_9', quote: '', session_id: null })],
        status: 'backlog'
      })
    ])
    renderProject('w_legend')
    await settle()

    const part = screen.getByRole('heading', { name: 'You said' }).parentElement!
    expect([...part.querySelectorAll('li')].map(({ textContent }) => textContent)).toEqual([
      '“the legend is still missing”Maps of the sites',
      SUGGESTION_TEXT.gone
    ])
  })

  test('the Overview has one row for all of them, which opens the Backlog tab', async () => {
    const fake = fakeSuggestions(activeGateway, threeSuggestions())
    const rest = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      const answer = await rest(method, params)

      return method.endsWith('work.get')
        ? {
            ...(answer as object),
            you: {
              rows: [
                {
                  answered: false,
                  count: 3,
                  fits: 0,
                  id: 'suggestions',
                  item_id: null,
                  kind: 'suggestions',
                  minutes: 3,
                  why: [
                    { count: 2, what: 'chats' },
                    { days: 1, what: 'waited' }
                  ]
                }
              ],
              times: [30, 120, 480]
            }
          }
        : answer
    })
    renderProject()
    await settle()

    const [only] = screen.getAllByTestId('athena-you-row')
    expect(only!.textContent).toBe(
      'Sort 3 suggested tasksabout 3 minCollected from 2 chats. It has waited a day.Open suggestions'
    )
    await act(async () => void fireEvent.click(within(only!).getByRole('button', { name: 'Open suggestions' })))
    await settle()
    expect(rows()).toHaveLength(3)
  })
})
