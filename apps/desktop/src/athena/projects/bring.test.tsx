// F39 slice 13 on the Files tab with row F39e: Pull and what it says after, one that is refused with the file's name, a
// clone, Copy here with its questions, results that did not come by themselves, a move out of scratch, the drop area with
// each suggestion, the rules and a folder that is synced. Main's part is a stand-in (bring-fixture.ts).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ConfirmHost } from '@/components/confirm-host'
import { I18nProvider } from '@/i18n'
import { $confirmRequest } from '@/store/confirm'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { MeasuredFile } from '../../../electron/athena/project-bring-types'
import { applyFoldersConfig } from '../folders/folders-fixture'

import { projectPagePath } from './address'
import { suggest, suggestions } from './bring-drop'
import { DROP_BOX } from './bring-drop-box'
import { dropped, type FakeBring, fakeBring, forgetBrought, moveOf, resultsOf } from './bring-fixture'
import { BRING_TEXT, CLONE_TEXT, MOVE_TEXT, pullSaid, RULES_TEXT } from './bring-words'
import type { FileRow } from './file-store'
import { FILE_TEXT } from './file-words'
import { at, fakeFiles, type FakeFiles, fileRow, folderRow, forgetFiles, MONDAY } from './files-fixture'
import { LOCATION_TEXT } from './location-words'
import type { Location } from './locations'
import { type FakeLocations, fakeLocations, GIT, homeFolder, location, onHpc, setUpElsewhere } from './locations-fixture'
import { asked, type FakeAthena, fakeAthena, PROJECT, renderProject, settle, setUpProject } from './work-fixture'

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

vi.mock('./new-chat', () => ({ newProjectChat: vi.fn(async () => undefined) }))

const { activeGateway } = await import('@/store/gateway')
const { newProjectChat } = await import('./new-chat')

const ROWS = { F19: 'on', F20: 'on', F28: 'on', F39: 'on', F39e: 'on' } as const
const MB = 1024 ** 2

const HOME = homeFolder({ git: GIT, is_main: false })
const CLUSTER = onHpc({ same_as: 'l_home' })
const SCRATCH = location({ id: 'l_scratch', is_main: false, path: '/hpf/scratch/lab', place: 'hpc' })

const code = (state: 'ahead' | 'behind' | 'both' | 'same' = 'behind'): FileRow =>
  folderRow('cohort', [at(HOME), at(CLUSTER)], {
    git: {
      compared: [{ ahead: state === 'behind' ? 0 : 1, behind: state === 'ahead' ? 0 : 2, branch: 'main', location_id: 'l_home', main_branch: 'main', state }],
      copies: ['l_home', 'l_hpc'].map(location_id => ({ branch: 'main', changed: null, committed_at: MONDAY, head: GIT.head, location_id })),
      remote: true
    },
    group: 'code',
    id: 'l_home:repository:',
    kind: 'repository',
    whole_place: true
  })

const figure = (over: Partial<FileRow> = {}) => fileRow('figure.png', [at(CLUSTER, 'figure.png')], over)
const reads = () => folderRow('reads', [at(SCRATCH, 'reads', { scratch: true })], { group: 'data' })

let restore = () => {}
let tidy: (() => void)[] = []
let fake: FakeAthena
let files: FakeFiles
let places: FakeLocations
let bring: FakeBring
const opened = vi.fn()

function withProject(rows: FileRow[], locations: Location[] = [HOME, CLUSTER, SCRATCH], measured: MeasuredFile[] = []): void {
  files = fakeFiles(locations, rows)
  places = fakeLocations(locations)
  bring = fakeBring(measured)
  fake = fakeAthena(activeGateway, [])

  const mock = fake.request.getMockImplementation()!

  const others: typeof mock = async (method, params) =>
    method === 'folders.files.add'
      ? { ...((await mock('folders.files.list', params)) as object), added: [], failed: [] }
      : mock(method, params)

  fake.request.mockImplementation(
    async (method, params) => files.request(method, params) ?? places.request(method, params) ?? others(method, params)
  )
  Object.assign(fake.projects, places.main, files.main, bring.main)
}

