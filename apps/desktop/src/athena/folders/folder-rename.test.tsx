// F18 slice 28: rename a folder without moving it. Upstream's rename (`renameProject` → `updateProject`) goes through
// `folders.update` while Athena's folders are on: the backend changes the name in the store only (the disk folder keeps
// the name it was made with) and writes the folder's context file with the new name. The folder's chats stay under it,
// the folder page still shows the disk folder's path, and "New chat" starts there. With row F18 off, or in a stock
// build, the rename is upstream's `projects.update`.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projects, $projectTree, $startWorkSessionRequest, renameProject } from '@/store/projects'

import { FOLDERS_FILES_LIST_RPC, FOLDERS_UPDATE_RPC } from '../../../electron/athena/project-folders-types'

import { $folderFiles } from './files'
import { FOLDER_PAGE_TEXT, FolderPage, folderPagePath } from './folder-page'
import { applyFoldersConfig } from './folders-fixture'
import { projectUpdateRpc } from './gate'
import { $managedFolders } from './store'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true),
  ensureActiveGatewayOpen: vi.fn()
}))

vi.mock('@/hermes', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getHermesConfig: vi.fn(),
  hermesApi: vi.fn(async () => ({ active_id: null, projects: [], scoped_session_ids: [] }))
}))

const gw = await import('@/store/gateway')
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

const chats = [{ id: 'chat-1' }, { id: 'chat-2' }]

function gateway() {
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === FOLDERS_UPDATE_RPC || method === 'projects.update') {
      return { project: { ...project, ...(params?.name ? { name: params.name } : {}) } }
    }

    if (method === FOLDERS_FILES_LIST_RPC) {
      return { files: [], folder, status: 'ok' }
    }

    if (method === 'folders.list') {
      return { folders: [folder] }
    }

    return { active_id: null, projects: [], scoped_session_ids: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

let restore: () => void = () => {}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([project])
  $projectTree.set([
    {
      color: null,
      icon: null,
      id: ID,
      isAuto: false,
      label: 'Grant 2027',
      path: PATH,
      previewSessions: chats,
      repos: [],
      sessionCount: 2
    } as never
  ])
  $managedFolders.set(new Map([[ID, folder]]))
  $folderFiles.set({})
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

  test('a rename goes through folders.update and changes the name only', async () => {
    const request = gateway()

    expect(projectUpdateRpc()).toBe(FOLDERS_UPDATE_RPC)
    await renameProject(ID, 'Spring survey')

    expect(request).toHaveBeenCalledWith(FOLDERS_UPDATE_RPC, { id: ID, name: 'Spring survey', profile: 'default' })
    expect(request).not.toHaveBeenCalledWith('projects.update', expect.anything())
    expect($projects.get()[0]).toMatchObject({ name: 'Spring survey', primary_path: PATH })

    const node = $projectTree.get()[0]

    expect(node).toMatchObject({ label: 'Spring survey', path: PATH, sessionCount: 2 })
    expect(node.previewSessions).toEqual(chats)
  })

  test('the folder page shows the new name with the old disk path, and New chat starts there', async () => {
    gateway()
    await renameProject(ID, 'Spring survey')

    render(
      <MemoryRouter initialEntries={[folderPagePath(ID)]}>
        <FolderPage />
      </MemoryRouter>
    )

    expect(screen.getByText('Spring survey')).toBeTruthy()
    expect(screen.getByTestId('athena-folder-path').textContent).toContain(PATH)
    fireEvent.click(await screen.findByRole('button', { name: FOLDER_PAGE_TEXT.newChat }))
    await waitFor(() => expect($startWorkSessionRequest.get()?.path).toBe(PATH))
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test("a rename is upstream's projects.update", async () => {
    const request = gateway()

    expect(projectUpdateRpc()).toBe('projects.update')
    await renameProject(ID, 'Spring survey')

    expect(request).toHaveBeenCalledWith('projects.update', { id: ID, name: 'Spring survey', profile: 'default' })
    expect(request).not.toHaveBeenCalledWith(FOLDERS_UPDATE_RPC, expect.anything())
  })
})
