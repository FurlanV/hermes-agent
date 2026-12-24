/**
 * The message box in the middle of an empty chat (F37 slice 16).
 *
 * - The box is not moved in the page and not mounted twice. It stays in its dock at the bottom of the pane, and
 *   start-composer.css shifts the dock up, so its text, files and focus cannot get lost.
 * - The start screen leaves a gap between its question and its tasks (`athena-start-question`, `athena-start-tasks`),
 *   as high as the dock. This file measures, and writes the gap and the shift on the chat's own surface, so chats side
 *   by side do not disturb each other.
 * - The pane must have room for all of it with an empty box. If not, or with the box popped out, nothing is written:
 *   the box is at the bottom and the start screen above it.
 * - A box that grows takes the room of the tasks when there is no other, and they hide until it is small again.
 * - When the start screen goes, with the first message, the dock slides down.
 *
 * `StartComposer` is a `chat.empty` contribution (brand-plugin.tsx): it is there exactly as long as the start screen.
 */

import { useLayoutEffect, useRef } from 'react'

import { prefersReducedMotion } from '@/hooks/use-media-query'

import { useAthenaLook } from './look'

/** On the chat surface while the box is in the middle; "crowded" while a tall box needs the room of the tasks. */
export const START_BOX_ATTRIBUTE = 'data-athena-start-box'

const GAP_VAR = '--athena-start-gap'
const LIFT_VAR = '--athena-start-lift'
const ROOM_VAR = '--athena-start-room'

/** Between the question and the box, in px. The tasks bring their own distance to the box. */
const SPACE = 24
/** What the thread keeps free above and below an empty chat, in px. */
const PADDING = 72
/** The message box with no text: `--composer-fallback-height` in composer.css. */
const EMPTY_BOX_REM = 5.25
const SLIDE_MS = 180

export interface StartSizes {
  /** The dock as it is now, and as it is with an empty message box. */
  dock: number
  emptyDock: number
  /** The pane from under its header to its bottom edge. */
  pane: number
  /** The start screen without the gap. */
  screen: number
}

/** The gap the start screen leaves for the dock; null when the pane is too short for all of it. */
export function startGap({ dock, emptyDock, pane, screen }: StartSizes): { crowded: boolean; gap: number } | null {
  const room = pane - PADDING - screen - SPACE

  if (room < emptyDock) {
    return null
  }

  return { crowded: dock > room, gap: Math.min(dock, room) + SPACE }
}

interface Parts {
  bounds: HTMLElement
  box: HTMLElement
  dock: HTMLElement
  question: HTMLElement
  screen: HTMLElement
}

function findParts(surface: HTMLElement, marker: HTMLElement): null | Parts {
  const part = (slot: string) => surface.querySelector<HTMLElement>(`[data-slot='${slot}']`)
  const bounds = part('composer-bounds')
  const box = part('composer-surface')
  const dock = part('composer-dock')
  const question = part('athena-start-question')
  const screen = marker.parentElement

  return bounds && box && dock && question && screen && !dock.hasAttribute('data-popped-out')
    ? { bounds, box, dock, question, screen }
    : null
}

function reset(surface: HTMLElement): void {
  surface.removeAttribute(START_BOX_ATTRIBUTE)

  for (const name of [GAP_VAR, LIFT_VAR, ROOM_VAR]) {
    surface.style.removeProperty(name)
  }
}

/** Measures and writes; returns how far the dock is up. */
function place(surface: HTMLElement, { bounds, box, dock, question, screen }: Parts): number {
  const shown = [...screen.children].filter(child => child.getClientRects().length > 0)
  const pane = bounds.getBoundingClientRect()

  if (shown.length === 0 || pane.height === 0) {
    return 0
  }

  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const grown = Math.max(0, box.offsetHeight - EMPTY_BOX_REM * rem)
  const gapNow = parseFloat(getComputedStyle(question).marginBottom) || 0

  const fit = startGap({
    dock: dock.offsetHeight,
    emptyDock: dock.offsetHeight - grown,
    pane: pane.height,
    screen: shown.at(-1)!.getBoundingClientRect().bottom - shown[0]!.getBoundingClientRect().top - gapNow
  })

  if (!fit) {
    reset(surface)

    return 0
  }

  surface.setAttribute(START_BOX_ATTRIBUTE, fit.crowded ? 'crowded' : '')
  surface.style.setProperty(GAP_VAR, `${fit.gap}px`)

  // Where the question is now that the gap is there.
  const top = question.getBoundingClientRect().bottom + SPACE
  const lift = Math.max(0, Math.round(pane.bottom - top - dock.offsetHeight))

  surface.style.setProperty(LIFT_VAR, `${lift}px`)
  surface.style.setProperty(ROOM_VAR, `${Math.round(pane.height - lift - dock.offsetHeight)}px`)

  return lift
}

function slideDown(dock: HTMLElement, lift: number): void {
  if (lift > 0 && dock.isConnected && !dock.hasAttribute('data-popped-out') && !prefersReducedMotion()) {
    dock.animate?.([{ translate: `-50% -${lift}px` }, { translate: '-50% 0' }], {
      duration: SLIDE_MS,
      easing: 'cubic-bezier(0.2, 0, 0, 1)'
    })
  }
}

/** Keeps the box in the middle while `marker` is in the page; returns what undoes it. */
function centreBox(marker: HTMLElement): () => void {
  const surface = marker.closest<HTMLElement>('[data-chat-surface]')

  if (!surface) {
    return () => {}
  }

  let parts: null | Parts = null
  let watched: Element[] = []
  let lift = 0

  const sizes = new ResizeObserver(() => {
    lift = parts ? place(surface, parts) : 0
  })

  // The box arrives after the start screen, leaves when it is popped out, and other lines can join the screen.
  const sync = () => {
    parts = findParts(surface, marker)

    const next = parts
      ? [parts.bounds, parts.box, parts.dock, parts.question, ...parts.screen.children, ...parts.question.parentElement!.children]
      : []

    if (next.length === watched.length && next.every((element, i) => element === watched[i])) {
      return
    }

    watched = next
    sizes.disconnect()
    watched.forEach(element => sizes.observe(element))

    if (parts) {
      lift = place(surface, parts)
    } else {
      lift = 0
      reset(surface)
    }
  }

  const changes = new MutationObserver(sync)

  changes.observe(surface, { attributeFilter: ['data-popped-out'], childList: true, subtree: true })
  sync()

  return () => {
    changes.disconnect()
    sizes.disconnect()
    reset(surface)

    if (parts) {
      slideDown(parts.dock, lift)
    }
  }
}

function Marker() {
  const ref = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => centreBox(ref.current!), [])

  return <span hidden ref={ref} />
}

export function StartComposer() {
  return useAthenaLook() ? <Marker /> : null
}
