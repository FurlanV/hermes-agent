import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { paintedTheme } from './painted-theme-fixture'

const KEY = 'hermes.desktop.chat-width.v1'
const SIZES_KEY = 'hermes.desktop.chat-width-sizes.v2'
const share = (percent: number) => `max(40rem, ${percent}%)`

/** The width styles.css gives the transcript and the message box, with what is set on <html> now. */
const chatColumn = async () => (await paintedTheme('athena', 'light')).value('var(--composer-width)')

/** The setting as a new window loads it, over a chat pane of `pane` pixels. */
async function open(pane = 1500) {
  cleanup()
  window.document.documentElement.removeAttribute('style')
  window.innerWidth = pane
  vi.resetModules()

  const { ChatWidthSetting } = await import('./chat-width-setting')

  return render(<ChatWidthSetting id="setting-field-appearance.chat-width" />)
}

const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const slider = () => screen.getByRole<HTMLInputElement>('slider')
const size = () => slider().getAttribute('aria-valuetext')
const resize = (value: number) => fireEvent.change(slider(), { target: { value: String(value) } })
const reset = () => screen.queryByRole('button', { name: 'Reset to default' })

/** What the three widths read and paint now. */
async function all() {
  const widths: Record<string, unknown> = {}

  for (const name of ['Comfortable', 'Wide', 'Full']) {
    pick(name)
    widths[name] = [size(), await chatColumn()]
  }

  return widths
}

beforeEach(() => {
  localStorage.removeItem(KEY)
  localStorage.removeItem(SIZES_KEY)
})

afterEach(() => {
  cleanup()
  window.innerWidth = 1024
})

describe('chat width', () => {
  test('takes most of the pane until the user picks another width', async () => {
    await open()
    expect(await chatColumn()).toBe(share(78))
    expect([localStorage.getItem(KEY), localStorage.getItem(SIZES_KEY)]).toEqual([null, null])

    expect(await all()).toEqual({
      Comfortable: ['60 %', share(60)],
      Full: ['100 %', share(100)],
      Wide: ['78 %', share(78)]
    })
  })

  test('keeps the choice, the unit and each size for the next window', async () => {
    await open()
    resize(85)
    pick('px')
    pick('Comfortable')
    resize(960)

    await open()
    expect(screen.getByRole('button', { name: 'Comfortable' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'px' }).getAttribute('aria-pressed')).toBe('true')
    expect(await all()).toEqual({
      Comfortable: ['960 px', '60rem'],
      Full: ['1500 px', share(100)],
      Wide: ['1280 px', '80rem']
    })
  })

  test('one unit serves all three, and a change of unit keeps every width as wide as it is', async () => {
    await open()
    pick('px')
    expect(await all()).toEqual({
      Comfortable: ['900 px', '56.25rem'],
      Full: ['1500 px', share(100)],
      Wide: ['1170 px', '73.125rem']
    })

    pick('Comfortable')
    resize(1050)
    pick('%')
    expect(await all()).toEqual({
      Comfortable: ['70 %', share(70)],
      Full: ['100 %', share(100)],
      Wide: ['78 %', share(78)]
    })
  })

  test('pixels are counted in the zone of the chat, not in the window', async () => {
    await open(1728)
    const { group, split } = await import('@/components/pane-shell/tree/model')
    const { $layoutTree } = await import('@/components/pane-shell/tree/store')
    $layoutTree.set(split('row', [group(['sessions'], { id: 'side' }), group(['workspace', 'files'], { id: 'chat' })]))

    const zone = window.document.body.appendChild(window.document.createElement('div'))
    zone.dataset.treeGroup = 'chat'
    Object.defineProperty(zone, 'offsetWidth', { value: 1468 })
    fireEvent(window, new Event('resize'))
    await vi.waitFor(() => expect(slider().min).toBe('44'))

    pick('px')
    zone.remove()
    expect(size()).toBe('1150 px')
  })

  test('a change of mind about the unit changes nothing, in a narrow pane too', async () => {
    await open(700)
    pick('px')
    expect(size()).toBe('640 px')
    pick('%')

    expect(size()).toBe('78 %')
    expect(await chatColumn()).toBe(share(78))
    expect(localStorage.getItem(SIZES_KEY)).toBeNull()
  })

  test('Full in pixels is the whole pane until it is made smaller, and again at the end of its slider', async () => {
    await open()
    pick('Full')
    pick('px')
    resize(1400)
    expect(await chatColumn()).toBe('87.5rem')

    resize(1500)
    expect(await chatColumn()).toBe(share(100))
    expect(reset()).toBeNull()
  })

  test.each([
    ['%', '78 %', '60 %'],
    ['px', '1170 px', '900 px']
  ])('a reset in %s brings back the size of the width in use only', async (unit, wide, comfortable) => {
    await open()
    pick(unit)
    expect(reset()).toBeNull()

    pick('Comfortable')
    fireEvent.change(slider(), { target: { value: slider().max } })
    pick('Wide')
    fireEvent.change(slider(), { target: { value: slider().max } })
    fireEvent.click(reset()!)

    expect(size()).toBe(wide)
    expect(reset()).toBeNull()
    pick('Comfortable')
    expect(size()).not.toBe(comfortable)
  })

  test('the slider starts where the chat stops shrinking', async () => {
    await open(1600)
    expect([slider().min, slider().max]).toEqual(['40', '100'])
    pick('px')
    expect([slider().min, slider().max]).toEqual(['640', '1600'])
  })

  test.each([
    ['huge', 'not json', share(78)],
    ['wide', '{"unit":"em","share":{"wide":"90"}}', share(78)],
    ['wide', '{"share":{"wide":5000}}', share(100)],
    ['comfortable', '{"unit":"px","px":{"comfortable":1}}', '40rem'],
    ['wide', '{"unit":"px"}', share(78)],
    ['full', '[]', share(100)]
  ])('a stored value it cannot use falls back (%s, %s)', async (width, sizes, column) => {
    localStorage.setItem(KEY, width)
    localStorage.setItem(SIZES_KEY, sizes)

    await open()
    expect(await chatColumn()).toBe(column)
  })
})
