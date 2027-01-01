// F39 slice 12: the Files tab with row F39e. One list of all places in three groups, a filter that leaves one, a search,
// where the code stands in git, a place that is not connected with its last list and its date, a place that fails while
// the others work, a folder too large to list, a file that may hold a secret, and the old list with the row off.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { PROJECT_PAGE } from '../folders/project-layout'

import { projectPagePath } from './address'
import type { FileRow, GitBeside } from './file-store'
import { asOf, besideWords, FILE_TEXT, moment, ruleWords, shownName, sizeWords } from './file-words'
import { at, fakeFiles, type FakeFiles, fileRow, folderRow, forgetFiles, MONDAY, NOW } from './files-fixture'
import type { Location } from './locations'
import { fakeLocations, GIT, homeFolder, location, onHpc, setUpElsewhere } from './locations-fixture'
import { asked, connectionIs, type FakeAthena, fakeAthena, PROJECT, renderProject, settle, setUpProject } from './work-fixture'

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

const ROWS = { F19: 'on', F20: 'on', F28: 'on', F39: 'on', F39e: 'on' } as const

const HOME = homeFolder({ git: GIT, is_main: false, same_as: null })
const CLUSTER = onHpc({ same_as: 'l_home' })
const WORKBENCH = location({ id: 'l_exp', label: 'Cohort counts', path: 'prj_7', place: 'expedition' })

const beside = (over: Partial<GitBeside> = {}): GitBeside => ({
  ahead: 0,
  behind: 1,
  branch: 'main',
  location_id: 'l_home',
  main_branch: 'main',
  state: 'behind',
  ...over
})

const copy = (location_id: string, changed: null | number = null) => ({
  branch: 'main',
  changed,
  committed_at: MONDAY,
  head: GIT.head,
  location_id
})

const code = (compared: GitBeside[] = [beside()]): FileRow =>
  folderRow('cohort', [at(HOME), at(CLUSTER)], {
    git: { compared, copies: [copy('l_home', 2), copy('l_hpc')], remote: true },
    group: 'code',
    id: 'l_home:repository:',
    kind: 'repository',
    whole_place: true
  })

const everywhere = (): FileRow[] => [
  code(),
  folderRow('reads', [at(CLUSTER, 'reads')], { group: 'data' }),
  fileRow('plan.pdf', [at(HOME, 'plan.pdf')]),
  fileRow('figure.png', [at(HOME, 'figure.png'), at(CLUSTER, 'figure.png')]),
  fileRow('map.pdf', [at(WORKBENCH, 'map.pdf')])
]

let restore = () => {}
let tidy: (() => void)[] = []
let fake: FakeAthena
const opened = vi.fn()

function withFiles(rows: FileRow[], locations: Location[] = [HOME, CLUSTER, WORKBENCH]): FakeFiles {
  const files = fakeFiles(locations, rows)
  const places = fakeLocations(locations)

  fake = fakeAthena(activeGateway, [])
  const others = fake.request.getMockImplementation()!

  fake.request.mockImplementation(
    async (method, params) => files.request(method, params) ?? places.request(method, params) ?? others(method, params)
  )
  Object.assign(fake.projects, places.main, files.main)

  return files
}

const openFiles = () => renderProject(undefined, projectPagePath(PROJECT, 'files'))
const list = () => within(screen.getByTestId('athena-all-files'))
const names = () => screen.queryAllByTestId('athena-project-file').map(row => within(row).getByRole('rowheader').querySelector('button, span')!.textContent)
const row = (name: string) => within(screen.getAllByTestId('athena-project-file').find(one => one.textContent?.includes(name))!)
const filter = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: FILE_TEXT.filter })).getByRole('button', { name }))
const notices = () => screen.queryAllByTestId('athena-files-notice').map(notice => notice.textContent)

const openMenu = async (name: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name: FILE_TEXT.optionsOf(name) }), { key: 'Enter' })

  return (await screen.findAllByRole('menuitem')).map(item => item.textContent)
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = [setUpProject(), setUpElsewhere(), forgetFiles]
  restore = applyFoldersConfig(ROWS)
  Object.assign(window, { hermesDesktop: { ...window.hermesDesktop, openExternal: opened } })
})

afterEach(() => {
  cleanup()
  restore()
  tidy.forEach(step => step())
  vi.clearAllMocks()
})

