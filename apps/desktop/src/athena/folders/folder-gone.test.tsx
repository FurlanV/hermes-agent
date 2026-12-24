// F18 slice 30: a managed folder whose disk folder is gone. The folder page says so with the path, offers no "New chat"
// and no "Add files", and can be removed (upstream's projects.delete: the project only, nothing on disk); it works
// again once the disk folder is back, without a restart (the page asks again on "Check again" and on window focus).
// A new chat in it from the left panel ("+", or the drag of the "+") does not start and says why; any other path
// starts as upstream's. With row F18 off, or in a stock build, new chats start as upstream's.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projects } from '@/store/projects'
import { $routeRequest } from '@/store/recovery-requests'

import {
  FOLDERS_FILES_ADD_RPC,
  FOLDERS_FILES_LIST_RPC,
  FOLDERS_FILES_REMOVE_RPC
} from '../../../electron/athena/project-folders-types'

import { $folderFiles, FILES_TEXT, type FolderFilesView } from './files'
import { GONE_TEXT, guardFolderNewChat, guardFolderNewSessionSplit, useFolderNewChatGuard } from './folder-gone'
import { FOLDER_PAGE_TEXT, FolderPage, folderPagePath } from './folder-page'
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
    restore = applyFoldersConfig({ F37: 'off' })
  })

  test('a gone disk folder: the page says so with the path, offers no New chat or Add files, and can be removed', async () => {
    const request = gateway()

    disk.status = 'missing'
    disk.files = []
    renderPage()

    const notice = await screen.findByTestId('athena-folder-missing')

    expect(notice.textContent).toContain(FOLDER_PAGE_TEXT.missingTitle)
    expect(notice.textContent).toContain(PATH)
    expect(screen.queryByRole('button', { name: FOLDER_PAGE_TEXT.newChat })).toBeNull()
    expect(screen.queryByRole('button', { name: FILES_TEXT.addFiles })).toBeNull()

    fireEvent.click(within(notice).getByRole('button', { name: FOLDER_PAGE_TEXT.removeFolder }))
    const dialog = await screen.findByRole('dialog')

    fireEvent.click(within(dialog).getByRole('button', { name: FOLDER_PAGE_TEXT.removeFolder }))

    // The project only: upstream's projects.delete, which touches nothing on disk.
    await waitFor(() => expect(request).toHaveBeenCalledWith('projects.delete', { id: ID, profile: 'default' }))
    expect(request.mock.calls.map(call => call[0])).not.toContain('folders.delete')
  })

  test('the folder works again when its disk folder is back, without a restart', async () => {
    gateway()
    disk.status = 'missing'
    renderPage()
    await screen.findByTestId('athena-folder-missing')

    disk.status = 'ok'
    disk.files = [docx]
    fireEvent.click(screen.getByRole('button', { name: FOLDER_PAGE_TEXT.checkAgain }))

    await screen.findByRole('button', { name: FOLDER_PAGE_TEXT.newChat })
    expect(screen.queryByTestId('athena-folder-missing')).toBeNull()

    // The window getting focus asks again too.
    disk.status = 'missing'
    act(() => void window.dispatchEvent(new Event('focus')))
    await screen.findByTestId('athena-folder-missing')
  })

  test('no new chat starts in a managed folder whose disk folder is gone; it starts again once it is back', async () => {
    gateway()
    $managedFolders.set(new Map([[ID, folder]]))
    const start = vi.fn()
    const split = vi.fn()

    disk.status = 'missing'
    guardFolderNewChat(start)(PATH)
    guardFolderNewSessionSplit(split)('center', { cwd: PATH })
    await waitFor(() => expect($notifications.get().map(n => n.message)).toContain(GONE_TEXT.missing(PATH)))
    expect(start).not.toHaveBeenCalled()
    expect(split).not.toHaveBeenCalled()

    disk.status = 'ok'
    guardFolderNewChat(start)(PATH)
    await waitFor(() => expect(start).toHaveBeenCalledWith(PATH, undefined))

    // Any other path starts at once, as upstream's.
    guardFolderNewChat(start)('/Users/someone/code/mine')
    expect(start).toHaveBeenCalledWith('/Users/someone/code/mine', undefined)
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('new chats start as upstream’s', () => {
    const start = () => {}

    const split = () => {}
    const guarded = renderHook(() => useFolderNewChatGuard(start, split)).result.current

    expect(guarded.onNewSessionInWorkspace).toBe(start)
    expect(guarded.onNewSessionSplit).toBe(split)
  })
})
