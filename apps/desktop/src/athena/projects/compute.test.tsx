// F39 slice 05: the Compute tab and the setting at the top right of each tab. The table of jobs, the places with data,
// each rule at each level, a choice that main takes or refuses, a level an admin took away, and nothing of it while the
// project's page is as it was before.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { PROJECT_LEVELS, PROJECT_RULES, projectAnswer, type ProjectLevel } from '../../../electron/athena/project-rule-types'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $hpcJobsView, resetHpcJobsView } from '../managed/hpc-jobs-view'
import { hpcFixtureJob } from '../managed/hpc-view-fixture'

import { projectPagePath } from './address'
import { COMPUTE_TAB } from './compute'
import { ACTION_WORDS, answerWords, COMPUTE_TEXT, LEVEL_WORDS, levelSentence } from './compute-words'
import { LEVEL_PROBLEM } from './level-problem'
import { type Location } from './locations'
import { GIT, homeFolder, onHpc, setUpElsewhere } from './locations-fixture'
import { PROJECT_LEVEL_LINK, ProjectHeader } from './project-header'
import { connectionIs, type FakeAthena, fakeAthena, outOfMemory, PROJECT, PROJECT_NAME, proposed, renderProject, settle, setUpProject, working } from './work-fixture'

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

const ROWS = { F19: 'on', F20: 'on', F28: 'on', F39: 'on' } as const

let restore = () => {}
let tidy: (() => void)[] = []

const withPlaces = (fake: FakeAthena, locations: Location[]) => {
  const others = fake.request.getMockImplementation()!
  fake.request.mockImplementation(async (method, params) =>
    method === 'plugin.athena_projects.location.list' ? { locations, project_id: PROJECT } : others(method, params)
  )
}

async function open(items = [outOfMemory()], set: (fake: FakeAthena) => void = () => {}): Promise<FakeAthena> {
  const fake = fakeAthena(activeGateway, items)
  set(fake)
  renderProject(undefined, projectPagePath(PROJECT, COMPUTE_TAB))
  await settle()

  return fake
}

const levels = () => within(screen.getByRole('group', { name: COMPUTE_TEXT.levels }))
const levelButton = (level: ProjectLevel) => levels().getByRole('button', { name: new RegExp(`^${LEVEL_WORDS[level]}`) })
const chosen = () => levels().getAllByRole('button', { pressed: true }).map(({ textContent }) => textContent)
const link = () => screen.queryByRole('link', { name: /^Athena .*Open what it may do here$/ })

/** What the tab says of each thing Athena does. */
const rules = () =>
  Object.fromEntries(
    [...screen.getByTestId('athena-project-rules').children].map(row => [
      row.getAttribute('data-action'),
      [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]
    ])
  )

const tableRows = () =>
  screen.queryAllByTestId('athena-project-job').map(row => [...row.children].map(({ textContent }) => textContent))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = [setUpProject(), setUpElsewhere(), resetHpcJobsView]
  restore = applyFoldersConfig(ROWS)
})

afterEach(() => {
  cleanup()
  restore()
  tidy.forEach(undo => undo())
  vi.clearAllMocks()
})

