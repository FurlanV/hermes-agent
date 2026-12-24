// F37b: the chat's name in place of the tab strip, drawn by the real zone over the real layout store.

import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceTabActions, WorkspaceTabMenu } from '@/app/chat/session-tile'
import { PALETTE_AREA, usePaletteContributions } from '@/app/command-palette/contrib'
import { findGroup, group, type LayoutNode, split } from '@/components/pane-shell/tree/model'
import { TreeGroup } from '@/components/pane-shell/tree/renderer/tree-group'
import {
  $layoutTree,
  $narrowViewport,
  declareDefaultTree,
  registerPaneCloser,
  setTreeGroupTabStrip,
  toggleTargetZoneTabStrip
} from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { $interfaceMode, setInterfaceMode } from '@/store/interface-mode'
import { $selectedStoredSessionId, setSessions } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { ChatHeader } from './chat-header'
import { $clientConfig, setClientConfigSnapshot } from './client-config'

const disposers: (() => void)[] = []
const closed: string[] = []

function Zones({ topEdge = false }: { topEdge?: boolean }) {
  const tree = useStore($layoutTree)

  return (
    <MemoryRouter>
      {['main', 'side'].map(id => {
        const node = tree && findGroup(tree, id)

        return node && <TreeGroup key={id} node={node} parentAxis="row" topEdge={topEdge} />
      })}
    </MemoryRouter>
  )
}

const pane = (id: string, title: string, data: object = {}) => {
  disposers.push(
    registry.register({ area: 'panes', data: { placement: 'main', ...data }, id, render: () => <p>{`in ${title}`}</p>, title })
  )
  registerPaneCloser(id, () => void closed.push(id))
}

const show = (tree: LayoutNode, topEdge = false) => {
  $layoutTree.set(tree)

  return render(<Zones topEdge={topEdge} />)
}

/** Enter on the focused control, as the menus and buttons of the app read it. */
const pressEnter = (control: HTMLElement) => {
  act(() => control.focus())
  expect(globalThis.document.activeElement).toBe(control)
  fireEvent.keyDown(control, { key: 'Enter' })
}

const header = () => globalThis.document.querySelector<HTMLElement>('[data-slot="chat-header"]')!

const tablists = () => globalThis.document.querySelectorAll('[role="tablist"]').length

const allow = (features: Record<string, string>) =>
  setClientConfigSnapshot({ config: { features }, source: 'test', variant: 'athena' })

beforeEach(() => {
  stubResizeObserver()
  stubMenuDomApis()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  $narrowViewport.set(false)
  closed.length = 0
  setSessions([{ id: 's1', title: 'Annotate both cohorts' } as never])
  $selectedStoredSessionId.set('s1')
  pane('workspace', 'Annotate both cohorts', {
    tabActions: workspaceTabActions,
    tabWrap: (tab: React.ReactElement) => <WorkspaceTabMenu>{tab}</WorkspaceTabMenu>,
    uncloseable: true
  })
  pane('session-tile:s2', 'Loss-of-function rates')
  pane('session-tile:s3', 'Draft the methods')
  pane('preview:a', 'qc-report.md')
  pane('files', 'Files', { placement: 'right' })
  act(() => setInterfaceMode('simple'))
})

