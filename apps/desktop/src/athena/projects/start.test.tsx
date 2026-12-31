import type { OverviewResult } from '@hermes/shared'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $projectOverviews } from '../folders/overview'
import { OVERVIEW_TEXT } from '../folders/overview-text'

import { BACKLOG_TAB, projectPagePath } from './address'
import { fiveFiles, sent, tickets } from './backlog-fixture'
import type { BacklogFile } from './backlog-store'
import { BACKLOG_TEXT, REVIEW_TEXT } from './backlog-words'
import { COMPUTE_TEXT, LEVEL_WORDS } from './compute-words'
import { LOCATION_TEXT } from './location-words'
import { setUpElsewhere } from './locations-fixture'
import { draftOf, type FakeStart, fakeStart, fourLines, giveModels, unreadFiles } from './start-fixture'
import { filesFailed, START_TEXT } from './start-words'
import { asked, connectionIs, fakeAthena, PROJECT, PROJECT_NAME, refusedBy, renderProject, settle, setUpProject } from './work-fixture'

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

const ROWS = { F19: 'on', F20: 'on', F28: 'on', F37: 'on', F37d: 'on', F39: 'on' } as const

let undo: (() => void)[] = []

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  undo = [applyFoldersConfig(ROWS), setUpElsewhere(), setUpProject()]
  giveModels()
})

afterEach(() => {
  cleanup()
  undo.forEach(step => step())
  $projectOverviews.set({})
  vi.useRealTimers()
  vi.clearAllMocks()
})

const rowsAre = (rows: Record<string, 'off' | 'on'>) => void undo.push(applyFoldersConfig(rows))
const page = () => screen.queryByTestId('athena-project-start')
const button = (name: RegExp | string) => screen.getByRole<HTMLButtonElement>('button', { name })
const press = (name: RegExp | string) => act(async () => void fireEvent.click(button(name)))
const under = () => page()!.querySelector('header')!.textContent!
const part = (name: string) => within(page()!).getByText(name, { selector: 'dt' }).nextElementSibling as HTMLElement
const onTabs = () => screen.queryByRole('tab', { name: 'Overview', selected: true }) !== null

/** `change`: the stand-in before the project is opened. */
async function open(
  brief?: Partial<OverviewResult>,
  files: BacklogFile[] = [],
  change: (fake: FakeStart) => void = () => {}
): Promise<FakeStart> {
  const fake = fakeStart(activeGateway, brief, files)

  change(fake)
  renderProject()
  await settle()

  return fake
}

