// F36 slice 11: the voice controls follow their rows. Off (the build default): no button, menu row, shortcut, palette
// row or slash command starts voice chat, the wake word, dictation or spoken replies, and an empty message box shows a
// disabled Send. On: the message box is as upstream draws it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ComposerControls } from '@/app/chat/composer/controls'
import type { ChatBarState } from '@/app/chat/composer/types'
import { stubThreadEnvironment, ThreadRuntime } from '@/components/assistant-ui/test-utils'
import { Thread } from '@/components/assistant-ui/thread'
import { toChatMessages } from '@/lib/chat-messages'
import { toRuntimeMessage } from '@/lib/chat-runtime'
import { $touchPointer } from '@/lib/touch-interaction'
import { $hudMode } from '@/store/hud'
import { $voiceLiveStatus } from '@/store/voice-live'
import { $autoSpeakReplies as $storedAutoSpeakReplies } from '@/store/voice-prefs'
import { $wakeWord } from '@/store/wake-word'

import { featureEntryFilter } from '../../../electron/athena/feature-registry'

import { allowedPaletteGroups, isKeybindAllowed, isSlashCommandOffered } from './entry-points'
import { setFeatureFilter } from './features'
import { $autoSpeakReplies } from './voice-controls'

vi.mock('@/app/chat/composer/model-pill', () => ({ ModelPill: () => null }))
vi.mock('@/app/chat/composer/reasoning-pill', () => ({ ReasoningPill: () => null }))

const state: ChatBarState = {
  model: { canSwitch: false, model: '', provider: '' },
  tools: { enabled: false, label: '' },
  voice: { active: false, enabled: true }
}

type Props = React.ComponentProps<typeof ComposerControls>

const box = (typed: boolean, overrides: Partial<Props> = {}) => (
  <ComposerControls
    autoSpeak={false}
    busy={false}
    busyAction="stop"
    canSubmit={typed}
    conversation={{
      active: false,
      levelStore: atom(0),
      muted: false,
      onEnd: vi.fn(),
      onStart: vi.fn(),
      onStopTurn: vi.fn(),
      onToggleMute: vi.fn(),
      status: 'idle'
    }}
    disabled={false}
    hasComposerPayload={typed}
    onDictate={vi.fn()}
    onQueue={vi.fn()}
    onToggleAutoSpeak={vi.fn()}
    state={state}
    voiceStatus="idle"
    {...overrides}
  />
)

const rows = (features: Record<string, 'off' | 'on'>) => setFeatureFilter(featureEntryFilter({ features }))
const ALL_ON = { S60: 'on', S61: 'on', S62: 'on', S63: 'on' } as const
const MIC = 'Voice dictation'
const START = 'Start voice conversation'
const SPEAK = 'Read replies aloud'
const WAKE = /^Wake word/

const buttons = () => screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))

async function openVoiceMenu() {
  await act(async () => void fireEvent.keyDown(screen.getByRole('button', { name: 'Voice' }), { key: 'Enter' }))
  const menu = await screen.findByRole('menu')
  const roles = [...menu.children].map(child => child.getAttribute('role'))
  expect(roles.at(0)).not.toBe('separator')
  expect(roles.at(-1)).not.toBe('separator')
  expect(roles.some((role, i) => role === 'separator' && roles[i + 1] === 'separator')).toBe(false)

  return menu
}

afterEach(() => {
  cleanup()
  setFeatureFilter(null)
  $hudMode.set(false)
  $storedAutoSpeakReplies.set(false)
  $voiceLiveStatus.set(null)
  $wakeWord.set({ ...$wakeWord.get(), listening: false, notice: '' })
  $touchPointer.set(false)
  vi.unstubAllGlobals()
})

describe('the message box with the rows off', () => {
  beforeEach(() => rows({}))

  test('an empty box shows Send, disabled, and nothing else', () => {
    render(box(false))

    expect(buttons()).toEqual(['Send'])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true)
  })

  test('typing enables the same button: the row keeps its elements', () => {
    const { container, rerender } = render(box(false))
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    const before = { className: send.className, count: container.querySelectorAll('*').length }

    rerender(box(true))

    expect(screen.getByRole('button', { name: 'Send' })).toBe(send)
    expect(send.disabled).toBe(false)
    expect({ className: send.className, count: container.querySelectorAll('*').length }).toEqual(before)
  })

  test.each([
    ['folded', { foldVoice: true }, false],
    ['the HUD', {}, true]
  ])('%s: no voice menu', (_name, overrides, hud) => {
    $hudMode.set(hud)
    render(box(false, overrides))

    expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull()
    expect(screen.queryByRole('button', { name: START })).toBeNull()
  })

  test('Stop still shows while a turn runs', () => {
    render(box(false, { busy: true, canSubmit: true }))

    expect(buttons()).toEqual(['Stop'])
  })

  test('no shortcut, palette row or slash command', () => {
    for (const action of ['composer.voice', 'composer.dictate']) {
      expect(isKeybindAllowed(action)).toBe(false)
      expect(allowedPaletteGroups([{ items: [{ action, id: action }] }])).toEqual([])
    }

    expect(isSlashCommandOffered(['/voice'])).toBe(false)
    expect(isSlashCommandOffered(['/wake'])).toBe(false)
    expect(isKeybindAllowed('composer.send')).toBe(true)
  })

  test('a stored "read replies aloud" does not speak, and is kept for when the row is on', () => {
    $storedAutoSpeakReplies.set(true)
    expect($autoSpeakReplies.get()).toBe(false)

    rows({ S63: 'on' })
    expect($autoSpeakReplies.get()).toBe(true)
  })
})

