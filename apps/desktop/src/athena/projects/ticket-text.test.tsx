import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { sessionRoute } from '@/app/routes'
import { $routeRequest } from '@/store/recovery-requests'
import { $sessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, projectPagePath } from './address'
import { backlogTicket, type FakeBacklog, fakeBacklog, sent, tickets } from './backlog-fixture'
import type { TicketText } from './backlog-store'
import { CONNECTED_TEXT, FILE_TEXT, FORM_TEXT, MOVE_TEXT } from './backlog-words'
import { MOST_MINUTES } from './ticket-form'
import { outOfMemory, PROJECT, renderProject, settle, setUpProject } from './work-fixture'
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

let restore = () => {}

let tidy = () => {}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on' })
  tidy = setUpProject()
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  vi.clearAllMocks()
})

const button = (name: RegExp | string) => screen.getByRole('button', { name })
const press = (name: RegExp | string) => act(async () => void fireEvent.click(button(name)))
const field = (name: RegExp | string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const type = (name: RegExp | string, value: string) => fireEvent.change(field(name), { target: { value } })

/** Choose in a list that opens. */
async function choose(list: string, option: string): Promise<void> {
  fireEvent.keyDown(screen.getByRole('combobox', { name: list }), { key: 'ArrowDown' })
  await act(async () => void fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' }))
}

/** The page of the first ticket. */
async function open(items: WorkItem[], text: Partial<TicketText> = {}): Promise<FakeBacklog> {
  const fake = fakeBacklog(activeGateway, items)
  Object.assign(fake.text, text)
  renderProject(undefined, `${projectPagePath(PROJECT, BACKLOG_TAB)}&item=${items[0]!.id}`)
  await screen.findByRole('heading', { level: 1, name: items[0]!.title })
  await settle()

  return fake
}

/** The rows of "Connected to", by their names. */
const connections = (): Record<string, string> =>
  Object.fromEntries(
    [...screen.getByTestId('athena-ticket-connected').querySelectorAll('dl > div')].map(row => [
      row.querySelector('dt')!.textContent!,
      row.querySelector('dd')!.textContent!
    ])
  )

async function fromMenu(name: string): Promise<void> {
  fireEvent.keyDown(button(MOVE_TEXT.actions), { key: 'Enter' })
  await act(async () => void fireEvent.click(await screen.findByRole('menuitem', { name })))
}

const headings = () => screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent)

const SAMPLES = backlogTicket({
  checks: [
    { done: false, id: 'c_1', text: 'Every site is in it' },
    { done: false, id: 'c_2', text: 'Someone looked at it' }
  ],
  file: 'backlog/P3-dashboard.md',
  id: 'w_file',
  origin: 'import',
  ref: 'P3',
  title: 'A page of the samples',
  unblocks: [{ item_id: 'w_blocked', ref: 'P4', title: 'Tell the sites' }]
})

const FILE = { path: SAMPLES.file!, says: [], sha256: 'a hash', state: 'same' }

describe('a ticket from a file', () => {
  test('shows its goal, its checks, what it unblocks and its file, and no job', async () => {
    await open([SAMPLES], { file_says: FILE, goal: 'One page with the samples of each site.', goal_from: 'file' })

    expect(headings()).toEqual(['Goal', 'Done when', 'Connected to'])
    expect(screen.getByText('One page with the samples of each site.')).toBeTruthy()
    expect(screen.getAllByRole('checkbox').map(box => box.closest('label')!.textContent)).toEqual([
      'Every site is in it',
      'Someone looked at it'
    ])
    expect(connections()).toEqual({
      'Came from': 'Your backlog files',
      File: 'backlog/P3-dashboard.md',
      Unblocks: 'P4 Tell the sites'
    })
    expect(screen.queryByTestId('athena-ticket-run')).toBeNull()
  })

  test('the user ticks a check', async () => {
    const fake = await open([SAMPLES])

    await act(async () => void fireEvent.click(screen.getByRole('checkbox', { name: 'Someone looked at it' })))
    await settle()

    expect(sent(fake, 'item.check')).toEqual([{ check_id: 'c_2', done: true, item_id: 'w_file', rev: 1 }])
    expect(screen.getByRole('checkbox', { name: 'Someone looked at it' }).getAttribute('aria-checked')).toBe('true')
  })

  test('a tick that was refused is not there, and it is said', async () => {
    const fake = await open([SAMPLES])
    fake.items = fake.items.map(item => ({ ...item, rev: 5 }))

    await act(async () => void fireEvent.click(screen.getByRole('checkbox', { name: 'Someone looked at it' })))
    await settle()

    expect(screen.getByRole('alert').textContent).toContain('This ticket changed meanwhile')
    expect(screen.getByRole('checkbox', { name: 'Someone looked at it' }).getAttribute('aria-checked')).toBe('false')
  })

  test('says what its file says anew, and changes only when the user takes it over', async () => {
    const fake = await open([SAMPLES], {
      file_says: {
        ...FILE,
        says: [
          { now: 'A page of all samples', what: 'title' },
          { now: 'done', sentence: 'live since June', what: 'group' },
          { now: 'the new sheet', what: 'waits_for' }
        ],
        state: 'new'
      }
    })

    const news = within(screen.getByRole('region', { name: FILE_TEXT.title }))

    expect(news.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'The title is now “A page of all samples”',
      'Done: “live since June”',
      'It waits for the new sheet'
    ])
    expect(sent(fake, 'backlog.settle')).toEqual([])
    button(FILE_TEXT.take).focus()
    await press(FILE_TEXT.take)
    await settle()
    expect(sent(fake, 'backlog.settle')).toEqual([{ item_id: 'w_file', rev: 1, sha256: 'a hash', take: true }])
    expect(screen.queryByRole('region', { name: FILE_TEXT.title })).toBeNull()
    // Its buttons are gone.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  test('says that its file is gone', async () => {
    await open([SAMPLES], { file_says: { ...FILE, sha256: null, state: 'gone' } })

    expect(connections().File).toBe('backlog/P3-dashboard.mdNot there any more. The ticket stays as it is.')
  })
})

