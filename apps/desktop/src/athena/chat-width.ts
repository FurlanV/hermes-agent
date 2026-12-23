/**
 * How wide the chat gets (F36 slice 15): the transcript's column and the message box share one width. The user picks
 * one of three, can change the size of each, and says in which unit: with `%` a width follows its pane, with `px` it
 * is the same in every window. The choices are kept on this computer.
 *
 * The width reaches the page as `--composer-width` (styles.css), whose default is Wide at its default size. Any other
 * choice sets `--chat-column-width` on <html>, which that default reads; the first-run screen sets `--composer-width`
 * itself, so it keeps its own width.
 */

import { atom, computed } from 'nanostores'

import { persistString, readJson, storedString, writeJson } from '@/lib/storage'

export const CHAT_WIDTHS = ['comfortable', 'wide', 'full'] as const
export type ChatWidth = (typeof CHAT_WIDTHS)[number]

export const CHAT_WIDTH_UNITS = ['%', 'px'] as const
export type ChatWidthUnit = (typeof CHAT_WIDTH_UNITS)[number]

type Sizes = Partial<Record<ChatWidth, number>>

/** `share` holds what is not at its default. `px` is used in pixels only, where a Full with no size is the pane. */
interface ChatWidthSizes {
  px: Sizes
  share: Sizes
  unit: ChatWidthUnit
}

export const DEFAULT_SHARES: Record<ChatWidth, number> = { comfortable: 60, full: 100, wide: 78 }

/** No width goes below 640 pixels (40rem), so a narrow pane does not lose room to margins. */
const MIN_PX = 640
const PX_STEP = 10
const MAX_PX = 10_000

const DEFAULT_WIDTH: ChatWidth = 'wide'
const WIDTH_KEY = 'hermes.desktop.chat-width.v1'
const SIZES_KEY = 'hermes.desktop.chat-width-sizes.v2'

const isChatWidth = (value: null | string): value is ChatWidth => CHAT_WIDTHS.some(width => width === value)

const toPx = (share: number, pane: number): number =>
  Math.max(MIN_PX, Math.round((pane * share) / 100 / PX_STEP) * PX_STEP)

const toShare = (px: number, pane: number): number => Math.min(100, Math.round((px / pane) * 100))

function readSizes(value: unknown, min: number, max: number): Sizes {
  const sizes = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

  return Object.fromEntries(
    CHAT_WIDTHS.flatMap(width => {
      const size = sizes[width]

      return typeof size === 'number' && Number.isFinite(size)
        ? [[width, Math.min(max, Math.max(min, Math.round(size)))]]
        : []
    })
  )
}

function storedSizes(): ChatWidthSizes {
  const value = readJson<Partial<Record<keyof ChatWidthSizes, unknown>>>(SIZES_KEY)

  return {
    px: readSizes(value?.px, MIN_PX, MAX_PX),
    share: readSizes(value?.share, 1, 100),
    unit: value?.unit === 'px' ? 'px' : '%'
  }
}

const stored = storedString(WIDTH_KEY)

export const $chatWidth = atom<ChatWidth>(isChatWidth(stored) ? stored : DEFAULT_WIDTH)
export const $chatWidthSizes = atom<ChatWidthSizes>(storedSizes())

export const setChatWidth = (width: ChatWidth): void => $chatWidth.set(width)

const shareOf = ({ share }: ChatWidthSizes, width: ChatWidth): number => share[width] ?? DEFAULT_SHARES[width]

/** The slider for `width` in a chat pane of `pane` pixels: its range, where it stands and where a reset puts it. */
export function chatWidthSlider(sizes: ChatWidthSizes, width: ChatWidth, pane: number) {
  if (sizes.unit === '%') {
    const value = shareOf(sizes, width)

    // Starts where the 640 pixels are reached: a slider that moves always changes the chat.
    return {
      initial: DEFAULT_SHARES[width],
      max: 100,
      min: Math.min(60, value, Math.ceil((MIN_PX / pane) * 100)),
      step: 1,
      value
    }
  }

  const initial = toPx(DEFAULT_SHARES[width], pane)
  const value = sizes.px[width] ?? toPx(shareOf(sizes, width), pane)

  return { initial, max: Math.max(value, toPx(100, pane)), min: MIN_PX, step: PX_STEP, value }
}

const without = (sizes: Sizes, width: ChatWidth): Sizes => ({ ...sizes, [width]: undefined })

export function setChatWidthSize(width: ChatWidth, size: number, pane: number): void {
  const sizes = $chatWidthSizes.get()

  if (sizes.unit === '%') {
    $chatWidthSizes.set({ ...sizes, share: { ...sizes.share, [width]: size } })

    return
  }

  // The size now comes from the pixels. Full at the end of its slider is the whole pane again, in any window.
  const whole = width === 'full' && size >= toPx(100, pane)

  $chatWidthSizes.set({
    ...sizes,
    px: whole ? without(sizes.px, width) : { ...sizes.px, [width]: size },
    share: without(sizes.share, width)
  })
}

export const resetChatWidthSize = (width: ChatWidth, pane: number): void =>
  setChatWidthSize(width, chatWidthSlider($chatWidthSizes.get(), width, pane).initial, pane)

/** Changes the unit of all three widths. Each stays as wide as it is in a chat pane of `pane` pixels. */
export function setChatWidthUnit(unit: ChatWidthUnit, pane: number): void {
  const sizes = $chatWidthSizes.get()

  if (unit === sizes.unit) {
    return
  }

  if (unit === 'px') {
    const px = CHAT_WIDTHS.filter(width => width !== 'full' || shareOf(sizes, width) < 100).map(width => [
      width,
      toPx(shareOf(sizes, width), pane)
    ])

    // The shares stay, explicit, so a change of mind gives back exactly what there was.
    const share = Object.fromEntries(CHAT_WIDTHS.map(width => [width, shareOf(sizes, width)]))

    $chatWidthSizes.set({ px: Object.fromEntries(px), share, unit })

    return
  }

  const share = CHAT_WIDTHS.map(width => {
    const px = sizes.px[width]

    return [width, sizes.share[width] ?? (px ? toShare(px, pane) : DEFAULT_SHARES[width])]
  })

  $chatWidthSizes.set({ px: {}, share: Object.fromEntries(share), unit })
}

const $column = computed([$chatWidth, $chatWidthSizes], (width, sizes) => {
  const px = sizes.unit === 'px' ? sizes.px[width] : undefined
  const share = shareOf(sizes, width)

  if (px) {
    return `${px / 16}rem`
  }

  return width === DEFAULT_WIDTH && share === DEFAULT_SHARES[width] ? null : `max(40rem, ${share}%)`
})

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
    const chosen = CHAT_WIDTHS.some(width => shareOf(sizes, width) !== DEFAULT_SHARES[width])

    writeJson(SIZES_KEY, sizes.unit === 'px' || chosen ? sizes : null)
  })
}
