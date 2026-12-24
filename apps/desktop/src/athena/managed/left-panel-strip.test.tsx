// F37b: the left panel has no tabs over its chats for a terminal behind them, and a terminal that closes leaves nothing.
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { findGroup, group } from '@/components/pane-shell/tree/model'
import {
  $hiddenTreePanes,
  $layoutTree,
  bindToolPaneCollapse,
  closeToolPane,
  setPaneCollapsed,
  setTreeGroupTabStrip,
  tabStripVisibleForGroup
} from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { setInterfaceMode } from '@/store/interface-mode'

import { $closedToolRail, LEFT_PANEL_PANE_ID } from './chat-name'
import { $clientConfig, setClientConfigSnapshot } from './client-config'

const allow = (features: Record<string, string>) =>
  setClientConfigSnapshot({ config: { features }, source: 'test', variant: 'athena' })

const open = atom(false)
const zone = () => findGroup($layoutTree.get()!, 'left')!
const strip = () => tabStripVisibleForGroup(zone())

const show = (active: string, panes: string[] = [LEFT_PANEL_PANE_ID, 'terminal']) =>
  $layoutTree.set(group(panes, { active, id: 'left' }))

let offs: (() => void)[] = []

beforeEach(() => {
  setInterfaceMode('advanced')
  allow({})
  offs = [LEFT_PANEL_PANE_ID, 'terminal', 'files'].map(id =>
    registry.register({ area: 'panes', data: { placement: 'left' }, id, render: () => null, title: id })
  )
  open.set(false)
  bindToolPaneCollapse(
    'terminal',
    open,
    () => open.set(false),
    () => open.set(true),
    $closedToolRail
  )
})

afterEach(() => {
  offs.forEach(off => off())
  $layoutTree.set(null)
  $hiddenTreePanes.set(new Set())
  $clientConfig.set(null)
  window.localStorage.clear()
})

describe('the left panel with a terminal behind its chats', () => {
  it('has tabs only while the terminal is in front', () => {
    show(LEFT_PANEL_PANE_ID)
    expect(strip()).toBe(false)

    open.set(true)
    expect(zone().active).toBe('terminal')
    expect(strip()).toBe(true)
  })

  it('has them with the row off, where the user asks for them, and over a pane with no shortcut', () => {
    open.set(true)
    show(LEFT_PANEL_PANE_ID)
    expect(strip()).toBe(false)

    setTreeGroupTabStrip('left', 'always')
    expect(strip()).toBe(true)

    show(LEFT_PANEL_PANE_ID, [LEFT_PANEL_PANE_ID, 'files'])
    expect(strip()).toBe(true)

    show(LEFT_PANEL_PANE_ID)
    allow({ F37b: 'off' })
    expect(strip()).toBe(true)
  })

  it.each([
    ['its shortcut', () => open.set(false)],
    ['Close', () => closeToolPane('terminal')]
  ])('a terminal closed by %s gives the panel back to the chats', (_, close) => {
    show(LEFT_PANEL_PANE_ID)
    open.set(true)
    close()

    expect(zone()).toMatchObject({ active: LEFT_PANEL_PANE_ID })
    expect(zone().minimized).toBeFalsy()
    expect(open.get()).toBe(false)
  })

  it('folds with the row off, as Hermes does, and when the panel itself is closed', () => {
    show(LEFT_PANEL_PANE_ID)
    setPaneCollapsed(LEFT_PANEL_PANE_ID, true)
    expect(zone().minimized).toBe(true)

    allow({ F37b: 'off' })
    show('terminal')
    setPaneCollapsed('terminal', true)
    expect(zone().minimized).toBe(true)
  })
})

it('a closed terminal has a rail only in Advanced with tabs', () => {
  expect($hiddenTreePanes.get().has('terminal')).toBe(true)

  allow({ F37b: 'off' })
  expect($hiddenTreePanes.get().has('terminal')).toBe(false)

  setInterfaceMode('simple')
  expect($hiddenTreePanes.get().has('terminal')).toBe(true)
})
