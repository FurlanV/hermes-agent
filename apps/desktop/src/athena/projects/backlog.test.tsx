import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'

import { BACKLOG_TAB, projectPagePath } from './address'
import { type FakeBacklog, fakeBacklog, file, fiveFiles, sent, tickets } from './backlog-fixture'
import type { BacklogFile } from './backlog-store'
import { BACKLOG_TEXT, FORM_TEXT, REVIEW_TEXT } from './backlog-words'
import { PROJECT_TABS_LABEL } from './project-header'
import { fakeAthena, PROJECT, refusedBy, renderProject, settle, setUpProject } from './work-fixture'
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

async function open(items: WorkItem[], files: BacklogFile[] = [], folder: Record<string, unknown> = {}): Promise<FakeBacklog> {
  const fake = fakeBacklog(activeGateway, items, files)
  Object.assign(fake.folder, folder)
  renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
  await screen.findByRole('tab', { name: 'Backlog', selected: true })
  await settle()

  return fake
}

const address = () => new URLSearchParams(screen.getByTestId('address').textContent!)
const fileRows = () => screen.getAllByTestId('athena-backlog-file')
const fileRow = (title: string) => fileRows().find(row => row.textContent!.includes(title))!
const group = (name: string) => screen.getByRole('region', { name })

const titlesOf = (name: string) =>
  within(group(name))
    .getAllByTestId('athena-backlog-ticket')
    .map(row => row.textContent)

describe('the review before an import', () => {
  test('shows each file with its group and the words that decided', async () => {
    await open([], fiveFiles())

    expect(screen.getByRole('heading', { level: 2, name: 'Athena found 5 files in backlog/' })).toBeTruthy()
    expect(fileRows().map(row => [...row.querySelectorAll('p')].map(line => line.textContent).join(' | '))).toEqual([
      'Count the samplesP1 | It says “not started”',
      'Plot the countsP2 | Waits for P1 Count the samples',
      'A map of the sitesL1 | It says nothing about its state',
      'A score for each siteL2 | The README says “Assessed, not recommended”',
      'The first tableL3 | It says “live since May”'
    ])
    expect(fileRows().map(row => within(row).getByRole('combobox').textContent)).toEqual([
      'Ready to start',
      'Blocked',
      'Later',
      'Decided against',
      'Done'
    ])
    expect(screen.getAllByRole('checkbox').every(box => box.getAttribute('aria-checked') === 'true')).toBe(true)
  })

  test('imports what is ticked, in the group the user saw or chose, and shows the groups', async () => {
    const fake = await open([], fiveFiles())

    await choose(REVIEW_TEXT.group('A map of the sites'), 'Blocked')
    expect(fileRow('A map of the sites').textContent).toContain(REVIEW_TEXT.youChose)
    type(REVIEW_TEXT.waitsFor, 'access to the map')
    fireEvent.click(screen.getByRole('checkbox', { name: 'The first table' }))
    expect(screen.getByRole('checkbox', { name: REVIEW_TEXT.all }).getAttribute('aria-checked')).toBe('mixed')
    await press('Import 4 tickets')
    await settle()

    expect(sent(fake, 'backlog.import')).toEqual([
      {
        project_id: 'p_0a1b2c3d',
        rows: [
          { group: 'ready', path: 'backlog/P1.md', sha256: 'hash of P1' },
          { group: 'blocked', path: 'backlog/P2.md', sha256: 'hash of P2' },
          { group: 'blocked', path: 'backlog/L1.md', sha256: 'hash of L1', waits_for: 'access to the map' },
          { group: 'decided_against', path: 'backlog/L2.md', sha256: 'hash of L2' }
        ]
      }
    ])
    expect(screen.queryByTestId('athena-backlog-review')).toBeNull()
    expect(screen.getByTestId('athena-backlog-imported').textContent).toBe('4 tickets made. Your files are as they were.')
    expect(titlesOf('Ready to start')).toEqual(['Count the samplesP1'])
    expect(screen.getByText('One file in backlog/ is not a ticket yet')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByTestId('athena-backlog'))
  })

  test('says which files were left, and why', async () => {
    const fake = await open([], fiveFiles().slice(0, 1))
    const rest = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) =>
      method.endsWith('backlog.import') ? { imported: [], left: [{ path: 'backlog/P1.md', why: 'changed' }] } : rest(method, params)
    )

    await press('Import 1 ticket')
    await settle()

    expect(screen.getByTestId('athena-backlog-imported').textContent).toBe(
      'No ticket was made.backlog/P1.md was left: it changed while you looked. Look at it again.'
    )
  })

  test('stays with what was chosen when the import fails, and says why', async () => {
    const fake = await open([], fiveFiles())
    const rest = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('backlog.import')) {
        throw refusedBy('bad_input: The disk is full.')
      }

      return rest(method, params)
    })

    fireEvent.click(screen.getByRole('checkbox', { name: 'The first table' }))
    await press('Import 4 tickets')
    await settle()

    expect(screen.getByRole('alert').textContent).toBe('The disk is full.')
    expect(document.activeElement).toBe(button('Import 4 tickets'))
  })

  test('has nothing to import once no file is ticked', async () => {
    await open([], fiveFiles())

    fireEvent.click(screen.getByRole('checkbox', { name: REVIEW_TEXT.all }))

    expect((button('Import') as HTMLButtonElement).disabled).toBe(true)
  })

  test('says which files were not read, how far it read, and what is odd about a file', async () => {
    await open([], [file('P1', 'Count the samples', 'ready', { notes: ['Another file has this ID.'] })], {
      left_out: [
        { path: 'backlog/scan.png', why: 'not_markdown' },
        { path: 'backlog/away.md', why: 'link' }
      ],
      more: true
    })

    expect(fileRows()[0]!.textContent).toContain('Another file has this ID.')
    expect(screen.getByText(REVIEW_TEXT.more(500))).toBeTruthy()
    await press('2 files were not read')
    expect(screen.getByText('backlog/away.md').closest('li')!.textContent).toContain('follows none out of the project')
  })

  test('waits behind a line once some files are tickets, or after Not now', async () => {
    const [first, ...others] = fiveFiles()
    await open(tickets(), [{ ...first!, item: { id: 'w_ready', says: [] } }, ...others])

    expect(screen.queryByTestId('athena-backlog-review')).toBeNull()
    expect(screen.getByText('4 files in backlog/ are not tickets yet')).toBeTruthy()
    await press(BACKLOG_TEXT.look)
    expect(fileRows()).toHaveLength(4)
    await press(REVIEW_TEXT.cancel)
    expect(titlesOf('Later')).toEqual(['A map of the sitesL1No date'])
  })
})

