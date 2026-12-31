// F39 slice 04: a project's settings, from its menu. Its folders on this computer, on the HPC and on Expedition are in
// one list; one is added only after it was found; copies of a repository have one main copy; removing one deletes
// nothing. With row F39 off there is no such page and no such menu item.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ConfirmHost } from '@/components/confirm-host'
import { I18nProvider } from '@/i18n'
import { $confirmRequest } from '@/store/confirm'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { useFolderMenu } from '../folders/folder-menu'
import { FolderPage } from '../folders/folder-page'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $localModelsDialog } from '../managed/local-models'

import { LOCATION_TEXT as TEXT } from './location-words'
import type { Location } from './locations'
import {
  type FakeLocations,
  fakeLocations,
  GIT,
  HOME_FOLDER,
  homeFolder,
  HPC_FOLDER,
  onHpc,
  setUpElsewhere
} from './locations-fixture'
import { connectionIs, fakeAthena, PROJECT, PROJECT_NAME, setUpProject } from './work-fixture'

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

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  selectDesktopPaths: vi.fn(async () => [])
}))

const { activeGateway } = await import('@/store/gateway')
const pick = vi.mocked((await import('@/lib/desktop-fs')).selectDesktopPaths)

const ROWS = { F19: 'on', F20: 'on', F28: 'on', F39: 'on' } as const

let restore = () => {}
let tidy: (() => void)[] = []

/** The plugin and main, with these places. */
function withPlaces(list?: Location[]): FakeLocations & { calls: (name: string) => unknown[] } {
  const places = fakeLocations(list)
  const fake = fakeAthena(activeGateway, [])
  const others = fake.request.getMockImplementation()!

  fake.request.mockImplementation(async (method, params) => places.request(method, params) ?? others(method, params))
  Object.assign(fake.projects, places.main)

  return Object.assign(places, {
    calls: (name: string) =>
      fake.request.mock.calls
        .filter(([method]) => method === `plugin.athena_projects.location.${name}`)
        .map(([, params]) => params)
  })
}

