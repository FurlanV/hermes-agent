// F18 slice 13: deleting a managed folder asks whether its files and chats go too. Ticked: `folders.delete` with
// `delete_files` first (the backend checks the disk folder before it closes or deletes any chat, then deletes them);
// only after it answered are the folder's chats dropped from the renderer's caches, and a refusal leaves every chat
// and the folder in place, with the error shown. Unticked:
// upstream's `projects.delete` (the disk folder and the chats stay; the chats are then listed under Home). A project
// made from an existing disk folder keeps upstream's delete. With row F18 off, or in a stock build, every delete is
// upstream's.
import { JsonRpcGatewayError } from '@hermes/shared'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $notifications } from '@/store/notifications'
import { $projects } from '@/store/projects'
import { $sessions } from '@/store/session'
import { type SessionTileDelegate, setSessionTileDelegate } from '@/store/session-states'

import { FOLDERS_DELETE_RPC } from '../../../electron/athena/project-folders-types'

import { DELETE_TEXT } from './folder-delete-dialog'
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

/** The listed chats: two of the folder's, one outside it. */
const listed = () => $sessions.get().map(session => session.id)

beforeEach(() => {
  resetFolderTree()
  $sessions.set([{ id: 'chat-1' }, { id: 'chat-2' }, { id: 'home-chat' }] as never)
})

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

  test('with "Also delete its files and chats": the backend deletes the folder and its chats, then the caches drop them', async () => {
    const request = answerFolderRpcs(activeGateway)
    const deleteSession = vi.fn(async (_id: string) => {})

    setSessionTileDelegate({ deleteSession } as unknown as SessionTileDelegate)
    const dialog = await openDelete()

    expect(dialog.textContent).toContain(DELETE_TEXT.keep)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: DELETE_TEXT.also }))
    expect(dialog.textContent).toContain(LAB_PATH)
    fireEvent.click(within(dialog).getByRole('button', { name: DELETE_TEXT.confirm }))

    await waitFor(() => expect($managedFolders.get().has(LAB_ID)).toBe(false))
    expect(request).toHaveBeenCalledWith(FOLDERS_DELETE_RPC, { delete_files: true, id: LAB_ID, profile: 'default' })
    expect(request.mock.calls.map(call => call[0])).not.toContain('projects.delete')
    // The backend deleted the chats; the renderer only forgets them, after its answer.
    expect(deleteSession).not.toHaveBeenCalled()
    expect(listed()).toEqual(['home-chat'])
  })

  test('a project with more folders (F39 slice 04): only the chats of its own folder go, and the question says so', async () => {
    restore()
    restore = applyFoldersConfig({ F39: 'on' })
    const request = answerFolderRpcs(activeGateway)
    const answer = request.getMockImplementation()!

    const sessions = [
      { cwd: `${LAB_PATH}/files`, id: 'chat-1' },
      { cwd: '/Users/someone/code/lab', id: 'chat-2' }
    ]

    request.mockImplementation(async (method, params) =>
      method === 'projects.project_sessions'
        ? { project: { ...lab, repos: [{ groups: [{ id: 'g', sessions }], id: LAB_PATH, path: LAB_PATH }] } }
        : answer(method, params)
    )
    $projects.set([{ folders: [{ path: LAB_PATH }, { path: '/Users/someone/code/lab' }], id: LAB_ID, name: 'Lab' }] as never)

    const dialog = await openDelete()

    fireEvent.click(within(dialog).getByRole('checkbox', { name: DELETE_TEXT.also }))
    expect(dialog.textContent).toContain(DELETE_TEXT.alsoHintMore(LAB_PATH))
    fireEvent.click(within(dialog).getByRole('button', { name: DELETE_TEXT.confirm }))
    await waitFor(() => expect(listed()).toEqual(['chat-2', 'home-chat']))
  })

  test('a refused delete (say, a link in place of the disk folder) leaves every chat and the folder, and says why', async () => {
    const request = answerFolderRpcs(activeGateway)
    const answer = request.getMockImplementation()!
    const refusal = "The folder's disk folder was not deleted (it is a link): " + LAB_PATH
    const deleteSession = vi.fn(async (_id: string) => {})

    request.mockImplementation(async (method, params) =>
      method === FOLDERS_DELETE_RPC
        ? Promise.reject(new JsonRpcGatewayError(refusal, { code: 5063, data: { reason: 'delete_refused' } }))
        : answer(method, params)
    )
    setSessionTileDelegate({ deleteSession } as unknown as SessionTileDelegate)
    const dialog = await openDelete()

    fireEvent.click(within(dialog).getByRole('checkbox', { name: DELETE_TEXT.also }))
    fireEvent.click(within(dialog).getByRole('button', { name: DELETE_TEXT.confirm }))

    await waitFor(() => expect($notifications.get().map(n => n.message)).toContain(refusal))
    expect(deleteSession).not.toHaveBeenCalled()
    expect(listed()).toEqual(['chat-1', 'chat-2', 'home-chat'])
    expect($managedFolders.get().has(LAB_ID)).toBe(true)
    expect($projects.get().map(project => project.id)).toContain(LAB_ID)
  })

  test('Space on the box is for the box: it deletes nothing', async () => {
    const request = answerFolderRpcs(activeGateway)
    const dialog = await openDelete()

    fireEvent.keyDown(within(dialog).getByRole('checkbox', { name: DELETE_TEXT.also }), { key: ' ' })
    await new Promise(done => setTimeout(done))

    expect(request.mock.calls.map(call => call[0])).not.toContain('projects.delete')
    expect($managedFolders.get().has(LAB_ID)).toBe(true)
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
    expect(dialog.textContent).toContain(en.projects.deleteConfirm)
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
