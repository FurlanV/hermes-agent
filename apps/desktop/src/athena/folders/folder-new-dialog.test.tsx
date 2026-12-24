// F37 slice 32: the new-project dialog with a field for the project's folder. The backend is a fake that answers
// `folders.check` as `hermes_cli/athena_folders.py::check_new` does; what it refuses is tested there and in
// tests/tui_gateway/test_folders_own_path_rpc.py.
import { JsonRpcGatewayError } from '@hermes/shared'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ProjectDialog } from '@/app/chat/sidebar/project-dialog'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projectDialog, $projects, $projectTree, closeProjectDialog, openProjectCreate } from '@/store/projects'

import { FOLDER_TEXT } from './folder-create-dialog'
import { NEW_PROJECT_TEXT as TEXT } from './folder-new-dialog'
import { applyFoldersConfig } from './folders-fixture'
import { $managedFolders, refreshManagedFolders } from './store'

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

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  selectDesktopPaths: vi.fn(async () => [])
}))

const activeGateway = vi.mocked((await import('@/store/gateway')).activeGateway)
const pick = vi.mocked((await import('@/lib/desktop-fs')).selectDesktopPaths)

const NEW_LINE = 'Athena will make this folder for the project’s files.'
const FILES_LINE = 'This folder already has files. Athena will use it where it is, and will not move or delete them.'

interface Backend {
  create?: () => unknown
  list?: unknown[]
  location?: string
  locked?: boolean
  /** By path: what the check says. */
  paths?: Record<string, { line: string; ok: boolean; state: string }>
}

const rpcError = (message: string, reason: string) =>
  new JsonRpcGatewayError(message, { code: 5063, data: { reason } })