describe('which page a project opens on', () => {
  test('one with something and no brief opens on the start page, without tabs', async () => {
    await open()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`Is this ${PROJECT_NAME}?`)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  test('any other opens on its Overview, and is not asked again', async () => {
    const fake = await open(undefined, [], one => (one.contents = null))

    expect(page()).toBeNull()
    expect(onTabs()).toBe(true)
    expect(asked(fake, 'start.open')).toEqual([])
    cleanup()
    fake.contents = { chats: 1, files: 0, more_files: false }
    renderProject()
    await settle()
    expect(page()).toBeNull()
    expect(asked(fake, 'start.get')).toHaveLength(1)
  })

  test('its Overview is not there before the answer', async () => {
    let answer = (_value: unknown) => {}

    await open(undefined, [], fake => {
      const others = fake.request.getMockImplementation()!
      fake.request.mockImplementation((method, params) =>
        method.endsWith('start.get') ? new Promise(resolve => (answer = resolve)) : others(method, params)
      )
    })

    expect(page()).toBeNull()
    expect(onTabs()).toBe(true)
    expect(screen.getByRole('tabpanel').textContent).toBe('')
    await act(async () => answer({ show: false }))
    await settle()
    expect(screen.getByRole('tabpanel').textContent).not.toBe('')
  })

  test('another tab in the address opens that tab', async () => {
    fakeStart(activeGateway)
    renderProject(undefined, projectPagePath(PROJECT, BACKLOG_TAB))
    await settle()

    expect(screen.getByRole('tab', { name: 'Backlog', selected: true })).toBeTruthy()
    expect(page()).toBeNull()
  })

  test('a gateway without the plugin has no such page', async () => {
    fakeAthena(activeGateway, [], { plugin: false })
    renderProject()
    await settle()

    expect(page()).toBeNull()
    expect(onTabs()).toBe(true)
  })

  test('with row F39 off nothing is asked', async () => {
    rowsAre({ ...ROWS, F39: 'off' })
    const fake = await open()

    expect(page()).toBeNull()
    expect(asked(fake, 'start.get')).toEqual([])
    expect(asked(fake, 'start.open')).toEqual([])
    expect(asked(fake, 'start.files')).toEqual([])
  })
})

describe('the files of the project', () => {
  const LUNA = 'GPT-6 Luna, through Athena’s server'
  const send = () => screen.queryByRole('button', { name: 'Send the text of 2 files to GPT-6 Luna' })
  const brief = () => screen.getByTestId('athena-start-brief').textContent!

  const openWith = (draft = unreadFiles(), change: (fake: FakeStart) => void = () => {}) =>
    open(undefined, [], fake => {
      fake.draft = draft
      change(fake)
    })

  test('are named with their number and the model, and not one is sent before the click', async () => {
    const fake = await openWith()

    expect(under()).toContain(`Athena read this project (1 chat, none of its 12 files) and filled this in. The text was sent to ${LUNA}.`)
    expect(brief()).toContain(START_TEXT.filesOffer(2, LUNA))
    expect(document.getElementById(send()!.getAttribute('aria-describedby')!)!.textContent).toContain(LUNA)
    await press(START_TEXT.filesSee(2))
    expect(screen.getByTestId('athena-start-files').textContent).toBe('README.mdnotes/count.md')
    expect(asked(fake, 'start.read_files')).toEqual([])
  })

  test('a click sends what was shown, and nothing else', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fake = await openWith()

    await press(send()!.textContent!)
    expect(asked(fake, 'start.read_files')).toMatchObject([
      { files: ['README.md', 'notes/count.md'], model: 'gpt-6-luna', project_id: PROJECT }
    ])
    expect(within(page()!).getByText(START_TEXT.filesSending(2, LUNA)).getAttribute('role')).toBe('status')
    expect(send()).toBeNull()
    fake.draft = draftOf()
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)))
    expect(button(START_TEXT.filesRead(2, LUNA))).toBeTruthy()
    expect(send()).toBeNull()
    expect(asked(fake, 'start.read_files')).toHaveLength(1)
  })

  test('are not offered for a model that was chosen for chats only', async () => {
    const fake = await openWith(unreadFiles({ file_draft: { asked: 0, model: null, on: false, state: 'none', why: '' } }))

    expect(send()).toBeNull()
    expect(asked(fake, 'start.files')).toEqual([])
  })

  test('are not offered by an older gateway', async () => {
    const fake = await openWith(unreadFiles({ file_draft: undefined, models: undefined }))

    expect(under()).toContain('and filled this in.')
    expect(send()).toBeNull()
    expect(asked(fake, 'start.files')).toEqual([])
  })

  test('that changed since are shown again, and the user is asked again', async () => {
    const fake = await openWith()
    const others = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) =>
      method.endsWith('start.read_files')
        ? { draft: unreadFiles({ file_draft: { asked: 2, model: 'gpt-6-luna', on: true, state: 'failed', why: 'changed' } }) }
        : others(method, params)
    )
    fake.offer = { files: ['notes/new.md'], model: 'qwen', why: '' }
    await press(send()!.textContent!)
    await settle()

    expect(within(page()!).getByRole('alert').textContent).toBe(filesFailed({ why: 'changed' }))
    expect(brief()).toContain('Qwen 3.8 27B, a local model on the HPC')
    expect(button('Send the text of 1 file to Qwen 3.8 27B')).toBeTruthy()
  })

  test('are held back while nobody knows which came from the HPC, and the page says so', async () => {
    await openWith(unreadFiles(), fake => (fake.offer = { files: [], model: 'gpt-6-luna', why: 'places' }))

    expect(within(page()!).getByRole('alert').textContent).toContain('so it sent none')
    expect(send()).toBeNull()
  })

  test('a gateway that gives no answer to the click is said, and the button is there again', async () => {
    const fake = await openWith()
    const others = fake.request.getMockImplementation()!

    fake.request.mockImplementation(async (method, params) => {
      if (method.endsWith('start.read_files')) {
        throw new Error('no answer')
      }

      return others(method, params)
    })
    await press(send()!.textContent!)
    await settle()
    expect(within(page()!).getByRole('alert').textContent).toBe('Athena could not read the files.')
    expect(send()).toBeTruthy()
  })
})