describe('what Athena may do here', () => {
  test.each(PROJECT_LEVELS)('at %s each row says what main’s table says', async level => {
    await open([], fake => void (fake.level = { level, off: {} }))

    expect(chosen()).toEqual([LEVEL_WORDS[level]])
    expect(rules()).toEqual(
      Object.fromEntries(
        PROJECT_RULES.map(({ action }) => [action, [ACTION_WORDS[action], answerWords(action, projectAnswer(level, action))]])
      )
    )
    // No level holds hospital data back, so the row only says the rule, and the line below says who keeps it.
    expect(rules().outside?.[1]).toBe('Not allowed')
    expect(screen.getByText(COMPUTE_TEXT.hospital).textContent).toMatch(/your administrator allows.*not by this setting/)
    expect(screen.getByText(COMPUTE_TEXT.kept)).toBeTruthy()
    expect(screen.getByText(COMPUTE_TEXT.stop)).toBeTruthy()
    // "Never" does not take the user's own Submit away, and only that level needs to say so.
    expect(screen.queryByText(COMPUTE_TEXT.submitYourself) !== null).toBe(level === 'suggests')
  })

  test('a choice changes the rules and the setting at the top, when main took it', async () => {
    const fake = await open()
    expect(chosen()).toEqual(['Prepares, then asks'])
    expect(rules().small_job?.[1]).toBe('Asks you')

    await act(async () => void fireEvent.click(levelButton('suggests')))
    expect(fake.projects.setLevel).toHaveBeenCalledWith({ level: 'suggests', project: PROJECT })
    expect(chosen()).toEqual(['Only suggests'])
    expect(rules().small_job?.[1]).toBe('Never')
    expect(link()?.textContent).toBe('Athena only suggests')
  })

  test('a choice main could not keep changes nothing, and says so', async () => {
    const fake = await open()
    fake.projects.setLevel.mockResolvedValueOnce({ status: 'not_saved' })
    await act(async () => void fireEvent.click(levelButton('suggests')))

    expect(screen.getByRole('alert').textContent).toBe(COMPUTE_TEXT.notSaved)
    expect(chosen()).toEqual(['Prepares, then asks'])
  })

  test('"Runs small jobs" is shown as not yet, and a click on it asks main for nothing', async () => {
    const fake = await open()
    const small = levelButton('small')

    expect(small.textContent).toBe('Runs small jobs(not yet)')
    expect(small.getAttribute('aria-disabled')).toBe('true')
    expect(globalThis.document.getElementById(small.getAttribute('aria-describedby')!)?.textContent).toBe(COMPUTE_TEXT.notYetHint)
    fireEvent.click(small)
    expect(fake.projects.setLevel).not.toHaveBeenCalled()
    expect(screen.queryByTestId('athena-project-admin-limit')).toBeNull()
  })

  test('a level above the admin’s highest is off and says who decided', async () => {
    const fake = await open([], fake => void (fake.level = { level: 'asks', off: { small: 'admin' } }))

    expect(levelButton('small').getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByTestId('athena-project-admin-limit').textContent).toBe(
      'Your administrator set the highest level to “Prepares, then asks”, for every project.'
    )
    fireEvent.click(levelButton('small'))
    expect(fake.projects.setLevel).not.toHaveBeenCalled()

    // An admin lowers it while the tab is open.
    fake.level = { level: 'suggests', off: { asks: 'admin', small: 'admin' } }
    await act(async () => fake.levelChanged())
    expect(chosen()).toEqual(['Only suggests'])
    expect(levelButton('asks').getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByTestId('athena-project-admin-limit').textContent).toContain('“Only suggests”')
  })

  test('a level that is not what the user chose says so, until the user chooses one, also the same', async () => {
    const problem = () => screen.queryByTestId('athena-project-level-problem')?.textContent
    const fake = await open([], fake => void (fake.level = { level: 'suggests', off: {}, problem: 'unreadable' }))

    expect(problem()).toBe(LEVEL_PROBLEM.unreadable)
    fake.level = { level: 'suggests', off: {}, problem: 'changed' }
    await act(async () => fake.levelChanged())
    expect(problem()).toBe(LEVEL_PROBLEM.changed)

    await act(async () => void fireEvent.click(levelButton('suggests')))
    expect(fake.projects.setLevel).toHaveBeenCalledWith({ level: 'suggests', project: PROJECT })
    expect(problem()).toBeUndefined()

    // With nothing to settle the chosen level is no choice.
    await act(async () => void fireEvent.click(levelButton('suggests')))
    expect(fake.projects.setLevel).toHaveBeenCalledTimes(1)
  })

  test('while main does not say the level, the tab says what holds, and the setting is not at the top', async () => {
    const fake = await open([], fake => void (fake.level.refuses = { status: 'unknown_project' }))

    expect(screen.getByRole('alert').textContent).toBe(COMPUTE_TEXT.levelFailed)
    expect(link()).toBeNull()

    delete fake.level.refuses
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: COMPUTE_TEXT.tryAgain })))
    expect(chosen()).toEqual(['Prepares, then asks'])
  })
})

