// F37 slice 28: the overview in the menu of a project's page: pause, resume, and read the chats from before.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { ConfirmHost } from '@/components/confirm-host'
import { I18nProvider } from '@/i18n'
import { settleConfirm } from '@/store/confirm'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $projectTree } from '@/store/projects'

import { FOLDER_MENU_TEXT } from './folder-menu'
import { answerFolderRpcs, en, lab, LAB_ID, openProjectMenu, resetFolderTree } from './folder-tree-fixture'
import { applyFoldersConfig } from './folders-fixture'
import {
  $projectOverviews,
  OVERVIEW_GET_RPC,
  OVERVIEW_PAUSE_RPC,
  OVERVIEW_READ_EARLIER_RPC,
  type OverviewWriter,
  refreshOverview
} from './overview'
import { overviewAnswer, writer } from './overview-fixture'
import { OVERVIEW_TEXT as TEXT } from './overview-text'
import { ProjectBarMenu } from './project-bar-menu'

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

let restore: () => void = () => {}
let folders: ReturnType<typeof answerFolderRpcs>
let answer = writer()

const request = vi.fn(async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
  if (method === OVERVIEW_PAUSE_RPC) {
    answer = { ...answer, state: params!.paused ? 'paused' : 'on' }
  }

  return method.startsWith('overview.') ? overviewAnswer({ writer: answer }) : folders(method, params)
})

beforeEach(async () => {
  resetFolderTree()
  $projectOverviews.set({})
  $projectTree.set([lab])
  restore = applyFoldersConfig()
  folders = answerFolderRpcs(activeGateway)
  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)
})

afterEach(() => {
  settleConfirm(false)
  cleanup()
  clearNotifications()
  restore()
  vi.clearAllMocks()
})

async function openMenu(state: Partial<OverviewWriter> | null) {
  if (state) {
    answer = writer(state)
    await refreshOverview(LAB_ID)
  }

  render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        <ProjectBarMenu projectId={LAB_ID} />
        <ConfirmHost />
      </I18nProvider>
    </MemoryRouter>
  )

  const button = screen.getByRole('button', { name: en.projects.menu })

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false })
  fireEvent.click(button)
  await screen.findByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })
}

const item = (name: string) => screen.queryByRole('menuitem', { name })

const calls = () =>
  request.mock.calls.filter(([method]) => method.startsWith('overview.') && method !== OVERVIEW_GET_RPC)

test('pause, then resume', async () => {
  await openMenu({ state: 'on' })
  expect(item(TEXT.menuResume)).toBeNull()
  await act(async () => void fireEvent.click(item(TEXT.menuPause)!))
  expect($projectOverviews.get()[LAB_ID]!.writer.state).toBe('paused')
  cleanup()

  await openMenu({ state: 'paused' })
  expect(item(TEXT.menuPause)).toBeNull()
  await act(async () => void fireEvent.click(item(TEXT.menuResume)!))
  expect(calls()).toEqual([
    [OVERVIEW_PAUSE_RPC, { id: LAB_ID, paused: true, profile: 'default' }],
    [OVERVIEW_PAUSE_RPC, { id: LAB_ID, paused: false, profile: 'default' }]
  ])
})

test('a pause that fails is said', async () => {
  await openMenu({ state: 'waiting' })
  request.mockRejectedValueOnce(new Error('Not connected'))
  await act(async () => void fireEvent.click(item(TEXT.menuPause)!))
  expect($notifications.get()).toHaveLength(1)
})

test.each([
  [1, 'the 1 earlier chat'],
  [12, 'the 12 earlier chats']
])('%i earlier chats are read only after a yes', async (earlier_chats, words) => {
  await openMenu({ earlier_chats })
  fireEvent.click(item(TEXT.menuBuild)!)
  expect((await screen.findByRole('dialog')).textContent).toContain(`Athena reads ${words} of this project`)
  expect(calls()).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: TEXT.buildYes }))
  await waitFor(() => expect(calls()).toEqual([[OVERVIEW_READ_EARLIER_RPC, { id: LAB_ID, profile: 'default' }]]))
})

test('Cancel reads nothing', async () => {
  await openMenu({ earlier_chats: 3 })
  fireEvent.click(item(TEXT.menuBuild)!)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  await act(async () => {})
  expect(calls()).toEqual([])
})

test.each([
  ['no earlier chats', { earlier_chats: 0 }],
  ['updates paused', { earlier_chats: 3, state: 'paused' as const }],
  ['the writer waits for the HPC', { earlier_chats: 3, state: 'waiting' as const }]
])('%s: nothing to build from', async (_name, state) => {
  await openMenu(state)
  expect(item(TEXT.menuBuild)).toBeNull()
})

test('while Athena reads, it cannot be asked again', async () => {
  await openMenu({ earlier_chats: 3, working: true })
  expect(item(TEXT.menuBuild)!.getAttribute('aria-disabled')).toBe('true')
})

const OURS = [TEXT.menuPause, TEXT.menuResume, TEXT.menuBuild]

test.each([
  ['no model writes overviews', { earlier_chats: 3, state: 'off' as const }],
  ['the page has no overview yet', null]
])('%s: the menu has nothing about it', async (_name, state) => {
  await openMenu(state)
  expect(OURS.map(item)).toEqual([null, null, null])
})

test('row F37d off: the menu has nothing about it, whatever was read before', async () => {
  answer = writer({ earlier_chats: 3 })
  await refreshOverview(LAB_ID)
  restore()
  restore = applyFoldersConfig({ F37d: 'off' })
  await openMenu(null)
  expect(OURS.map(item)).toEqual([null, null, null])
})

test('the menu of the row in the left panel has nothing about it', async () => {
  answer = writer({ earlier_chats: 3 })
  await refreshOverview(LAB_ID)
  openProjectMenu(lab)
  await screen.findByRole('menuitem', { name: FOLDER_MENU_TEXT.addFiles })
  expect(OURS.map(item)).toEqual([null, null, null])
})