describe('what a ticket is connected to', () => {
  const [ready, blocked] = tickets()

  test('what is in the way, until the user says that it is not', async () => {
    const fake = await open([blocked!, ready!])

    expect(connections()[CONNECTED_TEXT.waitsFor]).toContain('P1 Count the samples')
    await press(CONNECTED_TEXT.clearOf('access to the scans'))
    await settle()
    expect(sent(fake, 'item.link')).toEqual([{ clear: 'l_2', item_id: 'w_blocked', rev: 1 }])
    expect(connections()[CONNECTED_TEXT.waitsFor]).not.toContain('access to the scans')
  })

  test('one more thing in the way', async () => {
    const fake = await open([ready!])

    await press(CONNECTED_TEXT.addWait)
    type(/^What it waits for/, 'an account')
    await press(FORM_TEXT.save)
    await settle()

    expect(sent(fake, 'item.link')).toEqual([{ item_id: 'w_ready', outside: 'an account', rev: 1 }])
    expect(document.activeElement).toBe(button(CONNECTED_TEXT.addWait))
  })

  test('another ticket, which opens', async () => {
    await open([ready!, blocked!])
    await press('P2 Plot the counts')

    expect(screen.getByRole('heading', { level: 1, name: 'Plot the counts' })).toBeTruthy()
    expect(screen.getByTestId('address').textContent).toContain('tab=backlog')
  })

  test('the chat of its job, by its name', async () => {
    $sessions.set([{ id: 'chat-1', title: 'Why did it stop' }] as never)
    await open([outOfMemory()])

    expect(connections()).toEqual({ 'Came from': 'Why did it stop' })
    await press('Why did it stop')
    expect($routeRequest.get()?.path).toBe(sessionRoute('chat-1'))
    $sessions.set([])
  })
})

describe('what the user does with a ticket', () => {
  test('moves it to another group', async () => {
    const fake = await open([SAMPLES])

    await fromMenu(MOVE_TEXT.later)
    await settle()
    expect(sent(fake, 'item.move')).toEqual([{ item_id: 'w_file', rev: 1, to: 'later' }])
    expect(screen.getByTestId('athena-ticket-state').textContent).toBe('Later')
  })

  test('decides against it, with a reason', async () => {
    const fake = await open([SAMPLES])

    await fromMenu(MOVE_TEXT.against)
    await press(MOVE_TEXT.againstConfirm)
    expect(screen.getByRole('alert').textContent).toBe(MOVE_TEXT.againstReasonProblem)
    type(/^Why/, 'Nobody would use it')
    await press(MOVE_TEXT.againstConfirm)
    await settle()

    expect(sent(fake, 'item.move')).toEqual([
      { item_id: 'w_file', reason: 'Nobody would use it', rev: 1, to: 'decided_against' }
    ])
    expect(screen.getByRole('heading', { level: 2, name: 'Decided' }).parentElement!.textContent).toContain('Nobody would use it')
  })

  test('edits it: only what changed is sent, and a line that stays keeps its tick', async () => {
    const fake = await open([SAMPLES], { goal: 'The goal of the file.', goal_from: 'file' })

    await fromMenu(MOVE_TEXT.edit)
    expect(field(/^Goal/).value).toBe('The goal of the file.')
    type(/^Title/, 'The page of the samples')
    type(/^Done when/, 'Someone looked at it\nIt is on the web')
    await press(FORM_TEXT.save)
    await settle()

    expect(sent(fake, 'item.edit')).toEqual([
      {
        checks: [{ id: 'c_2', text: 'Someone looked at it' }, { text: 'It is on the web' }],
        item_id: 'w_file',
        rev: 1,
        title: 'The page of the samples'
      }
    ])
  })

  test('says how long it takes, when it is due and that only they can do it, which is what the Overview goes by', async () => {
    const fake = await open([SAMPLES])

    await fromMenu(MOVE_TEXT.edit)
    type(/^About how many minutes/, 'an hour')
    type(/^Due on/, '2027-02-31')
    await press(FORM_TEXT.save)
    expect(screen.getAllByRole('alert').map(({ textContent }) => textContent)).toEqual([
      FORM_TEXT.minutesProblem(MOST_MINUTES),
      FORM_TEXT.dueProblem
    ])
    expect(sent(fake, 'item.edit')).toEqual([])

    type(/^About how many minutes/, '60')
    type(/^Due on/, '2027-02-28')
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`^${FORM_TEXT.onlyMe}`) }))
    await press(FORM_TEXT.save)
    await settle()
    expect(sent(fake, 'item.edit')).toEqual([
      { doer: 'user', due_at: new Date(2027, 1, 28, 23, 59).getTime() / 1000, item_id: 'w_file', minutes: 60, rev: 1 }
    ])
  })

  test('has no moves while a job of it stopped: that ticket has answers of its own', async () => {
    await open([outOfMemory()])

    fireEvent.keyDown(button(MOVE_TEXT.actions), { key: 'Enter' })
    expect((await screen.findAllByRole('menuitem')).map(({ textContent }) => textContent)).toEqual([MOVE_TEXT.edit])
  })
})
