// F39 slice 03: a chat of a project has the project's name and tabs above it, with Chats marked. The real zone draws
// it. A chat with no project, one of a project without a page, one opened beside another, and every chat while row F39
// or the look is off have the header they had.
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
import { $routeRequest } from '@/store/recovery-requests'
import { $selectedStoredSessionId, setSessions } from '@/store/session'

import { answerFolderRpcs, LAB_ID, LAB_PATH, mine, resetFolderTree } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $projectTreeOwner } from '../folders/new-chat-scope'

import { projectPagePath } from './address'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  isActivePrimary: vi.fn(() => true)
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

const show = (panes = ['workspace'], active = panes[0]!) => {
  $layoutTree.set(group(panes, { active, id: 'main' }))

  return render(<Zone />)
}

const chat = (row: object = {}) => {
  setSessions([
    { cwd: LAB_PATH, id: 's1', message_count: 2, profile: 'default', title: 'Annotate both cohorts', ...row } as never,
    { cwd: LAB_PATH, id: 's2', message_count: 2, profile: 'default', title: 'Rates' } as never
  ])
  $selectedStoredSessionId.set('s1')
}

const header = () => globalThis.document.querySelector('[data-slot="chat-header"]')!
const tabs = () => screen.queryByRole('tablist', { name: 'Project' })
const drawn = () => header().parentElement!.innerHTML.replace(/«r[^»]*»|_r_\w+_|radix-[^"\s]+/g, 'id')

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  $narrowViewport.set(false)
  resetFolderTree()
  answerFolderRpcs(vi.mocked(gw.activeGateway))
  $projectTreeOwner.set({ connectionId: null, profile: 'default' })
  $routeRequest.set(null)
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
  $routeRequest.set(null)
  setSessions([])
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('above an open chat', () => {
  it.each(['simple', 'advanced'] as const)('are the project’s name and its tabs, Chats marked (%s)', mode => {
    act(() => setInterfaceMode(mode))
    disposers.push(applyFoldersConfig({ F39: 'on' }))
    show()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Lab')
    const own = within(tabs()!)
    expect(own.getByRole('tab', { selected: true }).textContent).toContain('Chats')
    expect(own.getAllByRole('tab', { selected: false }).map(tab => tab.textContent)).toEqual([
      'Overview',
      'Backlog',
      'Compute',
      'Files'
    ])
    // The project is said once: the chat's own row has the chat's name alone.
    expect(header().textContent).toBe('Annotate both cohorts')
  })

  it('each tab leads to the project’s page, Chats too', () => {
    disposers.push(applyFoldersConfig({ F39: 'on' }))
    show()

    for (const [name, tab] of [
      ['Overview', 'overview'],
      ['Backlog', 'backlog'],
      ['Chats', 'chats'],
      ['Compute', 'compute'],
      ['Files', 'files']
    ] as const) {
      fireEvent.click(within(tabs()!).getByRole('tab', { name: new RegExp(`^${name}`) }))
      expect($routeRequest.get()?.path).toBe(projectPagePath(LAB_ID, tab))
    }
  })

  it('stay with a second chat of the project in the same place', () => {
    disposers.push(applyFoldersConfig({ F39: 'on' }))
    show(['workspace', 'session-tile:s2'], 'session-tile:s2')
    expect(tabs()).toBeTruthy()
  })
})

describe('the header is as it was', () => {
  it.each([
    ['a chat in no project', {}, { cwd: '' }],
    ['a project without a page', {}, { cwd: mine.path }],
    ['the look off', { F37: 'off' }, {}],
    ['folders off', { F18: 'off' }, {}]
  ] as const)('%s', (_name, features, row) => {
    const draw = (F39: 'off' | 'on') => {
      const off = applyFoldersConfig({ ...features, F39 })
      chat(row)
      show()
      const html = drawn()
      expect(tabs()).toBeNull()
      cleanup()
      off()

      return html
    }

    expect(draw('on')).toBe(draw('off'))
  })

  it('a chat opened beside another says its project before its name', () => {
    disposers.push(applyFoldersConfig({ F39: 'on' }))
    show(['session-tile:s2'])
    expect(tabs()).toBeNull()
    expect(header().textContent).toBe('LabRates')
  })
})
