/**
 * How wide the chat gets (F36 slice 15): the transcript's column and the message box share one width. The user picks
 * one of three and can change what each of them means; both choices are kept on this computer.
 *
 * The width reaches the page as `--composer-width` (styles.css), whose default is Wide at its default size. Any other
 * choice sets `--chat-column-width` on <html>, which that default reads; the first-run screen sets `--composer-width`
 * itself, so it keeps its own width.
 */

import { atom, computed } from 'nanostores'

import { persistString, readJson, storedString, writeJson } from '@/lib/storage'

export const CHAT_WIDTHS = ['comfortable', 'wide', 'full'] as const
export type ChatWidth = (typeof CHAT_WIDTHS)[number]
type Sizes = Record<ChatWidth, number>

/** Comfortable is a line length, the same in every window; Wide and Full are a share of the pane. */
export const CHAT_WIDTH_RANGES = {
  comfortable: { initial: 832, max: 1600, min: 480, step: 16, unit: 'px' },
  full: { initial: 100, max: 100, min: 60, step: 1, unit: '%' },
  wide: { initial: 78, max: 100, min: 60, step: 1, unit: '%' }
} as const

const DEFAULT_WIDTH: ChatWidth = 'wide'
const WIDTH_KEY = 'hermes.desktop.chat-width.v1'
const SIZES_KEY = 'hermes.desktop.chat-width-sizes.v1'

const isChatWidth = (value: null | string): value is ChatWidth => CHAT_WIDTHS.some(width => width === value)

function fit(width: ChatWidth, size: unknown): number {
  const { initial, max, min } = CHAT_WIDTH_RANGES[width]

  return typeof size === 'number' && Number.isFinite(size) ? Math.min(max, Math.max(min, Math.round(size))) : initial
}

function storedSizes(): Sizes {
  const sizes = readJson<Partial<Record<ChatWidth, unknown>>>(SIZES_KEY)

  return { comfortable: fit('comfortable', sizes?.comfortable), full: fit('full', sizes?.full), wide: fit('wide', sizes?.wide) }
}

/** The CSS width. A share stops shrinking at 40rem, so a narrow pane does not lose room to margins. */
const column = (width: ChatWidth, size: number): string =>
  CHAT_WIDTH_RANGES[width].unit === 'px' ? `${size / 16}rem` : `max(40rem, ${size}%)`

const stored = storedString(WIDTH_KEY)

export const $chatWidth = atom<ChatWidth>(isChatWidth(stored) ? stored : DEFAULT_WIDTH)
export const $chatWidthSizes = atom<Sizes>(storedSizes())

export const setChatWidth = (width: ChatWidth): void => $chatWidth.set(width)

export const setChatWidthSize = (width: ChatWidth, size: number): void =>
  $chatWidthSizes.set({ ...$chatWidthSizes.get(), [width]: fit(width, size) })

export const resetChatWidthSize = (width: ChatWidth): void =>
  setChatWidthSize(width, CHAT_WIDTH_RANGES[width].initial)

const $column = computed([$chatWidth, $chatWidthSizes], (width, sizes) =>
  width === DEFAULT_WIDTH && sizes[width] === CHAT_WIDTH_RANGES[width].initial ? null : column(width, sizes[width])
)

// What is at its default is neither stored nor painted, so a later default reaches everyone who did not choose.
if (typeof window !== 'undefined') {
  $column.subscribe(value => {
    const { style } = document.documentElement

    if (value) {
      style.setProperty('--chat-column-width', value)
    } else {
      style.removeProperty('--chat-column-width')
    }
  })

  $chatWidth.subscribe(width => persistString(WIDTH_KEY, width === DEFAULT_WIDTH ? null : width))

  $chatWidthSizes.subscribe(sizes => {
    const own = CHAT_WIDTHS.filter(width => sizes[width] !== CHAT_WIDTH_RANGES[width].initial)

    writeJson(SIZES_KEY, own.length ? Object.fromEntries(own.map(width => [width, sizes[width]])) : null)
  })
}