describe('the setting at the top right', () => {
  test('is on every tab and opens Compute', async () => {
    fakeAthena(activeGateway, [])

    for (const tab of ['overview', 'backlog', 'chats', 'files']) {
      renderProject(undefined, projectPagePath(PROJECT, tab))
      await settle()
      expect(link()?.textContent).toBe('Athena prepares, then asks')
      fireEvent.click(link()!)
      expect(screen.getByTestId('address').textContent).toBe(`?id=${PROJECT}&tab=compute`)
      expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Compute')
      await settle()
      cleanup()
    }
  })

  test('is above an open chat too', async () => {
    fakeAthena(activeGateway, [])
    const onOpen = vi.fn()
    render(<ProjectHeader active="chats" name={PROJECT_NAME} onOpen={onOpen} projectId={PROJECT} />)

    fireEvent.click(await screen.findByRole('link', { name: PROJECT_LEVEL_LINK(levelSentence('asks')) }))
    expect(onOpen).toHaveBeenCalledWith(COMPUTE_TAB)
  })
})

describe('the jobs', () => {
  test('each has its five columns, and its name opens the ticket', async () => {
    await open([outOfMemory(), working(), proposed()])

    expect(screen.getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual(COMPUTE_TEXT.columns)
    expect(tableRows()).toEqual([
      ['count.sh', 'HPC', 'Waiting in the queue', '8 hours, no GPU', 'It ends, and you look at it'],
      ['align.sh', 'HPC', 'Stopped, out of memory', '2 hours, no GPU', 'You choose a fix'],
      ['fit.sh', 'HPC', 'Planned', '6 hours, no GPU', 'You start it, or close it']
    ])

    fireEvent.click(screen.getByRole('button', { name: 'fit.sh' }))
    expect(screen.getByTestId('address').textContent).toBe(`?id=${PROJECT}&item=w_proposed&tab=compute`)
    await settle()
  })

  test('without any the tab says so', async () => {
    await open([])
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(COMPUTE_TEXT.jobsNone)).toBeTruthy()
  })

  test('one started by hand in the project’s folder on the HPC is marked so', async () => {
    const fake = await open([], fake => {
      withPlaces(fake, [homeFolder(), onHpc()])
      fake.inFolders = { jobs: ['4400'], status: 'ok' }
    })

    act(() =>
      $hpcJobsView.set({
        ...$hpcJobsView.get(),
        at: 1,
        failure: null,
        jobs: [
          hpcFixtureJob('4400', { athena: false, chat: null, name: 'by-hand', timeLimit: '4:00:00' }),
          hpcFixtureJob('4401', { athena: false, chat: null, name: 'elsewhere' })
        ]
      })
    )
    await waitFor(() => expect(tableRows()).toHaveLength(1))
    expect(tableRows()[0]![0]).toBe('by-handStarted by hand, job 4400')
    expect(fake.projects.folderJobs).toHaveBeenLastCalledWith({ folders: [onHpc().path] })
  })

  test('the connections are named beside the title', async () => {
    connectionIs({ username: 'researcher1' })
    await open([])
    expect(screen.getByTestId('athena-project-jobs').textContent).toContain(
      'HPC connected as researcher1. Expedition connected, read only.'
    )
  })
})

describe('the data this project uses', () => {
  test('are the places the user connected, not the project’s own folder', async () => {
    await open([], fake => withPlaces(fake, [homeFolder(), onHpc({ holds: 'data', label: 'Raw reads' })]))

    const places = screen.getAllByTestId('athena-project-data')
    expect(places).toHaveLength(1)
    expect(places[0]!.textContent).toContain('Raw reads')
    expect(places[0]!.textContent).toContain(`HPC. Data · Git repository, branch ${GIT.branch}`)
  })

  test('with none the tab says so, and "Connect more" opens the project’s settings', async () => {
    await open([], fake => withPlaces(fake, [homeFolder()]))
    expect(screen.getByText(COMPUTE_TEXT.dataNone)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: COMPUTE_TEXT.connectMore }))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}&settings=1`)
  })
})

test.each([
  ['row F39', { F39: 'off' }],
  ['the look', { F37: 'off' }],
  ['the folders', { F18: 'off' }]
] as const)('with %s off there is no tab and no setting, and main is asked for no level', async (_name, off) => {
  restore()
  restore = applyFoldersConfig({ ...ROWS, ...off })
  const fake = await open()

  expect(screen.queryByRole('tab')).toBeNull()
  expect(link()).toBeNull()
  expect(screen.queryByTestId('athena-project-autonomy')).toBeNull()
  expect(fake.projects.level).not.toHaveBeenCalled()
})
