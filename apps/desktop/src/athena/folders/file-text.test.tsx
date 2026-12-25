// F18 slice 15: the folder page marks a document while it is converted to text and one that has no text copy, and asks
// again until the conversion is done. With row F18 off, or in a stock build, there is no page and no mark.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $activeGatewayProfile, setShowAllProfiles } from '@/store/profile'
import { $projects } from '@/store/projects'

import { FOLDERS_FILES_LIST_RPC } from '../../../electron/athena/project-folders-types'

import { FILE_TEXT, TEXT_REFRESH_MS } from './file-text'
import { $folderFiles, type FolderFileInfo } from './files'
import { FolderPage, folderPagePath } from './folder-page'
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
const activeGateway = vi.mocked(gw.activeGateway)

const ID = 'p_5e6f7a8b'
const PATH = '/Users/someone/Documents/Athena/Papers'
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
  name: 'Papers',
  primary_path: PATH,
  slug: 'papers'
}

const base = { modified: 1_800_000_000, size: 2048 }

let files: FolderFileInfo[]

function gateway() {
  const request = vi.fn(async (method: string) => {
    if (method === 'folders.list') {
      return { folders: [folder] }
    }

    if (method === FOLDERS_FILES_LIST_RPC) {
      return { files, folder, status: 'ok' }
    }

    return { active_id: null, projects: [], scoped_session_ids: [] }
  })

  activeGateway.mockReturnValue({ connectionState: 'open', request } as never)

  return request
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[folderPagePath(ID)]}>
      <FolderPage />
    </MemoryRouter>
  )
}

function listCalls(request: ReturnType<typeof gateway>): number {
  return request.mock.calls.filter(([method]) => method === FOLDERS_FILES_LIST_RPC).length
}

let restore: () => void = () => {}

beforeEach(() => {
  $activeGatewayProfile.set('default')
  setShowAllProfiles(false)
  $projects.set([project])
  $managedFolders.set(new Map([[ID, folder]]))
  $folderFiles.set({})
  files = [
    { ...base, name: 'paper.pdf', path: 'paper.pdf', text: { markdown: '.athena/text/paper.pdf.md', status: 'ready' } },
    { ...base, name: 'broken.pdf', path: 'broken.pdf', text: { reason: 'the PDF is damaged', status: 'failed' } },
    { ...base, name: 'data.csv', path: 'data.csv' }
  ]
})

afterEach(() => {
  cleanup()
  restore()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('row F18 on, Athena build', () => {
  beforeEach(() => {
    restore = applyFoldersConfig({ F37: 'off' })
  })

  test('a file with no text copy says so; a converted one and a .csv show no mark', async () => {
    gateway()
    renderPage()

    const rows = await screen.findAllByTestId('athena-folder-file')

    expect(rows[0].textContent).not.toContain(FILE_TEXT.failed)
    expect(rows[1].textContent).toContain(FILE_TEXT.failed)
    expect(screen.getByRole('note', { name: FILE_TEXT.failedHint('the PDF is damaged') })).toBeTruthy()
    expect(rows[2].textContent).not.toContain(FILE_TEXT.failed)
    expect(screen.getAllByTestId('athena-file-text')).toHaveLength(1)
  })

  test('a file being converted is marked, and the page asks again until it is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    files = [{ ...base, name: 'paper.pdf', path: 'paper.pdf', text: { status: 'converting' } }]
    const request = gateway()

    renderPage()
    expect(await screen.findByText(FILE_TEXT.converting)).toBeTruthy()
    const before = listCalls(request)

    files = [{ ...base, name: 'paper.pdf', path: 'paper.pdf', text: { status: 'ready' } }]
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEXT_REFRESH_MS + 10)
    })

    await waitFor(() => expect(screen.queryByText(FILE_TEXT.converting)).toBeNull())
    expect(listCalls(request)).toBeGreaterThan(before)
    const settled = listCalls(request)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEXT_REFRESH_MS * 3)
    })
    expect(listCalls(request)).toBe(settled) // nothing converting: no more asking
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('no page and no text marks', async () => {
    const request = gateway()

    files = [{ ...base, name: 'paper.pdf', path: 'paper.pdf', text: { status: 'converting' } }]
    renderPage()

    expect(screen.queryByTestId('athena-folder-page')).toBeNull()
    expect(screen.queryByTestId('athena-file-text')).toBeNull()
    expect(listCalls(request)).toBe(0)
  })
})
