// F37: what is at the window's edges under the look: where the left panel is, and what is under the native buttons.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { TITLEBAR_CHROME_CHANGED_EVENT } from '@/app/shell/titlebar'
import { group, split } from '@/components/pane-shell/tree/model'
import { $collapsedTreeSides, $layoutTree, $narrowViewport } from '@/components/pane-shell/tree/store'
import { registry } from '@/contrib/registry'
import { $panesFlipped } from '@/store/layout'
import { $connection } from '@/store/session'

import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'
import { buttonsPlace, CAPTION_ATTRIBUTE, installWindowFrame, PANEL_ATTRIBUTE, panelPlace } from './window-frame'

const tree = split('row', [group(['sessions']), group(['workspace'])])

describe('where the left panel is', () => {
  test('at the start of the window, at its end when the sides are swapped, closed, or not in this window', () => {
    expect(panelPlace(tree, true, false)).toBe('start')
    expect(panelPlace(tree, true, true)).toBe('end')
    expect(panelPlace(tree, false, true)).toBe('closed')
    expect(panelPlace(group(['workspace']), false, false)).toBe('none')
    expect(panelPlace(null, false, false)).toBe('none')
  })

  test('says what is under the native buttons: the panel, or the sheet', () => {
    expect((['start', 'end', 'closed', 'none'] as const).map(buttonsPlace)).toEqual([
      'panel',
      'sheet',
      'sheet',
      'panel'
    ])
  })
})

describe('the frame of the window', () => {
  const place = vi.fn()
  const moved = vi.fn()

  let undo = () => {}

  let offPane = () => {}

  const root = document.documentElement
  const attributes = () => [root.getAttribute(PANEL_ATTRIBUTE), root.hasAttribute(CAPTION_ATTRIBUTE)]

  beforeEach(() => {
    offPane = registry.register({
      area: 'panes',
      data: { placement: 'left' },
      id: 'sessions',
      render: () => null,
      title: 'sessions'
    })
    vi.stubGlobal('athenaDesktop', { windowChrome: { place } })
    window.addEventListener(TITLEBAR_CHROME_CHANGED_EVENT, moved)
    $clientConfig.set(lookConfig('on'))
    $layoutTree.set(tree)
    $collapsedTreeSides.set(new Set())
    $narrowViewport.set(false)
    $panesFlipped.set(false)
    undo = installWindowFrame()
  })

  afterEach(() => {
    undo()
    offPane()
    window.removeEventListener(TITLEBAR_CHROME_CHANGED_EVENT, moved)
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    $clientConfig.set(null)
    $layoutTree.set(null)
    $narrowViewport.set(false)
    $connection.set(null)
  })

  test('follows the panel, tells main, and has the title bar measure again', () => {
    expect(attributes()).toEqual(['start', false])
    expect(place).toHaveBeenLastCalledWith('panel')

    moved.mockClear()
    $collapsedTreeSides.set(new Set(['left']))
    expect(attributes()).toEqual(['closed', false])
    expect(place).toHaveBeenLastCalledWith('sheet')
    expect(moved).toHaveBeenCalled()
  })

  test('knows a system that draws its buttons over the sheet’s corner', () => {
    $connection.set({ nativeOverlayWidth: 144 } as never)
    expect(attributes()).toEqual(['start', true])
    $connection.set({ nativeOverlayWidth: 0 } as never)
    expect(attributes()).toEqual(['start', false])
  })

  test('is not there with row F37 off, and main puts the buttons back', () => {
    $connection.set({ nativeOverlayWidth: 144 } as never)
    $clientConfig.set(lookConfig('off'))
    expect(attributes()).toEqual([null, false])
    expect(place).toHaveBeenLastCalledWith(null)
  })
})
