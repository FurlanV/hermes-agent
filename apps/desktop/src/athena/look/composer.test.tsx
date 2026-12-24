// F37 slice 11: the docked message box keeps its two rows, so its controls never move while typing.
import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import type { ChatBarState } from '@/app/chat/composer/types'
import { I18nProvider } from '@/i18n/context'
import { $composerPopoutGesturesEnabled, setComposerPoppedOut } from '@/store/composer-popout'
import { stubResizeObserver } from '@/test/jsdom'

import { $clientConfig } from '../managed/client-config'
import { type PaintedTheme, paintedTheme } from '../painted-theme-fixture'

import { lookConfig, lookVariables } from './look-fixture'

const state: ChatBarState = {
  model: { canSwitch: true, model: 'claude-opus-5', modelMenuContent: <i />, provider: 'anthropic', reasoningMenuContent: <i />, supportsReasoning: true },
  tools: { enabled: false, label: '' },
  voice: { active: false, enabled: false }
}

function Box() {
  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: [] as ThreadMessageLike[],
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <ChatBar
            busy={false}
            disabled={false}
            freshDraftKey="new"
            gateway={null}
            onCancel={vi.fn()}
            onSubmit={vi.fn(async () => true)}
            queueSessionKey={null}
            sessionId="a"
            state={state}
          />
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

/** The areas of the row that holds the text and the controls. */
function rows(container: HTMLElement): string {
  return /\[grid-template-areas:(\S+)\]/.exec(container.querySelector('[data-slot="composer-menu"]')!.parentElement!.className)![1]!
}

const TWO_ROWS = '"input_input"_"menu_controls"'
const ONE_ROW = '"menu_input_controls"'

beforeAll(stubResizeObserver)

beforeEach(() => {
  $clientConfig.set(lookConfig('on'))
  $composerPopoutGesturesEnabled.set(true)
})

afterEach(() => {
  cleanup()
  setComposerPoppedOut(false)
  $clientConfig.set(null)
})

describe('the rows of the message box', () => {
  test('two while it is empty, so the first long line moves nothing', () => {
    expect(rows(render(<Box />).container)).toBe(TWO_ROWS)
  })

  test('one with the row off, as Hermes draws it', () => {
    $clientConfig.set(lookConfig('off'))
    expect(rows(render(<Box />).container)).toBe(ONE_ROW)
  })

  test('one in the popped-out box, and two again once it is docked', () => {
    setComposerPoppedOut(true)
    const view = render(<Box />)
    expect(rows(view.container)).toBe(ONE_ROW)
    setComposerPoppedOut(false)
    view.rerender(<Box />)
    expect(rows(view.container)).toBe(TWO_ROWS)
  })

  test('a new chat’s project, the model and the reasoning effort are in one group, before send', () => {
    const { container } = render(<Box />)
    const pills = container.querySelector('[data-slot="composer-pills"]')!
    const send = container.querySelector('[data-slot="composer-send"]')!
    expect([...pills.querySelectorAll('button')].map(button => button.dataset.testid ?? 'model')).toEqual([
      'new-chat-project',
      'model',
      'reasoning-pill'
    ])
    expect(pills.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe.each(['light', 'dark'] as const)('the colours of the message box in %s mode', mode => {
  const look = lookVariables('composer.css', mode)
  const box = ['var(--dt-background)', look['--athena-composer-surface']!]
  let painted: PaintedTheme

  beforeAll(async () => {
    painted = await paintedTheme('athena', mode)
  })

  test('the focused outline can be seen on the box and on the page', () => {
    expect(painted.contrast(look['--athena-composer-focus']!, box)).toBeGreaterThanOrEqual(3)
    expect(painted.contrast(look['--athena-composer-focus']!, ['var(--dt-background)'])).toBeGreaterThanOrEqual(3)
  })

  test('the placeholder and the labels are readable on the box', () => {
    expect(painted.contrast('var(--ui-text-tertiary)', box)).toBeGreaterThanOrEqual(4.5)
  })

  test('the arrow on send is readable', () => {
    expect(painted.contrast('var(--dt-primary-foreground)', ['var(--dt-primary)'])).toBeGreaterThanOrEqual(4.5)
  })
})