afterEach(() => {
  cleanup()
  disposers.splice(0).forEach(dispose => dispose?.())
  setInterfaceMode('advanced')
  $layoutTree.set(null)
  $selectedStoredSessionId.set(null)
  $clientConfig.set(null)
  setSessions([])
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('in Simple mode', () => {
  it.each([
    ['one chat', ['workspace']],
    ['three chats', ['workspace', 'session-tile:s2', 'session-tile:s3']],
    ['a file preview', ['workspace', 'preview:a']]
  ])('no tab strip with %s', (_, panes) => {
    show(group(panes, { active: 'workspace', id: 'main' }))

    expect(tablists()).toBe(0)
    expect(globalThis.document.querySelector('[data-slot="chat-header"]')!.textContent).toContain('Annotate both cohorts')
  })

  it('a preview beside the chat shows its name and a close button, and no strip either', () => {
    show(
      split('row', [
        group(['workspace'], { active: 'workspace', id: 'main' }),
        group(['preview:a'], { active: 'preview:a', id: 'side' })
      ])
    )

    expect(tablists()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Close qc-report.md' }))
    expect(closed).toEqual(['preview:a'])
  })

  it('a side pane keeps its own strip', () => {
    show(
      split('row', [
        group(['workspace'], { active: 'workspace', id: 'main' }),
        group(['files'], { active: 'files', id: 'side', tabStrip: 'always' })
      ])
    )

    expect(tablists()).toBe(1)
    expect(screen.getByRole('tab', { name: 'Files' })).toBeTruthy()
  })

  it('the name shows even where the user had hidden the strip', () => {
    show(group(['workspace', 'preview:a'], { active: 'workspace', id: 'main', tabStrip: 'never' }))

    expect(screen.getByRole('button', { name: /2 open/ })).toBeTruthy()
  })

  it.each([
    ['the button at the end of the row', 'on', 'Actions for Annotate both cohorts'],
    ['the name, without the look,', 'off', 'Annotate both cohorts']
  ])('%s opens the chat’s own menu from the keyboard, with nothing about a tab bar', async (_, F37, name) => {
    allow({ F37 })
    show(group(['workspace'], { active: 'workspace', id: 'main' }))
    expect(within(header()).getAllByRole('button')).toHaveLength(1)
    pressEnter(screen.getByRole('button', { name }))

    const menu = within(await screen.findByRole('menu'))

    for (const item of [/Rename/, /^Pin/, /Archive/]) {
      expect(menu.getByRole('menuitem', { name: item })).toBeTruthy()
    }

    expect(menu.queryByRole('menuitem', { name: /tab bar|Hide tabs/i })).toBeNull()
  })

  it('a chat with nothing sent has no name and no menu, and gains both with its first message', () => {
    $selectedStoredSessionId.set(null)
    show(group(['workspace'], { active: 'workspace', id: 'main' }))
    expect(header().textContent).toBe('')
    expect(within(header()).queryByRole('button')).toBeNull()

    act(() => $selectedStoredSessionId.set('s1'))
    expect(header().textContent).toBe('Annotate both cohorts')
    expect(screen.getByRole('button', { name: 'Actions for Annotate both cohorts' })).toBeTruthy()
  })

  it('a chat with nothing sent has its name without the look, and no menu', () => {
    allow({ F37: 'off' })
    $selectedStoredSessionId.set(null)
    show(group(['workspace'], { active: 'workspace', id: 'main' }))
    expect(header().textContent).toBe('Annotate both cohorts')
    expect(within(header()).queryByRole('button')).toBeNull()
  })

  it('with more than one thing open the button is about the one in front', () => {
    show(group(['workspace', 'session-tile:s2'], { active: 'workspace', id: 'main' }))
    expect(screen.getByRole('button', { name: /2 open/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Actions for Annotate both cohorts' })).toBeTruthy()
  })

  it('everything open is reached and closed from the keyboard', async () => {
    show(group(['workspace', 'session-tile:s2', 'preview:a'], { active: 'workspace', id: 'main' }))

    const open = async () => {
      pressEnter(screen.getByRole('button', { name: /3 open/ }))
      await screen.findByRole('menu')
    }

    await open()
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual([
      'Annotate both cohorts',
      'Loss-of-function rates',
      'qc-report.md'
    ])
    pressEnter(screen.getByRole('menuitemradio', { name: 'qc-report.md' }))
    expect(findGroup($layoutTree.get()!, 'main')!.active).toBe('preview:a')
    expect(screen.getByText('in qc-report.md')).toBeTruthy()

    for (const name of ['Annotate both cohorts', 'Loss-of-function rates', 'qc-report.md']) {
      await open()
      pressEnter(screen.getByRole('menuitem', { name: `Close ${name}` }))
    }

    expect(closed).toEqual(['workspace', 'session-tile:s2', 'preview:a'])
  })

  it('no control offers to show or hide tabs that are not there', () => {
    const tree = group(['workspace', 'preview:a'], { active: 'workspace', id: 'main' })
    show(tree)
    expect(toggleTargetZoneTabStrip()).toBeNull()
    expect($layoutTree.get()).toEqual(tree)

    for (const [id, action] of [['tabs', 'view.toggleTabStrip'], ['other', undefined]] as const) {
      disposers.push(
        registry.register({ area: PALETTE_AREA, data: { action, id, label: id, run: () => undefined }, id })
      )
    }

    const palette = () => renderHook(() => usePaletteContributions()).result.current.map(row => row.id)
    expect(palette()).toEqual(['other'])
    act(() => setInterfaceMode('advanced'))
    expect(palette()).toEqual(['tabs', 'other'])

    act(() => {
      setInterfaceMode('simple')
      $layoutTree.set(tree)
    })
    fireEvent.contextMenu(globalThis.document.querySelector('[data-slot="chat-header"]')!)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /tabs/i })).toBeNull()
  })

  it('in the title bar band the row moves the window and its buttons do not', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const side = this.dataset.titlebarCluster

      return side === 'left' ? new DOMRect(0, 0, 100, 34) : side === 'right' ? new DOMRect(900, 0, 100, 34) : new DOMRect(0, 0, 1000, 600)
    })
    render(
      <>
        <div data-titlebar-cluster="left" />
        <div data-titlebar-cluster="right" />
      </>
    )
    show(group(['workspace', 'preview:a'], { active: 'preview:a', id: 'main' }), true)

    const header = globalThis.document.querySelector('[data-slot="chat-header"]')!
    expect(header.className).toContain('[-webkit-app-region:drag]')
    expect(header.querySelectorAll('button').length).toBe(2)
    header.querySelectorAll('button').forEach(button => expect(button.className).toContain('app-region:no-drag'))
    expect(globalThis.document.querySelector('[data-window-drag-handle]')).toBeTruthy()

    // The title bar's own buttons keep their room at both ends.
    const zone = globalThis.document.querySelector<HTMLElement>('[data-tree-group="main"]')!
    expect(zone.style.getPropertyValue('--panel-titlebar-left')).toBe('112px')
    expect(zone.style.getPropertyValue('--panel-titlebar-right')).toBe('100px')
    vi.restoreAllMocks()
  })

  it('leaves room for the project before the name', () => {
    render(
      <ChatHeader
        activeId="a"
        belowControls={false}
        inTitlebar={false}
        lead={<a href="#p">SHANK3 cohorts</a>}
        newTab={null}
        onCloseTab={() => undefined}
        onSelectTab={() => undefined}
        tabActions={() => undefined}
        tabs={[{ id: 'a', label: 'Annotate', title: 'Annotate' }]}
      />
    )

    expect(globalThis.document.querySelector('[data-slot="chat-header"]')!.textContent).toBe('SHANK3 cohortsAnnotate')
  })
})