function backend({ create, list = [], location = '~/Documents/Athena', locked = false, paths = {} }: Backend = {}) {
  const request = vi.fn(async (method: string, params: Record<string, string> = {}) => {
    if (method === 'folders.check') {
      const { name, path } = params
      const where = { location, location_path: location.replace('~', '/Users/ana'), locked }

      if (!path) {
        return name
          ? { ...where, line: NEW_LINE, ok: true, path: `${location}/${name.replace(':', '-')}`, state: 'new' }
          : { ...where, line: '', ok: false, path: '', state: 'no_name' }
      }

      return { ...where, path, ...(paths[path] ?? { line: NEW_LINE, ok: true, state: 'new' }) }
    }

    if (method === 'folders.create') {
      create?.()
      const path = params.path ?? `${location}/${params.name}`
      const project = { folders: [{ is_primary: true, path }], id: 'p_1', name: params.name, primary_path: path }

      return { folder: { created_at: 1, location, path, project_id: 'p_1' }, project }
    }

    return method === 'folders.list'
      ? { folders: list }
      : { active_id: null, projects: $projects.get(), scoped_session_ids: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

const nameField = () => screen.getByLabelText<HTMLInputElement>(TEXT.name)
const folderField = () => screen.getByLabelText<HTMLInputElement>(TEXT.folder)
const createButton = () => screen.getByRole<HTMLButtonElement>('button', { name: TEXT.create })
const type = (field: HTMLInputElement, value: string) => fireEvent.change(field, { target: { value } })
const line = () => screen.getByRole('status').textContent?.trim()

function openDialog() {
  openProjectCreate()
  render(<ProjectDialog />)
}

const sentToCreate = (request: ReturnType<typeof backend>) =>
  request.mock.calls.filter(([method]) => method === 'folders.create').map(([, params]) => params)

let restore: () => void = () => {}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([])
  $projectTree.set([])
  $managedFolders.set(new Map())
  clearNotifications()
  restore = applyFoldersConfig({})
})

afterEach(() => {
  cleanup()
  closeProjectDialog()
  restore()
  vi.clearAllMocks()
})

describe('the project folder follows the name', () => {
  test('as the backend would make it, until it is made from the name alone', async () => {
    const request = backend()
    openDialog()
    expect(createButton().disabled).toBe(true)
    expect(screen.queryByText(FOLDER_TEXT.existing)).toBeNull()

    type(nameField(), 'Grant: 2027')
    await waitFor(() => expect(folderField().value).toBe('~/Documents/Athena/Grant- 2027'))
    expect(line()).toBe(NEW_LINE)
    type(nameField(), 'Epilepsy panel')
    await waitFor(() => expect(folderField().value).toBe('~/Documents/Athena/Epilepsy panel'))

    fireEvent.click(createButton())
    await waitFor(() => expect($projectDialog.get()).toBeNull())
    expect(sentToCreate(request)).toEqual([expect.objectContaining({ name: 'Epilepsy panel', use: true })])
    expect(sentToCreate(request)[0]).not.toHaveProperty('path')
  })

  test('an edited path stays, and clearing it brings the default back', async () => {
    const request = backend()
    openDialog()
    type(nameField(), 'Lab')
    await waitFor(() => expect(folderField().value).toBe('~/Documents/Athena/Lab'))
    type(folderField(), '~/Études/a b')
    type(nameField(), 'Lab 7')
    await waitFor(() => expect(createButton().disabled).toBe(false))
    expect(folderField().value).toBe('~/Études/a b')

    type(folderField(), '')
    expect(folderField().value).toBe('') // not refilled under the user's hands
    await waitFor(() => expect(folderField().placeholder).toBe('~/Documents/Athena/Lab 7'))
    fireEvent.blur(folderField())
    expect(folderField().value).toBe('~/Documents/Athena/Lab 7')
    type(nameField(), 'Lab 8')
    await waitFor(() => expect(folderField().value).toBe('~/Documents/Athena/Lab 8'))

    type(folderField(), 'C:\\Users\\Ana\\Étude 1')
    await waitFor(() => expect(createButton().disabled).toBe(false))
    fireEvent.keyDown(folderField(), { key: 'Enter' })
    await waitFor(() => expect($projectDialog.get()).toBeNull())
    expect(sentToCreate(request)).toEqual([expect.objectContaining({ name: 'Lab 8', path: 'C:\\Users\\Ana\\Étude 1' })])
  })

  test('Browse… sets the folder itself, and the name when there is none', async () => {
    const request = backend({ paths: { '/data/SHANK3 cohorts': { line: FILES_LINE, ok: true, state: 'files' } } })
    pick.mockResolvedValueOnce(['/data/SHANK3 cohorts'])
    openDialog()
    await waitFor(() => expect(folderField().placeholder).toBe('~/Documents/Athena'))
    fireEvent.click(screen.getByRole('button', { name: TEXT.browse }))

    await waitFor(() => expect(line()).toBe(FILES_LINE))
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ directories: true, multiple: false }))
    expect([nameField().value, folderField().value]).toEqual(['SHANK3 cohorts', '/data/SHANK3 cohorts'])

    fireEvent.click(screen.getByRole('button', { name: TEXT.browse })) // closed without a choice
    await act(async () => undefined)
    expect(folderField().value).toBe('/data/SHANK3 cohorts')
    fireEvent.click(createButton())
    await waitFor(() => expect(sentToCreate(request)).toHaveLength(1))
    expect(sentToCreate(request)[0]).toMatchObject({ path: '/data/SHANK3 cohorts' })
  })
})

describe('a folder that cannot be used', () => {
  const belongs = { line: 'This folder belongs to SHANK3 cohorts.', ok: false, state: 'project' }

  test('its line is the field’s description, and Create is off by click and by Enter', async () => {
    const request = backend({ paths: { '~/SHANK3': belongs } })
    openDialog()
    type(nameField(), 'Lab')
    type(folderField(), '~/SHANK3')
    expect(createButton().disabled).toBe(true) // not before the backend has answered
    await waitFor(() => expect(line()).toBe(belongs.line))
    expect(createButton().disabled).toBe(true)
    expect(folderField().getAttribute('aria-invalid')).toBe('true')
    expect(folderField().getAttribute('aria-describedby')).toBe(screen.getByRole('status').id)
    fireEvent.keyDown(folderField(), { key: 'Enter' })
    expect(sentToCreate(request)).toEqual([])

    type(folderField(), '~/SHANK3 b')
    await waitFor(() => expect(createButton().disabled).toBe(false))
    expect(folderField().getAttribute('aria-invalid')).toBeNull()
  })

  test('an answer for an earlier path is not shown', async () => {
    backend({ paths: { '~/SHANK3': belongs } })
    const { request } = activeGateway() as unknown as { request: (m: string, p: Record<string, string>) => unknown }

    let late: () => void = () => {}

    activeGateway.mockReturnValue({
      connectionState: 'open',
      request: async (method: string, params: Record<string, string>) => {
        if (params.path === '~/SHANK3') {
          await new Promise<void>(resolve => (late = resolve))
        }

        return request(method, params)
      }
    } as never)
    openDialog()
    type(nameField(), 'Lab')
    type(folderField(), '~/SHANK3')
    await act(() => new Promise(resolve => setTimeout(resolve, 200)))
    type(folderField(), '~/Other')
    await waitFor(() => expect(line()).toBe(NEW_LINE))
    await act(async () => late())
    expect(line()).toBe(NEW_LINE)
    expect(createButton().disabled).toBe(false)
  })

  test('a create the backend refuses says why under the field, and the dialog stays', async () => {
    backend({
      create: () => {
        throw rpcError(belongs.line, 'path_project')
      }
    })
    openDialog()
    type(nameField(), 'Lab')
    type(folderField(), '~/SHANK3')
    await waitFor(() => expect(createButton().disabled).toBe(false))
    fireEvent.click(createButton())
    await waitFor(() => expect(line()).toBe(belongs.line))
    expect([$projectDialog.get()?.mode, $projects.get(), $notifications.get()]).toEqual(['create', [], []])
    expect(folderField().value).toBe('~/SHANK3')
  })
})

