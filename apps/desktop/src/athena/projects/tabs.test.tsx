// F39 slice 03: a project's page as tabs. Their names and the address of each, the keyboard, what a restart opens, a
// folder that is gone, and the page without tabs while row F39 or the look is off.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { PROJECT_PAGE } from '../folders/project-layout'

import { $lastPage, LAST_PAGE_KEY, projectPagePath } from './address'
import { CHATS_TAB } from './chats'
import { PROJECT_TABS_LABEL, ProjectHeader } from './project-header'
import { asked, fakeAthena, outOfMemory, PROJECT, PROJECT_NAME, renderProject, settle, setUpProject } from './work-fixture'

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

const ON = { F19: 'on', F20: 'on', F39: 'on' } as const

let restore = () => {}

let tidy = () => {}

const config = (...args: Parameters<typeof applyFoldersConfig>) => {
  restore()
  restore = applyFoldersConfig(...args)
}

const tabs = () => within(screen.getByRole('tablist', { name: PROJECT_TABS_LABEL })).getAllByRole('tab')
const tab = (name: RegExp | string) => screen.getByRole('tab', { name })
const open = () => tabs().find(element => element.getAttribute('aria-selected') === 'true')?.textContent
const address = () => screen.getByTestId('address').textContent

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = setUpProject()
  config(ON)
})

afterEach(() => {
  cleanup()
  restore()

  restore = () => {}
  tidy()
  vi.clearAllMocks()
})

describe('the tabs', () => {
  test('are under the project’s name, and the Overview is the page without a tab in its address', async () => {
    fakeAthena(activeGateway, [outOfMemory()])
    renderProject()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(PROJECT_NAME)
    expect(tabs().map(element => element.textContent)).toEqual(['Overview', 'Backlog', 'Chats', 'Compute', 'Files'])
    expect(open()).toBe('Overview')

    const panel = within(screen.getByRole('tabpanel', { name: 'Overview' }))
    expect(await panel.findByTestId('athena-you')).toBeTruthy()
    expect(await panel.findByRole('textbox', { name: 'Message' })).toBeTruthy()
    // The files have a tab of their own.
    expect(panel.queryByRole('heading', { name: PROJECT_PAGE.files })).toBeNull()
  })

  test('each has its own address, and the panel under it has its name', async () => {
    fakeAthena(activeGateway, [])
    renderProject()

    fireEvent.click(tab('Chats'))
    expect(address()).toBe(`?id=${PROJECT}&tab=chats`)
    expect(within(screen.getByRole('tabpanel', { name: 'Chats' })).getByText(CHATS_TAB.empty)).toBeTruthy()

    fireEvent.click(tab('Files'))
    expect(address()).toBe(`?id=${PROJECT}&tab=files`)
    expect(await screen.findByRole('heading', { name: PROJECT_PAGE.files })).toBeTruthy()

    fireEvent.click(tab('Overview'))
    expect(address()).toBe(`?id=${PROJECT}`)
    await settle()
  })

  test('an address with a tab that is not there opens the Overview', async () => {
    fakeAthena(activeGateway, [])
    renderProject(undefined, `/folder?id=${PROJECT}&tab=no-such-tab`)
    expect(open()).toBe('Overview')
    await settle()
  })

  test('the arrow keys, Home and End move between them, and Enter opens the one with the focus', async () => {
    fakeAthena(activeGateway, [])
    renderProject(undefined, projectPagePath(PROJECT, 'files'))
    await settle()

    // One stop for the Tab key: the open one.
    expect(tabs().map(element => element.tabIndex)).toEqual([-1, -1, -1, -1, 0])
    act(() => tab('Files').focus())

    const press = (key: string, over: object = {}) => {
      fireEvent.keyDown(globalThis.document.activeElement!, { key, ...over })

      return globalThis.document.activeElement?.textContent
    }

    expect(press('ArrowRight')).toBe('Overview')
    expect(press('ArrowLeft')).toBe('Files')
    expect(press('ArrowLeft')).toBe('Compute')
    expect(press('Home')).toBe('Overview')
    expect(press('End')).toBe('Files')
    // The app's own keys stay the app's.
    expect(press('ArrowLeft', { metaKey: true })).toBe('Files')
    expect(press('ArrowLeft')).toBe('Compute')
    expect(press('ArrowLeft')).toBe('Chats')
    // Nothing opened on the way.
    expect(open()).toBe('Files')
    expect(tabs().map(element => element.tabIndex)).toEqual([-1, -1, 0, -1, -1])

    // The browser makes a click of Enter and of Space on a button.
    fireEvent.click(globalThis.document.activeElement!, { detail: 0 })
    expect(open()).toBe('Chats')
    expect(globalThis.document.activeElement).toBe(tab('Chats'))
  })
})