describe('the list', () => {
  test('has the files of all places in three groups, and one in two places is one row', async () => {
    withFiles(everywhere())
    openFiles()

    expect((await screen.findAllByRole('table')).map(table => table.getAttribute('aria-labelledby') && globalThis.document.getElementById(table.getAttribute('aria-labelledby')!)!.textContent)).toEqual([
      'Code',
      'Data',
      'Documents and results'
    ])
    expect(names()).toEqual(['cohort', 'reads', 'plan.pdf', 'figure.png', 'map.pdf'])
    expect(row('figure.png').getAllByText('HPC and this computer')).toBeTruthy()
    expect(row('figure.png').getAllByText('2.0 KB')).toBeTruthy()
    expect(row('map.pdf').getByText('Stays there. Athena reads it on Expedition.')).toBeTruthy()
    expect(await list().findByRole('heading', { name: FILE_TEXT.places })).toBeTruthy()
    expect(list().getByText('Code moves through git only.', { exact: false })).toBeTruthy()
    await settle()
  })

  test('the filter leaves one place, and what is in two is under both', async () => {
    withFiles(everywhere())
    openFiles()
    await screen.findByText('plan.pdf')

    filter('HPC')
    expect(names()).toEqual(['cohort', 'reads', 'figure.png'])
    filter('This computer')
    expect(names()).toEqual(['cohort', 'plan.pdf', 'figure.png'])
    filter('Expedition')
    expect(names()).toEqual(['map.pdf'])
    await settle()
  })

  test('Find asks for all files, says of what folder one is, and goes with Escape', async () => {
    const files = withFiles(everywhere())

    files.inside['l_hpc:folder:reads'] = [fileRow('s-07.bam', [at(CLUSTER, 'reads/s-07.bam')], { group: 'data', within: 'reads' })]
    openFiles()
    await screen.findByText('plan.pdf')

    const field = screen.getByRole('searchbox', { name: 'Find' })

    fireEvent.change(field, { target: { value: 's-07' } })
    expect(await screen.findByText('in reads')).toBeTruthy()
    expect(names()).toEqual(['s-07.bam'])
    fireEvent.change(field, { target: { value: 'nowhere' } })
    expect(await screen.findByText(FILE_TEXT.nothingFound('nowhere'))).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    await waitFor(() => expect(names()).toHaveLength(5))
    await settle()
  })

  test('a folder opens in its place', async () => {
    const files = withFiles(everywhere())

    files.inside['l_hpc:folder:reads'] = [fileRow('a/s-07.bam', [at(CLUSTER, 'reads/a/s-07.bam')], { within: 'reads' })]
    openFiles()

    const name = await screen.findByRole('button', { name: 'reads' })

    fireEvent.click(name)
    expect(name.getAttribute('aria-expanded')).toBe('true')
    expect(await screen.findByText('a/s-07.bam')).toBeTruthy()
    await settle()
  })

  test('a project with no file says so', async () => {
    withFiles([], [homeFolder()])
    openFiles()
    expect(await screen.findByText(FILE_TEXT.empty)).toBeTruthy()
    // One place: there is nothing to choose from.
    expect(screen.queryByRole('group', { name: FILE_TEXT.filter })).toBeNull()
  })

  test('with row F39e off it is the list of the project’s own folder, and nothing is asked of the others', async () => {
    restore()
    restore = applyFoldersConfig({ ...ROWS, F39e: 'off' })

    const files = withFiles(everywhere())

    openFiles()
    expect(await screen.findByRole('heading', { name: PROJECT_PAGE.files })).toBeTruthy()
    await settle()
    expect(screen.queryByTestId('athena-all-files')).toBeNull()
    expect(files.main.listHpcFiles).not.toHaveBeenCalled()
    expect(['files.list', 'files.look', 'files.keep'].flatMap(call => asked(fake, call))).toEqual([])
  })
})