describe('the brief', () => {
  test('each line says which chat or file it is from, and which files were read is there to see', async () => {
    await open()

    expect(under()).toContain('Athena read this project (1 chat, 2 of its 12 files) and filled this in. The text was sent to GPT-6 Luna, through Athena’s server.')
    expect(part('Question').textContent).toBe('Do herons nest later after a cold spring?From the fileREADME.md')
    expect(part('Now').textContent).toBe('The spring counts are being cleanedFrom the chatClean the counts')
    expect(part('Decided').textContent).toContain('From the filecount.md')
    await press('The 2 files Athena read, sent to GPT-6 Luna, through Athena’s server')
    expect(screen.getByTestId('athena-start-files').textContent).toBe('README.mdnotes/count.md')
  })

  test('a line the user corrects is theirs', async () => {
    const fake = await open()

    await press('The spring counts are being cleaned')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Now' }))
    expect(button(START_TEXT.open).disabled).toBe(true)
    expect(screen.getByText(START_TEXT.editFirst)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Now' }), { target: { value: 'The autumn counts are cleaned' } })
    await press(OVERVIEW_TEXT.save)
    await settle()

    expect(part('Now').textContent).toBe(`The autumn counts are cleaned${START_TEXT.yours}`)
    expect(part('Question').textContent).toContain('From the fileREADME.md')
    expect(fake.brief.now[0]!.owner).toBe('user')
    expect(document.activeElement).toBe(button(START_TEXT.briefEditLabel))
  })

  test('comes while the page is there', async () => {
    const lines = fourLines()
    vi.useFakeTimers({ shouldAdvanceTime: true })

    const fake = await open({}, [], one => (one.draft = draftOf({ chats: 0, files: [], state: 'reading' })))

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`Set up ${PROJECT_NAME}`)
    expect(under()).toContain('Athena sends text of the newest chats of this project')
    Object.assign(fake.brief, lines)
    fake.draft = draftOf()
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)))

    expect(under()).toContain('and filled this in.')
    expect(part('Open').textContent).toContain('Are the 2019 counts complete?')
    const calls = asked(fake, 'start.draft').length
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(asked(fake, 'start.draft')).toHaveLength(calls)
  })

  test('without a chosen model it is empty and can be typed, and the rest works', async () => {
    const fake = await open({}, fiveFiles(), one => (one.draft = draftOf({ chats: 0, files: [], model: 'off', state: 'none' })))

    expect(under()).toContain('Your administrator chose no model to read projects')
    await press(OVERVIEW_TEXT.write('Question'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Question' }), { target: { value: 'Where do herons nest?' } })
    await press(OVERVIEW_TEXT.save)
    await settle()
    expect(part('Question').textContent).toBe(`Where do herons nest?${START_TEXT.yours}`)
    await press(START_TEXT.open)
    await settle()

    expect(onTabs()).toBe(true)
    expect(sent(fake, 'backlog.import')).toHaveLength(1)
    expect(screen.getByText('Where do herons nest?')).toBeTruthy()
  })

  test('a model that failed is said, can be asked again, and is in the way of nothing', async () => {
    const fake = await open({}, [], one => (one.draft = draftOf({ chats: 0, files: [], state: 'failed', why: 'model' })))

    expect(under()).toContain('the model did not answer')
    Object.assign(fake.brief, fourLines())
    await press(START_TEXT.tryAgain)
    await settle()
    expect(asked(fake, 'start.open').at(-1)).toMatchObject({ again: true, project_id: PROJECT })
    expect(under()).toContain('and filled this in.')
  })

  test('a gateway that gives no answer is said, and the project can be opened', async () => {
    await open({}, [], fake => {
      const others = fake.request.getMockImplementation()!
      fake.request.mockImplementation(async (method, params) => {
        if (method.endsWith('start.open')) {
          throw new Error('no answer')
        }

        return others(method, params)
      })
    })

    expect(under()).toContain('Athena could not read this project.')
    await press(START_TEXT.open)
    await settle()
    expect(onTabs()).toBe(true)
  })

  test('waits for the HPC, and begins once it is connected', async () => {
    connectionIs({ state: 'not_connected' })
    const fake = await open({}, [], one => (one.draft = draftOf({ model: 'waiting', state: 'none' })))

    expect(under()).toContain('once the HPC is connected')
    fake.draft = draftOf()
    Object.assign(fake.brief, fourLines())
    await act(async () => connectionIs({ state: 'connected' }))
    await settle()
    expect(under()).toContain('and filled this in.')
  })

  test('can be paused, and resumed here', async () => {
    const fake = await open({}, [], one => {
      one.draft = draftOf({ model: 'paused', state: 'none' })
      one.second = draftOf({ state: 'reading' })
    })

    await press(START_TEXT.resume)
    await settle()
    expect(fake.request).toHaveBeenCalledWith('overview.pause', expect.objectContaining({ paused: false }))
    expect(under()).toContain('Athena sends text of the newest chats of this project')
  })

  test('with row F37d off the page has the rest', async () => {
    rowsAre({ ...ROWS, F37d: 'off' })
    const fake = await open(undefined, fiveFiles())

    expect(screen.queryByTestId('athena-start-brief')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(`Set up ${PROJECT_NAME}`)
    expect(screen.getByTestId('athena-start-tickets')).toBeTruthy()
    expect(fake.request.mock.calls.some(([method]) => method.startsWith('overview.'))).toBe(false)
  })
})

describe('the tickets found', () => {
  test('are counted as the import puts them, can be corrected, and only what has a tick comes in', async () => {
    const fake = await open(undefined, fiveFiles())
    const section = () => screen.getByTestId('athena-start-tickets').textContent!

    expect(section()).toContain('3 go to the backlog. 1 is kept as decided against, so nobody suggests it again. 1 is done.')
    await press(START_TEXT.correct)
    fireEvent.click(screen.getByRole('checkbox', { name: 'The first table' }))
    expect(section()).toContain('1 stays a file only.')
    fireEvent.keyDown(screen.getByRole('combobox', { name: REVIEW_TEXT.group('A map of the sites') }), { key: 'ArrowDown' })
    await act(async () => void fireEvent.keyDown(await screen.findByRole('option', { name: 'Decided against' }), { key: 'Enter' }))
    expect(section()).toContain('2 go to the backlog. 2 are kept as decided against')
    await press(START_TEXT.open)
    await settle()

    expect((sent(fake, 'backlog.import') as { rows: { group: string; path: string }[] }[])[0]!.rows).toMatchObject([
      { group: 'ready', path: 'backlog/P1.md' },
      { group: 'blocked', path: 'backlog/P2.md' },
      { group: 'decided_against', path: 'backlog/L1.md' },
      { group: 'decided_against', path: 'backlog/L2.md' }
    ])
    expect(onTabs()).toBe(true)
  })

  test('a file that changed meanwhile is said, and the page stays until the user looked', async () => {
    let first = true

    const fake = await open(undefined, fiveFiles().slice(0, 1), one => {
      const others = one.request.getMockImplementation()!
      one.request.mockImplementation(async (method, params) => {
        if (method.endsWith('backlog.import') && first) {
          first = false

          return { imported: [], left: [{ path: 'backlog/P1.md', why: 'changed' }] }
        }

        return others(method, params)
      })
    })

    await press(START_TEXT.open)
    await settle()
    expect(screen.getByText(BACKLOG_TEXT.left('backlog/P1.md', 'changed'))).toBeTruthy()
    expect(asked(fake, 'start.finish')).toEqual([])
    await press(START_TEXT.open)
    await settle()
    expect(asked(fake, 'start.finish')).toHaveLength(1)
    expect(onTabs()).toBe(true)
  })

  test('without a backlog folder the page says so and imports nothing', async () => {
    const fake = await open()

    expect(screen.getByText(START_TEXT.noFolder)).toBeTruthy()
    await press(START_TEXT.open)
    await settle()
    expect(asked(fake, 'backlog.import')).toEqual([])
    expect(onTabs()).toBe(true)
  })

  test('one that is a ticket already is not counted again', async () => {
    const [made, ...files] = fiveFiles()

    await open(undefined, [{ ...made!, item: { id: tickets()[0]!.id, says: [] } }, ...files])
    expect(screen.getByTestId('athena-start-tickets').textContent).toContain(START_TEXT.taken(1))
    expect(screen.getByTestId('athena-start-tickets').textContent).toContain('2 go to the backlog.')
  })
})

describe('where work can run, and the level', () => {
  const places = () => screen.getByTestId('athena-start-places')

  test('says who is connected, and what is not is a button away', async () => {
    undo.push(setUpElsewhere({ key: { canSave: true, saved: false } }))
    connectionIs({ state: 'connected', username: 'researcher1' })
    await open()

    expect([...places().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      'HPCConnected as researcher1',
      `ExpeditionNot set up${LOCATION_TEXT.setUp}`
    ])
    await act(async () => connectionIs({ state: 'connecting' }))
    expect(places().querySelector('li')!.textContent).toBe(`HPC${LOCATION_TEXT.waiting}`)
    await act(async () => connectionIs({ state: 'not_connected' }))
    expect(within(places()).getByRole('button', { name: LOCATION_TEXT.connect })).toBeTruthy()
  })

  test('are not there for a role that has neither', async () => {
    rowsAre({ ...ROWS, F19: 'off', F28: 'off' })
    await open()

    expect(screen.queryByTestId('athena-start-places')).toBeNull()
  })

  test('a level is chosen, and one that cannot be says why', async () => {
    const fake = await open()
    const level = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name })

    expect(level(LEVEL_WORDS.asks).checked).toBe(true)
    expect(level(LEVEL_WORDS.small).disabled).toBe(true)
    expect(screen.getByText(START_TEXT.levelOff.not_yet)).toBeTruthy()
    await act(async () => void fireEvent.click(level(LEVEL_WORDS.suggests)))
    expect(fake.projects.setLevel).toHaveBeenCalledWith({ level: 'suggests', project: PROJECT })
    expect(level(LEVEL_WORDS.suggests).checked).toBe(true)
    fake.level = { ...fake.level, refuses: { status: 'not_saved' } }
    await act(async () => void fireEvent.click(level(LEVEL_WORDS.asks)))
    expect(screen.getByText(COMPUTE_TEXT.notSaved)).toBeTruthy()
    expect(level(LEVEL_WORDS.suggests).checked).toBe(true)
  })
})

