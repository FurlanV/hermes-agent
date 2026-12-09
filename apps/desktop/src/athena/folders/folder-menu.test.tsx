// F18 slice 08, in upstream's left panel: a managed folder's menu has "Add files…", which opens the system picker and
// copies the picked files in; a project made from an existing disk folder has no "Add files…". The left panel's words
// say "folder". With row F18 off, or in a stock build, the menu and the words are upstream's.
import { cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { FOLDERS_FILES_ADD_RPC } from '../../../electron/athena/project-folders-types'

import { FOLDER_MENU_TEXT, useFolderSidebarText } from './folder-menu'
import { answerFolderRpcs, en, lab, LAB_ID, mine, openProjectMenu, resetFolderTree } from './folder-tree-fixture'
import { applyFoldersConfig } from './folders-fixture'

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
const activeGateway = vi.mocked(gw.activeGateway)
const fs = await import('@/lib/desktop-fs')

let restore: () => void = () => {}

beforeEach(resetFolderTree)

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({})
  })

  test('a managed folder offers "Add files…" in its menu, which adds the picked files', async () => {
    const request = answerFolderRpcs(activeGateway)

    vi.mocked(fs.selectDesktopPaths).mockResolvedValue(['/Users/someone/a.docx', '/Users/someone/b.csv'])
    openProjectMenu(lab)

    fireEvent.click(await screen.findByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles }))

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(FOLDERS_FILES_ADD_RPC, {
        id: LAB_ID,
        paths: ['/Users/someone/a.docx', '/Users/someone/b.csv'],
        profile: 'default'
      })
    )
  })

  test('a project made from an existing disk folder has no "Add files…"', async () => {
    answerFolderRpcs(activeGateway)
    openProjectMenu(mine)

    await screen.findByRole('menuitem', { name: en.projects.menuRename })
    expect(screen.queryByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })).toBeNull()
  })

  test('the left panel says "folder"', () => {
    const { result } = renderHook(() => useFolderSidebarText(en))

    expect(result.current.projects.newButton).toBe('New folder')
    expect(result.current.projects.sectionLabel).toBe('Folders')
    expect(result.current.projects.back).toBe('All folders')
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('the menu and the words are upstream’s', async () => {
    answerFolderRpcs(activeGateway)
    openProjectMenu(lab)

    await screen.findByRole('menuitem', { name: en.projects.menuRename })
    expect(screen.queryByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })).toBeNull()
    expect(renderHook(() => useFolderSidebarText(en)).result.current).toBe(en)
  })
})
