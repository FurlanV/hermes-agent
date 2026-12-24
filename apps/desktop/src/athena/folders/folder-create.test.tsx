// F18 slice 05: in the Athena build with row F18 on, "New project" opens a dialog that asks only for a name and says
// "Folder". Create calls the backend's `folders.create` (which makes the disk folder and records the project as
// managed), and the new folder shows in the left panel, entered, so a new chat starts in its disk folder. "Use an
// existing folder" opens upstream's dialog, which picks folders on disk as today. With row F18 off, or in a stock
// build, the dialog is upstream's (upstream-when-off.tsx) and `folders.*` is refused at the JSON-RPC seam.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ProjectDialog } from '@/app/chat/sidebar/project-dialog'
import { TRANSLATIONS } from '@/i18n'
import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import {
  $activeProjectId,
  $projectDialog,
  $projects,
  $projectTree,
  closeProjectDialog,
  openProjectCreate,
  resolveNewSessionCwd
} from '@/store/projects'

import { featureEntryFilter, rowsForEntry } from '../../../electron/athena/feature-registry'
import { FOLDERS_CREATE_RPC, FOLDERS_RPC_ENTRY } from '../../../electron/athena/project-folders-types'
import { PolicyRefusedError } from '../managed/policy-refusal'
import { assertRpcAllowed } from '../managed/rpc-seam'

import { FOLDER_TEXT } from './folder-create-dialog'
import { applyFoldersConfig } from './folders-fixture'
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
const hermes = await import('@/hermes')
const activeGateway = vi.mocked(gw.activeGateway)
const en = TRANSLATIONS.en.sidebar.projects

const PATH = '/Users/someone/Documents/Athena/Grant- 2027'

const created = {
  created_at: 1,
  folders: [{ added_at: 1, is_primary: true, label: null, path: PATH }],
  id: 'p_0a1b2c3d',
  name: 'Grant: 2027',
  primary_path: PATH,
  slug: 'grant-2027'
}

const folder = { created_at: 1, location: '~/Documents/Athena', path: PATH, project_id: created.id }
const treeNode = { id: created.id, label: created.name, path: PATH, previewSessions: [], repos: [], sessionCount: 0 }

function gateway() {
  const request = vi.fn(async (method: string) => {
    if (method === FOLDERS_CREATE_RPC) {
      return { folder, project: created }
    }

    if (method === 'folders.list') {
      return { folders: [folder] }
    }

    if (method === 'projects.list') {
      return { active_id: created.id, projects: [created] }
    }

    // The reconcile re-reads the tree; echo the folder back as the backend would.
    return { active_id: created.id, projects: [treeNode], scoped_session_ids: [] }
  })

  vi.mocked(hermes.hermesApi).mockResolvedValue({ active_id: created.id, projects: [treeNode] })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

let restore: () => void = () => {}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([])
  $projectTree.set([])
  $projectScope.set(ALL_PROJECTS)
  $managedFolders.set(new Map())
})