const openSettings = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/folder?id=${PROJECT}&settings=1`]}>
        <I18nProvider configClient={null} initialLocale="en">
          <FolderPage />
          <ConfirmHost />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

const rows = () => screen.findAllByTestId('athena-project-place')
const rowOf = async (path: string) => (await rows()).find(row => row.textContent?.includes(path))!
const stateOf = (row: HTMLElement) => within(row).getByTestId('athena-project-place-state').textContent
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const found = () => screen.getByTestId('athena-project-place-found').textContent
const openMenu = (trigger: HTMLElement) => fireEvent.keyDown(trigger, { key: 'Enter' })

async function chooseFromMenu(row: HTMLElement, item: string) {
  openMenu(within(row).getByRole('button', { name: /^Options for / }))
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
}

async function startAdding(place: string) {
  await rows()
  openMenu(button(TEXT.addTo))
  fireEvent.click(await screen.findByRole('menuitem', { name: place }))
  await screen.findByTestId('athena-project-place-add')
}

const check = (label: string, path: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value: path } })
  fireEvent.click(button(TEXT.check))
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  tidy = [setUpProject(), setUpElsewhere()]
  restore = applyFoldersConfig(ROWS)
})

afterEach(() => {
  cleanup()
  restore()
  tidy.forEach(undo => undo())
  $localModelsDialog.set({ open: false })
  $confirmRequest.set(null)
  vi.clearAllMocks()
})

describe('the list', () => {
  test('each place has its state, its path and one line, and the state is in words', async () => {
    withPlaces([
      homeFolder(),
      onHpc(),
      onHpc({ git: null, holds: 'data', id: 'l_old', path: '/hpf/projects/lab/old', state: 'missing' }),
      homeFolder({ id: 'l_exp', label: 'Reference tables', main_folder: false, path: 'prj_8', place: 'expedition', state: 'read_only' })
    ])
    openSettings()

    expect((await rows()).map(row => row.textContent)).toEqual([
      `This computerConnected${HOME_FOLDER}Documents · main folder`,
      `HPCConnected${HPC_FOLDER}Code · Git repository, branch main`,
      'HPCNot found/hpf/projects/lab/oldData',
      'ExpeditionRead onlyReference tablesDocuments'
    ])
    expect(screen.getByText(TEXT.told)).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: TEXT.settings }))
  })

  test('the HPC that is not connected offers Connect, and says when it waits for the sign-in', async () => {
    withPlaces([homeFolder(), onHpc()])
    connectionIs({ state: 'not_connected' })
    openSettings()

    const row = await rowOf(HPC_FOLDER)

    expect(stateOf(row)).toBe('Not connected')
    expect(within(row).getByRole('button', { name: TEXT.connect })).toBeTruthy()

    act(() => $localModelsDialog.set({ open: true, purpose: 'cluster' }))
    expect(stateOf(row)).toBe(TEXT.waiting)
    expect(within(row).queryByRole('button', { name: TEXT.connect })).toBeNull()
  })

  test('a list that cannot be read says so and can be asked again', async () => {
    const places = withPlaces()
    const answer = places.request

    places.request = () => {
      throw new Error('the gateway is busy')
    }

    openSettings()
    expect((await screen.findByRole('alert')).textContent).toBe(TEXT.failed('the gateway is busy'))
    expect(screen.queryByRole('button', { name: TEXT.addTo })).toBeNull()

    places.request = answer
    fireEvent.click(button(TEXT.tryAgain))
    expect(await rows()).toHaveLength(1)
  })

  test('a place on the HPC is looked at again when the last look is old, once', async () => {
    const places = withPlaces([homeFolder(), onHpc({ checked_at: 1, path: '/hpf/projects/lab/moved' }), onHpc({ id: 'l_2' })])

    openSettings()

    await waitFor(async () => expect(stateOf(await rowOf('/hpf/projects/lab/moved'))).toBe('Not found'))
    expect(places.main.checkLocation.mock.calls).toEqual([[{ others: [], path: '/hpf/projects/lab/moved' }]])
  })
})

describe('adding a folder of this computer', () => {
  test('a repository and a folder that is none are both in the list, with the right mark', async () => {
    const places = withPlaces()

    places.here = { '/work/code': { git: GIT }, '/work/tables': { names: ['counts.csv'] } }
    openSettings()

    pick.mockResolvedValueOnce(['/work/code'])
    await startAdding('This computer')
    expect(document.activeElement).toBe(screen.getByLabelText(TEXT.field.laptop))
    expect(button(TEXT.addHere).disabled).toBe(true)
    fireEvent.click(button(TEXT.browse))
    await waitFor(() => expect(found()).toContain('Git repository, branch main'))
    fireEvent.click(button(TEXT.addHere))
    await waitFor(async () => expect(await rows()).toHaveLength(2))

    await startAdding('This computer')
    check(TEXT.field.laptop, '/work/tables')
    await waitFor(() => expect(found()).toContain(TEXT.foundOk))
    expect(found()).not.toContain('Git')
    fireEvent.click(button(TEXT.addHere))

    expect((await rowOf('/work/code')).textContent).toContain('Code · Git repository, branch main')
    await waitFor(async () => expect((await rowOf('/work/tables')).textContent).toMatch(/tablesData$/))
    expect(places.calls('save')).toEqual([
      { holds: 'code', path: '/work/code', place: 'laptop', profile: 'default', project_id: PROJECT },
      { holds: 'data', path: '/work/tables', place: 'laptop', profile: 'default', project_id: PROJECT }
    ])
  })

  test('it says how many chats move to the project, before anything is added', async () => {
    const places = withPlaces()

    places.here = { '/work/code': { chats: 3 } }
    openSettings()
    await startAdding('This computer')
    check(TEXT.field.laptop, '/work/code')

    await waitFor(() => expect(found()).toContain('3 chats already work in this folder. They will move to this project.'))
    expect(places.calls('save')).toEqual([])
  })

  test('a folder that is not there cannot be added, and hermes’s words say why', async () => {
    const places = withPlaces()

    places.here = { '/work/other': { line: 'This folder is in the project “Plates”.', state: 'refused' } }
    openSettings()
    await startAdding('This computer')
    check(TEXT.field.laptop, '/work/none')
    await waitFor(() => expect(found()).toBe('There is no folder here.'))
    expect(button(TEXT.addHere).disabled).toBe(true)

    check(TEXT.field.laptop, '/work/other')
    await waitFor(() => expect(found()).toBe('This folder is in the project “Plates”.'))
    expect(button(TEXT.addHere).disabled).toBe(true)
  })

  test('a folder the plugin refuses after all is not in the list, and the form says why', async () => {
    const places = withPlaces()

    places.here = { '/work/code': {} }
    openSettings()
    await startAdding('This computer')
    check(TEXT.field.laptop, '/work/code')
    await waitFor(() => expect(found()).toContain(TEXT.foundOk))

    places.here = {} // it was moved meanwhile
    fireEvent.click(button(TEXT.addHere))
    await waitFor(() => expect(found()).toBe('There is no folder here.'))
    expect(await rows()).toHaveLength(1)
  })

  test('another path takes back what was found, and Escape leaves without adding', async () => {
    const places = withPlaces()

    places.here = { '/work/code': {} }
    openSettings()
    await startAdding('This computer')
    check(TEXT.field.laptop, '/work/code')
    await waitFor(() => expect(button(TEXT.addHere).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText(TEXT.field.laptop), { target: { value: '/work/cod' } })
    expect(button(TEXT.addHere).disabled).toBe(true)

    fireEvent.keyDown(screen.getByLabelText(TEXT.field.laptop), { key: 'Escape' })
    expect(screen.queryByTestId('athena-project-place-add')).toBeNull()
    expect(places.calls('save')).toEqual([])
  })
})

describe('adding a place elsewhere', () => {
  test('a folder on the HPC: Check says it can be written, and it is a copy of the repository here', async () => {
    const places = withPlaces([homeFolder({ git: GIT, holds: 'code' })])

    openSettings()
    await startAdding('HPC')
    check(TEXT.field.hpc, HPC_FOLDER)
    await waitFor(() => expect(found()).toContain(TEXT.foundOk))
    fireEvent.click(button(TEXT.addHere))

    await waitFor(async () => expect(await rows()).toHaveLength(2))
    expect(places.calls('save')).toEqual([
      { git: GIT, holds: 'code', label: null, path: HPC_FOLDER, place: 'hpc', profile: 'default', project_id: PROJECT, state: 'ok' }
    ])
    expect((await rowOf(HPC_FOLDER)).textContent).toContain(`copy of the one in ${HOME_FOLDER}`)

    // The user picks the other one.
    await chooseFromMenu(await rowOf(HPC_FOLDER), TEXT.makeMain)
    await waitFor(async () => expect((await rowOf(HPC_FOLDER)).textContent).toContain('main copy'))
    expect((await rowOf(HOME_FOLDER)).textContent).toContain('copy of the one on the HPC')
  })

  test('one that is not there says so, and nothing is saved', async () => {
    const places = withPlaces()

    openSettings()
    await startAdding('HPC')
    check(TEXT.field.hpc, '/hpf/projects/lab/none')
    await waitFor(() => expect(found()).toBe('There is no such folder on the HPC.'))
    expect(button(TEXT.addHere).disabled).toBe(true)
    expect(places.calls('save')).toEqual([])
  })

  test.each([
    [{ reason: 'not_signed_in', status: 'not_connected' }, 'The HPC is not connected. Connect, then check again.', TEXT.connect],
    [{ problem: 'denied_path', status: 'refused' }, 'Your administrator keeps Athena out of this folder.', null],
    [{ status: 'unreadable' }, 'Your account on the HPC may not open this folder.', null],
    [
      { git: null, names: [], path: HPC_FOLDER, sameAs: '/hpf/projects/lab/link', status: 'ok', writable: true },
      TEXT.sameFolder('/hpf/projects/lab/link'),
      null
    ]
  ] as const)('main answers %j', async (answer, words, action) => {
    const places = withPlaces()

    places.main.checkLocation.mockResolvedValue(answer as never)
    openSettings()
    await startAdding('HPC')
    check(TEXT.field.hpc, HPC_FOLDER)
    await waitFor(() => expect(found()).toBe(words))
    expect(screen.queryByRole('button', { name: TEXT.connect }) !== null).toBe(action !== null)
    expect(button(TEXT.addHere).disabled).toBe(true)
  })

  test('a project on Expedition is chosen from the user’s own', async () => {
    const places = withPlaces()

    openSettings()
    await startAdding('Expedition')
    fireEvent.click(await screen.findByRole('button', { name: /Reference tables/ }))
    await waitFor(() => expect(found()).toBe(TEXT.foundReadOnly))
    fireEvent.click(button(TEXT.addHere))

    expect(stateOf(await waitFor(async () => (await rowOf('Reference tables')) ?? expect.fail()))).toBe('Read only')
    expect(places.calls('save')).toEqual([
      expect.objectContaining({ label: 'Reference tables', path: 'prj_8', place: 'expedition', state: 'read_only' })
    ])
  })

  test('a role without the HPC and Expedition is offered this computer alone', async () => {
    restore()
    restore = applyFoldersConfig({ F19: 'off', F28: 'off', F39: 'on' })
    withPlaces([homeFolder(), onHpc()])
    openSettings()

    expect(stateOf(await rowOf(HPC_FOLDER))).toBe('Not available')
    openMenu(button(TEXT.addTo))
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['This computer'])
  })
})

describe('changing and removing', () => {
  test('the user can say what a folder holds; a refusal is on its row', async () => {
    const places = withPlaces([homeFolder(), onHpc()])
    const answer = places.request

    openSettings()
    const row = await rowOf(HPC_FOLDER)

    openMenu(within(row).getByRole('button', { name: /^Options for / }))
    openMenu(await screen.findByRole('menuitem', { name: TEXT.holds }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Data' }))
    await waitFor(async () => expect((await rowOf(HPC_FOLDER)).textContent).toContain('Data · Git'))

    places.request = method => {
      throw new Error(`no answer to ${method.split('.').pop()}`)
    }

    await chooseFromMenu(row, TEXT.remove)
    expect((await within(row).findByRole('alert')).textContent).toBe('no answer to chats')
  })

  test('removing says that nothing is deleted and how many chats leave, then takes it off', async () => {
    const places = withPlaces([homeFolder(), homeFolder({ id: 'l_code', main_folder: false, path: '/work/code' })])

    places.here = { '/work/code': { chats: 2 } }
    openSettings()
    await chooseFromMenu(await rowOf('/work/code'), TEXT.remove)

    const question = await screen.findByRole('dialog')

    expect(question.textContent).toContain('Nothing is deleted on any computer. 2 chats work there and leave the project with it.')
    expect(places.calls('remove')).toEqual([])
    fireEvent.click(within(question).getByRole('button', { name: TEXT.remove }))
    await waitFor(async () => expect(await rows()).toHaveLength(1))
    expect(places.calls('remove')).toEqual([{ id: 'l_code', profile: 'default' }])
  })

  test('the project’s own folder has no Remove', async () => {
    withPlaces()
    openSettings()
    openMenu(within((await rows())[0]!).getByRole('button', { name: /^Options for / }))
    await screen.findByRole('menuitem', { name: TEXT.checkAgain })
    expect(screen.queryByRole('menuitem', { name: TEXT.remove })).toBeNull()
  })
})

describe('the way there', () => {
  function MenuItems() {
    const { items } = useFolderMenu({ id: PROJECT, label: PROJECT_NAME } as never)

    return (
      <ul>
        {items.map(item => (
          <li key={item.key}>
            <button onClick={() => item.onSelect?.({} as never)}>{item.label}</button>
          </li>
        ))}
      </ul>
    )
  }

  test('the project’s menu opens its settings', () => {
    withPlaces()
    render(<MenuItems />, { wrapper: MemoryRouter })
    fireEvent.click(button(TEXT.settings))
    expect($routeRequest.get()?.path).toBe(`/folder?id=${PROJECT}&settings=1`)
  })

  test('with the row off there is no such item, no such page, and nothing is asked', async () => {
    restore()
    restore = applyFoldersConfig({ ...ROWS, F39: 'off' })
    const places = withPlaces()

    render(<MenuItems />, { wrapper: MemoryRouter })
    expect(screen.queryByRole('button', { name: TEXT.settings })).toBeNull()
    openSettings()
    await screen.findByTestId('athena-project-files')
    expect(screen.queryByTestId('athena-project-settings')).toBeNull()
    expect(places.calls('list')).toEqual([])
  })
})