const openFiles = async () => {
  renderProject(undefined, projectPagePath(PROJECT, 'files'))
  render(
    <I18nProvider configClient={null} initialLocale="en">
      <ConfirmHost />
    </I18nProvider>
  )
  await screen.findByTestId('athena-all-files')
  await settle()
}

const row = (name: string) => within(screen.getAllByTestId('athena-project-file').find(one => one.textContent?.includes(name))!)
const button = (name: string) => screen.getByRole('button', { name })
const press = (name: string) => fireEvent.click(button(name))
const answer = async (name: string) => fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name }))

const openMenu = async (name: string) => {
  fireEvent.keyDown(button(name), { key: 'Enter' })

  return screen.findAllByRole('menuitem')
}

const drop = async () => {
  fireEvent.drop(button('browse'), { dataTransfer: { files: [new File([''], 'x')], getData: () => '', types: ['Files'] } })
  await settle()
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = [setUpProject(), setUpElsewhere(), forgetFiles, forgetBrought]
  restore = applyFoldersConfig(ROWS)
  Object.assign(window, { hermesDesktop: { ...window.hermesDesktop, getPathForFile: () => '/Users/someone/Downloads/x', openExternal: opened } })
})

afterEach(() => {
  cleanup()
  $confirmRequest.set(null)
  restore()
  tidy.forEach(step => step())
  vi.clearAllMocks()
})

describe('Pull', () => {
  test('is on the copy that is behind; after it both match and the button is gone', async () => {
    withProject([code()])
    await openFiles()
    expect(screen.getByText('Same git repository. The copy on this computer is 2 commits behind.')).toBeTruthy()

    bring.main.pull.mockImplementation(async () => {
      files.rows = [code('same')]
      bring.tell()

      return { commits: 2, status: 'pulled' }
    })
    press('Pull')
    expect(bring.main.pull.mock.calls).toEqual([[{ location: 'l_home', project: PROJECT }]])
    expect(await screen.findByText('Same git repository. Both copies match.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pull' })).toBeNull())
    expect(screen.getByText('Pulled 2 commits.')).toBeTruthy()
  })

  test('that is refused names the file, and offers a chat in the copy here', async () => {
    withProject([code()])
    bring.main.pull.mockResolvedValue({ files: ['src/fit.py', 'run.sh'], more: 3, status: 'stopped', why: 'changed_files' })
    await openFiles()
    press('Pull')

    const said = await screen.findByText(
      'Not pulled: these files have changes that are not committed: src/fit.py, run.sh and 3 more. Commit the changes or put them back first.'
    )

    expect(said.getAttribute('role')).toBe('status')
    press(BRING_TEXT.openChat)
    expect(newProjectChat).toHaveBeenCalledWith(HOME.path)
  })

  test('says that nothing was changed only when that is so', () => {
    const said = (more: object) => pullSaid({ status: 'stopped', why: 'timed_out', ...more })

    expect(said({})).toEqual({ chat: false, text: 'It took too long. Nothing was changed.', tone: 'bad' })
    expect(pullSaid({ status: 'stopped', why: 'failed' }).text).toBe('Git could not pull. Nothing was changed.')
    expect(said({ changed: 'some', files: ['README.md', 'run.sh'] })).toEqual({
      chat: true,
      text: 'It took too long. The version is the one of before, but these files are not as they were: README.md and run.sh. Each is the new version, or what was saved in it meanwhile. Look at them before you go on.',
      tone: 'bad'
    })
    expect(said({ changed: 'unknown' }).text).toContain('could not see what is there now')
    expect(pullSaid({ changed: 'unknown', status: 'stopped', why: 'not_connected' }).text).toContain('It may have finished there.')
    expect(pullSaid({ files: ['core.sshcommand'], status: 'stopped', why: 'programs' }).text).toBe(
      'Not pulled: settings of this repository make git run other programs or go to another server (core.sshcommand). Pull it in a terminal if you trust them.'
    )
  })

  test('is on the HPC when the main copy is the one behind, and what is not pushed is said', async () => {
    withProject([code('ahead')])
    bring.main.pull.mockResolvedValue({ status: 'nothing_newer' })
    await openFiles()
    press('Pull on the HPC')
    expect(bring.main.pull).toHaveBeenCalledWith({ location: 'l_hpc', project: PROJECT })
    expect(await screen.findByText('What the other copy has more is not pushed yet.', { exact: false })).toBeTruthy()
  })

  test('is not offered where each copy has its own commits: a chat is; the menu has it for each copy', async () => {
    withProject([code('both')])
    await openFiles()
    expect(screen.queryByRole('button', { name: /^Pull/ })).toBeNull()
    press(BRING_TEXT.openChat)
    expect(newProjectChat).toHaveBeenCalledWith(HOME.path)

    const items = await openMenu(FILE_TEXT.optionsOf('cohort'))

    expect(items.map(item => item.textContent)).toEqual([FILE_TEXT.reveal, BRING_TEXT.pullHere, 'Pull on the HPC'])
  })
})

