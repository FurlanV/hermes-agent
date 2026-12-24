// F37: Search as a row of the left panel, the field it turns into, and the palette's row that hands its words over.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { onReleaseTypingFocus } from '@/components/ui/keyboard-first'
import { $commandPaletteOpen, closeCommandPalette, openCommandPalette } from '@/store/command-palette'
import { requestSessionSearchFocus } from '@/store/layout'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { chatsIn, headings, preparePanel, renderPanel } from '../panel/panel-fixture'

import { withChatTextSearch } from './panel-search'

let restore = () => {}

beforeEach(() => {
  restore = preparePanel()
  $commandPaletteOpen.set(false)
})

afterEach(() => {
  cleanup()
  restore()
  $commandPaletteOpen.set(false)
})

const row = () => screen.queryByRole('button', { name: /^Search/ })
const field = () => screen.queryByRole<HTMLInputElement>('textbox', { name: 'Search sessions' })

const askForField = async () => {
  act(requestSessionSearchFocus)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search sessions' })))
}

describe('the row', () => {
  test('opens the palette, as its shortcut does', () => {
    renderPanel()

    expect(field()).toBeNull()
    fireEvent.click(row()!)
    expect($commandPaletteOpen.get()).toBe(true)
  })

  test('is a field that filters the chats after its own shortcut, and Escape brings the row back', async () => {
    const { container } = renderPanel()
    await askForField()

    expect(row()).toBeNull()
    fireEvent.change(field()!, { target: { value: 'free-1' } })
    expect(headings(container)).toEqual(['Results'])

    fireEvent.keyDown(field()!, { key: 'Escape' })
    expect(headings(container)).toEqual(['Projects', 'Chats'])
    await waitFor(() => expect(document.activeElement).toBe(row()))
  })

  test('comes back when an empty field loses the focus, and not while the field filters', async () => {
    renderPanel()
    await askForField()
    fireEvent.change(field()!, { target: { value: 'free' } })
    act(() => field()!.blur())
    expect(field()!.value).toBe('free')

    fireEvent.change(field()!, { target: { value: '' } })
    expect(row()).not.toBeNull()

    await askForField()
    act(() => field()!.blur())
    expect(row()).not.toBeNull()
  })

  test('is not there with the look off, where the field always is', () => {
    restore()
    restore = applyFoldersConfig({ F37: 'off' })
    renderPanel()

    expect(row()).toBeNull()
    expect(screen.getByPlaceholderText('Search sessions…')).toBeTruthy()
  })
})

describe("the palette's last row", () => {
  const groups: { items: { icon: never; id: string; label: string; run?: () => void }[] }[] = [
    { items: [{ icon: (() => null) as never, id: 'one', label: 'One' }] }
  ]

  test('looks for the words in what was said, in the field, which keeps the keyboard', async () => {
    renderPanel()
    openCommandPalette()

    const released = vi.fn()
    const off = onReleaseTypingFocus(released)
    const last = withChatTextSearch(groups, ' free-2 ').at(-1)!.items[0]!
    expect(last.label).toBe('Search inside chats for “free-2”')

    // As the palette runs a row: the row, then its own close.
    act(() => {
      last.run!()
      closeCommandPalette()
    })
    await waitFor(() => expect(document.activeElement).toBe(field() ?? undefined))
    off()

    expect($commandPaletteOpen.get()).toBe(false)
    expect(field()!.value).toBe('free-2')
    // The message box takes the keyboard on this.
    expect(released).not.toHaveBeenCalled()
    expect(chatsIn('Results')).toEqual(['Chat free-2'])
  })

  test('is there only with words, and with the look', () => {
    expect(withChatTextSearch(groups, '  ')).toBe(groups)

    restore()
    restore = applyFoldersConfig({ F37: 'off' })
    expect(withChatTextSearch(groups, 'free')).toBe(groups)
  })
})