describe('the end of it', () => {
  test('"Looks right" opens the Overview with the brief, and the page does not come back', async () => {
    const fake = await open()

    await press(START_TEXT.open)
    await settle()
    expect(asked(fake, 'start.finish')).toMatchObject([{ empty: false, project_id: PROJECT }])
    expect(onTabs()).toBe(true)
    expect(screen.getByText('Each colony is counted twice', { exact: false })).toBeTruthy()
    cleanup()
    renderProject()
    await settle()
    expect(page()).toBeNull()
  })

  test('"Start empty instead" imports nothing and keeps only what the user wrote', async () => {
    const fake = await open(undefined, fiveFiles())

    await press(START_TEXT.empty)
    await settle()
    expect(asked(fake, 'start.finish')).toMatchObject([{ empty: true }])
    expect(asked(fake, 'backlog.import')).toEqual([])
    expect(onTabs()).toBe(true)
    expect(screen.queryByText('Each colony is counted twice', { exact: false })).toBeNull()
  })

  test('it can be left and taken up again', async () => {
    const fake = await open()

    cleanup()
    renderProject()
    await settle()
    expect(page()).toBeTruthy()
    expect(asked(fake, 'start.finish')).toEqual([])
  })

  test('one that was finished in another window opens the project', async () => {
    const fake = await open(undefined, [], one => (one.draft = draftOf({ state: 'reading' })))

    fake.contents = null
    await act(async () => connectionIs({ state: 'paused' }))
    await settle()
    expect(page()).toBeNull()
    expect(onTabs()).toBe(true)
  })

  test('a refusal is said, and the page stays', async () => {
    await open(undefined, fiveFiles(), fake => {
      const others = fake.request.getMockImplementation()!
      fake.request.mockImplementation(async (method, params) => {
        if (method.endsWith('backlog.import')) {
          throw refusedBy('bad_input: The folder is gone.')
        }

        return others(method, params)
      })
    })

    await press(START_TEXT.open)
    await waitFor(() => expect(screen.getByText(START_TEXT.notDone('The folder is gone.'))).toBeTruthy())
    expect(page()).toBeTruthy()
    expect(button(START_TEXT.open).disabled).toBe(false)
  })
})
