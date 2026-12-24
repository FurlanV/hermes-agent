// F37 slice 24: the project of a chat, beside its name: in the header of Simple mode, and in the tab and the menu of
// Advanced. The real zone and the real menu of a chat draw it.

import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceTabActions, WorkspaceTabMenu } from '@/app/chat/session-tile'
import { findGroup, group } from '@/components/pane-shell/tree/model'
import { TreeGroup } from '@/components/pane-shell/tree/renderer/tree-group'
import { $layoutTree, $narrowViewport } from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { setInterfaceMode } from '@/store/interface-mode'
import { $selectedStoredSessionId, setSessions } from '@/store/session'

import { openFolderPage } from './folder-page'
import { answerFolderRpcs, LAB_ID, LAB_PATH, mine, resetFolderTree } from './folder-tree-fixture'
import { applyFoldersConfig } from './folders-fixture'
import { $projectTreeOwner } from './new-chat-scope'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true)
}))

vi.mock('./folder-page', async original => ({
  ...(await original<Record<string, unknown>>()),
  openFolderPage: vi.fn(async () => true)
}))

const gw = await import('@/store/gateway')
const disposers: (() => void)[] = []

function Zone() {
  const tree = useStore($layoutTree)
  const node = tree && findGroup(tree, 'main')

  return <MemoryRouter>{node && <TreeGroup node={node} parentAxis="row" />}</MemoryRouter>
}

const pane = (id: string, title: string, data: object = {}) =>
  disposers.push(registry.register({ area: 'panes', data: { placement: 'main', ...data }, id, render: () => null, title }))

const show = (panes = ['workspace']) => {
  $layoutTree.set(group(panes, { active: 'workspace', id: 'main' }))

  return render(<Zone />)
}

const chat = (row: object = {}) => {
  setSessions([
    { cwd: LAB_PATH, id: 's1', message_count: 2, profile: 'default', title: 'Annotate both cohorts', ...row } as never,
    { cwd: mine.path, id: 's2', message_count: 2, profile: 'default', title: 'Rates' } as never
  ])
  $selectedStoredSessionId.set('s1')
}

const header = () => globalThis.document.querySelector('[data-slot="chat-header"]')!

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  $narrowViewport.set(false)
  resetFolderTree()
  answerFolderRpcs(vi.mocked(gw.activeGateway))
  $projectTreeOwner.set({ connectionId: null, profile: 'default' })
  chat()
  pane('workspace', 'Annotate both cohorts', {
    tabActions: workspaceTabActions,
    tabWrap: (tab: ReactElement) => <WorkspaceTabMenu>{tab}</WorkspaceTabMenu>,
    uncloseable: true
  })
  pane('session-tile:s2', 'Rates')
  act(() => setInterfaceMode('simple'))
})

afterEach(() => {
  cleanup()
  disposers.splice(0).forEach(dispose => dispose())
  setInterfaceMode('advanced')
  $layoutTree.set(null)
  $selectedStoredSessionId.set(null)
  $projectTreeOwner.set(null)
  setSessions([])
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('the header in Simple mode', () => {
  it('has the project before the chat’s name, and a click opens the project’s page', () => {
    disposers.push(applyFoldersConfig())
    show()

    expect(header().textContent).toBe('LabAnnotate both cohorts')
    fireEvent.click(within(header() as HTMLElement).getByRole('button', { name: 'Lab' }))
    expect(openFolderPage).toHaveBeenCalledWith(LAB_ID)
  })

  it('with the look off a “›” stands between them, as before', () => {
    disposers.push(applyFoldersConfig({ F37: 'off' }))
    show()
    expect(header().textContent).toBe('Lab›Annotate both cohorts')
  })

  it('a project made from a folder of the user’s has no page: its name is plain text', () => {
    disposers.push(applyFoldersConfig())
    chat({ cwd: mine.path })
    show()

    expect(header().textContent).toBe('MineAnnotate both cohorts')
    expect(within(header() as HTMLElement).queryByRole('button', { name: 'Mine' })).toBeNull()
  })

  it('the project gives up its width before the name does', () => {
    disposers.push(applyFoldersConfig())
    show()

    // jsdom has no layout: the share of the shrinking is what the browser goes by.
    const project = header().querySelector('[data-slot="chat-project"]')!
    expect(project.className).toMatch(/\bshrink-\[99999\]/)
    expect(project.querySelector('.truncate')).not.toBeNull()
  })

  it.each([
    ['a chat in no project', {}, { cwd: '' }],
    ['a chat of another profile', {}, { profile: 'other' }],
    ['folders off', { F18: 'off' }, {}],
    ['projects off for the role', { F18p: 'off' }, {}]
  ] as const)('%s: the name alone', (_name, features, row) => {
    disposers.push(applyFoldersConfig(features))
    chat(row)
    show()

    expect(header().textContent).toBe('Annotate both cohorts')
  })
})

describe('with tabs, in Advanced with row F37b off', () => {
  const tipOf = async (tab: HTMLElement) => {
    const label = tab.querySelector('.truncate')!
    vi.useFakeTimers()
    fireEvent.pointerEnter(label)
    fireEvent.pointerMove(label)
    await act(async () => void vi.advanceTimersByTime(700))
    vi.useRealTimers()

    return globalThis.document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? ''
  }

  it('the tab’s tip has the project', async () => {
    setInterfaceMode('advanced')
    disposers.push(applyFoldersConfig({ F37b: 'off' }))
    show(['workspace', 'session-tile:s2'])

    expect(await tipOf(screen.getAllByRole('tab')[0]!)).toContain('Project: Lab')
    expect(screen.getAllByRole('tab')[0]!.textContent).not.toContain('Lab')
  })

  it('with the look off the tab has no such tip', async () => {
    setInterfaceMode('advanced')
    disposers.push(applyFoldersConfig({ F37: 'off', F37b: 'off' }))
    show(['workspace', 'session-tile:s2'])

    expect(await tipOf(screen.getAllByRole('tab')[0]!)).not.toContain('Project')
  })

  it.each([
    ['on', {}, true],
    ['off', { F37: 'off' }, false]
  ] as const)('the chat’s menu with the look %s', async (_name, features, there) => {
    setInterfaceMode('advanced')
    disposers.push(applyFoldersConfig({ ...features, F37b: 'off' }))
    show(['workspace', 'session-tile:s2'])
    fireEvent.contextMenu(screen.getAllByRole('tab')[0]!)

    const menu = within(await screen.findByRole('menu'))
    const item = menu.queryByRole('menuitem', { name: 'Project: Lab' })
    expect(Boolean(item)).toBe(there)

    if (item) {
      fireEvent.click(item)
      expect(openFolderPage).toHaveBeenCalledWith(LAB_ID)
    }
  })
})