test('a locked location: the field shows it, cannot be changed and says who set it', async () => {
  const request = backend({ location: '/shared/lab', locked: true })
  openDialog()
  type(nameField(), 'Lab')
  await waitFor(() => expect(folderField().value).toBe('/shared/lab/Lab'))
  expect(folderField().readOnly).toBe(true)
  expect(screen.queryByRole('button', { name: TEXT.browse })).toBeNull()
  expect(line()).toBe(`${TEXT.admin} ${NEW_LINE}`)
  fireEvent.click(createButton())
  await waitFor(() => expect(sentToCreate(request)).toHaveLength(1))
  expect(sentToCreate(request)[0]).not.toHaveProperty('path')
})

test('a check that fails is told, and leaves the answer to the create', async () => {
  const request = backend()
  const answer = request.getMockImplementation()!

  request.mockImplementation(async (method, params) => {
    if (method === 'folders.check') {
      throw new Error('Not connected')
    }

    return answer(method, params)
  })
  openDialog()
  type(nameField(), 'Lab')
  type(folderField(), '~/Lab')
  await waitFor(() => expect(line()).toBe('Not connected'))
  fireEvent.click(createButton())
  await waitFor(() => expect(sentToCreate(request)).toEqual([expect.objectContaining({ path: '~/Lab' })]))
})

test('Cancel asks the backend to make nothing', async () => {
  const request = backend()
  openDialog()
  type(nameField(), 'Lab')
  type(folderField(), '~/a/b/Lab')
  await waitFor(() => expect(line()).toBe(NEW_LINE))
  fireEvent.click(screen.getByRole('button', { name: TEXT.cancel }))
  expect($projectDialog.get()).toBeNull()
  expect(new Set(request.mock.calls.map(([method]) => method))).toEqual(new Set(['folders.check']))
})

test('a backend without the check makes the project from its name', async () => {
  const request = vi.fn(async (method: string) => {
    if (method === 'folders.check') {
      throw Object.assign(new Error('unknown method: folders.check'), { code: -32601 })
    }

    return { folder: {}, folders: [], project: { folders: [], id: 'p_1', name: 'Lab' }, projects: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)
  openDialog()
  type(nameField(), 'Lab')
  await waitFor(() => expect(screen.queryByLabelText(TEXT.folder)).toBeNull())
  fireEvent.click(createButton())
  await waitFor(() => expect(request).toHaveBeenCalledWith('folders.create', expect.objectContaining({ name: 'Lab' })))
})

test('a project on a folder that had files has a page only with the look on', async () => {
  const own = { created_at: 1, had_files: true, location: '/data', path: '/data/mine', project_id: 'p_mine' }
  const made = { ...own, had_files: false, project_id: 'p_made' }

  backend({ list: [own, made] })
  await refreshManagedFolders()
  expect([...$managedFolders.get().keys()]).toEqual(['p_mine', 'p_made'])
  restore()
  restore = applyFoldersConfig({ F37: 'off' })
  await refreshManagedFolders()
  expect([...$managedFolders.get().keys()]).toEqual(['p_made'])
})
