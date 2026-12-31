// F39 slice 14: the Board. A move by the mouse, the keyboard and the menu is one and the same call; what a move means;
// a move that was refused; the last moves with Undo; what Athena proposes; and the page while row F39f is off.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, BOARD_TAB, projectPagePath } from './address'
import { sent, tickets } from './backlog-fixture'
import { MOVE_TEXT } from './backlog-words'
import { $boardWhose } from './board'
import { boardTickets, type FakeBoard, fakeBoard, moveOf, onBoard, proposalOf, running } from './board-fixture'
import { BOARD_TEXT, MOVE_ASKS, NOT_MOVED, PLACE_TEXT, PROPOSAL_TEXT } from './board-words'
import { UNDO_TEXT } from './day-words'
import { PROJECT_TABS_LABEL } from './project-header'
import { $projectWork } from './store'
import { outOfMemory, PROJECT, refusedBy, renderProject, settle, setUpProject, undoOf } from './work-fixture'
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

const startProjectChat = vi.hoisted(() => vi.fn(async () => true))

vi.mock('../folders/project-chat-start', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  startProjectChat
}))

/** What each part does when its size changes. */
const measured = vi.hoisted(() => new Set<(entries: readonly ResizeObserverEntry[]) => void>())

vi.mock('@/hooks/use-resize-observer', () => ({
  useResizeObserver: (tell: (entries: readonly ResizeObserverEntry[]) => void) => void measured.add(tell)
}))

const { activeGateway } = await import('@/store/gateway')

const ON = { F19: 'on', F20: 'on', F39: 'on', F39f: 'on' } as const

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
  $boardWhose.set('all')
  measured.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function open(items: WorkItem[] = boardTickets(), over: Partial<FakeBoard> = {}, tab = BOARD_TAB): Promise<FakeBoard> {
  const fake = Object.assign(fakeBoard(activeGateway, items), over)

  renderProject(undefined, projectPagePath(PROJECT, tab))
  await screen.findByTestId(tab === BOARD_TAB ? 'athena-board' : 'athena-backlog')
  await settle()

  return fake
}

const column = (name: string) => screen.getByRole('region', { name })

const titlesOf = (name: string) =>
  within(column(name))
    .queryAllByTestId('athena-board-ticket')
    .map(card => card.querySelector('a')!.textContent)

const card = (title: string) => screen.getByRole('link', { name: title }).closest<HTMLElement>('[data-ticket]')!
const button = (name: RegExp | string) => screen.getByRole('button', { name })
const press = (name: RegExp | string) => act(async () => void fireEvent.click(button(name)))
const said = () => screen.getByTestId('athena-board-said').textContent
const foot = () => screen.getByTestId('athena-board-moves')
const last = () => within(foot()).getByRole('status').textContent
const address = () => Object.fromEntries(new URLSearchParams(screen.getByTestId('address').textContent!))
const moved = (fake: FakeBoard) => sent(fake, 'item.move')

async function menu(title: string, choice: string): Promise<void> {
  fireEvent.keyDown(button(BOARD_TEXT.menuOf(title)), { key: 'Enter' })
  await act(async () => void fireEvent.click(await screen.findByRole('menuitem', { name: choice })))
  await settle()
}

const grip = (title: string) => button(BOARD_TEXT.gripOf(title))

/** What the user presses with the focus on a ticket's grip. */
async function keys(title: string, ...pressed: string[]): Promise<void> {
  grip(title).focus()

  for (const key of pressed) {
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key })
      fireEvent.keyUp(document.activeElement!, { key })
    })
  }

  await settle()
}

const HEIGHT = 100
const WIDTH = 200

/** Where the ticket was that is dragged: its picture under the pointer starts there. */
let picked = new DOMRect()