describe('the message box with the rows on', () => {
  beforeEach(() => rows(ALL_ON))

  test('an empty box starts voice chat; the mic fans out the other two', async () => {
    render(box(false))

    expect(buttons()).toEqual([MIC, START])
    fireEvent.pointerEnter(screen.getByRole('button', { name: MIC }).parentElement!)
    expect(await screen.findByLabelText(SPEAK)).toBeTruthy()
    expect(screen.getByLabelText(WAKE)).toBeTruthy()
  })

  test('typing brings Send', () => {
    render(box(true))

    expect(buttons()).toEqual([MIC, 'Send'])
  })

  test('the folded menu holds all of them', async () => {
    $voiceLiveStatus.set({ available: false, mode: 'chained' } as never)
    render(box(true, { foldVoice: true }))
    const menu = await openVoiceMenu()

    expect(within(menu).getByRole('menuitem', { name: START })).toBeTruthy()
    expect(within(menu).getByText('Voice chat engine')).toBeTruthy()
    expect(within(menu).getAllByRole('menuitemcheckbox')).toHaveLength(3)
  })

  test('the shortcuts and slash commands are back', () => {
    expect(isKeybindAllowed('composer.voice')).toBe(true)
    expect(isKeybindAllowed('composer.dictate')).toBe(true)
    expect(isSlashCommandOffered(['/voice'])).toBe(true)
    expect(isSlashCommandOffered(['/wake'])).toBe(true)
  })
})

describe('one row on', () => {
  test('S61: the mic is a plain button with nothing behind it', () => {
    rows({ S61: 'on' })
    render(box(false))

    expect(buttons()).toEqual([MIC, 'Send'])
    const mic = screen.getByRole('button', { name: MIC })
    fireEvent.pointerEnter(mic.parentElement!)
    expect(mic.getAttribute('aria-haspopup')).toBeNull()
    expect(window.document.querySelector('[data-slot="fan-menu"]')).toBeNull()
  })

  test('S63: spoken replies are in the menu, alone', async () => {
    rows({ S63: 'on' })
    render(box(false))
    expect(buttons()).toEqual(['Voice', 'Send'])
    const menu = await openVoiceMenu()

    expect(within(menu).getAllByRole('menuitemcheckbox').map(row => row.textContent)).toEqual([SPEAK])
    expect(within(menu).queryByRole('menuitem', { name: START })).toBeNull()
  })

  test('S60: voice chat and the wake word, folded without a stray separator', async () => {
    rows({ S60: 'on' })
    render(box(false, { foldVoice: true }))
    const menu = await openVoiceMenu()

    expect(within(menu).getByRole('menuitem', { name: START })).toBeTruthy()
    expect(within(menu).getAllByRole('menuitemcheckbox')).toHaveLength(1)
    expect(within(menu).getByRole('menuitemcheckbox', { name: WAKE })).toBeTruthy()
  })
})

describe('Read aloud under a reply', () => {
  beforeEach(stubThreadEnvironment)

  const stored = [
    { content: 'Hi', role: 'user' as const, timestamp: 1 },
    { content: 'Hello there.', role: 'assistant' as const, timestamp: 2 }
  ]

  test.each([
    ['off', {}, 0],
    ['S62 on', { S62: 'on' }, 1],
    ['S63 on', { S63: 'on' }, 1]
  ] as const)('%s', async (_name, features, count) => {
    rows(features)
    $touchPointer.set(true)

    const { container } = render(
      <ThreadRuntime messages={toChatMessages(stored).map(toRuntimeMessage)}>
        <Thread />
      </ThreadRuntime>
    )

    await waitFor(() => expect(container.textContent).toContain('Hello there.'))
    const actions = container.querySelector<HTMLElement>('.aui-message-actions-desktop')!

    expect(within(actions).getByRole('button', { name: /^copy$/i })).toBeTruthy()
    expect(within(actions).queryAllByRole('button', { name: /^read aloud/i })).toHaveLength(count)

    const touch = container.querySelector<HTMLElement>('.aui-message-actions-touch')!
    const more = within(touch).getByRole('button', { name: /more/i })
    await act(async () => void fireEvent.keyDown(more, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')

    expect(within(menu).getByRole('menuitem', { name: /refresh/i })).toBeTruthy()
    expect(within(menu).queryAllByRole('menuitem', { name: /read aloud/i })).toHaveLength(count)
  })
})
