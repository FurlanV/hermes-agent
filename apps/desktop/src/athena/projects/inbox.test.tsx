// F39 slice 20: the Inbox of all projects. The questions of every project with their answers and Undo, from one call,
// about the same tickets as each project's Overview; its row in the left panel with their number; and nothing of it
// while row F39g is off. Which questions there are and their order are tested in the plugin (test_projects_inbox.py).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom, cleanStores } from 'nanostores'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ROUTES_AREA, SIDEBAR_NAV_AREA } from '@/app/routes'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { notifyProjectsChanged } from '@/store/live-sync'
import { $projects } from '@/store/projects'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { FolderPage } from '../folders/folder-page'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { INBOX_PAGE_ROUTE } from './address'
import { backlogTicket } from './backlog-fixture'
import { DAY_TEXT, UNDO_TEXT } from './day-words'
import { InboxCount, InboxPage, installProjectInbox, PROJECT_INBOX_ID } from './inbox'
import { $projectWork } from './store'
import { $workSummary } from './summary'
import { INBOX_TEXT, TICKET_TEXT } from './words'
import {
  asked,
  fakeAthena,
  type FakeAthena,
  outOfMemory,
  PROJECT,
  PROJECT_NAME,
  question,
  refusedBy,
  setUpProject,
  toCheck
} from './work-fixture'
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

const ON = { F19: 'on', F20: 'on', F39: 'on', F39g: 'on' } as const
const OTHER = 'p_9f8e7d6c'
const OTHER_NAME = 'Field notes'

let restore = () => {}

let tidy = () => {}

/** A question of the other project. */
const otherQuestion = (over: Partial<WorkItem> = {}): WorkItem => {
  const one = question({ id: 'w_other', project_id: OTHER, title: 'Which year is the first?' })

  return {
    ...one,
    ask: {
      ...one.ask!,
      id: 'a_other',
      options: [
        { id: '1', label: 'The oldest' },
        { id: '2', label: 'The newest' }
      ],
      question: 'Which year is the first?'
    },
    ...over
  }
}

function Address() {
  const { pathname, search } = useLocation()

  return <output data-testid="address">{pathname + search}</output>
}

/** The app's pages that matter here, and the number of the panel's row. */
const renderInbox = (at: string = INBOX_PAGE_ROUTE) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <I18nProvider configClient={null} initialLocale="en">
          <Address />
          <span data-testid="number">
            <InboxCount />
          </span>
          <Routes>
            <Route element={<InboxPage />} path={INBOX_PAGE_ROUTE} />
            <Route element={<FolderPage />} path="/folder" />
          </Routes>
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

const rows = () => screen.findAllByTestId('athena-you-row')
const row = async (title: string) => (await rows()).find(({ textContent }) => textContent?.includes(title))!
const total = () => screen.getByTestId('athena-you-total').textContent
const number = () => screen.getByTestId('number').querySelector('[aria-hidden]')?.textContent ?? null
const address = () => screen.getByTestId('address').textContent
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }))

/** Answer `method` with `reply`, and the rest as the stand-in does. */
function answerWith(fake: FakeAthena, method: string, reply: () => unknown): () => void {
  const answer = fake.request.getMockImplementation()!
  fake.request.mockImplementation(async (name, params) =>
    name === `plugin.athena_projects.${method}` ? reply() : answer(name, params)
  )

  return () => fake.request.mockImplementation(answer)
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = setUpProject()
  $projects.set([...$projects.get(), { ...$projects.get()[0]!, id: OTHER, name: OTHER_NAME, slug: OTHER }])
  restore = applyFoldersConfig(ON)
})

afterEach(() => {
  cleanup()
  restore()
  tidy()
  // Else it stays in use for a second more, and the next test does not ask.
  cleanStores($workSummary)
  vi.clearAllMocks()
})

