import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { paintedTheme } from './painted-theme-fixture'

const KEY = 'hermes.desktop.chat-width.v1'
const SIZES_KEY = 'hermes.desktop.chat-width-sizes.v1'
const WIDE = 'max(40rem, 78%)'

/** The width styles.css gives the transcript and the message box, with what is set on <html> now. */
const chatColumn = async () => (await paintedTheme('athena', 'light')).value('var(--composer-width)')

/** The setting as a new window loads it. */
async function open() {
  cleanup()
  window.document.documentElement.removeAttribute('style')
  vi.resetModules()

  const { ChatWidthSetting } = await import('./chat-width-setting')

  return render(<ChatWidthSetting id="setting-field-appearance.chat-width" />)
}

const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const slider = () => screen.getByRole<HTMLInputElement>('slider')
const resize = (value: number) => fireEvent.change(slider(), { target: { value: String(value) } })

beforeEach(() => {
  localStorage.removeItem(KEY)
  localStorage.removeItem(SIZES_KEY)
})

afterEach(cleanup)

describe('chat width', () => {
  test('takes most of the pane until the user picks another width', async () => {
    await open()
    expect(await chatColumn()).toBe(WIDE)

    pick('Full')
    expect(await chatColumn()).toBe('max(40rem, 100%)')

    pick('Comfortable')
    expect(await chatColumn()).toBe('52rem')

    pick('Wide')
    expect(await chatColumn()).toBe(WIDE)
  })

  test.each([
    ['Full', 'max(40rem, 100%)'],
    ['Comfortable', '52rem']
  ])('keeps %s for the next window, and stores nothing for the default', async (name, column) => {
    await open()
    expect(localStorage.getItem(KEY)).toBeNull()

    pick(name)

    await open()
    expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true')
    expect(await chatColumn()).toBe(column)
  })

  test('each width keeps the size the user gave it, in the next window too', async () => {
    await open()
    resize(85)
    expect(await chatColumn()).toBe('max(40rem, 85%)')

    pick('Comfortable')
    expect(slider().getAttribute('aria-valuetext')).toBe('832 px')
    resize(960)
    expect(await chatColumn()).toBe('60rem')

    pick('Full')
    resize(95)

    await open()
    expect(await chatColumn()).toBe('max(40rem, 95%)')
    pick('Wide')
    expect(slider().getAttribute('aria-valuetext')).toBe('85%')
    expect(await chatColumn()).toBe('max(40rem, 85%)')
    pick('Comfortable')
    expect(slider().getAttribute('aria-valuetext')).toBe('960 px')
    expect(await chatColumn()).toBe('60rem')
  })

  test('a reset brings back the size of the width in use only', async () => {
    await open()
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull()

    pick('Comfortable')
    resize(960)
    pick('Wide')
    resize(90)
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))

    expect(await chatColumn()).toBe(WIDE)
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull()
    expect(JSON.parse(localStorage.getItem(SIZES_KEY) ?? '{}')).toEqual({ comfortable: 960 })
  })

  test.each([
    ['huge', 'not json', WIDE],
    ['wide', '{"wide":"90"}', WIDE],
    ['wide', '{"wide":5000}', 'max(40rem, 100%)'],
    ['comfortable', '{"comfortable":1}', '30rem'],
    ['full', '[]', 'max(40rem, 100%)']
  ])('a stored value out of range is brought back in (%s, %s)', async (width, sizes, column) => {
    localStorage.setItem(KEY, width)
    localStorage.setItem(SIZES_KEY, sizes)

    await open()
    expect(await chatColumn()).toBe(column)
  })
})