describe('the groups', () => {
  test('have their notes, and each ticket its ID and what it waits for', async () => {
    await open(tickets())

    expect(screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent)).toEqual([
      'In work',
      'Ready to start',
      'Blocked',
      'Later',
      'Decided against',
      'Done1'
    ])
    expect(group('Blocked').textContent).toContain('Move up by themselves once unblocked')
    expect(group('Decided against').textContent).toContain('Athena won’t suggest these again')
    expect(titlesOf('Ready to start')).toEqual(['Count the samplesP1'])
    expect(titlesOf('Blocked')).toEqual(['Plot the countsP2Waits for Count the samples and access to the scans'])
    expect(titlesOf('Later')).toEqual(['A map of the sitesL1No date'])
    expect(titlesOf('Decided against')).toEqual(['A score for each siteL2Marked not recommended'])
    expect(titlesOf('In work')).toEqual(['Clean the namesWorking'])
    expect(screen.queryByText('The first table')).toBeNull()
    fireEvent.click(within(group('Done1')).getByRole('button'))
    expect(titlesOf('Done1')).toEqual(['The first tableL3'])
  })

  test('say why a ticket moved up, and which file says something new', async () => {
    const [ready] = tickets()
    await open(
      [{ ...ready!, unblocked: { at: 1, why: 'P0 The sample sheet is done' } }],
      [{ ...fiveFiles()[0]!, item: { id: 'w_ready', says: [{ now: 'Count all samples', what: 'title' }] } }]
    )

    expect(titlesOf('Ready to start')).toEqual([
      `Count the samplesP1Unblocked: P0 The sample sheet is done${BACKLOG_TEXT.fileNews}`
    ])
  })

  test('open a ticket, whose way back leads here and to its row', async () => {
    await open(tickets())
    await press(/^A map of the sites/)

    expect(Object.fromEntries(address())).toMatchObject({ item: 'w_later', tab: 'backlog' })
    await press('Back to Backlog')
    await settle()
    expect(address().get('item')).toBeNull()
    expect(document.activeElement?.textContent).toContain('A map of the sites')
  })

  test('are not there without tickets and files: what comes here is said', async () => {
    await open([])

    expect(screen.getByText(BACKLOG_TEXT.empty)).toBeTruthy()
    expect(screen.getByText(BACKLOG_TEXT.emptyHint('backlog'))).toBeTruthy()
    expect(screen.queryByRole('region')).toBeNull()
  })

  test('are there when the folder cannot be read, with the reason', async () => {
    const fake = fakeBacklog(activeGateway, tickets())
    const rest = fake.request.getMockImplementation()!
    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('backlog.scan')) {
        throw new Error('the disk is away')
      }

      return rest(method, params)
    })
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await settle()

    expect(screen.getByRole('alert').textContent).toBe('The backlog could not be read: the disk is away')
    expect(titlesOf('Ready to start')).toHaveLength(1)
  })
})