describe('Copy here', () => {
  test('brings a document of the HPC; then it opens from this computer, with the HPC away', async () => {
    withProject([figure({ size: 3 * MB })])
    bring.results.runs = [resultsOf('l_hpc', [{ path: 'figure.png', size: 3 * MB, wait: null }])]
    await openFiles()
    press(BRING_TEXT.copyHere)
    expect(bring.main.copyHere.mock.calls).toEqual([[{ location: 'l_hpc', path: 'figure.png', project: PROJECT }]])
    files.rows = [figure({ at: [at(CLUSTER, 'figure.png'), at(HOME, 'hpc-results/figure.png')], copied: { files: 1, older: 0 }, size: 3 * MB })]
    act(() => bring.tell())
    expect(await screen.findByText('Made on HPC, copied here to open.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: BRING_TEXT.copyHere })).toBeNull()
    fireEvent.click(button(FILE_TEXT.openFile('figure.png')))
    expect(opened).toHaveBeenCalledWith(`${HOME.path}/hpc-results/figure.png`)
  })

  test('a result over the limit is listed, was not copied, and has the button', async () => {
    withProject([figure({ size: 60 * MB })])
    bring.results.runs = [resultsOf('l_hpc', [{ path: 'figure.png', size: 60 * MB, wait: 'too_large' }])]
    await openFiles()
    expect(row('figure.png').getByText('Not copied here by itself: it is over 50 MB.')).toBeTruthy()
    expect(row('figure.png').getByRole('button', { name: BRING_TEXT.copyHere })).toBeTruthy()
  })

  test('a result inside a folder says so on the folder, and has the button when it is open', async () => {
    const results = folderRow('results', [at(CLUSTER, 'results')], { copied: { files: 2, older: 1 } })

    withProject([results])
    files.inside[results.id] = [fileRow('big.pdf', [at(CLUSTER, 'results/big.pdf')], { size: 60 * MB, within: 'results' })]
    bring.results.runs = [resultsOf('l_hpc', [{ path: 'results/big.pdf', size: 60 * MB, wait: 'too_large' }])]
    await openFiles()
    expect(screen.getByText('2 files of it are copied here to open. 1 of them is older than on the HPC.')).toBeTruthy()
    expect(screen.getByText('1 result in it was not copied here.')).toBeTruthy()
    press('results')
    fireEvent.click(await screen.findByRole('button', { name: BRING_TEXT.copyHere }))
    expect(bring.main.copyHere).toHaveBeenCalledWith({ location: 'l_hpc', path: 'results/big.pdf', project: PROJECT })
    await settle()
  })

  test('asks when another file has the name, and keeps both; no is no', async () => {
    withProject([figure()])
    bring.main.copyHere.mockResolvedValueOnce({ path: '/Users/someone/figure.png', status: 'exists' })
    await openFiles()
    press(BRING_TEXT.copyHere)
    expect(await screen.findByText('“figure.png” is there already')).toBeTruthy()
    await answer(BRING_TEXT.keepBoth)
    await waitFor(() => expect(bring.main.copyHere).toHaveBeenLastCalledWith({ keepBoth: true, location: 'l_hpc', path: 'figure.png', project: PROJECT }))
    await settle()

    bring.main.copyHere.mockResolvedValueOnce({ path: '/Users/someone/figure.png', status: 'exists' })
    press(BRING_TEXT.copyHere)
    await answer('Cancel')
    await settle()
    expect(bring.main.copyHere).toHaveBeenCalledTimes(3)
  })

  test('asks before a copy goes to a folder that is synced, and says why', async () => {
    withProject([figure()])
    bring.main.copyHere.mockResolvedValueOnce({ service: 'OneDrive', status: 'synced' })
    await openFiles()
    press(BRING_TEXT.copyHere)
    expect(await screen.findByText(/OneDrive sends to its servers.*data about patients/)).toBeTruthy()
    await answer('Copy it anyway')
    await waitFor(() => expect(bring.main.copyHere).toHaveBeenLastCalledWith(expect.objectContaining({ synced: true })))
    await settle()
  })

  test('says why it did not come', async () => {
    withProject([figure()])
    bring.main.copyHere.mockResolvedValue({ status: 'problem', why: 'connection_lost' })
    await openFiles()
    press(BRING_TEXT.copyHere)
    expect(await screen.findByText('Not copied: the connection was lost. No part of it was left behind.')).toBeTruthy()
  })

  test('is not there for a name Athena cannot spell, a secret, a file over 100 MB; data has it in the menu', async () => {
    withProject([
      fileRow('a\\xE9.png', [at(CLUSTER, 'a\\xE9.png', { exact: false })]),
      fileRow('.env', [at(CLUSTER, '.env')], { group: 'code', secret: true, size: null }),
      fileRow('huge.pdf', [at(CLUSTER, 'huge.pdf')], { size: 100 * MB + 1 }),
      fileRow('counts.csv', [at(CLUSTER, 'counts.csv')], { group: 'data' })
    ])
    await openFiles()
    expect(screen.queryByRole('button', { name: BRING_TEXT.copyHere })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Options for (?!\/|prj)/ }).map(one => one.getAttribute('aria-label'))).toEqual(
      expect.not.arrayContaining(['huge.pdf', '.env', 'a\\xE9.png'].map(FILE_TEXT.optionsOf))
    )
    expect((await openMenu(FILE_TEXT.optionsOf('counts.csv'))).map(item => item.textContent)).toEqual([BRING_TEXT.copyHere])
  })
})

