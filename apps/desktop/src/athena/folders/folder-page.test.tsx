// F18 slice 08: the folder page. Opening a managed folder in the left panel shows its page in the main area
// (`/folder?id=`): its name, its disk folder's path, "New chat" (a chat in the folder), "Add files" (the system picker,
// then `folders.files.add` with the picked paths) and every file under `files/` with its path, size and date, and
// Remove. A project made from an existing disk folder has no page. With row F18 off, or in a stock build, there is no
// page.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { contributedRoutes } from '@/app/routes'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projects, $startWorkSessionRequest } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'

import {
  FOLDER_PAGE_ROUTE,
  FOLDERS_FILES_ADD_RPC,
  FOLDERS_FILES_LIST_RPC,
  FOLDERS_FILES_REMOVE_RPC
} from '../../../electron/athena/project-folders-types'

import { $folderFiles, FILES_TEXT, type FolderFilesView } from './files'
import {
  FOLDER_PAGE_TEXT,
  FolderPage,
  folderPagePath,
  formatFileSize,
  installFolderPages,
  openFolderPage
} from './folder-page'
import { applyFoldersConfig } from './folders-fixture'
import { $managedFolders } from './store'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true),
  ensureActiveGatewayOpen: vi.fn()
}))

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isDesktopFsRemoteMode: vi.fn(() => false),
  selectDesktopPaths: vi.fn(async () => [])
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const gw = await import('@/store/gateway')
const fs = await import('@/lib/desktop-fs')
const activeGateway = vi.mocked(gw.activeGateway)

const ID = 'p_0a1b2c3d'
const PATH = '/Users/someone/Documents/Athena/Grant 2027'
const folder = { created_at: 1, location: '~/Documents/Athena', path: PATH, project_id: ID }

const project = {
  archived: false,
  board_slug: null,
  color: null,
  created_at: 1,
  description: null,
  folders: [{ added_at: 1, is_primary: true, label: null, path: PATH }],
  icon: null,
  id: ID,
  name: 'Grant 2027',
  primary_path: PATH,
  slug: 'grant-2027'
}

const docx = { modified: 1_800_000_000, name: 'notes.docx', path: 'notes.docx', size: 2048 }
const csv = { modified: 1_800_000_100, name: 'table.csv', path: '2026/table.csv', size: 12 }

let disk: { files: (typeof docx)[]; status: 'missing' | 'ok' }

function view(): FolderFilesView {
  return { files: disk.files, folder, status: disk.status }
}