describe('what each place says', () => {
  test('each is asked once when the tab opens, with the commits of the other copies, and again with Refresh', async () => {
    const files = withFiles(everywhere())

    files.places[1]!.commits = [GIT.head]
    openFiles()
    await waitFor(() => expect(asked(fake, 'files.keep')).toHaveLength(2))
    await settle()
    expect(asked(fake, 'files.look')).toHaveLength(1)
    expect(files.main.listHpcFiles.mock.calls).toEqual([[{ again: false, commits: [GIT.head], path: CLUSTER.path }]])

    fireEvent.click(screen.getByRole('button', { name: FILE_TEXT.refresh }))
    await waitFor(() => expect(files.main.listHpcFiles).toHaveBeenLastCalledWith(expect.objectContaining({ again: true })))
    await waitFor(() => expect(screen.getByRole('button', { name: FILE_TEXT.refresh })).toHaveProperty('disabled', false))
  })

  test('a place listed a short while ago is left as it is', async () => {
    const files = withFiles(everywhere())

    files.main.listHpcFiles.mockResolvedValue({ status: 'recent' })
    openFiles()
    await waitFor(() => expect(asked(fake, 'files.keep')).toHaveLength(1))
    await settle()
    expect(notices()).toEqual([])
  })

  test('one that is not connected is not asked, and its files are there with the date of its last list', async () => {
    connectionIs({ state: 'not_connected' } as never)

    const files = withFiles(everywhere())

    files.places[1]!.listed_at = MONDAY
    files.rows = files.rows.map(one => ({
      ...one,
      at: one.at.map(where => (where.place === 'hpc' ? { ...where, listed_at: MONDAY } : where))
    }))
    openFiles()

    expect((await screen.findByTestId('athena-files-notice')).textContent).toBe(
      'HPC is not connected. Its files are shown as of Monday 14:10.Connect'
    )
    expect(row('reads').getAllByText('As of Monday 14:10')).toBeTruthy()
    expect(row('plan.pdf').queryByText('As of', { exact: false })).toBeNull()
    await settle()
    expect(files.main.listHpcFiles).not.toHaveBeenCalled()

    // It is asked as soon as it is connected.
    act(() => connectionIs({ state: 'connected' }))
    await waitFor(() => expect(files.main.listHpcFiles).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(notices()).toEqual([]))
    await settle()
  })

  test('one that fails says why, and the other two are listed', async () => {
    const files = withFiles(everywhere())

    files.places[1]!.listed_at = null
    files.main.listHpcFiles.mockResolvedValue({ status: 'trouble', trouble: 'timed_out' })
    openFiles()

    await waitFor(() =>
      expect(notices()).toEqual(['cohort on the HPC took too long to answer. It has not been listed yet.'])
    )
    expect(names()).toContain('plan.pdf')
    expect(asked(fake, 'files.keep')).toContainEqual(
      expect.objectContaining({ files: [], location_id: 'l_exp' })
    )
    await settle()
  })

  test('one with too many files says that this is the first part', async () => {
    const files = withFiles(everywhere())

    files.places[1]!.names = 5000
    files.main.listHpcFiles.mockResolvedValue({ files: [], git: null, more: 'names', status: 'listed' })
    openFiles()

    await waitFor(() =>
      expect(notices()).toEqual([
        'cohort on the HPC has more files than Athena lists. This is the first part: 5,000 names.'
      ])
    )
    await settle()
  })
})

describe('what can be done with a row', () => {
  test('a file that may hold a secret has no Open, no menu and no size', async () => {
    withFiles([fileRow('.env', [at(HOME, '.env')], { group: 'code', secret: true, size: null }), fileRow('plan.pdf', [at(HOME, 'plan.pdf')])])
    openFiles()
    await screen.findByText('.env')

    expect(row('.env').queryAllByRole('button')).toEqual([])
    expect(row('.env').getByText('May hold passwords or keys. Athena does not open it.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: FILE_TEXT.openFile('.env') })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: FILE_TEXT.openFile('plan.pdf') }))
    expect(opened).toHaveBeenCalledWith(`${HOME.path}/plan.pdf`)
    await settle()
  })

  test('a drawing that opens in the browser is only shown in its folder', async () => {
    withFiles([fileRow('ages.svg', [at(HOME, 'ages.svg')]), fileRow('ages.html', [at(HOME, 'ages.html')])])
    openFiles()
    await screen.findByText('ages.svg')
    expect(await openMenu('ages.svg')).toEqual([FILE_TEXT.reveal])
    expect(screen.queryByRole('button', { name: FILE_TEXT.openFile('ages.svg') })).toBeNull()
    await settle()
  })

  test('a script is shown in its folder and not opened; a file on Expedition has no menu', async () => {
    withFiles([fileRow('run.command', [at(HOME, 'run.command')]), fileRow('far.pdf', [at(WORKBENCH, 'far.pdf')])])
    openFiles()
    await screen.findByText('run.command')
    expect(row('far.pdf').queryAllByRole('button')).toEqual([])
    expect(await openMenu('run.command')).toEqual([FILE_TEXT.reveal])
    await settle()
  })

  test('code that is not in git names its main copy, and Set up git only explains', async () => {
    withFiles([folderRow('tool', [at(HOME), at(CLUSTER)], { group: 'code', whole_place: true })])
    openFiles()

    expect(
      await screen.findByText('Not in git. The copy on the HPC is the main one. The other is a copy, read only.')
    ).toBeTruthy()

    await settle()
    const before = fake.request.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: FILE_TEXT.gitSetUp }))

    const dialog = within(await screen.findByRole('dialog', { name: FILE_TEXT.gitSetUp }))

    expect(dialog.getByText('git clone', { exact: false })).toBeTruthy()
    fireEvent.click(dialog.getAllByRole('button', { name: 'Close' })[0]!)
    expect(fake.request.mock.calls).toHaveLength(before)
  })

  test('a scratch folder that a ticket needs is a warning in words', async () => {
    withFiles([
      folderRow('matches', [at(CLUSTER, 'matches', { scratch: true })], { group: 'data', needed_by: [{ id: 'w_1', title: 'Fit it again' }] }),
      folderRow('old', [at(CLUSTER, 'old', { scratch: true })], { group: 'data' })
    ])
    openFiles()
    expect(await screen.findByText('Scratch may be cleared, and a ticket needs this.')).toBeTruthy()
    expect(screen.getByText(FILE_TEXT.neededBy(['Fit it again']))).toBeTruthy()
    expect(row('old').getByText('Scratch may be cleared.')).toBeTruthy()
    expect(row('old').getAllByText('HPC, scratch')).toBeTruthy()
    await settle()
  })
})