describe('after a restart', () => {
  test('the same project and tab open: the app starts on the page without its address', async () => {
    fakeAthena(activeGateway, [])
    const first = renderProject()
    fireEvent.click(tab('Files'))
    expect(JSON.parse(localStorage.getItem(LAST_PAGE_KEY)!)).toEqual({ id: PROJECT, tab: 'files' })
    first.unmount()

    renderProject(undefined, '/folder')
    await waitFor(() => expect(address()).toBe(`?id=${PROJECT}&tab=files`))
    expect(open()).toBe('Files')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(PROJECT_NAME)
  })

  test('with row F39 off nothing is kept and nothing is opened', async () => {
    config({ ...ON, F39: 'off' })
    fakeAthena(activeGateway, [])
    renderProject().unmount()
    expect($lastPage.get()).toBeNull()

    $lastPage.set({ id: PROJECT, tab: 'files' })
    renderProject(undefined, '/folder')
    await settle()
    expect(address()).toBe('')
  })
})

describe('the project', () => {
  test('is told as visited once, whatever the tabs do', async () => {
    const fake = fakeAthena(activeGateway, [])
    renderProject()
    fireEvent.click(tab('Chats'))
    fireEvent.click(tab('Overview'))
    await settle()
    expect(asked(fake, 'visit')).toEqual([expect.objectContaining({ project_id: PROJECT })])
  })

  test('whose folder is gone says so above each tab, and its chats are still there', async () => {
    const fake = fakeAthena(activeGateway, [])
    const answer = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => ({
      ...((await answer(method, params)) as object),
      ...(method === 'folders.files.list' ? { status: 'missing' } : {})
    }))
    renderProject()

    for (const name of ['Overview', 'Backlog', 'Chats', 'Compute', 'Files']) {
      fireEvent.click(tab(name))
      expect(await screen.findByTestId('athena-folder-missing')).toBeTruthy()
    }

    expect(screen.queryByRole('heading', { name: PROJECT_PAGE.files })).toBeNull()
    fireEvent.click(tab('Chats'))
    expect(screen.getByRole('button', { name: CHATS_TAB.newChat })).toBeTruthy()
  })
})

test.each([
  ['row F39', { F39: 'off' }],
  ['the look', { F37: 'off' }],
  ['the folders', { F18: 'off' }]
] as const)('with %s off there are no tabs, and no visit is told', async (_name, off) => {
  config({ ...ON, ...off })
  const fake = fakeAthena(activeGateway, [])
  renderProject(undefined, projectPagePath(PROJECT, 'chats'))
  await settle()

  expect(screen.queryByRole('tablist')).toBeNull()
  expect(screen.queryByText(CHATS_TAB.empty)).toBeNull()
  expect(asked(fake, 'visit')).toEqual([])
  expect(asked(fake, 'work.summary')).toEqual([])
})

test('a tab opened with the keyboard above a chat has the focus on the page, and one opened with the mouse does not', async () => {
  fakeAthena(activeGateway, [])

  for (const [detail, focused] of [
    [0, true],
    [1, false]
  ] as const) {
    const chat = render(<ProjectHeader active="chats" name={PROJECT_NAME} onOpen={() => {}} projectId={PROJECT} />)
    fireEvent.click(tab('Files'), { detail })
    chat.unmount()

    renderProject(undefined, projectPagePath(PROJECT, 'files'))
    expect(globalThis.document.activeElement === tab('Files')).toBe(focused)
    await settle()
    cleanup()
  }
})
