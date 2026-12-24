// F37 slice 32: a project on a folder that had files before it. With the Athena look on it has the page, with that
// folder's own files and no Remove, and its menu, drop and delete; Athena never offers to delete the folder. With the
// look off it is upstream's project, as before.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { $routeRequest } from '@/store/recovery-requests'

import { FOLDERS_FILES_ADD_RPC, FOLDERS_FILES_LIST_RPC } from '../../../electron/athena/project-folders-types'

import { DELETE_TEXT } from './folder-delete-dialog'
import { FOLDER_MENU_TEXT } from './folder-menu'
import { FOLDER_PAGE_TEXT, FolderPage, folderPagePath, installFolderPages, openFolderPage } from './folder-page'
import {
  answerFolderRpcs,
  en,
  fileDrag,
  installPathForFile,
  mine,
  MINE_ID,
  openProjectMenu,
  renderProjectRow,
  resetFolderTree
} from './folder-tree-fixture'
import { applyFoldersConfig } from './folders-fixture'
import { $managedFolders, refreshManagedFolders } from './store'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isDesktopFsRemoteMode: vi.fn(() => false)
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const activeGateway = vi.mocked((await import('@/store/gateway')).activeGateway)
const FOLDER = { created_at: 1, had_files: true, location: '/Users/someone/code', path: mine.path!, project_id: MINE_ID }

/** The fixture's backend, which now lists Mine's folder too. */
function gateway() {
  const request = answerFolderRpcs(activeGateway)
  const answer = request.getMockImplementation()!

  request.mockImplementation(async (method, params) => {
    if (method === 'folders.list') {
      return { folders: [FOLDER] }
    }

    if (method === FOLDERS_FILES_LIST_RPC) {
      const files = [{ modified: 1, name: 'reads.csv', path: 'raw/reads.csv', size: 12 }]

      return { files, folder: FOLDER, more: true, status: 'ok' }
    }

    return answer(method, params)
  })

  return request
}

let restore: () => void = () => {}

const look = async (on: boolean) => {
  restore()
  restore = applyFoldersConfig(on ? {} : { F37: 'off' })
  await refreshManagedFolders()
}

beforeEach(() => {
  resetFolderTree()
  $managedFolders.set(new Map())
  $routeRequest.set(null)
})

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

test('it opens its page, with its files, no Remove, and a line when there are more', async () => {
  gateway()
  await look(true)
  expect(await openFolderPage(MINE_ID)).toBe(true)
  expect($routeRequest.get()?.path).toBe(folderPagePath(MINE_ID))

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[folderPagePath(MINE_ID)]}>
        <FolderPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
  await waitFor(() => expect(screen.getByText('reads.csv')).toBeTruthy())
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
  expect(screen.getByText(FOLDER_PAGE_TEXT.more)).toBeTruthy()
})

test('files dropped on it are added', async () => {
  const request = gateway()

  await look(true)
  installPathForFile()
  fireEvent.drop(renderProjectRow(mine), { dataTransfer: fileDrag(['/tmp/a.csv']) })
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(FOLDERS_FILES_ADD_RPC, expect.objectContaining({ id: MINE_ID }))
  )
})

test('its delete says the folder stays, and does not offer to delete it', async () => {
  const request = gateway()

  await look(true)
  openProjectMenu(mine)
  expect(await screen.findByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: `${en.projects.menuDelete}…` }))
  const dialog = await screen.findByRole('dialog')

  expect(dialog.textContent).toContain(DELETE_TEXT.keep)
  expect(within(dialog).queryByRole('checkbox')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: DELETE_TEXT.confirm }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects.delete', { id: MINE_ID, profile: 'default' }))
  expect(request.mock.calls.map(([method]) => method)).not.toContain('folders.delete')
})

test('with the look off it is upstream’s project, and the page comes and goes with the look', async () => {
  gateway()
  await look(false)
  expect(await openFolderPage(MINE_ID)).toBe(false)
  openProjectMenu(mine)
  await screen.findByRole('menuitem', { name: `${en.projects.menuDelete}…` })
  expect(screen.queryByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })).toBeNull()

  const uninstall = installFolderPages()

  restore()
  restore = applyFoldersConfig({})
  await waitFor(() => expect($managedFolders.get().has(MINE_ID)).toBe(true))
  restore()
  restore = applyFoldersConfig({ F37: 'off' })
  await waitFor(() => expect($managedFolders.get().has(MINE_ID)).toBe(false))
  uninstall()
})
