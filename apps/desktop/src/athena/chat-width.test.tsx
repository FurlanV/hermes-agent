import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { paintedTheme } from './painted-theme-fixture'

const KEY = 'hermes.desktop.chat-width.v1'

/** The width styles.css gives the transcript and the message box, with what is set on <html> now. */
const chatColumn = async () => (await paintedTheme('athena', 'light')).value('var(--composer-width)')

/** The setting as a new window loads it. */
async function open() {
  vi.resetModules()

  const { ChatWidthSetting } = await import('./chat-width-setting')

  return render(<ChatWidthSetting id="setting-field-appearance.chat-width" />)
}

beforeEach(() => {
  localStorage.removeItem(KEY)
  window.document.documentElement.removeAttribute('style')
})

afterEach(cleanup)

describe('chat width', () => {
  test('stops at a readable width until the user picks Full', async () => {
    await open()
    expect(await chatColumn()).toBe('52rem')

    fireEvent.click(screen.getByRole('button', { name: 'Full' }))
    expect(await chatColumn()).toBe('100%')

    fireEvent.click(screen.getByRole('button', { name: 'Comfortable' }))
    expect(await chatColumn()).toBe('52rem')
  })

  test('keeps Full for the next window, and stores nothing for the default', async () => {
    await open()
    expect(localStorage.getItem(KEY)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Full' }))
    cleanup()
    window.document.documentElement.removeAttribute('style')

    await open()
    expect(screen.getByRole('button', { name: 'Full' }).getAttribute('aria-pressed')).toBe('true')
    expect(await chatColumn()).toBe('100%')
  })

  test('a stored value it does not know is the default', async () => {
    localStorage.setItem(KEY, 'wide')

    await open()
    expect(await chatColumn()).toBe('52rem')
  })
})
