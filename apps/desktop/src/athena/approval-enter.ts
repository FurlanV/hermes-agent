// Enter allows a waiting command only on its second press (F36 slice 01).
//
// The first Enter moves focus to the card's Run button, which then reads "Press Enter again to run". A second,
// separate Enter on that button runs the command. Anything in between (focus leaves, the window loses focus, the
// card is answered or shows another command) starts over, so an Enter can only allow the command it was shown for.
import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { type KeyboardEvent as ReactKeyboardEvent, useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'

import { requestComposerFocus } from '@/app/chat/composer/focus'
import { clarifyCardOwnsKey, composerFocusBlockedBySurface, typeToFocusChar } from '@/lib/keybinds/composer-focus-keys'

/** The quiet time a press needs before it to count as a second one. */
export const SEPARATE_PRESS_MS = 500

interface ArmedRun {
  /** `timeStamp` of the last key event that did not run the command. */
  at: number
  button: HTMLElement
  /** Reached with Tab, which is a first press of its own: Enter or Space then presses the button. */
  byTab?: boolean
}

const $armedRun = atom<ArmedRun | null>(null)

/** The reason form's Deny takes the same keys, and refusing needs no second press. */
const isRun = (button: HTMLElement | null | undefined): button is HTMLElement =>
  Boolean(button?.matches('[data-approval-run]:not([data-approval-run="deny"])'))

const focusedRun = () => (isRun(document.activeElement as HTMLElement | null) ? document.activeElement : null)

function disarm(button: HTMLElement | null): void {
  if (button && $armedRun.get()?.button === button) {
    $armedRun.set(null)
  }
}

/** One Enter (or Space) for `button`: runs the command when it is a second, separate press, else asks for one. */
function press(event: KeyboardEvent, button: HTMLElement): void {
  if (button.closest('[inert]')) {
    return
  }

  const armed = document.activeElement === button && $armedRun.get()?.button === button ? $armedRun.get() : null

  // A held key never answers, and the wait starts when it is released.
  if (event.repeat) {
    if (armed) {
      armed.at = event.timeStamp
    }

    return
  }

  const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey

  // Key times, not the clock: two quick presses stay quick when a busy window handles them late.
  if (armed && plain && event.timeStamp - armed.at >= SEPARATE_PRESS_MS) {
    $armedRun.set(null)
    button.click()
    requestComposerFocus('active')

    return
  }

  // The label is in place before focus arrives, so a screen reader reads the new one.
  flushSync(() => $armedRun.set({ at: event.timeStamp, button }))
  button.focus()

  if (document.activeElement !== button) {
    disarm(button)
  }
}

/** Called by `handleApprovalKey` with the button it would click. True: the key is dealt with here. */
export function pressApprovalRun(event: KeyboardEvent, button: HTMLElement): boolean {
  if (event.key !== 'Enter') {
    // Escape on a selected Run rejects the command: focus goes back as after a run.
    if (focusedRun()) {
      requestComposerFocus('active')
    }

    return false
  }

  if (!isRun(button)) {
    return false
  }

  press(event, button)

  return true
}

/** Text typed after a first Enter belongs to the message box, a space or a shortcut's letter included. */
export function typeFromApprovalRun(event: KeyboardEvent): boolean {
  const run = focusedRun()
  const typeChar = typeToFocusChar(event)

  if (
    !run ||
    !typeChar ||
    ($armedRun.get()?.button === run && $armedRun.get()?.byTab) ||
    composerFocusBlockedBySurface() ||
    clarifyCardOwnsKey(event)
  ) {
    return false
  }

  event.preventDefault()
  event.stopPropagation()
  requestComposerFocus('active', { typeChar })

  return true
}

/** Enter in a message box that holds files sends them, as it sends text. */
export const composerHoldsFiles = (target: HTMLElement | null): boolean =>
  Boolean(target?.closest('[data-slot="composer-root"]')?.querySelector('[data-slot="composer-attachments"]'))

/** The Run button's half: its keys, and whether it waits for a second Enter. `command` is what a press would allow. */
export function useApprovalRun(command: string) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null)
  const armed = useStore($armedRun)

  useLayoutEffect(() => () => disarm(button), [button, command])

  return {
    armed: Boolean(button && armed?.button === button && !armed.byTab),
    runProps: {
      onBlur: () => disarm(button),
      // Keys the app's handler left alone (a dialog is open, Shift is held, …) must not press the button themselves.
      onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') {
          return
        }

        event.preventDefault()

        if (event.key === 'Enter' || $armedRun.get()?.byTab) {
          press(event.nativeEvent, event.currentTarget)
        }
      },
      onKeyUp: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key === ' ') {
          event.preventDefault()
        }

        if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey && !$armedRun.get()) {
          $armedRun.set({ at: event.nativeEvent.timeStamp, button: event.currentTarget, byTab: true })
        }
      },
      ref: setButton
    }
  }
}