describe('two projects with one question each', () => {
  test('are two rows with the name of their project, from one call for both', async () => {
    const fake = fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()

    expect((await rows()).map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining(`${PROJECT_NAME}Where should the table come from?`),
      expect.stringContaining(`${OTHER_NAME}Which year is the first?`)
    ])
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeTruthy()
    expect(total()).toBe('About 10 min')
    expect(number()).toBe('2')
    expect(screen.getByTestId('number').textContent).toContain('2 need you')
    // Not one call for each project.
    expect(asked(fake, 'work.get')).toEqual([])
    expect(asked(fake, 'work.summary').at(-1)).toEqual(expect.objectContaining({ opened: expect.any(Number) }))
  })

  test('an answer leaves one, its line has Undo, and it is the answer of the project’s own page', async () => {
    const fake = fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()

    press('Keep a copy')
    // At once, before the plugin answered.
    expect((await row('Where should')).textContent).toContain('Decided: Keep a copy')
    expect(total()).toBe('About 5 min')
    await waitFor(() => expect(number()).toBe('1'))
    expect(asked(fake, 'ask.answer')).toEqual([expect.objectContaining({ answer: '1', ask_id: 'a_question', rev: 1 })])
    // Only that project is read again.
    expect(asked(fake, 'work.get').every(params => (params as { project_id: string }).project_id === PROJECT)).toBe(true)
    expect($projectWork.get()[PROJECT]).toEqual([expect.objectContaining({ id: 'w_question', status: 'done' })])

    press(INBOX_TEXT.openProject(PROJECT_NAME))
    expect(address()).toBe(`/folder?id=${PROJECT}`)
    const you = await screen.findByTestId('athena-you')
    await waitFor(() => expect(within(you).queryByRole('button', { name: 'Keep a copy' })).toBeNull())
    expect(screen.queryByText('Which year is the first?')).toBeNull()
  })

  test('Undo brings the question back, with the focus in its row', async () => {
    fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()

    screen.getByRole('button', { name: 'Keep a copy' }).focus()
    press('Keep a copy')
    await waitFor(() => expect(number()).toBe('1'))
    press(UNDO_TEXT.undoOf('Where should the table come from?'))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep a copy' })).toBeTruthy())
    expect(total()).toBe('About 10 min')
    expect((await row('Where should')).contains(globalThis.document.activeElement)).toBe(true)
    act(() => notifyProjectsChanged())
    await waitFor(() => expect(number()).toBe('2'))
  })

  test('all answered: it says so, and the row in the panel has no number', async () => {
    fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()
    press('Keep a copy')
    press('The newest')

    expect(await screen.findByText(DAY_TEXT.allDone)).toBeTruthy()
    await waitFor(() => expect(number()).toBeNull())
    expect(await rows()).toHaveLength(2)
    expect(total()).toBe('')
  })

  test('an archived project takes its question along, and brings it back', async () => {
    const fake = fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()

    fake.archived.add(OTHER)
    act(() => notifyProjectsChanged())
    await waitFor(async () => expect(await rows()).toHaveLength(1))
    expect(screen.queryByText('Which year is the first?')).toBeNull()
    expect(number()).toBe('1')

    fake.archived.clear()
    act(() => notifyProjectsChanged())
    await waitFor(async () => expect(await rows()).toHaveLength(2))
    expect(number()).toBe('2')
  })
})

describe('an answer', () => {
  test('in the window that has the project open shows here', async () => {
    const fake = fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()

    // The other window: the same plugin, and the change of its database is told to both.
    await fake.request('plugin.athena_projects.ask.answer', { answer: '2', ask_id: 'a_question', rev: 1 })
    act(() => notifyProjectsChanged())

    await waitFor(async () => expect((await row('Where should')).textContent).toContain('Decided: Ask each time'))
    expect(number()).toBe('1')
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeTruthy()
  })

  test('to a question that was answered meanwhile is refused, with why', async () => {
    const fake = fakeAthena(activeGateway, [question(), otherQuestion()])
    renderInbox()
    await rows()

    answerWith(fake, 'ask.answer', () => {
      throw refusedBy('not_allowed: This was answered already.')
    })
    press('Keep a copy')

    expect((await screen.findByRole('alert')).textContent).toBe('This was answered already.')
    expect(screen.getByRole('button', { name: 'Keep a copy' })).toBeTruthy()
    expect(total()).toBe('About 10 min')
    expect(number()).toBe('2')
  })

  test('that starts a job submits the values of its fix, for its own project', async () => {
    const fake = fakeAthena(activeGateway, [question(), outOfMemory({ project_id: OTHER })])
    renderInbox()
    expect((await row('Rerun align.sh')).textContent).toContain('Worst case for the rerun: 2 GB')

    press('Rerun with 2 GB')
    await waitFor(async () => expect((await row('align.sh')).textContent).toContain('Decided: rerun with 2 GB'))
    expect(fake.projects.submit).toHaveBeenCalledWith(expect.objectContaining({ item: 'w_memory', project: OTHER }))
    await waitFor(() => expect(number()).toBe('1'))
  })

  test('for a project whose folder is gone: main refuses the job with why, and a question can be decided', async () => {
    const fake = fakeAthena(activeGateway, [otherQuestion(), outOfMemory({ project_id: OTHER })])
    fake.projects.submit.mockResolvedValue({ status: 'no_folder' })
    renderInbox()
    await rows()

    press('Rerun with 2 GB')
    expect((await screen.findByRole('alert')).textContent).toContain('so nothing was submitted')
    expect(number()).toBe('2')

    press('The oldest')
    await waitFor(() => expect(number()).toBe('1'))
    expect((await row('Which year')).textContent).toContain('Decided: The oldest')
  })
})

