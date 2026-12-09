// F18 slice 13: deleting a managed folder asks whether its files and chats go too. Ticked: each chat of the folder goes
// through the sidebar's own delete (the session tile delegate), then `folders.delete` with `delete_files`. Unticked:
// upstream's `projects.delete` (the disk folder and the chats stay; the chats are then listed under Home). A project
// made from an existing disk folder keeps upstream's delete. With row F18 off, or in a stock build, every delete is
// upstream's.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { type SessionTileDelegate, setSessionTileDelegate } from '@/store/session-states'

import { FOLDERS_DELETE_RPC } from '../../../electron/athena/project-folders-types'

import { DELETE_TEXT } from './folder-delete-dialog'
import { FOLDER_WORDS } from './folder-menu'
import {
  answerFolderRpcs,
  en,
  lab,
  LAB_ID,
  LAB_PATH,
  mine,
  MINE_ID,
  openProjectMenu,
  resetFolderTree
} from './folder-tree-fixture'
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
const activeGateway = vi.mocked(gw.activeGateway)

let restore: () => void = () => {}

beforeEach(resetFolderTree)

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

async function openDelete(project = lab): Promise<HTMLElement> {
  openProjectMenu(project)
  fireEvent.click(await screen.findByRole('menuitem', { name: `${en.projects.menuDelete}…` }))

  return screen.findByRole('dialog')
}

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({})
  })

  test('with "Also delete its files and chats": the chats go first, then the folder with its files', async () => {
    const request = answerFolderRpcs(activeGateway)
    const deleteSession = vi.fn(async (_id: string) => {})

    setSessionTileDelegate({ deleteSession } as unknown as SessionTileDelegate)
    const dialog = await openDelete()

    expect(dialog.textContent).toContain(DELETE_TEXT.keep)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: DELETE_TEXT.also }))
    expect(dialog.textContent).toContain(LAB_PATH)
    fireEvent.click(within(dialog).getByRole('button', { name: DELETE_TEXT.confirm }))

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(FOLDERS_DELETE_RPC, { delete_files: true, id: LAB_ID, profile: 'default' })
    )
    expect(deleteSession.mock.calls.map(call => call[0])).toEqual(['chat-1', 'chat-2'])
    expect(request.mock.calls.map(call => call[0])).not.toContain('projects.delete')
    await waitFor(() => expect($managedFolders.get().has(LAB_ID)).toBe(false))
  })

  test('without that choice only the project goes (upstream projects.delete)', async () => {
    const request = answerFolderRpcs(activeGateway)
    const deleteSession = vi.fn(async (_id: string) => {})

    setSessionTileDelegate({ deleteSession } as unknown as SessionTileDelegate)
    fireEvent.click(within(await openDelete()).getByRole('button', { name: DELETE_TEXT.confirm }))

    await waitFor(() => expect(request).toHaveBeenCalledWith('projects.delete', { id: LAB_ID, profile: 'default' }))
    expect(request.mock.calls.map(call => call[0])).not.toContain(FOLDERS_DELETE_RPC)
    expect(deleteSession).not.toHaveBeenCalled()
  })

  test('a project made from an existing disk folder keeps upstream’s delete', async () => {
    const request = answerFolderRpcs(activeGateway)
    const dialog = await openDelete(mine)

    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    expect(dialog.textContent).toContain(FOLDER_WORDS.deleteConfirm)
    fireEvent.click(within(dialog).getByRole('button', { name: en.projects.menuDelete }))
    await waitFor(() => expect(request).toHaveBeenCalledWith('projects.delete', { id: MINE_ID, profile: 'default' }))
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('the delete is upstream’s', async () => {
    answerFolderRpcs(activeGateway)
    const dialog = await openDelete()

    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    expect(dialog.textContent).toContain(en.projects.deleteConfirm)
  })
})