describe('Move to project space', () => {
  test('says where from, where to and how large first; then that nothing passes through this computer', async () => {
    withProject([reads()])
    await openFiles()
    press(BRING_TEXT.move)

    const dialog = within(await screen.findByRole('dialog', { name: MOVE_TEXT.title('reads') }))

    expect(dialog.getByText('/hpf/scratch/lab/reads')).toBeTruthy()
    expect(dialog.getByText(`${CLUSTER.path}/reads`)).toBeTruthy()
    expect(dialog.getByText('5.0 MB')).toBeTruthy()
    expect(bring.main.move).not.toHaveBeenCalled()
    fireEvent.click(dialog.getByRole('button', { name: MOVE_TEXT.go }))
    expect(await screen.findByText('Moving on the HPC. Nothing passes through this computer.')).toBeTruthy()
    expect(bring.main.move.mock.calls).toEqual([[{ from: { location: 'l_scratch', path: 'reads' }, project: PROJECT, to: 'l_hpc' }]])
    expect(screen.queryByRole('button', { name: BRING_TEXT.move })).toBeNull()
  })

  test('one that ended is listed again at its new place, with where the old one is', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    withProject([reads()])
    bring.moves = [moveOf('/hpf/scratch/lab/reads', `${CLUSTER.path}/reads`, { done: 2 * MB, size: 5 * MB })]
    await openFiles()
    expect(await screen.findByText('Moving on the HPC. Nothing passes through this computer. 2.0 MB of 5.0 MB.')).toBeTruthy()
    bring.moves = [{ ...bring.moves[0]!, original: 'trash', state: 'moved' }]
    files.rows = [folderRow('reads', [at(CLUSTER, 'reads')], { group: 'data' })]
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    vi.useRealTimers()
    expect(await screen.findByText(/^Moved here today .* The old one is in the trash of its folder\.$/)).toBeTruthy()
    expect(files.main.listHpcFiles).toHaveBeenLastCalledWith(expect.objectContaining({ again: true }))
  })

  test('one that stopped says why, and can start again', async () => {
    withProject([reads()])
    bring.moves = [moveOf('/hpf/scratch/lab/reads', `${CLUSTER.path}/reads`, { problem: 'disk_full', state: 'stopped' })]
    await openFiles()
    expect(screen.getByText('Not moved: there is not enough room in the project space. It is where it was.')).toBeTruthy()
    expect(button(BRING_TEXT.move)).toBeTruthy()
  })

  test('without a project space it says what to add', async () => {
    withProject([reads()], [HOME, SCRATCH])
    await openFiles()
    press(BRING_TEXT.move)
    expect(await screen.findByText(MOVE_TEXT.nowhere)).toBeTruthy()
    expect(screen.queryByRole('button', { name: MOVE_TEXT.go })).toBeNull()
  })
})

