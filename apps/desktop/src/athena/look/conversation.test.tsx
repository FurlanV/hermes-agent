// F37 slice 12: the transcript has the message box's edges, and the user's message is a tinted bubble that can be read,
// with its actions beside it.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { Thread } from '@/components/assistant-ui/thread'
import { stubResizeObserver } from '@/test/jsdom'
import { BUILTIN_THEME_LIST } from '@/themes/presets'

import { type PaintedTheme, paintedTheme } from '../painted-theme-fixture'

import { lookVariables } from './look-fixture'

const message = (text: string, custom = {}) =>
  ({
    attachments: [],
    content: [{ text, type: 'text' }],
    createdAt: new Date('2026-05-01T00:00:00Z'),
    id: 'u1',
    metadata: { custom },
    role: 'user'
  }) as unknown as ThreadMessage

function Chat({ messages, running = false }: { messages: ThreadMessage[]; running?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({
    isRunning: running,
    messages,
    onEdit: async () => {},
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread onCancel={() => {}} onRestoreToMessage={async () => {}} sessionKey="s" />
    </AssistantRuntimeProvider>
  )
}

beforeAll(() => {
  stubResizeObserver()
  Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never
})
afterEach(cleanup)

describe('the column', () => {
  const css = (file: string) => readFileSync(path.join(import.meta.dirname, file), 'utf8')

  /** A CSS length for a pane of `pane` pixels. */
  const pixels = (length: string, pane: number): number => {
    const js = length
      .replace(/([\d.]+)rem/g, (_, n) => String(Number(n) * 16))
      .replace(/([\d.]+)%/g, (_, n) => String((Number(n) * pane) / 100))
      .replace(/px|\bcalc\b/g, '')
      .replace(/\b(max|min)\b/g, 'Math.$1')

    return new Function(`return ${js}`)() as number
  }

  test.each([500, 663, 1043, 1491, 2400])('is as wide as the message box in a pane of %i pixels', async pane => {
    const painted = await paintedTheme('athena', 'light')
    const padding = /aui_thread-viewport'\][^{]*\{\s*padding-inline: ([^;]+);/.exec(css('conversation.css'))![1]!
    const box = /composer-dock'\] \{\s*width: ([^;]+);/.exec(css('../../styles.css'))![1]!
    // The scrollbar takes 8px of each side, and the box has 5px around it for dragging it away.
    const column = pane - 2 * (pixels(painted.value(padding), pane) + 8)
    expect(column).toBeCloseTo(pixels(painted.value(box), pane) - 10, 3)
  })
})

test('the text is 14.5px and the steps 13px at the text size the app starts with, and both follow the setting', async () => {
  const { $chatTextScale } = await import('@/store/chat-text-scale')
  const look = lookVariables('conversation.css', 'light')

  const size = (name: string) =>
    (Number(/^calc\(([\d.]+)rem \/ 1\.1\)$/.exec(look[name]!)![1]) / 1.1) * 16 * ($chatTextScale.get() / 100)

  expect(size('--conversation-text-base-size')).toBeCloseTo(14.5)
  expect(size('--conversation-tool-base-size')).toBeCloseTo(13)
  expect(size('--conversation-caption-base-size')).toBeCloseTo(12.5)
})

describe.each(['light', 'dark'] as const)('the bubble in %s mode', mode => {
  // The look gives `--dt-user-bubble` the theme's own colour, through the variable the app mixes it from.
  const bubble = lookVariables('conversation.css', mode)['--ui-chat-bubble-background']!
  let painted: PaintedTheme

  beforeAll(async () => {
    painted = await paintedTheme('athena', mode)
  })

  test('is tinted, and not the colour of the page', () => {
    expect(painted.hex(bubble)).not.toBe(painted.hex('var(--dt-background)'))
    expect(painted.contrast(bubble, ['var(--dt-background)'])).toBeGreaterThan(1.1)
  })

  test('its text is readable, as are the words the app writes on it', () => {
    const text = lookVariables('conversation.css', mode)['--athena-bubble-text']!
    expect(painted.contrast(text, [bubble])).toBeGreaterThanOrEqual(4.5)
  })

  test('the header of a table and the line that stands for the steps are readable on the page', () => {
    expect(painted.contrast('var(--ui-text-tertiary)', ['var(--dt-background)'])).toBeGreaterThanOrEqual(4.5)
  })
})

test('every built-in theme keeps its text readable on its bubble', async () => {
  for (const { name } of BUILTIN_THEME_LIST) {
    for (const mode of ['light', 'dark'] as const) {
      const painted = await paintedTheme(name, mode)
      const look = lookVariables('conversation.css', painted.mode)

      expect(
        painted.contrast(look['--athena-bubble-text']!, [look['--ui-chat-bubble-background']!]),
        `${name}, ${mode}`
      ).toBeGreaterThanOrEqual(4.5)
    }
  }
})

describe('what belongs to the bubble', () => {
  test('Restore is inside the bubble that the stylesheet moves to the right', () => {
    const { container, getByLabelText } = render(<Chat messages={[message('Hi')]} />)
    const bubble = container.querySelector('[data-slot="aui_user-bubble"]')!
    expect(bubble.textContent).toContain('Hi')
    expect(getByLabelText('Restore checkpoint').closest('[data-slot="aui_user-message-actions"]')!.parentElement).toBe(
      bubble
    )
  })

  test('so is Stop while the answer is written', () => {
    const { container } = render(<Chat messages={[message('Hi')]} running />)
    const actions = container.querySelector('[data-slot="aui_user-bubble"] > [data-slot="aui_user-message-actions"]')!
    expect(actions.querySelector('button[aria-label="Stop"]')).toBeTruthy()
  })

  test('code marks the bubble that may use the full width', () => {
    const { container } = render(<Chat messages={[message('Run:\n```bash\nls\n```')]} />)
    expect(container.querySelector('[data-slot="aui_user-bubble"]:has([data-slot="aui_user-fence"])')).toBeTruthy()
  })

  test('files under a message are in the row that follows it to the right', () => {
    const { container } = render(<Chat messages={[message('Read this', { attachmentRefs: ['@file:a.csv'] })]} />)
    expect(container.querySelector('[data-slot="aui_user-attachments"]')!.textContent).toContain('a.csv')
  })
})