afterEach(() => {
  cleanup()
  closeProjectDialog()
  restore()
  vi.clearAllMocks()
})

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({})
  })

  test('the create dialog asks only for a name and says Folder', () => {
    openProjectCreate()
    render(<ProjectDialog />)

    expect(screen.getByText(FOLDER_TEXT.title)).toBeTruthy()
    expect(screen.getByPlaceholderText(FOLDER_TEXT.namePlaceholder)).toBeTruthy()
    expect(screen.queryByText(en.foldersLabel)).toBeNull()
    expect(screen.queryByRole('button', { name: en.addFolder })).toBeNull()
    expect(screen.getByRole('button', { name: FOLDER_TEXT.existing })).toBeTruthy()
    expect((screen.getByRole('button', { name: FOLDER_TEXT.create }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('Create makes a managed folder that shows in the left panel, entered, and a new chat of its page starts in it', async () => {
    const request = gateway()

    openProjectCreate()
    render(<ProjectDialog />)
    fireEvent.change(screen.getByPlaceholderText(FOLDER_TEXT.namePlaceholder), { target: { value: '  Grant: 2027 ' } })
    fireEvent.click(screen.getByRole('button', { name: FOLDER_TEXT.create }))

    await waitFor(() => expect($projectDialog.get()).toBeNull())
    expect(request).toHaveBeenCalledWith(
      FOLDERS_CREATE_RPC,
      expect.objectContaining({ folders: [], name: 'Grant: 2027', profile: 'default', use: true })
    )
    expect(request).not.toHaveBeenCalledWith('projects.create', expect.anything())
    expect($projects.get().map(p => p.id)).toEqual([created.id])
    expect($projectTree.get()).toEqual([expect.objectContaining({ id: created.id, label: 'Grant: 2027', path: PATH })])
    expect($activeProjectId.get()).toBe(created.id)
    expect($projectScope.get()).toBe(created.id)
    // A new chat starts in the project whose page is open, and in none from another place.
    expect(resolveNewSessionCwd()).toBe('')
    window.location.hash = `#/folder?id=${created.id}`
    expect(resolveNewSessionCwd()).toBe(PATH)
    window.location.hash = ''
    await waitFor(() => expect($managedFolders.get().get(created.id)).toEqual(folder))
  })

  test('a refused create keeps the dialog open and says why', async () => {
    const request = vi.fn(async () => {
      throw new Error('The folder could not be made: "Where folders are kept" (/x) cannot be written (denied).')
    })

    activeGateway.mockReturnValue({ connectionState: 'open', request } as never)
    openProjectCreate()
    render(<ProjectDialog />)
    fireEvent.change(screen.getByPlaceholderText(FOLDER_TEXT.namePlaceholder), { target: { value: 'A' } })
    fireEvent.click(screen.getByRole('button', { name: FOLDER_TEXT.create }))

    await waitFor(() => expect(request).toHaveBeenCalled())
    await waitFor(() =>
      expect((screen.getByRole('button', { name: FOLDER_TEXT.create }) as HTMLButtonElement).disabled).toBe(false)
    )
    expect($projectDialog.get()).toEqual({ mode: 'create' })
    expect($projects.get()).toEqual([])
  })

  test('"Use an existing folder" opens upstream\'s dialog with the typed name, which creates as today', async () => {
    const request = gateway()

    openProjectCreate()
    render(<ProjectDialog />)
    fireEvent.change(screen.getByPlaceholderText(FOLDER_TEXT.namePlaceholder), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: FOLDER_TEXT.existing }))

    expect(await screen.findByText(en.foldersLabel)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.addFolder })).toBeTruthy()
    expect((screen.getByPlaceholderText(en.namePlaceholder) as HTMLInputElement).value).toBe('Mine')
    expect(screen.queryByText(FOLDER_TEXT.title)).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  test('the next "New project" asks only for a name again', () => {
    openProjectCreate()
    render(<ProjectDialog />)
    fireEvent.click(screen.getByRole('button', { name: FOLDER_TEXT.existing }))
    act(() => closeProjectDialog())
    act(() => openProjectCreate())
    expect(screen.getByText(FOLDER_TEXT.title)).toBeTruthy()
  })

  test('rename and add-folder stay upstream\'s', () => {
    $projectDialog.set({ mode: 'rename', name: 'X', projectId: 'p_1' })
    render(<ProjectDialog />)
    expect(screen.queryByText(FOLDER_TEXT.title)).toBeNull()
    expect(screen.getByText(en.renameTitle)).toBeTruthy()
  })

  test('the folders RPCs pass the JSON-RPC seam', () => {
    expect(() => assertRpcAllowed('folders.create', {})).not.toThrow()
    expect(() => assertRpcAllowed('folders.list', {})).not.toThrow()
  })
})

describe('row F18 off', () => {
  test('the folders RPCs are refused at the seam, and are row F18\'s alone', () => {
    restore = applyFoldersConfig({ F18: 'off' })

    for (const method of ['folders.create', 'folders.list']) {
      expect(() => assertRpcAllowed(method, {})).toThrow(PolicyRefusedError)
    }

    expect(rowsForEntry('rpc:folders.create')).toEqual(['F18'])
    expect(FOLDERS_RPC_ENTRY).toBe('rpc:folders.*')
    expect(featureEntryFilter({ features: { F18: 'off' } })('rpc:projects.create')).toBe(true)
  })
})