describe('the words', () => {
  test('where two copies stand is told of the one on this computer', () => {
    const here = beside({ location_id: 'l_home' })
    const there = beside({ location_id: 'l_hpc' })
    /** The copy on the cluster is the main one. */
    const cluster = code()
    const laptop = { ...code(), at: [at({ ...HOME, is_main: true }), at({ ...CLUSTER, is_main: false })] }

    for (const [row, given, words] of [
      [cluster, { ...here, state: 'same' }, 'Both copies match.'],
      [cluster, here, 'The copy on this computer is 1 commit behind.'],
      [cluster, { ...here, ahead: 2, behind: 0, state: 'ahead' }, 'The copy on this computer is 2 commits ahead.'],
      [cluster, { ...here, ahead: 2, behind: 1, state: 'both' }, 'The copy on this computer is 2 commits ahead and 1 commit behind.'],
      [cluster, { ...here, ahead: null, behind: null, state: 'both' }, 'Each copy has commits the other does not.'],
      [cluster, { ...here, branch: 'try', state: 'branches' }, 'The copy on this computer is on branch try, the other one on main.'],
      [cluster, { ...here, state: 'unknown' }, 'Athena cannot tell which copy is newer.'],
      [laptop, { ...there, ahead: 1, behind: 0, state: 'ahead' }, 'The copy on this computer is 1 commit behind.'],
      [laptop, { ...there, branch: 'try', state: 'branches' }, 'The copy on this computer is on branch main, the other one on try.']
    ] as [FileRow, GitBeside, string][]) {
      expect(besideWords(row, given)).toBe(words)
    }
  })

  test('a detached copy, what changed since, and code without a remote', async () => {
    const loose = code()

    loose.git = { compared: [], copies: [{ ...copy('l_home', 1), branch: '' }], remote: false }
    withFiles([loose])
    openFiles()
    expect(await screen.findByText('Git repository without a remote, so Athena cannot find its other copies.')).toBeTruthy()
    expect(screen.getByText('This computer: on no branch, last commit Monday 14:10, 1 file changed since')).toBeTruthy()
    await settle()
  })

  test('when, how large, and names that hide something', () => {
    expect([moment(NOW, NOW), asOf(MONDAY, NOW), moment(new Date(2026, 9, 31, 9).getTime() / 1000, NOW)]).toEqual([
      'today 09:00',
      'As of Monday 14:10',
      '31 October 09:00'
    ])
    expect(
      [
        { count: 1, size: null },
        { count: 5000, more: true, size: null },
        { count: 0, size: null },
        { count: 0, more: true, size: null },
        { count: 10, size: 9000, what: 'tickets' as const }
      ].map(over => sizeWords(folderRow('x', [at(HOME)], over)))
    ).toEqual(['1 file', 'More than 5,000 files', 'Empty', '', '10 files'])
    expect(shownName('a\nb\u202efdp.exe')).toBe('a\ufffdb\ufffdfdp.exe')
    expect(ruleWords('hpc')[0]).toBe('Code moves through git only. The HPC copy is the main one.')
    expect(ruleWords(null)[0]).toBe('Code moves through git only.')
  })
})