/** jsdom has no layout: each column is 200 wide, and each ticket in it 100 high, under a head of 40. */
function layOut(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const list = this.closest('[data-column]')

    if (!list) {
      return picked
    }

    const x = [...list.parentElement!.children].indexOf(list) * WIDTH
    const ticket = this.closest('[data-ticket]')
    const at = [...list.querySelectorAll('[data-ticket]')].indexOf(ticket!)

    return ticket ? new DOMRect(x, 40 + at * HEIGHT, WIDTH, HEIGHT - 10) : new DOMRect(x, 0, WIDTH, 1000)
  })
}

const pointer = (type: string, x: number, y: number) =>
  Object.assign(new MouseEvent(type, { bubbles: true, button: 0, cancelable: true, clientX: x, clientY: y }), {
    isPrimary: true,
    pointerId: 1
  })

/** Drag a ticket to a column, with its middle at the height of a place: 0 is above the first ticket. */
async function drag(title: string, to: number, place: number, drop = true): Promise<void> {
  picked = card(title).getBoundingClientRect()

  const start = { x: picked.x + 20, y: picked.y + picked.height / 2 }
  const end = { x: to * WIDTH + 100, y: 20 + place * HEIGHT }

  await act(async () => void fireEvent(card(title), pointer('pointerdown', start.x, start.y)))
  await act(async () => void fireEvent(document, pointer('pointermove', start.x + 10, start.y)))
  await settle()
  await act(async () => void fireEvent(document, pointer('pointermove', end.x, end.y)))
  await settle()

  if (drop) {
    await act(async () => void fireEvent(document, pointer('pointerup', end.x, end.y)))
    await settle()
  }
}

describe('the columns', () => {
  test('show each ticket with what goes on, who does it and one thing to do', async () => {
    await open()

    expect(['To do', 'Working', 'Needs you', 'Done this week'].map(titlesOf)).toEqual([
      ['Print the poster', 'Clean the site names', 'Plot the counts'],
      ['Count the cells'],
      ['Where should the table come from?', 'Align the reads'],
      ['Draw the map']
    ])
    expect(card('Print the poster').textContent).toContain('You and Athena')
    expect(card('Clean the site names').textContent).toContain('You')
    expect(card('Plot the counts').textContent).toContain('Waits for the table')
    expect(card('Count the cells').textContent).toContain('Running on HPC.You and Athena, on HPC')
    expect(card('Align the reads').textContent).toContain('A fix is ready to run.')

    const actions = screen.getAllByTestId('athena-board-ticket').map(one => one.querySelector('[data-part="action"]')?.textContent)

    expect(actions).toEqual(['Start', 'Start', undefined, undefined, 'Decide', 'Choose a fix', undefined])
  })

  test('the filter shows mine or Athena’s, and stays while the app runs', async () => {
    await open()
    await press('Mine')
    expect(titlesOf('To do')).toEqual(['Print the poster', 'Clean the site names'])
    await press('Athena’s')
    expect(titlesOf('To do')).toEqual(['Print the poster', 'Plot the counts'])
    expect(button('Athena’s').getAttribute('aria-pressed')).toBe('true')
  })

  test('an empty board leads to the backlog', async () => {
    await open(tickets().filter(({ status }) => status !== 'working'))
    expect(screen.getByText(BOARD_TEXT.empty)).toBeTruthy()
    await press(BOARD_TEXT.addFromBacklog)
    expect(address()).toEqual({ id: PROJECT, tab: BACKLOG_TAB })
  })

  test('60 tickets are all there, and the last one goes to the first place', async () => {
    const many = Array.from({ length: 60 }, (_, at) => onBoard(`w_n${at}`, `Sample ${at + 1}`))
    const fake = await open(many)

    expect(titlesOf('To do')).toHaveLength(60)
    await menu('Sample 60', PLACE_TEXT.top)
    expect(titlesOf('To do').slice(0, 2)).toEqual(['Sample 60', 'Sample 1'])
    await menu('Sample 59', PLACE_TEXT.up)
    expect(moved(fake).at(-1)).toMatchObject({ after: 'w_n56', item_id: 'w_n58' })
  })

  test('in a narrow window only the menu moves', async () => {
    const styleOf = window.getComputedStyle.bind(window)

    vi.spyOn(window, 'getComputedStyle').mockImplementation((of, pseudo) =>
      of.getAttribute('class')?.includes('@min-[48rem]/project:block')
        ? ({ display: 'none' } as CSSStyleDeclaration)
        : styleOf(of, pseudo)
    )

    const fake = await open()

    act(() => measured.forEach(tell => tell([])))
    expect(screen.queryByRole('button', { name: BOARD_TEXT.gripOf('Print the poster') })).toBeNull()
    layOut()
    await drag('Print the poster', 1, 0)
    expect(moved(fake)).toEqual([])
    await menu('Print the poster', 'Working')
    expect(moved(fake)).toHaveLength(1)
  })

  test('a ticket opens, and the way back leads here', async () => {
    await open()
    await act(async () => void fireEvent.click(screen.getByRole('link', { name: 'Choose a fix: Align the reads' })))
    expect(address()).toEqual({ id: PROJECT, item: 'w_memory', tab: BOARD_TAB })
    expect(screen.getByRole('button', { name: 'Back to Board' })).toBeTruthy()
  })
})

