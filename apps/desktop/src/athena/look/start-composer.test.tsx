// F37 slice 16: on an empty chat the docked message box stands in the middle, and is the same box after it moved.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'
import { START_ATTRIBUTE, START_BOX_ATTRIBUTE, StartComposer, startGap } from './start-composer'

const SCREEN = 278
const EMPTY = { dock: 94, emptyDock: 94, pane: 800, screen: SCREEN }

describe('the room for the box', () => {
  test('a gap as high as the dock and the distance to the question, and more room below than above', () => {
    expect(startGap(EMPTY)).toEqual({ below: 70, crowded: false, gap: 94 + 26 })
  })

  test('a pane too short for all of it leaves the box at the bottom', () => {
    expect(startGap({ ...EMPTY, pane: 437 })).toBeNull()
    expect(startGap({ ...EMPTY, pane: 438 })).toEqual({ below: 0, crowded: false, gap: 94 + 26 })
  })

  test('with little room it does not stand against the top', () => {
    expect(startGap({ ...EMPTY, pane: 438 + 30 })).toEqual({ below: 15, crowded: false, gap: 94 + 26 })
  })

  test('text does not send the box to the bottom: it takes the room of the tasks', () => {
    const grown = { ...EMPTY, dock: 270, pane: 560 }
    const fit = startGap(grown)!
    expect(fit).toMatchObject({ below: 0, crowded: true })
    // The screen still fits, so nothing scrolls.
    expect(40 + SCREEN + fit.gap).toBe(grown.pane)
  })
})

describe('the box in an empty chat', () => {
  const animate = vi.fn()
  let dockHeight = 94
  let paneHeight = 800

  let resized: () => void = () => {}

  /** The question's bottom is at 300 with the gap, the pane starts at 0. The screen has the room below it inside. */
  const rects: Record<string, (part: Element) => { bottom: number; height: number; top: number }> = {
    'athena-start-question': () => ({ bottom: 300, height: 80, top: 220 }),
    athena_splash: part => {
      const chat = part.closest<HTMLElement>('[data-chat-surface]')!
      const height = SCREEN + (parseFloat(chat.style.getPropertyValue('--athena-start-below')) || 0)

      return { bottom: 220 + height, height, top: 220 }
    },
    'composer-bounds': () => ({ bottom: paneHeight, height: paneHeight, top: 0 })
  }

  beforeEach(() => {
    dockHeight = 94
    paneHeight = 800
    animate.mockClear()
    $clientConfig.set(lookConfig('on'))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback
        }
        disconnect() {}
        observe() {}
      }
    )
    vi.stubGlobal('matchMedia', () => ({ addEventListener() {}, matches: false, removeEventListener() {} }))
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate, writable: true })
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (this.hasAttribute('hidden') ? [] : [{}]) as unknown as DOMRectList
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (rects[this.getAttribute('data-slot') ?? '']?.(this) ?? { bottom: 0, height: 0, top: 0 }) as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.slot === 'composer-dock' ? dockHeight : dockHeight - 10
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.closest(`[${START_ATTRIBUTE}]`) ? 760 : 1200
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(Element.prototype, 'animate')
    $clientConfig.set(null)
  })

  function Chat({ empty = true, id = 'chat', poppedOut = false }) {
    return (
      <div data-chat-surface="" data-testid={id}>
        <div data-slot="composer-bounds">
          {empty && (
            <div>
              <div data-slot="athena_splash">
                <div data-slot="athena-start-question" />
                <ul data-slot="athena-start-tasks" />
              </div>
              <StartComposer />
            </div>
          )}
        </div>
        <div data-popped-out={poppedOut ? '' : undefined} data-slot="composer-dock">
          <div data-slot="composer-surface">
            <input aria-label="Message" />
          </div>
        </div>
      </div>
    )
  }

  const lift = (chat: HTMLElement) => chat.style.getPropertyValue('--athena-start-lift')

  test('is lifted to under the question, and the text and focus stay when it goes down', () => {
    const { getByLabelText, getByTestId, rerender } = render(<Chat />)
    const chat = getByTestId('chat')
    const input = getByLabelText('Message') as HTMLInputElement
    input.value = 'Compare the cohorts'
    input.focus()

    expect(chat.getAttribute(START_BOX_ATTRIBUTE)).toBe('')
    // 800 to the bottom of the pane, 300 + 26 to the top of the dock, 94 high.
    expect(lift(chat)).toBe('380px')

    rerender(<Chat empty={false} />)
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)
    expect(lift(chat)).toBe('')
    expect(getByLabelText('Message')).toBe(input)
    expect(input.value).toBe('Compare the cohorts')
    expect(document.activeElement).toBe(input)

    expect(animate).toHaveBeenCalledTimes(1)
    // From the column of the start screen to the chat's own width.
    expect(animate.mock.calls[0]![0]).toEqual([
      { translate: '-50% -380px', width: '760px' },
      { translate: '-50% 0', width: '1200px' }
    ])
    expect(animate.mock.calls[0]![1].duration).toBeLessThanOrEqual(200)
  })

  test('goes down at once with reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ addEventListener() {}, matches: true, removeEventListener() {} }))
    const { getByTestId, rerender } = render(<Chat />)
    rerender(<Chat empty={false} />)
    expect(getByTestId('chat').hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)
    expect(animate).not.toHaveBeenCalled()
  })

  test('falls back to the bottom when the pane gets short, and comes back', () => {
    const chat = render(<Chat />).getByTestId('chat')
    paneHeight = 430
    act(() => resized())
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)
    paneHeight = 800
    act(() => resized())
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(true)
  })

  test('has the column of the question and the tasks at the bottom too, until the first message', () => {
    paneHeight = 400
    const { getByTestId, rerender } = render(<Chat />)
    const chat = getByTestId('chat')
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)
    expect(chat.hasAttribute(START_ATTRIBUTE)).toBe(true)
    rerender(<Chat empty={false} />)
    expect(chat.hasAttribute(START_ATTRIBUTE)).toBe(false)
  })

  test('is left alone while popped out, and returns to the middle when docked', async () => {
    const { getByTestId, rerender } = render(<Chat poppedOut />)
    const chat = getByTestId('chat')
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)

    rerender(<Chat />)
    await vi.waitFor(() => expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(true))
    rerender(<Chat poppedOut />)
    await vi.waitFor(() => expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false))
  })

  test('moves in the empty chat only, not in the chat beside it', () => {
    const { getByTestId } = render(
      <>
        <Chat id="new" />
        <Chat empty={false} id="old" />
      </>
    )

    expect(lift(getByTestId('new'))).toBe('380px')
    expect(lift(getByTestId('old'))).toBe('')
  })

  test('stays at the bottom with row F37 off', () => {
    $clientConfig.set(lookConfig('off'))
    const chat = render(<Chat />).getByTestId('chat')
    expect(chat.hasAttribute(START_BOX_ATTRIBUTE)).toBe(false)
    expect(chat.hasAttribute(START_ATTRIBUTE)).toBe(false)
  })
})