test('a ticket opens on its page, and the way back is the Inbox with the focus where it was', async () => {
  fakeAthena(activeGateway, [question(), toCheck()])
  renderInbox()
  await rows()

  press('Check the result: plot.sh')
  expect(await screen.findByTestId('athena-ticket')).toBeTruthy()
  expect(address()).toContain('from=inbox')

  fireEvent.click(await screen.findByRole('button', { name: TICKET_TEXT.back('Inbox') }))
  await screen.findByTestId('athena-inbox')
  expect(address()).toBe(INBOX_PAGE_ROUTE)
  await waitFor(() =>
    expect(globalThis.document.activeElement).toBe(screen.getByRole('button', { name: 'Check the result: plot.sh' }))
  )
})

test('a task of the user’s own is no question: it stays on its project’s page', async () => {
  fakeAthena(activeGateway, [question(), backlogTicket({ doer: 'user', title: 'Read the first chapter' })])
  renderInbox()

  expect(await rows()).toHaveLength(1)
  expect(screen.queryByText('Read the first chapter')).toBeNull()
})

describe('with nothing to show', () => {
  test('it says that nothing waits, and what would show', async () => {
    fakeAthena(activeGateway, [])
    renderInbox()

    expect(await screen.findByText(DAY_TEXT.nothing)).toBeTruthy()
    expect(screen.getByText(INBOX_TEXT.nothingHint)).toBeTruthy()
    expect(number()).toBeNull()
  })

  test('a gateway without tickets has none either', async () => {
    fakeAthena(activeGateway, [], { plugin: false })
    renderInbox()

    expect(await screen.findByText(DAY_TEXT.nothing)).toBeTruthy()
  })

  test('a gateway older than the Inbox: it says to update', async () => {
    const fake = fakeAthena(activeGateway, [question()])
    answerWith(fake, 'work.summary', () => ({ now: 1, projects: [] }))
    renderInbox()

    expect((await screen.findByRole('alert')).textContent).toContain('Update Athena')
  })

  test('a call that failed: it says why, and Try again asks again', async () => {
    const fake = fakeAthena(activeGateway, [question()])

    const works = answerWith(fake, 'work.summary', () => {
      throw new Error('the gateway did not answer')
    })

    renderInbox()
    expect((await screen.findByRole('alert')).textContent).toContain('the gateway did not answer')

    works()
    press(DAY_TEXT.tryAgain)
    expect(await rows()).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

test('closed, the questions are not asked for: the panel’s call is as before', async () => {
  const fake = fakeAthena(activeGateway, [question()])
  renderInbox(`/folder?id=${PROJECT}`)

  await waitFor(() => expect(asked(fake, 'work.summary')).not.toHaveLength(0))
  expect(asked(fake, 'work.summary').every(params => !Object.hasOwn(params as object, 'opened'))).toBe(true)
})

describe('row F39g', () => {
  const there = (area: string) => registry.getArea(area).some(({ id }) => id === PROJECT_INBOX_ID)

  test.each([
    ['F39g', { ...ON, F39g: 'off' }],
    ['F39g left out, which is off', { F19: 'on', F20: 'on', F39: 'on' }],
    ['F39', { ...ON, F39: 'off' }],
    ['the look', { ...ON, F37: 'off' }]
  ] as const)('off (%s): there is no page and no row in the panel', (_name, features) => {
    restore()
    restore = applyFoldersConfig(features)
    const remove = installProjectInbox()

    expect(there(ROUTES_AREA)).toBe(false)
    expect(there(SIDEBAR_NAV_AREA)).toBe(false)
    remove()
  })

  test('on: both are there, and they follow the row without a restart', () => {
    const remove = installProjectInbox()
    expect(there(ROUTES_AREA) && there(SIDEBAR_NAV_AREA)).toBe(true)

    restore()
    restore = applyFoldersConfig({ ...ON, F39g: 'off' })
    expect(there(ROUTES_AREA) || there(SIDEBAR_NAV_AREA)).toBe(false)

    restore()
    restore = applyFoldersConfig(ON)
    expect(there(ROUTES_AREA) && there(SIDEBAR_NAV_AREA)).toBe(true)
    remove()
    expect(there(ROUTES_AREA) || there(SIDEBAR_NAV_AREA)).toBe(false)
  })
})