describe('a move', () => {
  const TO_WORKING = { after: null, item_id: 'w_names', rev: 1, to: 'working' }

  test('is the same call by the mouse, by the keyboard and by the menu', async () => {
    const calls: unknown[] = []

    for (const make of [
      () => menu('Clean the site names', 'Working'),
      () => keys('Clean the site names', ' ', 'ArrowRight', ' '),
      async () => {
        layOut()
        await drag('Clean the site names', 1, 0)
      }
    ]) {
      const fake = await open(boardTickets().filter(({ id }) => id !== 'w_working'))

      await make()
      expect(titlesOf('Working')).toEqual(['Clean the site names'])
      expect(fake.moves[0]).toMatchObject({ from: 'todo', to: 'working', what: 'moved' })
      calls.push(...moved(fake))
      cleanup()
      $projectWork.set({})
    }

    expect(calls).toEqual([TO_WORKING, TO_WORKING, TO_WORKING])
  })

  test('within a column names the ticket it goes behind, by each of the three', async () => {
    const fake = await open()

    await menu('Plot the counts', PLACE_TEXT.top)
    expect(titlesOf('To do')).toEqual(['Plot the counts', 'Print the poster', 'Clean the site names'])
    await keys('Plot the counts', 'Enter', 'ArrowDown', 'Enter')
    expect(titlesOf('To do')).toEqual(['Print the poster', 'Plot the counts', 'Clean the site names'])
    layOut()
    await drag('Print the poster', 0, 3)
    expect(titlesOf('To do')).toEqual(['Plot the counts', 'Clean the site names', 'Print the poster'])
    expect(moved(fake)).toEqual([
      { after: null, item_id: 'w_plot', rev: 1, to: 'todo' },
      { after: 'w_poster', item_id: 'w_plot', rev: 2, to: 'todo' },
      { after: 'w_names', item_id: 'w_poster', rev: 1, to: 'todo' }
    ])
  })

  test('by the keyboard says each place, stays in the open columns, and the ticket keeps the focus', async () => {
    const fake = await open()

    await keys('Clean the site names', ' ')
    expect(said()).toContain('Picked up “Clean the site names”. To do, 2 of 3.')
    expect(grip('Clean the site names').getAttribute('aria-pressed')).toBe('true')
    await keys('Clean the site names', 'ArrowUp', 'ArrowUp')
    expect(said()).toBe('To do, 1 of 3')
    await keys('Clean the site names', 'ArrowRight')
    expect(said()).toBe('Working, 1 of 2')
    await keys('Clean the site names', 'ArrowDown')
    expect(said()).toBe('Working, 2 of 2')
    await keys('Clean the site names', 'ArrowRight')
    // Not Needs you: nobody puts a ticket there by hand.
    expect(said()).toBe('Done this week')
    await keys('Clean the site names', 'ArrowLeft', ' ')
    expect(said()).toBe('“Clean the site names” is in Working, 1 of 2.')
    expect(moved(fake)).toEqual([{ after: null, item_id: 'w_names', rev: 1, to: 'working' }])
    await waitFor(() => expect(document.activeElement).toBe(grip('Clean the site names')))
  })

  test('that is left changes nothing: Escape, another focus, the same place, beside the columns', async () => {
    const fake = await open()

    await keys('Print the poster', ' ', 'ArrowRight', 'Escape')
    expect(said()).toBe('“Print the poster” stays in To do.')
    await keys('Print the poster', ' ', 'ArrowRight')
    act(() => button('Mine').focus())
    expect(said()).toBe('“Print the poster” stays in To do.')
    await keys('Print the poster', ' ', ' ')
    layOut()
    await drag('Print the poster', 9, 0)
    expect(moved(fake)).toEqual([])
    expect(screen.queryByTestId('athena-board-place')).toBeNull()
  })

  test('to Needs you is refused with the reason, and while it is over the column', async () => {
    const fake = await open()

    layOut()
    await drag('Print the poster', 2, 0, false)
    expect(within(column('Needs you')).getByText(NOT_MOVED.not_by_hand)).toBeTruthy()
    await act(async () => void fireEvent(document, pointer('pointerup', 2 * WIDTH + 100, 50)))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(BOARD_TEXT.notMoved('Print the poster', NOT_MOVED.not_by_hand))
    expect(moved(fake)).toEqual([])
  })

  test('goes back and says so when another window moved the ticket first', async () => {
    const fake = await open()

    fake.items = fake.items.map(item => (item.id === 'w_names' ? { ...item, rev: 2, status: 'working' } : item))
    await menu('Clean the site names', 'Done this week')
    expect(screen.getByRole('alert').textContent).toContain('“Clean the site names” is where it was. This ticket changed meanwhile.')
    expect(titlesOf('Working')).toContain('Clean the site names')
    expect(titlesOf('Done this week')).toEqual(['Draw the map'])
  })

  test('goes back when the gateway is gone in the middle of a drag', async () => {
    const fake = await open()

    layOut()
    await drag('Clean the site names', 1, 0, false)
    fake.gone = true
    await act(async () => void fireEvent(document, pointer('pointerup', WIDTH + 100, 50)))
    await settle()
    expect(titlesOf('To do')).toEqual(['Print the poster', 'Clean the site names', 'Plot the counts'])
    expect(titlesOf('Working')).toEqual(['Count the cells'])
    expect(screen.getByRole('alert').textContent).toContain('The connection was lost')
  })

  test('off the board: back to the backlog, or Later', async () => {
    const fake = await open()

    await menu('Print the poster', PLACE_TEXT.backlog)
    await menu('Clean the site names', PLACE_TEXT.later)
    expect(moved(fake)).toEqual([
      { item_id: 'w_poster', rev: 1, to: 'backlog' },
      { item_id: 'w_names', rev: 1, to: 'later' }
    ])
    expect(titlesOf('To do')).toEqual(['Plot the counts'])
  })
})

