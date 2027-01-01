// F39 slice 01: "Needs you" on a project's page that has no tabs (row F37 off; with tabs it is the Overview, slice 06:
// overview.test.tsx). The tickets that wait for the user are at its top, each opens its ticket, and nothing is submitted
// from there. With row F39 off, in a stock build, or with a gateway that has no
// athena_projects, the page is the one it was.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { notifyProjectsChanged } from '@/store/live-sync'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { INSTRUCTIONS_TEXT } from '../folders/folder-instructions'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { refreshWork } from './store'
import { NEEDS_YOU_TEXT } from './words'
import {
  asked,
  asksToMove,
  fakeAthena,
  lastRun,
  noFix,
  outOfMemory,
  PROJECT,
  proposed,
  renderProject,
  settle,
  setUpProject,
  toCheck,
  twoFixes,
  working
} from './work-fixture'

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

const ROWS = { F19: 'on', F20: 'on' } as const

let restore = () => {}

let tidy = () => {}

const config = (...args: Parameters<typeof applyFoldersConfig>) => {
  restore()
  restore = applyFoldersConfig(...args)
}

const list = () => screen.findByTestId('athena-needs-you')
const rows = async () => within(await list()).getAllByTestId('athena-needs-you-item')

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = setUpProject()
  config({ ...ROWS, F37: 'off', F39: 'on' })
})

afterEach(() => {
  cleanup()
  restore()

  restore = () => {}
  tidy()
  vi.clearAllMocks()
})

describe('the list', () => {
  test('has the tickets that wait for the user, with what happened and a button that names its ticket', async () => {
    fakeAthena(activeGateway, [outOfMemory(), working(), noFix(), toCheck()])
    renderProject()

    expect((await rows()).map(row => within(row).getByRole('heading').textContent)).toEqual([
      'align.sh',
      'report.sh',
      'plot.sh'
    ])
    expect((await rows())[0]!.textContent).toContain('Ran out of memory at 1 GB after 4 min')
    expect(screen.getByRole('button', { name: 'See what happened: align.sh' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check the result: plot.sh' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: NEEDS_YOU_TEXT.title })).toBeTruthy()
  })

  // F39 slice 05: where Athena only suggests.
  test('has a proposed job and a ticket that asks whether it moves, each with its question', async () => {
    fakeAthena(activeGateway, [proposed(), asksToMove(), working()])
    renderProject()

    expect((await rows()).map(row => row.textContent)).toEqual([
      expect.stringContaining('Start fit.sh?'),
      expect.stringContaining('The job ended. Move this ticket to Needs you?')
    ])
    expect(screen.getByRole('button', { name: 'Look at the job: fit.sh' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Answer: count.sh' })).toBeTruthy()
  })

  test('says how long it takes only when that is known, and adds it up only when it is known of every ticket', async () => {
    const fake = fakeAthena(activeGateway, [twoFixes(), noFix()])
    renderProject()

    expect((await rows())[0]!.textContent).toContain('5 min')
    expect((await list()).textContent).not.toContain('About')

    fake.items = [twoFixes()]
    act(() => notifyProjectsChanged())
    await waitFor(async () => expect((await list()).textContent).toContain('About 5 min'))
  })

  test('says that a run is not confirmed in place of why the last one stopped', async () => {
    fakeAthena(activeGateway, [lastRun('intended')])
    renderProject()

    expect((await rows())[0]!.textContent).toContain('Checking whether this was submitted')
    expect((await rows())[0]!.textContent).not.toContain('Ran out of memory')
  })

  test('is above what the project has and submits nothing', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    renderProject()
    const below = await screen.findByRole('textbox', { name: INSTRUCTIONS_TEXT.label })

    expect((await list()).compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /See what happened/ }))
    await screen.findByTestId('athena-ticket')
    expect(fake.projects.submit).not.toHaveBeenCalled()
  })

  test('is not there when nothing waits for the user', async () => {
    const fake = fakeAthena(activeGateway, [working()])
    renderProject()

    await waitFor(() => expect(asked(fake, 'work.get')).toHaveLength(1))
    await settle()
    expect(screen.queryByTestId('athena-needs-you')).toBeNull()
  })

  test('is not there twice: with tabs the Overview has the list', async () => {
    config({ ...ROWS, F39: 'on' })
    fakeAthena(activeGateway, [outOfMemory()])
    renderProject()

    expect(await screen.findByTestId('athena-you')).toBeTruthy()
    expect(screen.queryByTestId('athena-needs-you')).toBeNull()
  })
})

describe('staying up to date', () => {
  test('it asks again when the database changed, when main’s record changed and when the window gets the focus', async () => {
    const fake = fakeAthena(activeGateway, [working()])
    renderProject()
    await waitFor(() => expect(asked(fake, 'work.get')).toEqual([{ profile: 'default', project_id: PROJECT }]))
    await settle()

    fake.items = [outOfMemory()]
    act(() => notifyProjectsChanged())
    expect(await rows()).toHaveLength(1)

    fake.items = [outOfMemory(), noFix()]
    act(() => fake.mainChanged())
    await waitFor(async () => expect(await rows()).toHaveLength(2))
    expect(fake.projects.runs).toHaveBeenCalledTimes(2)

    fake.items = [outOfMemory(), noFix(), toCheck()]
    fireEvent.focus(window)
    await waitFor(async () => expect(await rows()).toHaveLength(3))
  })

  test('one call is under way at a time, and many changes meanwhile make one more', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    const answers: (() => void)[] = []
    const answer = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('work.get')) {
        await new Promise<void>(resolve => answers.push(resolve))
      }

      return answer(method, params)
    })

    const first = refreshWork(PROJECT)
    await settle()
    const later = [refreshWork(PROJECT), refreshWork(PROJECT), refreshWork(PROJECT)]
    await settle()
    expect(answers).toHaveLength(1)

    answers[0]!()
    await first
    await settle()
    expect(answers).toHaveLength(2)

    answers[1]!()
    await Promise.all(later)
    expect(asked(fake, 'work.get')).toHaveLength(2)
  })

  test('a page that is left stops asking', async () => {
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    const page = renderProject()
    await list()
    page.unmount()

    act(() => {
      notifyProjectsChanged()
      fake.mainChanged()
    })
    fireEvent.focus(window)
    await settle()
    expect(asked(fake, 'work.get')).toHaveLength(1)
  })
})

