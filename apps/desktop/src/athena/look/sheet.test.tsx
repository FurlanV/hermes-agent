// F37 slice 03: which panes are the frame and which are the sheet, and the colours the window itself gets.
import { cleanup, render } from '@testing-library/react'
import { act } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { BASIC_TREE, DEFAULT_TREE, DEMO_TREE } from '@/app/contrib/layout-presets'
import { group, type LayoutNode, mirrorTreeHorizontal, split } from '@/components/pane-shell/tree/model'

import type { ClientConfigSnapshot } from '../managed/client-config'

import { sheetAttributes } from './sheet'

/** `surface start|end` of each child of a split, with the children at `closed` taking no room. "-" is another pane. */
const parts = (tree: LayoutNode, closed: number[] = []) => {
  if (tree.type !== 'split') {
    return []
  }

  const tracks = tree.children.map((child, i) => ({ child, collapsed: closed.includes(i) }))

  return sheetAttributes(tracks, tree.orientation === 'row').map(part =>
    part['data-sheet-surface'] === 'sheet'
      ? `sheet ${part['data-sheet-start'] ?? '-'}|${part['data-sheet-end'] ?? '-'}`
      : (part['data-sheet-surface'] ?? '')
  )
}

const sessions = () => group(['sessions'])
const files = () => group(['files'])
const chat = () => group(['workspace'])

describe('the frame and the sheet', () => {
  test('the left panel is the frame, and the sheet goes from it to the edge of the window', () => {
    expect(parts(BASIC_TREE).slice(0, 2)).toEqual(['frame', 'sheet panel|-'])
    expect(parts(BASIC_TREE).at(-1)).toBe('sheet -|window')
    expect(parts(DEFAULT_TREE).filter(part => part === 'frame')).toHaveLength(1)
  })

  test('on the other side when the panels are swapped', () => {
    expect(parts(mirrorTreeHorizontal(split('row', [sessions(), chat()])))).toEqual(['sheet window|panel', 'frame'])
  })

  test('a closed panel leaves the sheet between the two edges of the window', () => {
    expect(parts(split('row', [sessions(), chat()]), [0])).toEqual(['frame', 'sheet window|window'])
  })

  test('panes next to each other are one sheet, round at its two ends, past any pane that is hidden', () => {
    const tree = split('row', [sessions(), files(), chat()])

    expect(parts(tree)).toEqual(['frame', 'sheet panel|-', 'sheet -|window'])
    // The hidden one keeps its mark: it is not on screen, and opens with the right corners.
    expect(parts(tree, [1])).toEqual(['frame', 'sheet panel|-', 'sheet panel|window'])
    expect(parts(split('row', [sessions(), chat(), files()]), [2])[1]).toBe('sheet panel|window')
  })

  test('a pane docked under the panel is on the frame with it', () => {
    expect(parts(split('row', [split('column', [sessions(), files()]), chat()]))).toEqual([
      'frame',
      'sheet panel|window'
    ])
  })

  test('a split that holds both is told apart inside, and one without the panel is left alone', () => {
    const inner = split('row', [sessions(), chat()])
    const outer = split('column', [inner, group(['terminal'])])

    expect(parts(outer)).toEqual(['', 'sheet window|window'])
    // The terminal under them has no bar of the window above it.
    expect(
      sheetAttributes(
        outer.children.map(child => ({ child, collapsed: false })),
        false
      ).map(part => part['data-sheet-below'])
    ).toEqual([undefined, ''])
    expect(parts(split('row', [chat(), files()]))).toEqual(['', ''])
    expect(parts(DEMO_TREE)).toEqual([])
  })
})

const snapshot = (F37: 'off' | 'on'): ClientConfigSnapshot => ({
  config: { features: { F37 }, role: 'researcher' },
  configVersion: 7,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant: 'athena',
  verifiedAt: '2026-12-23T12:00:00Z'
})

/** The provider in a fresh app with the row as given, and what the main process was told last. */
async function mount(mode: 'dark' | 'light', row: 'off' | 'on') {
  const setTitleBarTheme = vi.fn()

  vi.stubGlobal('hermesDesktop', { setTitleBarTheme })
  localStorage.setItem('hermes-desktop-theme-v2', 'athena')
  localStorage.setItem('hermes-desktop-mode-v1', mode)
  vi.resetModules()

  const { $clientConfig } = await import('../managed/client-config')
  $clientConfig.set(snapshot(row))
  const { ThemeProvider } = await import('@/themes/context')

  render(
    <ThemeProvider>
      <div />
    </ThemeProvider>
  )

  return {
    set: (next: 'off' | 'on') => act(() => $clientConfig.set(snapshot(next))),
    window: () => ({
      nextStart: localStorage.getItem('hermes-boot-background'),
      titleBar: setTitleBarTheme.mock.lastCall![0].background
    })
  }
}

describe('the colour behind the page', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  test.each(['light', 'dark'] as const)('is the sheet with the row on, and follows it, in %s mode', async mode => {
    const app = await mount(mode, 'on')
    const sheet = document.documentElement.style.getPropertyValue('--look-sheet')

    expect(app.window()).toEqual({ nextStart: sheet, titleBar: sheet })

    app.set('off')
    const before = app.window()
    expect(before.titleBar).not.toBe(sheet)
    expect(before.nextStart).toBe(before.titleBar)

    app.set('on')
    expect(app.window()).toEqual({ nextStart: sheet, titleBar: sheet })
  })
})