describe('what a move means', () => {
  test('Start puts a plain ticket in Working', async () => {
    const fake = await open()

    await press('Start: Print the poster')
    await settle()
    expect(moved(fake)).toEqual([{ after: 'w_working', item_id: 'w_poster', rev: 1, to: 'working' }])
  })

  test('to Working with a stopped job opens its Submit, and submits nothing', async () => {
    const fake = await open()

    await keys('Align the reads', ' ', 'ArrowLeft', ' ')
    expect(screen.getByRole('dialog', { name: MOVE_ASKS.reruns.title('Align the reads') })).toBeTruthy()
    await press(MOVE_ASKS.reruns.confirm)
    expect(address()).toEqual({ id: PROJECT, item: 'w_memory', tab: BOARD_TAB })
    expect(screen.getByRole('button', { name: 'Submit to HPC' })).toBeTruthy()
    expect(moved(fake)).toEqual([])
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test('or the user works on it alone', async () => {
    const fake = await open()

    await menu('Align the reads', 'Working')
    await press(MOVE_ASKS.myself)
    await settle()
    expect(moved(fake)).toEqual([{ after: 'w_working', item_id: 'w_memory', rev: 1, to: 'working' }])
    expect(said()).toContain('“Align the reads” is in Working')
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test('a question is answered on its ticket, and one that waits asks first', async () => {
    const fake = await open()

    await menu('Where should the table come from?', 'Working')
    expect(screen.getByRole('dialog', { name: MOVE_ASKS.asks.title('Where should the table come from?') })).toBeTruthy()
    await press(MOVE_ASKS.leave)
    expect(said()).toBe('“Where should the table come from?” stays in Needs you.')
    await menu('Plot the counts', 'Working')
    expect(screen.getByRole('dialog').textContent).toContain('Waits for the table.')
    expect(moved(fake)).toEqual([])
    await press(MOVE_ASKS.blocked.confirm)
    await settle()
    expect(titlesOf('Working')).toEqual(['Count the cells', 'Plot the counts'])
  })

  test('a ticket whose job runs to To do asks what happens to the job: let it run', async () => {
    const fake = await open()

    await keys('Count the cells', ' ', 'ArrowLeft', ' ')
    expect(screen.getByRole('dialog').textContent).toContain('Job 4104 runs now.')
    expect(moved(fake)).toEqual([])
    await press(MOVE_ASKS.runs.let)
    await settle()
    expect(fake.projects.cancel).not.toHaveBeenCalled()
    expect(titlesOf('To do')).toContain('Count the cells')
    expect(card('Count the cells').textContent).toContain('Running on HPC.')
    expect(card('Count the cells').querySelector('[data-part="action"]')).toBeNull()
  })

  test('or cancel it: main cancels before the ticket moves', async () => {
    const fake = await open()

    fake.projects.cancel.mockImplementationOnce(async () => {
      expect(moved(fake)).toEqual([])

      return { status: 'cancelled' }
    })
    await menu('Count the cells', 'To do')
    await press(MOVE_ASKS.runs.cancel)
    await settle()
    expect(fake.projects.cancel).toHaveBeenCalledWith({ token: '0000000000000004' })
    expect(moved(fake)).toEqual([{ after: null, item_id: 'w_working', rev: 1, to: 'todo' }])
  })

  test('a job that could not be cancelled leaves the ticket where it is', async () => {
    const fake = await open()

    fake.projects.cancel.mockResolvedValueOnce({ status: 'slurm_unavailable' })
    await menu('Count the cells', 'To do')
    await press(MOVE_ASKS.runs.cancel)
    await settle()
    expect(screen.getByRole('dialog').textContent).toContain('Slurm did not answer')
    await press(MOVE_ASKS.stay)
    expect(moved(fake)).toEqual([])
    expect(titlesOf('Working')).toEqual(['Count the cells'])
  })
})

describe('the last moves', () => {
  test('a job that fails while the user looks: the ticket goes to Needs you, and the line says why', async () => {
    const fake = await open()

    expect(last()).toBe(BOARD_TEXT.noMoves)
    fake.items = fake.items.map(item => (item.id === 'w_working' ? { ...outOfMemory({ id: 'w_working', rev: 2, title: item.title }) } : item))
    fake.moves = [
      moveOf({
        actor: 'job',
        from: 'working',
        item_id: 'w_working',
        title: 'Count the cells',
        to: 'needs_you',
        why: 'its job ran out of memory at 1 GB'
      })
    ]
    act(() => fake.mainChanged())
    await settle()
    expect(titlesOf('Needs you')).toContain('Count the cells')
    expect(last()).toBe(
      'Last move: Athena sent “Count the cells” to Needs you, because its job ran out of memory at 1 GB. Just now.'
    )
  })

  test('only the move that is undone goes back, after two others', async () => {
    const fake = await open()

    await menu('Print the poster', 'Working')
    await menu('Clean the site names', 'Done this week')
    await menu('Plot the counts', 'Done this week')
    expect(last()).toContain('Last move: you sent “Plot the counts” to Done. Just now.')
    await press(BOARD_TEXT.earlier)

    const [, poster] = within(foot()).getAllByRole('listitem')

    expect(poster!.textContent).toContain('You sent “Print the poster” to Working.')
    await act(async () => void fireEvent.click(within(poster!).getByRole('button', { name: UNDO_TEXT.undoOf('Print the poster') })))
    await settle()
    expect(sent(fake, 'event.undo')).toEqual([{ event_id: 101, rev: 2 }])
    expect(titlesOf('To do')).toEqual(['Print the poster'])
    expect(titlesOf('Done this week')).toEqual(expect.arrayContaining(['Clean the site names', 'Plot the counts']))
    expect(last()).toBe('Last move: “Print the poster” is back in To do. Just now.')
  })

  test('the undo of a move that a failed job made says that the job is still stopped', async () => {
    const item = outOfMemory({ ask: null, group: 'in_work', rev: 3, status: 'working', title: 'Align the reads' })

    await open([item], {
      moves: [
        moveOf({ from: 'needs_you', id: 2, item_id: item.id, job: 'stopped', title: item.title, to: 'working', what: 'undone' }),
        moveOf({ actor: 'job', from: 'working', item_id: item.id, title: item.title, to: 'needs_you', why: 'its job ran out of memory at 1 GB' })
      ]
    })
    expect(titlesOf('Working')).toEqual(['Align the reads'])
    expect(last()).toBe('Last move: “Align the reads” is back in Working. Its job is still stopped. Just now.')
    // Its job can be run again from there.
    await act(async () => void fireEvent.click(screen.getByRole('link', { name: 'Align the reads' })))
    expect(await screen.findByRole('button', { name: 'Submit to HPC' })).toBeTruthy()
  })

  test('a move that cannot be undone says why', async () => {
    await open(boardTickets(), {
      moves: [moveOf({ undo: undoOf({ kind: 'moved', refused: 'Its work has gone on since.' }) })]
    })
    expect(last()).toContain('Its work has gone on since.')
    expect(within(foot()).queryByRole('button', { name: /^Undo/ })).toBeNull()
  })
})

describe('what Athena proposes', () => {
  test('moves nothing until it is accepted, and then can be undone', async () => {
    const fake = await open(boardTickets(), { proposal: proposalOf() })
    const proposal = screen.getByRole('region', { name: 'Put “Clean the site names” first?' })

    expect(proposal.textContent).toContain('The plot waits for it.')
    expect(titlesOf('To do')[0]).toBe('Print the poster')
    await press(PROPOSAL_TEXT.up)
    await settle()
    expect(sent(fake, 'proposal.answer')).toEqual([{ accept: true, project_id: PROJECT, proposal_id: 'm_1' }])
    expect(titlesOf('To do')).toEqual(['Clean the site names', 'Print the poster', 'Plot the counts'])
    expect(screen.queryByTestId('athena-proposal')).toBeNull()
    expect(last()).toContain('as Athena proposed, you moved “Clean the site names” to another place in To do.')
    await press(UNDO_TEXT.undoOf('Clean the site names'))
    await settle()
    expect(titlesOf('To do')[0]).toBe('Print the poster')
  })

  test('Leave it moves nothing', async () => {
    const fake = await open(boardTickets(), { proposal: proposalOf({ kind: 'move', to: 'later' }) })

    expect(screen.getByRole('region', { name: 'Move “Clean the site names” to Later?' })).toBeTruthy()
    await press(PROPOSAL_TEXT.leave)
    await settle()
    expect(sent(fake, 'proposal.answer')).toEqual([{ accept: false, project_id: PROJECT, proposal_id: 'm_1' }])
    expect(moved(fake)).toEqual([])
    expect(screen.queryByTestId('athena-proposal')).toBeNull()
  })

  test('one that no longer fits says so and stays', async () => {
    const fake = await open(boardTickets(), { proposal: proposalOf() })
    const answers = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('proposal.answer')) {
        throw refusedBy('not_allowed: The tickets changed meanwhile, so this does not fit any more.')
      }

      return answers(method, params)
    })
    await press(PROPOSAL_TEXT.up)
    await settle()
    expect(within(screen.getByTestId('athena-proposal')).getByRole('alert').textContent).toContain('does not fit any more')
  })
})

describe('the Backlog tab with the board', () => {
  const ready = () => [
    ...tickets(),
    onBoard('w_two', 'Weigh the samples', { group: 'ready', status: 'backlog' })
  ]

  test('has no “In work”, and puts a ticket on the board with Undo', async () => {
    const fake = await open(ready(), {}, BACKLOG_TAB)

    expect(screen.queryByRole('region', { name: 'In work' })).toBeNull()
    await press(BOARD_TEXT.addToBoardOf('Count the samples'))
    await settle()
    expect(sent(fake, 'item.move')).toEqual([{ item_id: 'w_ready', rev: 1, to: 'todo' }])
    expect(screen.getByTestId('athena-backlog-added').textContent).toContain(BOARD_TEXT.added('Count the samples'))
    await press(UNDO_TEXT.undoOf('Count the samples'))
    await settle()
    expect(within(column('Ready to start')).getByText('Count the samples')).toBeTruthy()
  })

  test('“Ask Athena to rank these” opens a chat with a request that names no ticket', async () => {
    const fake = await open(ready(), {}, BACKLOG_TAB)

    await press(PROPOSAL_TEXT.rank)
    expect(startProjectChat).toHaveBeenCalledTimes(1)

    const [, text] = startProjectChat.mock.calls[0] as unknown as [string, string]

    expect(fake.items.some(({ title }) => text.includes(title))).toBe(false)
    expect(text).toContain('project_propose')
    expect(sent(fake, 'item.move')).toEqual([])
  })

  test('an order is shown with a reason for each, and moves nothing before it is accepted', async () => {
    const fake = await open(
      ready(),
      {
        proposal: proposalOf({
          item_id: null,
          items: [
            { item_id: 'w_two', why: 'Quick to do' },
            { item_id: 'w_ready', why: 'Needs the scale' }
          ],
          kind: 'order',
          status: 'backlog'
        })
      },
      BACKLOG_TAB
    )

    const titles = () =>
      within(column('Ready to start'))
        .getAllByTestId('athena-backlog-ticket')
        .map(row => row.firstElementChild!.textContent)

    expect(within(screen.getByTestId('athena-proposal')).getAllByRole('listitem').map(row => row.textContent)).toEqual([
      'Weigh the samples Quick to do',
      'Count the samples Needs the scale'
    ])
    expect(titles()).toEqual(['Count the samples', 'Weigh the samples'])
    await press('Use this order')
    await settle()
    expect(titles()).toEqual(['Weigh the samples', 'Count the samples'])
    expect(sent(fake, 'proposal.answer')).toEqual([{ accept: true, project_id: PROJECT, proposal_id: 'm_1' }])
    expect(screen.getByText(/You took over Athena’s order in Ready to start/)).toBeTruthy()
  })
})

describe('with row F39f off', () => {
  test('there is no tab, an address of the board opens the Overview, and the backlog is as it was', async () => {
    restore()
    restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on' })
    fakeBoard(activeGateway, [...tickets(), running()])
    renderProject(undefined, projectPagePath(PROJECT, BOARD_TAB))
    await settle()

    const tabs = within(screen.getByRole('tablist', { name: PROJECT_TABS_LABEL })).getAllByRole('tab')

    expect(tabs.map(tab => tab.textContent)).not.toContain('Board')
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Overview')
    cleanup()

    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await settle()
    expect(column('In work')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add to board|Ask Athena/ })).toBeNull()
    cleanup()

    renderProject('w_ready')
    await settle()
    fireEvent.keyDown(button(MOVE_TEXT.actions), { key: 'Enter' })
    expect((await screen.findAllByRole('menuitem')).map(one => one.textContent)).not.toContain(MOVE_TEXT.board)
  })
})
