// F18 slice 09: files and directories dropped from the system on a managed folder's row in the left panel are added
// as with "Add files" (the paths come from the preload's `getPathForFile`), and the row shows a drop state while they
// are over it. On a project made from an existing disk folder the drop adds nothing and says why. A drag that carries
// no files (a chat is dragged with upstream's pointer drag) is left alone. With row F18 off, or in a stock build, the
// row takes no drop.
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { $notifications } from '@/store/notifications'

import { FOLDERS_FILES_ADD_RPC } from '../../../electron/athena/project-folders-types'

import { DROP_TEXT } from './folder-drop'
import {
  answerFolderRpcs,
  fileDrag,
  installPathForFile,
  lab,
  LAB_ID,
  mine,
  renderProjectRow,
  resetFolderTree
} from './folder-tree-fixture'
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

let restore: () => void = () => {}

beforeAll(installPathForFile)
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

  test('files and directories dropped on a managed folder are added, with a drop state while over it', async () => {
    const request = answerFolderRpcs(activeGateway)
    const row = renderProjectRow(lab)
    const drag = fileDrag(['/Users/someone/a.docx', '/Users/someone/Survey'])

    fireEvent.dragEnter(row, { dataTransfer: drag })
    expect(row.getAttribute('data-athena-file-drop')).toBe('true')
    fireEvent.dragOver(row, { dataTransfer: drag })
    expect(drag.dropEffect).toBe('copy')
    fireEvent.drop(row, { dataTransfer: drag })
    expect(row.getAttribute('data-athena-file-drop')).toBeNull()

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(FOLDERS_FILES_ADD_RPC, {
        id: LAB_ID,
        paths: ['/Users/someone/a.docx', '/Users/someone/Survey'],
        profile: 'default'
      })
    )
  })

  test('a drop on a project made from an existing disk folder adds nothing and says why', () => {
    const request = answerFolderRpcs(activeGateway)
    const row = renderProjectRow(mine)
    const drag = fileDrag(['/Users/someone/a.docx'])

    fireEvent.dragEnter(row, { dataTransfer: drag })
    expect(row.getAttribute('data-athena-file-drop')).toBeNull()
    fireEvent.drop(row, { dataTransfer: drag })

    expect($notifications.get().map(n => n.message)).toContain(DROP_TEXT.notManaged)
    expect(request.mock.calls.map(call => call[0])).not.toContain(FOLDERS_FILES_ADD_RPC)
  })

  test('a drag that carries no files is left alone (a chat drag is upstream’s pointer drag)', () => {
    answerFolderRpcs(activeGateway)
    const row = renderProjectRow(lab)

    fireEvent.dragEnter(row, { dataTransfer: { getData: () => '', types: ['text/plain'] } })
    expect(row.getAttribute('data-athena-file-drop')).toBeNull()
  })
})

describe.each([
  ['row F18 off', { F18: 'off' as const }, {}],
  ['a stock build', {}, { variant: 'stock' as const }]
])('%s', (_name, features, options) => {
  beforeEach(() => {
    restore = applyFoldersConfig(features, options)
  })

  test('the row takes no drop', () => {
    const request = answerFolderRpcs(activeGateway)
    const row = renderProjectRow(lab)

    fireEvent.dragEnter(row, { dataTransfer: fileDrag(['/x/a.docx']) })
    expect(row.getAttribute('data-athena-file-drop')).toBeNull()
    act(() => void fireEvent.drop(row, { dataTransfer: fileDrag(['/x/a.docx']) }))
    expect(request).not.toHaveBeenCalled()
  })
})