describe('the switch', () => {
  const tree = () => group(['workspace', 'preview:a'], { active: 'workspace', id: 'main' })

  it('Advanced keeps its tabs', () => {
    setInterfaceMode('advanced')
    show(tree())

    expect(screen.getAllByRole('tab')).toHaveLength(2)
    expect(globalThis.document.querySelector('[data-slot="chat-header"]')).toBeNull()
  })

  it('with the row off Simple keeps its tabs, and it does not depend on F37', () => {
    allow({ F37b: 'off' })
    show(tree())
    expect(screen.getAllByRole('tab')).toHaveLength(2)

    act(() => allow({ F37: 'off' }))
    expect(tablists()).toBe(0)
  })

  it('Simple, Advanced, Simple leaves both arrangements as they were', () => {
    declareDefaultTree(group(['workspace'], { active: 'workspace', id: 'main' }))
    const simple = group(['workspace', 'preview:a'], { active: 'preview:a', id: 'main' })

    const advanced = split('row', [
      group(['workspace', 'session-tile:s2'], { active: 'session-tile:s2', id: 'main', tabStrip: 'always' }),
      group(['preview:a'], { active: 'preview:a', id: 'side' })
    ])

    setInterfaceMode('advanced')
    $layoutTree.set(advanced)
    setInterfaceMode('simple')
    $layoutTree.set(simple)
    render(<Zones />)

    act(() => setInterfaceMode('advanced'))
    expect($layoutTree.get()).toEqual(advanced)
    act(() => setInterfaceMode('simple'))
    expect($layoutTree.get()).toEqual(simple)
    act(() => setInterfaceMode('advanced'))
    expect($layoutTree.get()).toEqual(advanced)
    expect($interfaceMode.get()).toBe('advanced')
    // Hiding tabs in Advanced is still the user's to do.
    act(() => setTreeGroupTabStrip('main', 'never'))
    expect(tablists()).toBe(1)
  })
})
