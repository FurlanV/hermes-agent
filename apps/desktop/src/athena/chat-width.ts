/**
 * How wide the chat gets (F36 slice 15): the transcript's column and the message box stop at a readable width, or
 * fill the pane as upstream does.
 *
 * Both take their width from `--composer-width` (styles.css), whose default is the comfortable one. `full` sets
 * `--chat-column-width` on <html>, which that default reads; the first-run screen sets `--composer-width` itself, so
 * it keeps its own width either way.
 */

import { atom } from 'nanostores'

import { persistString, storedString } from '@/lib/storage'

export const CHAT_WIDTHS = ['comfortable', 'full'] as const
export type ChatWidth = (typeof CHAT_WIDTHS)[number]

const KEY = 'hermes.desktop.chat-width.v1'

const isChatWidth = (value: null | string): value is ChatWidth => CHAT_WIDTHS.some(width => width === value)

const stored = storedString(KEY)

export const $chatWidth = atom<ChatWidth>(isChatWidth(stored) ? stored : 'comfortable')

export const setChatWidth = (width: ChatWidth): void => $chatWidth.set(width)

// Kept on this computer, like the text size beside it. The default stores and paints nothing.
if (typeof window !== 'undefined') {
  $chatWidth.subscribe(width => {
    const { style } = document.documentElement

    if (width === 'full') {
      style.setProperty('--chat-column-width', '100%')
    } else {
      style.removeProperty('--chat-column-width')
    }

    persistString(KEY, width === 'comfortable' ? null : width)
  })
}