describe('a ticket by hand', () => {
  test('is something to do, with what it waits for', async () => {
    const fake = await open(tickets())

    await press(BACKLOG_TEXT.add)
    await press(FORM_TEXT.add)
    expect(screen.getByRole('alert').textContent).toBe(FORM_TEXT.titleProblem)
    expect(document.activeElement).toBe(field(/^Title/))

    type(/^Title/, 'Ask the site for its dates')
    type(/^Done when/, 'The dates are here\n\n They are checked ')
    await choose(FORM_TEXT.waitsFor, 'P1 Count the samples')
    await press(FORM_TEXT.add)
    await settle()

    expect(sent(fake, 'item.add')).toEqual([
      {
        checks: ['The dates are here', 'They are checked'],
        later: false,
        project_id: 'p_0a1b2c3d',
        title: 'Ask the site for its dates',
        waits_for: ['w_ready']
      }
    ])
    expect(address().get('item')).toBe('w_added')
  })

  test('can wait for something that is no ticket, and be for later', async () => {
    const fake = await open([])

    await press(BACKLOG_TEXT.add)
    type(/^Title/, 'Join the tables')
    await choose(FORM_TEXT.waitsFor, FORM_TEXT.something)
    await press(FORM_TEXT.add)
    expect(screen.getByRole('alert').textContent).toBe(FORM_TEXT.waitsForProblem)
    type(/^What it waits for/, 'an account')
    fireEvent.click(screen.getByRole('checkbox', { name: FORM_TEXT.later }))
    await press(FORM_TEXT.add)
    await settle()

    expect(sent(fake, 'item.add')).toMatchObject([{ later: true, outside: 'an account', title: 'Join the tables' }])
  })

  test('is a question with answers, which the user decides on its page', async () => {
    const fake = await open([])

    await press(BACKLOG_TEXT.add)
    await press('A question to decide')
    type(/^Question/, 'Which sheet do we use?')
    type(/^Answers/, 'The old one')
    await press(FORM_TEXT.add)
    expect(screen.getByRole('alert').textContent).toBe(FORM_TEXT.answersProblem)
    type(/^Answers/, 'The old one\nThe new one')
    await press(FORM_TEXT.add)
    await settle()

    expect(sent(fake, 'item.add')).toEqual([
      { answers: ['The old one', 'The new one'], project_id: 'p_0a1b2c3d', title: 'Which sheet do we use?' }
    ])
    expect((button('Decide') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'The new one' }))
    await press('Decide')
    await settle()
    expect(sent(fake, 'ask.answer')).toEqual([{ answer: '2', ask_id: 'a_added', rev: 1 }])
    expect(screen.queryByTestId('athena-ticket-decide')).toBeNull()
  })
})

describe('without its parts', () => {
  test('a gateway that has no plugin: the tab says that tickets are not available', async () => {
    fakeAthena(activeGateway, [], { plugin: false })
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await waitFor(() => expect(screen.getByText(BACKLOG_TEXT.off)).toBeTruthy())
  })

  test('row F39 off: no tab, and nothing is asked', async () => {
    restore()
    restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'off' })
    const fake = fakeBacklog(activeGateway, tickets(), fiveFiles())
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await settle()

    expect(screen.queryByRole('tablist', { name: PROJECT_TABS_LABEL })).toBeNull()
    expect(screen.queryByTestId('athena-backlog')).toBeNull()
    expect(sent(fake, 'backlog.scan')).toEqual([])
    expect(sent(fake, 'work.get')).toEqual([])
  })
})
