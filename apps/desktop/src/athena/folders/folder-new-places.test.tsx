// F39 slice 04: the New project dialog with "Folders and repositories". They are looked at in the dialog and added once
// the project is made; one that fails is named, and the project stays. With row F39 off the dialog has none of it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

import { ProjectDialog } from '@/app/chat/sidebar/project-dialog'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $projectDialog, $projects, $projectTree, closeProjectDialog, openProjectCreate } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { LOCATION_TEXT as TEXT } from '../projects/location-words'
import { type FakeLocations, fakeLocations, GIT, HPC_FOLDER, setUpElsewhere } from '../projects/locations-fixture'

import { NEW_PROJECT_TEXT } from './folder-new-dialog'
import { applyFoldersConfig } from './folders-fixture'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const activeGateway = vi.mocked((await import('@/store/gateway')).activeGateway)

const ON = { F19: 'on', F20: 'on', F28: 'on', F39: 'on' } as const

let restore = () => {}

let tidy = () => {}
let places: FakeLocations

const request = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
  const answer = places.request(method, params)

  if (answer !== undefined) {
    return answer
  }

  const path = `/Users/ana/Athena/${params.name}`

  switch (method) {
    case 'folders.check':
      return { line: 'New.', location: '~/Athena', location_path: '/Users/ana/Athena', locked: false, ok: true, path, state: 'new' }

    case 'folders.create':
      return {
        folder: { created_at: 1, location: '~/Athena', path, project_id: 'p_1' },
        project: { folders: [{ is_primary: true, path }], id: 'p_1', name: params.name, primary_path: path }
      }

    case 'folders.list':
      return { folders: [] }

    default:
      return { active_id: null, projects: $projects.get(), scoped_session_ids: [] }
  }
})

const called = (name: string) => request.mock.calls.filter(([method]) => method.endsWith(name)).map(([, params]) => params)
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const rows = () => screen.queryAllByTestId('athena-project-place').map(row => row.textContent)

async function add(place: 'HPC' | 'This computer', path: string) {
  fireEvent.keyDown(button(TEXT.addTo), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: place }))
  fireEvent.change(await screen.findByLabelText(TEXT.field[place === 'HPC' ? 'hpc' : 'laptop']), { target: { value: path } })
  fireEvent.click(button(TEXT.check))
  await waitFor(() => expect(button(TEXT.addHere).disabled).toBe(false))
  fireEvent.click(button(TEXT.addHere))
  await waitFor(() => expect(rows().some(row => row?.includes(path))).toBe(true))
}

async function openDialog(name: string) {
  openProjectCreate()
  render(<ProjectDialog />)
  fireEvent.change(screen.getByLabelText(NEW_PROJECT_TEXT.name), { target: { value: name } })
  await waitFor(() => expect(button(NEW_PROJECT_TEXT.create).disabled).toBe(false))
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  $projects.set([])
  $projectTree.set([])
  $routeRequest.set(null)
  clearNotifications()
  tidy = setUpElsewhere()
  restore = applyFoldersConfig(ON)
  places = fakeLocations([])
  places.here = { '/work/code': { git: GIT }, '/work/tables': { chats: 2, names: ['counts.csv'] } }
  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)
  Object.assign(window, { athenaDesktop: { projects: places.main } })
})

afterEach(() => {
  cleanup()
  closeProjectDialog()
  restore()
  tidy()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  vi.clearAllMocks()
})

test('two folders of this computer are added once the project is made, each with its mark', async () => {
  await openDialog('Lab')
  await add('This computer', '/work/code')
  await add('This computer', '/work/tables')
  expect(rows()).toEqual([
    expect.stringContaining('Code · Git repository, branch main'),
    expect.stringMatching(/\/work\/tablesData$/)
  ])
  expect(called('location.save')).toEqual([])
  expect(called('location.look')).toEqual([
    expect.objectContaining({ path: '/work/code', project_id: null }),
    expect.objectContaining({ path: '/work/tables', project_id: null })
  ])

  fireEvent.click(button(NEW_PROJECT_TEXT.create))
  await waitFor(() => expect($projectDialog.get()).toBeNull())
  expect(called('location.save')).toEqual([
    expect.objectContaining({ holds: 'code', path: '/work/code', project_id: 'p_1' }),
    expect.objectContaining({ holds: 'data', path: '/work/tables', project_id: 'p_1' })
  ])
  expect($notifications.get()).toEqual([])
})

test('one that fails is named, the others are added and the project stays', async () => {
  await openDialog('Lab')
  await add('This computer', '/work/code')
  await add('HPC', HPC_FOLDER)
  delete places.here['/work/code'] // it was moved before the project was made
  fireEvent.click(button(NEW_PROJECT_TEXT.create))
  await waitFor(() => expect($projectDialog.get()).toBeNull())

  const [notice, ...more] = $notifications.get()

  expect(more).toEqual([])
  expect(notice).toMatchObject({
    kind: 'warning',
    message: '/work/code: There is no folder here.',
    title: '“Lab” is made. One folder could not be added'
  })
  expect(places.list.map(({ path }) => path)).toEqual([HPC_FOLDER])
  expect(called('folders.create')).toHaveLength(1)
  expect(called('projects.delete')).toEqual([])

  act(() => notice!.action!.onClick())
  expect($routeRequest.get()?.path).toBe('/folder?id=p_1&settings=1')
})

test('while a folder is being chosen the project waits; Escape leaves the choice and not the dialog', async () => {
  await openDialog('Lab')
  fireEvent.keyDown(button(TEXT.addTo), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'HPC' }))

  const field = await screen.findByLabelText(TEXT.field.hpc)

  expect(button(NEW_PROJECT_TEXT.create).disabled).toBe(true)
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByTestId('athena-project-place-add')).toBeNull()
  expect($projectDialog.get()).not.toBeNull()
  expect(button(NEW_PROJECT_TEXT.create).disabled).toBe(false)
})

test('one can be taken off again, and the same one is not taken twice', async () => {
  await openDialog('Lab')
  await add('This computer', '/work/code')
  fireEvent.keyDown(button(TEXT.addTo), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'This computer' }))
  fireEvent.change(await screen.findByLabelText(TEXT.field.laptop), { target: { value: '/work/code' } })
  fireEvent.click(button(TEXT.check))
  await screen.findByText(TEXT.inProject)
  expect(button(TEXT.addHere).disabled).toBe(true)
  fireEvent.click(within(screen.getByTestId('athena-project-place-add')).getByRole('button', { name: TEXT.cancel }))

  fireEvent.keyDown(button(TEXT.optionsOf('This computer', '/work/code')), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: TEXT.remove }))
  await waitFor(() => expect(rows()).toEqual([]))
})

test('with the row off the dialog is as it was, and the plugin is asked nothing', async () => {
  restore()
  restore = applyFoldersConfig({ ...ON, F39: 'off' })
  await openDialog('Lab')
  expect(screen.queryByTestId('athena-new-project-places')).toBeNull()
  fireEvent.click(button(NEW_PROJECT_TEXT.create))
  await waitFor(() => expect($projectDialog.get()).toBeNull())
  expect(request.mock.calls.filter(([method]) => method.startsWith('plugin.'))).toEqual([])
})