describe('the drop area', () => {
  const hpc = CLUSTER

  test('each kind and size has its place', () => {
    const way = (name: string, size: number, over: Partial<MeasuredFile> = {}, target: Location | null = hpc) => {
      const { other, way: first } = suggest(dropped(name, size, over), target)

      return [first, other]
    }

    expect(way('plan.pdf', 3 * MB)).toEqual(['here', 'hpc'])
    expect(way('plan.pdf', 101 * MB)).toEqual(['here', null])
    expect(way('small.csv', 10 * MB)).toEqual(['here', 'hpc'])
    expect(way('counts.csv', 10 * MB + 1)).toEqual(['hpc', 'here'])
    expect(way('counts.csv.gz', 100 * MB)).toEqual(['hpc', 'here'])
    expect(way('counts.csv', 100 * MB + 1)).toEqual([null, null])
    expect(way('film.mov', 1024 * MB)).toEqual(['here', null])
    expect(way('film.mov', 1024 * MB + 1)).toEqual([null, null])
    expect(way('counts.csv', 50 * MB, {}, null)).toEqual(['here', null])
    expect(way('figures', 20 * MB, { count: 4, kind: 'folder' })).toEqual(['here', null])
    expect(way('raw', 200 * MB, { count: 4, kind: 'folder' })).toEqual([null, null])
    expect(way('raw', 20 * MB, { count: null, kind: 'folder', more: true })).toEqual([null, null])
    expect(way('tool', 900 * MB, { count: 4, kind: 'repository' })).toEqual(['folder', null])
    expect(way('id_rsa', 400, { secret: true })).toEqual([null, null])
  })

  test('a table of 2 GB: the HPC, and Athena will not copy it itself', async () => {
    const table = dropped('cohort.csv', 2 * 1024 * MB)

    expect(suggest(table, hpc).why).toMatch(new RegExp(`^It belongs on the HPC, in ${hpc.path}.*Athena will not copy it itself`))
    expect(suggest(table, null).why).toMatch(/Add a folder of the HPC to this project first\.$/)
    withProject([], undefined, [table])
    await openFiles()
    await drop()
    expect(within(screen.getByTestId('athena-dropped')).getByText(/will not copy it itself/)).toBeTruthy()
    expect(within(screen.getByTestId('athena-dropped')).getAllByRole('button').map(one => one.textContent)).toEqual([DROP_BOX.ok])
    press(DROP_BOX.ok)
    expect(screen.queryByTestId('athena-dropped')).toBeNull()
    expect(bring.main.sendToHpc).not.toHaveBeenCalled()
  })

  test('files with the same place are one question, and nothing is copied before the yes', async () => {
    withProject([], undefined, [dropped('a.pdf', MB), dropped('b.pdf', MB), dropped('counts.csv', 40 * MB)])
    await openFiles()
    expect(screen.getByText(DROP_BOX.drop, { exact: false })).toBeTruthy()
    await drop()

    const [documents, data] = screen.getAllByTestId('athena-dropped')

    expect(within(documents!).getAllByRole('listitem')).toHaveLength(2)
    expect(fake.request).not.toHaveBeenCalledWith('folders.files.add', expect.anything())
    expect(bring.main.sendToHpc).not.toHaveBeenCalled()

    fireEvent.click(within(data!).getByRole('button', { name: DROP_BOX.go.hpc }))
    await waitFor(() => expect(screen.getAllByTestId('athena-dropped')).toHaveLength(1))
    expect(bring.main.sendToHpc.mock.calls).toEqual([[{ location: 'l_hpc', path: '/Users/someone/Downloads/counts.csv', project: PROJECT }]])

    press(DROP_BOX.go.here)
    await waitFor(() =>
      expect(fake.request).toHaveBeenCalledWith(
        'folders.files.add',
        expect.objectContaining({ paths: ['/Users/someone/Downloads/a.pdf', '/Users/someone/Downloads/b.pdf'] })
      )
    )
    await settle()
  })

  test('a file that did not reach the HPC says why and stays; a repository joins as a folder', async () => {
    const tool = dropped('tool', 5 * MB, { count: 9, kind: 'repository' })

    withProject([], undefined, [dropped('counts.csv', 40 * MB), tool])
    places.here[tool.path] = { git: GIT, names: ['src/'] }
    bring.main.sendToHpc.mockResolvedValue({ status: 'problem', why: 'not_connected' })
    await openFiles()
    await drop()
    press(DROP_BOX.go.hpc)
    expect(await screen.findByText('Not copied: the HPC is not connected.')).toBeTruthy()
    press(DROP_BOX.go.folder)
    await waitFor(() => expect(asked(fake, 'location.save')).toEqual([expect.objectContaining({ holds: 'code', path: tool.path, place: 'laptop' })]))
    await waitFor(() => expect(screen.getAllByTestId('athena-dropped')).toHaveLength(1))
  })

  test('the groups keep the order the files came in', () => {
    expect(suggestions([dropped('a.csv', 20 * MB), dropped('b.pdf', 1), dropped('c.csv', 20 * MB)], hpc).map(group => group.files.map(({ name }) => name))).toEqual([
      ['a.csv', 'c.csv'],
      ['b.pdf']
    ])
  })
})

