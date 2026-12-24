// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { TitlebarControls } from '@/app/shell/titlebar-controls'
import { $layoutEditMode } from '@/components/pane-shell/edit-mode'
import * as treeStore from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { KEYBINDS_AREA } from '@/lib/keybinds/actions'
import * as hud from '@/store/hud'
import { setInterfaceMode } from '@/store/interface-mode'
import { $panesFlipped } from '@/store/layout'
import { setTitlebarAppActionsSide, titlebarAppActionsClusterCounts } from '@/store/titlebar-app-actions'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { $clientConfig } from '../managed/client-config'
import { managedSnapshot, SOL } from '../managed/managed-models-fixture'

import { $titlebarArrangement } from './titlebar-tools'

vi.mock('@/store/hud', async original => ({
  ...(await original<typeof hud>()),
  canUseHud: () => true,
  toggleHud: vi.fn()
}))

function look(on: boolean) {
  const snapshot = managedSnapshot([SOL])

  $clientConfig.set({ ...snapshot, config: { ...snapshot.config, features: { F37: on ? 'on' : 'off' } } } as never)
}

const openSettings = vi.fn()

function draw(path = '/') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider configClient={null} initialLocale="en">
        <TitlebarControls onOpenSettings={openSettings} />
      </I18nProvider>
    </MemoryRouter>
  )
}

const cluster = (side: 'left' | 'right') =>
  window.document.querySelector<HTMLElement>(`[data-titlebar-cluster="${side}"]`)!

const names = (side: 'left' | 'right') =>
  within(cluster(side))
    .queryAllByRole('button')
    .map(button => button.getAttribute('aria-label'))

const openMenu = () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Layout' }), { key: 'Enter' })

  return screen.getByRole('menu')
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
  // The controller registers this one.
  registry.register({
    area: KEYBINDS_AREA,
    data: { defaults: ['mod+shift+\\'], id: 'layout.editMode', label: 'Toggle layout edit mode', run: () => {} },
    id: 'layout.editMode'
  })
})

beforeEach(() => {
  look(true)
  setInterfaceMode('advanced')
  setTitlebarAppActionsSide('right')
})

afterEach(() => {
  cleanup()
  $layoutEditMode.set(false)
  vi.clearAllMocks()
})

describe('the buttons of the title bar under the look', () => {
  test('Advanced shows Settings, Layout and the right panel; Simple shows Settings only', () => {
    draw()
    expect(names('left')).toHaveLength(1)
    expect(names('right')).toEqual(['Open settings', 'Layout', expect.stringMatching(/right sidebar/)])

    cleanup()
    setInterfaceMode('simple')
    draw()
    expect(names('right')).toEqual(['Open settings'])
  })

  test('with the row off the title bar is as before', () => {
    look(false)
    draw()

    expect(names('right')).toEqual([
      'Open settings',
      'Layout editor',
      'HUD mode',
      'Swap sidebar sides',
      expect.stringMatching(/right sidebar/)
    ])
  })

  test.each(['left', 'right'] as const)('the space kept beside the tabs is the buttons shown, App Actions %s', side => {
    for (const on of [true, false]) {
      for (const mode of ['simple', 'advanced'] as const) {
        look(on)
        setInterfaceMode(mode)
        setTitlebarAppActionsSide(side)
        draw()

        expect(titlebarAppActionsClusterCounts(side, 0, 0, mode, $titlebarArrangement.get())).toEqual({
          left: names('left').length,
          right: names('right').length
        })
        cleanup()
      }
    }
  })
})

// Settings is a page in the sheet: the panel beside it keeps its button, and the page has its own at the right.
describe('beside Settings', () => {
  afterEach(() => $panesFlipped.set(false))

  test('the title bar has the button of the panel and no other', () => {
    draw('/settings')
    expect(names('left')).toEqual([expect.stringMatching(/sidebar/)])
    expect(cluster('right')).toBeNull()

    cleanup()
    $panesFlipped.set(true)
    draw('/settings')
    expect(cluster('left')).toBeNull()
    expect(names('right')).toEqual([expect.stringMatching(/sidebar/)])
  })

  test('another overlay, or Settings with the row off, has no button of the title bar', () => {
    draw('/command-center')
    expect(cluster('left')).toBeNull()

    cleanup()
    look(false)
    draw('/settings')
    expect(cluster('left')).toBeNull()
  })
})

describe('the Layout menu', () => {
  test('opens by keyboard, names each item and shows its shortcut', async () => {
    draw()

    const menu = openMenu()
    const items = within(menu).getAllByRole('menuitem')

    expect(items.map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Layout editor.+/),
      expect.stringMatching(/^Swap sidebar sides.+/),
      expect.stringMatching(/^HUD mode.+/),
      'Reset layout'
    ])

    await waitFor(() => expect(menu.contains(window.document.activeElement)).toBe(true))
    fireEvent.keyDown(window.document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  test('each item does what its button did', () => {
    const reset = vi.spyOn(treeStore, 'resetLayoutTree').mockImplementation(() => {})

    draw()
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: /Layout editor/ }))
    expect($layoutEditMode.get()).toBe(true)

    const flipped = $panesFlipped.get()

    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: /Swap sidebar sides/ }))
    expect($panesFlipped.get()).toBe(!flipped)

    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: /HUD mode/ }))
    expect(hud.toggleHud).toHaveBeenCalledOnce()

    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Reset layout' }))
    expect(reset).toHaveBeenCalledOnce()
  })
})