describe('the page is as it was', () => {
  /** The page, without the ids that React counts up. */
  async function page(): Promise<string> {
    const { container, unmount } = renderProject()
    await screen.findByTestId('athena-folder-page')
    await settle()
    const html = container.innerHTML.replace(/(?:radix-)?(?:_r_[0-9a-z]+_|:r[0-9a-z]+:)/g, 'ID')
    unmount()

    return html
  }

  test('with row F39 off, and then neither the plugin nor main is asked', async () => {
    // With the look on, the row also gives the page its tabs (tabs.test.tsx): the pages are compared without it.
    config({ ...ROWS, F37: 'off' })
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    const off = await page()

    expect(off).not.toContain('align.sh')
    expect(fake.request.mock.calls.filter(([method]) => method.startsWith('plugin.'))).toEqual([])
    expect(fake.projects.runs).not.toHaveBeenCalled()
    expect(fake.projects.onChanged).not.toHaveBeenCalled()

    // The same page again with an older gateway and the row on.
    config({ ...ROWS, F37: 'off', F39: 'on' })
    const older = fakeAthena(activeGateway, [outOfMemory()], { plugin: false })

    expect(await page()).toBe(off)
    expect(asked(older, 'work.get')).toHaveLength(1)
  })

  test('with the look on, nothing of tickets with row F39 off or an older gateway', async () => {
    config(ROWS)
    const fake = fakeAthena(activeGateway, [outOfMemory()])

    expect(await page()).not.toContain('align.sh')
    expect(fake.request.mock.calls.filter(([method]) => method.startsWith('plugin.'))).toEqual([])

    config({ ...ROWS, F39: 'on' })
    fakeAthena(activeGateway, [outOfMemory()], { plugin: false })
    expect(await page()).not.toContain('align.sh')
  })

  test('with row F39 off, a ticket’s address is the project’s page', async () => {
    config(ROWS)
    fakeAthena(activeGateway, [outOfMemory()])
    renderProject('w_memory')

    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy()
    expect(screen.queryByTestId('athena-ticket')).toBeNull()
  })

  test('in a stock build', async () => {
    config({ F39: 'on' }, { variant: 'stock' })
    const fake = fakeAthena(activeGateway, [outOfMemory()])
    renderProject()
    await settle()

    expect(screen.queryByTestId('athena-needs-you')).toBeNull()
    expect(asked(fake, 'work.get')).toEqual([])
  })

  test('an older gateway is not asked again until a page opens', async () => {
    const fake = fakeAthena(activeGateway, [], { plugin: false })
    const first = renderProject()
    await waitFor(() => expect(asked(fake, 'work.get')).toHaveLength(1))
    await settle()
    act(() => notifyProjectsChanged())
    fireEvent.focus(window)
    await settle()
    expect(asked(fake, 'work.get')).toHaveLength(1)

    first.unmount()
    renderProject()
    await waitFor(() => expect(asked(fake, 'work.get')).toHaveLength(2))
  })
})