describe('the rules', () => {
  const rules = () => within(screen.getByRole('region', { hidden: true, name: FILE_TEXT.rules }))

  test('are the three, and can be changed', async () => {
    withProject([code()])
    await openFiles()
    expect(rules().getAllByText(/./, { selector: 'p' }).map(rule => rule.textContent)).toEqual([
      'Code moves through git only. The HPC copy is the main one.',
      'Files over 1 GB stay where they are. Athena sends the work to them.',
      'Results under 50 MB are copied here so you can open them offline.'
    ])
    press(RULES_TEXT.editAll)

    const dialog = within(await screen.findByRole('dialog', { name: RULES_TEXT.title }))

    fireEvent.click(dialog.getByRole('button', { name: '10 MB' }))
    fireEvent.click(dialog.getByRole('button', { name: RULES_TEXT.save }))
    expect(await rules().findByText('Results under 10 MB are copied here so you can open them offline.')).toBeTruthy()
    expect(bring.main.setResultsRule).toHaveBeenCalledWith({ project: PROJECT, rule: { copy: true, maxMb: 10, synced: false } })
    expect(asked(fake, 'location.save')).toEqual([])
  })

  test('a synced folder is off until the user says yes, with why', async () => {
    withProject([code()])
    bring.results.sync = 'OneDrive'
    await openFiles()
    expect(rules().getByText('Results are not copied here by themselves. OneDrive sends this folder to its servers, and results can hold data about patients.')).toBeTruthy()
    press(RULES_TEXT.editAll)
    fireEvent.click(await screen.findByRole('checkbox', { name: RULES_TEXT.allow('OneDrive') }))
    press(RULES_TEXT.save)
    expect(await rules().findByText(/^Results under 50 MB/)).toBeTruthy()
    expect(bring.results.rule.synced).toBe(true)
  })

  test('one that could not be saved says so, and the dialog stays', async () => {
    withProject([code()])
    bring.main.setResultsRule.mockResolvedValue({ status: 'not_saved' })
    await openFiles()
    press(RULES_TEXT.editAll)
    fireEvent.click(await screen.findByRole('checkbox', { name: RULES_TEXT.copy }))
    press(RULES_TEXT.save)
    expect((await screen.findByText(RULES_TEXT.notSaved)).getAttribute('role')).toBe('alert')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('without the HPC there is no rule on results, and main is not asked for them', async () => {
    restore()
    restore = applyFoldersConfig({ ...ROWS, F19: 'off' })
    withProject([fileRow('plan.pdf', [at(HOME, 'plan.pdf')])], [HOME])
    await openFiles()
    expect(rules().queryByText(/^Results/)).toBeNull()
    expect(rules().queryByRole('button')).toBeNull()
    expect(bring.main.results).not.toHaveBeenCalled()
    expect(bring.main.moves).not.toHaveBeenCalled()
  })
})

describe('Clone a repository', () => {
  const openForm = async () => {
    const items = await openMenu(LOCATION_TEXT.addTo)

    fireEvent.click(items.find(item => item.textContent === CLONE_TEXT.menu)!)

    return within(await screen.findByTestId('athena-project-clone'))
  }

  test('asks for its address and a folder, clones it and adds it to the project', async () => {
    withProject([])
    places.here['/Users/someone/code/study'] = { git: GIT, names: ['src/'] }
    await openFiles()

    const form = await openForm()
    const address = form.getByLabelText(CLONE_TEXT.address)

    expect(form.getByLabelText<HTMLInputElement>(CLONE_TEXT.folder).value).toBe('/Users/someone/Documents/Athena')
    fireEvent.change(address, { target: { value: 'git@git.example.org:lab/study.git' } })
    fireEvent.change(form.getByLabelText(CLONE_TEXT.folder), { target: { value: '/Users/someone/code' } })
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(bring.main.clone.mock.calls).toEqual([[{ address: 'git@git.example.org:lab/study.git', parent: '/Users/someone/code' }]])
    await waitFor(() => expect(screen.queryByTestId('athena-project-clone')).toBeNull())
    expect(asked(fake, 'location.save')).toEqual([expect.objectContaining({ holds: 'code', path: '/Users/someone/code/study', place: 'laptop' })])
  })

  test('one that asks for a password says so; one that runs can be stopped', async () => {
    withProject([])

    let end = (_: Awaited<ReturnType<FakeBring['main']['clone']>>) => {}

    bring.main.clone.mockResolvedValueOnce({ status: 'stopped', why: 'sign_in' }).mockReturnValueOnce(new Promise(resolve => (end = resolve)))
    await openFiles()

    const form = await openForm()

    fireEvent.change(form.getByLabelText(CLONE_TEXT.address), { target: { value: 'https://git.example.org/lab/study.git' } })
    fireEvent.click(form.getByRole('button', { name: CLONE_TEXT.start }))
    expect(await form.findByText(/Athena never types a password/)).toBeTruthy()
    fireEvent.click(form.getByRole('button', { name: CLONE_TEXT.start }))
    expect(await form.findByText(CLONE_TEXT.busy)).toBeTruthy()
    fireEvent.click(form.getByRole('button', { name: CLONE_TEXT.stop }))
    expect(bring.main.cloneStop).toHaveBeenCalled()
    await act(async () => end({ status: 'stopped', why: 'stopped' }))
    expect(form.getByText('Stopped. Nothing was left behind.')).toBeTruthy()
  })
})

test('with row F39e off nothing of it is there, and main is asked nothing', async () => {
  restore()
  restore = applyFoldersConfig({ ...ROWS, F39e: 'off' })
  withProject([code(), figure()])
  renderProject(undefined, projectPagePath(PROJECT, 'files'))
  await settle()
  expect(screen.queryByTestId('athena-all-files')).toBeNull()
  expect(screen.queryByText(DROP_BOX.drop, { exact: false })).toBeNull()

  for (const call of Object.values(bring.main)) {
    if (vi.isMockFunction(call)) {
      expect(call).not.toHaveBeenCalled()
    }
  }
})

