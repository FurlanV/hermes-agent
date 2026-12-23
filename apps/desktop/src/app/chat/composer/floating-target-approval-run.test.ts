// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import { handleApprovalKey } from '@/lib/keybinds/approval-keys'

import { registerFloatingComposer } from './floating-target'

/** One pane: its composer host, and a chat surface whose transcript holds an approval card. */
function mountPane(id: string) {
  document.body.innerHTML = `
    <div data-composer-owner="${id}"><div data-slot="composer-rich-input" tabindex="-1"></div></div>
    <div data-chat-surface data-composer-surface-id="${id}">
      <div data-approval-stack><div data-stack-active="true">
        <button data-approval-run>Run</button>
        <button data-other>Copy</button>
      </div></div>
    </div>`

  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!

  return {
    editor: get('[data-slot="composer-rich-input"]'),
    other: get('[data-other]'),
    run: get('[data-approval-run]')
  }
}

/** The redirect sent every first Enter back to the composer, so Enter could never run a command. */
describe('floating composer focus-follow vs the approval card Run button', () => {
  let unregister = () => {}

  afterEach(() => {
    window.removeEventListener('keydown', handleApprovalKey, true)
    unregister()
    document.body.innerHTML = ''
  })

  it('leaves Run selected after the first Enter, also when the pointer moves', () => {
    const { editor, run } = mountPane('surface-1')
    unregister = registerFloatingComposer('surface-1', { groupId: 'g1', target: 'main' })
    window.addEventListener('keydown', handleApprovalKey, true)
    // jsdom lays nothing out, and the key handler skips what is not visible.
    run.closest<HTMLElement>('[data-approval-stack]')!.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as never

    editor.focus()
    editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
    expect(document.activeElement).toBe(run)

    run.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 0, clientX: 43, clientY: 44 }))
    expect(document.activeElement).toBe(run)
  })

  it('still redirects focus that lands on another button of the card', () => {
    const { editor, other } = mountPane('surface-1')
    unregister = registerFloatingComposer('surface-1', { groupId: 'g1', target: 'main' })

    other.focus()
    expect(document.activeElement).toBe(editor)
  })
})