function gateway() {
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'folders.list') {
      return { folders: [folder] }
    }

    if (method === FOLDERS_FILES_LIST_RPC) {
      return view()
    }

    if (method === FOLDERS_FILES_ADD_RPC) {
      const paths = (params?.paths as string[]) ?? []

      const added = paths
        .filter(p => !p.endsWith('gone.pdf'))
        .map(p => ({ ...docx, name: p.split('/').pop()!, path: p.split('/').pop()! }))

      disk.files = [...disk.files, ...added]

      return {
        ...view(),
        added,
        failed: paths
          .filter(p => p.endsWith('gone.pdf'))
          .map(p => ({ name: 'gone.pdf', reason: 'not found', source: p }))
      }
    }

    if (method === FOLDERS_FILES_REMOVE_RPC) {
      disk.files = disk.files.filter(file => file.path !== params?.path)

      return view()
    }

    if (method === 'projects.delete') {
      return { active_id: null, projects: [] }
    }

    return { active_id: null, projects: [], scoped_session_ids: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

function renderPage(id = ID) {
  return render(
    <MemoryRouter initialEntries={[folderPagePath(id)]}>
      <FolderPage />
    </MemoryRouter>
  )
}

let restore: () => void = () => {}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([project])
  $managedFolders.set(new Map())
  $folderFiles.set({})
  $routeRequest.set(null)
  disk = { files: [docx, csv], status: 'ok' }
  clearNotifications()
})

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({ F37: 'off' }) // the page as F18 drew it; the look's is in project-page.test.tsx
  })

  test('opening a managed folder shows its page; a project from an existing disk folder has none', async () => {
    gateway()

    expect(await openFolderPage(ID)).toBe(true)
    expect($routeRequest.get()?.path).toBe(`${FOLDER_PAGE_ROUTE}?id=${ID}`)

    $routeRequest.set(null)
    expect(await openFolderPage('p_notmanaged')).toBe(false)
    expect(await openFolderPage('/some/auto/repo')).toBe(false)
    expect($routeRequest.get()).toBeNull()
  })

  test('the page shows the name, the path, New chat and the files with path, size and date, and no chats', async () => {
    gateway()
    renderPage()

    expect(screen.getByText('Grant 2027')).toBeTruthy()
    expect(screen.getByTestId('athena-folder-path').textContent).toContain(PATH)
    const rows = await screen.findAllByTestId('athena-folder-file')

    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('notes.docx'),
      expect.stringContaining('2026/table.csv')
    ])
    expect(rows[0].textContent).toContain(formatFileSize(2048))
    expect(rows[0].textContent).toContain('2027')
    expect(rows[1].textContent).toContain('12 B')

    fireEvent.click(screen.getByRole('button', { name: FOLDER_PAGE_TEXT.newChat }))
    await waitFor(() => expect($startWorkSessionRequest.get()?.path).toBe(PATH))
  })

  test('Add files copies the picked files in and lists them; a failed one is told by name', async () => {
    const request = gateway()

    vi.mocked(fs.selectDesktopPaths).mockResolvedValue([
      '/Users/someone/Desktop/report.docx',
      '/Users/someone/gone.pdf'
    ])
    renderPage()
    await screen.findAllByTestId('athena-folder-file')

    fireEvent.click(screen.getByRole('button', { name: FILES_TEXT.addFiles }))

    await waitFor(() => expect(screen.getAllByTestId('athena-folder-file')).toHaveLength(3))
    expect(request).toHaveBeenCalledWith(FOLDERS_FILES_ADD_RPC, {
      id: ID,
      paths: ['/Users/someone/Desktop/report.docx', '/Users/someone/gone.pdf'],
      profile: 'default'
    })
    expect($notifications.get().map(n => n.message)).toContain(FILES_TEXT.addFailed('gone.pdf', 'not found'))
  })

  test('Remove deletes that file after a confirm and drops its row', async () => {
    const request = gateway()

    renderPage()
    await screen.findAllByTestId('athena-folder-file')

    fireEvent.click(screen.getByRole('button', { name: `${FOLDER_PAGE_TEXT.remove} 2026/table.csv` }))
    const dialog = await screen.findByRole('dialog')

    fireEvent.click(within(dialog).getByRole('button', { name: FOLDER_PAGE_TEXT.remove }))

    await waitFor(() => expect(screen.getAllByTestId('athena-folder-file')).toHaveLength(1))
    expect(request).toHaveBeenCalledWith(FOLDERS_FILES_REMOVE_RPC, {
      id: ID,
      path: '2026/table.csv',
      profile: 'default'
    })
  })

  test('the page is a route while folders are on', () => {
    gateway()
    const uninstall = installFolderPages()

    expect(contributedRoutes().map(route => route.path)).toContain(FOLDER_PAGE_ROUTE)
    restore()
    restore = applyFoldersConfig({ F18: 'off' })
    expect(contributedRoutes().map(route => route.path)).not.toContain(FOLDER_PAGE_ROUTE)
    uninstall()
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('there is no folder page', async () => {
    const request = gateway()

    $managedFolders.set(new Map([[ID, folder]]))
    expect(await openFolderPage(ID)).toBe(false)
    expect($routeRequest.get()).toBeNull()

    const { container } = renderPage()

    expect(container.innerHTML).toBe('')
    expect(request).not.toHaveBeenCalledWith(FOLDERS_FILES_LIST_RPC, expect.anything())

    const uninstall = installFolderPages()

    expect(contributedRoutes().map(route => route.path)).not.toContain(FOLDER_PAGE_ROUTE)
    uninstall()
  })
})
