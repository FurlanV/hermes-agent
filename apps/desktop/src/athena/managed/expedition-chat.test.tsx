// F28 slice 44: a chat that used Expedition continues only on models allowed for Expedition (F26's second stage, by
// F26's own code). The pickers list only those, a send on another is refused and opens F26's dialog with Expedition's
// sentence (the draft stays in the input), a model switch moves the chat only to one of them, a chat that used both
// the cluster and the workbench takes only a model on both lists, and main's refusal of an Expedition call opens the
// same dialog.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { runComposerMiddleware } from '@/app/chat/composer/contrib'
import { $notifications, clearNotifications } from '@/store/notifications'
import { $activeSessionId, $currentModel } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import { stubResizeObserver } from '@/test/jsdom'

import { setClientConfigSnapshot } from './client-config'
import {
  $activeClusterKey,
  $clusterChats,
  $expeditionChats,
  activeMarkedEnvironment,
  clusterAllowed,
  clusterChatBlocked,
  connectExpeditionChats
} from './hpc-cluster-chat'
import {
  AthenaHpcModelDialog,
  BOTH_MODEL_DIALOG,
  connectHpcModelRefusals,
  EXPEDITION_MODEL_DIALOG,
  HPC_MODEL_DIALOG,
  resetHpcModelDialog,
  setHpcModelDialogSelector
} from './hpc-model-dialog'
import { hpcFixtureSnapshot } from './hpc-view-fixture'
import { LUNA, QWEN, QWEN_NAME } from './managed-models-fixture'
import { enforcedModels, managedModelsForSnapshot, modelPolicyFor } from './model-policy'
import { BOTH_CHAT_MESSAGE, clusterTarget, EXPEDITION_CHAT_MESSAGE, installNoModelGate } from './model-switch'

const CHAT = 'stored-1'

/** Rows F19, F20 and F28 on; the HPC allows the local model (its default), Expedition the models given. */
const snapshot = (expedition: string[], features: Record<string, string> = {}) => {
  const base = hpcFixtureSnapshot({ bridgeUp: true, localModels: true })

  return {
    ...base,
    config: {
      ...base.config,
      expedition: { allowed_models: expedition },
      features: { ...(base.config.features as object), F28: 'on', ...features }
    }
  }
}

const models = () => enforcedModels(managedModelsForSnapshot(snapshot([LUNA.id])))

let deliverExpedition: (refusal: unknown) => void = () => {}

let disconnect: () => void = () => {}
const select = vi.fn(async (_selection: { model: string; provider: string; sessionId?: string }) => true)

beforeAll(() => {
  stubResizeObserver()
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

beforeEach(() => {
  setClientConfigSnapshot(snapshot([LUNA.id]))
  $sessionStates.set({ 'runtime-1': { busy: false, model: 'gpt-6-sol', storedSessionId: CHAT } as never })
  $activeSessionId.set('runtime-1')
  $currentModel.set('gpt-6-sol')
  $clusterChats.set(new Set())
  $expeditionChats.set(new Set())
  resetHpcModelDialog()
  select.mockClear()
  setHpcModelDialogSelector(select)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    expeditionView: {
      chats: async () => [],
      onChats: () => () => {},
      onModelRefused: (callback: (refusal: unknown) => void) => {
        deliverExpedition = callback

        return () => {}
      }
    }
  }
  disconnect = connectHpcModelRefusals()
})

afterEach(() => {
  disconnect()
  cleanup()
  setHpcModelDialogSelector(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

const send = () => runComposerMiddleware({ attachments: [], text: 'go on' } as never)

describe('in a chat that used Expedition', () => {
  test('the key names the models allowed for Expedition, and the pickers list only those', () => {
    expect($activeClusterKey.get()).toBe('')
    $expeditionChats.set(new Set([CHAT]))
    expect(activeMarkedEnvironment()).toBe('expedition')
    expect(clusterAllowed($activeClusterKey.get())).toEqual([LUNA.id])

    const policy = modelPolicyFor(models(), clusterAllowed($activeClusterKey.get()))
    const catalog = [{ models: ['gpt-6-sol', 'gpt-6-luna', QWEN_NAME], name: 'x', slug: 'x' }] as never

    expect(policy.selectable({ model: 'gpt-6-luna', provider: 'custom:athena-gateway' })).toBe(true)
    expect(policy.selectable({ model: 'gpt-6-sol', provider: 'custom:athena-gateway' })).toBe(false)
    expect(JSON.stringify(policy.rows!(catalog))).not.toContain('gpt-6-sol')
    // The HPC's list (the local model) is not Expedition's.
    expect(policy.selectable({ model: QWEN_NAME, provider: 'custom:athena-vllm' })).toBe(false)
  })

  test('a send on a model that is not allowed is refused and the dialog says why; the draft stays', async () => {
    $expeditionChats.set(new Set([CHAT]))
    const removeGate = installNoModelGate()
    render(<AthenaHpcModelDialog />)

    let sent: unknown = 'not run'

    await act(async () => {
      sent = await send()
    })

    // null: the composer keeps the draft in the input, as for any refused send.
    expect(sent).toBeNull()
    expect(screen.getByText(EXPEDITION_MODEL_DIALOG.title)).toBeTruthy()
    expect(screen.getByTestId('athena-hpc-model-dialog-text').textContent).toBe(EXPEDITION_MODEL_DIALOG.clusterChat)
    expect(screen.getByRole('combobox').textContent).toContain(LUNA.label)

    // On an allowed model the send goes.
    $currentModel.set('gpt-6-luna')
    expect(await send()).not.toBeNull()
    removeGate()
  })

  test('with the dialog not in the build (row F28 off) the refusal is a toast with Expedition`s words', async () => {
    setClientConfigSnapshot(snapshot([LUNA.id], { F28: 'off', F20: 'off' }))
    $expeditionChats.set(new Set([CHAT]))
    clearNotifications()
    const removeGate = installNoModelGate()

    expect(await send()).toBeNull()
    expect(screen.queryByText(EXPEDITION_MODEL_DIALOG.title)).toBeNull()
    expect($notifications.get().map(n => n.message)).toContain(EXPEDITION_CHAT_MESSAGE)
    removeGate()
  })

  test('a model switch moves it only to a model allowed for Expedition', () => {
    $expeditionChats.set(new Set([CHAT]))
    expect(clusterTarget(models()!, clusterAllowed($activeClusterKey.get())!)).toBe('gpt-6-luna')
  })
})

describe('in a chat that used both the cluster and the workbench', () => {
  test('only a model on both lists is allowed', () => {
    setClientConfigSnapshot(snapshot([QWEN.id, LUNA.id]))
    $clusterChats.set(new Set([CHAT]))
    $expeditionChats.set(new Set([CHAT]))

    expect(activeMarkedEnvironment()).toBe('both')
    expect(clusterAllowed($activeClusterKey.get())).toEqual([QWEN.id])
    expect(clusterChatBlocked(models(), 'gpt-6-luna')).toBe(true)
    expect(clusterChatBlocked(models(), QWEN_NAME)).toBe(false)
  })

  test('with no model on both lists the chat can be read but not continued, and the dialog says so', async () => {
    $clusterChats.set(new Set([CHAT]))
    $expeditionChats.set(new Set([CHAT]))
    const removeGate = installNoModelGate()
    render(<AthenaHpcModelDialog />)

    // The HPC allows the local model only, Expedition Luna only: none is on both.
    expect(clusterAllowed($activeClusterKey.get())).toEqual([])

    for (const model of ['gpt-6-sol', 'gpt-6-luna', QWEN_NAME]) {
      expect(clusterChatBlocked(models(), model)).toBe(true)
    }

    await act(async () => {
      expect(await send()).toBeNull()
    })

    expect(screen.getByTestId('athena-hpc-model-dialog-text').textContent).toBe(BOTH_MODEL_DIALOG.clusterChat)
    expect(screen.getByTestId('athena-hpc-model-dialog-none').textContent).toBe(BOTH_MODEL_DIALOG.noModel)
    removeGate()

    // Where neither view is in the build, the toast says it.
    cleanup()
    resetHpcModelDialog()
    setClientConfigSnapshot(snapshot([LUNA.id], { F20: 'off', F28: 'off' }))
    clearNotifications()
    const gate = installNoModelGate()
    expect(await send()).toBeNull()
    expect($notifications.get().map(n => n.message)).toContain(BOTH_CHAT_MESSAGE)
    gate()
  })
})

describe('a refused Expedition call', () => {
  test('of the open chat opens the dialog with Expedition`s words and models', () => {
    render(<AthenaHpcModelDialog />)

    act(() => deliverExpedition({ chat: CHAT }))

    expect(screen.getByText(EXPEDITION_MODEL_DIALOG.title)).toBeTruthy()
    expect(screen.getByTestId('athena-hpc-model-dialog-text').textContent).toBe(EXPEDITION_MODEL_DIALOG.refused)
    expect(screen.getByRole('combobox').textContent).toContain(LUNA.label)
    expect(screen.queryByText(HPC_MODEL_DIALOG.title)).toBeNull()
  })

  test('opens nothing with row F28 off, or when the chat is already on an allowed model', () => {
    setClientConfigSnapshot(snapshot([LUNA.id], { F28: 'off' }))
    render(<AthenaHpcModelDialog />)
    act(() => deliverExpedition({ chat: CHAT }))
    expect(screen.queryByTestId('athena-hpc-model-dialog')).toBeNull()
    cleanup()
    resetHpcModelDialog()

    setClientConfigSnapshot(snapshot([LUNA.id]))
    $currentModel.set('gpt-6-luna')
    render(<AthenaHpcModelDialog />)
    act(() => deliverExpedition({ chat: CHAT }))
    expect(screen.queryByTestId('athena-hpc-model-dialog')).toBeNull()
  })
})

describe('connectExpeditionChats', () => {
  test('asks main about the open chats, and again when main says the list changed', async () => {
    let changed: () => void = () => {}

    const chats = vi.fn(async (asked: readonly string[]) => asked.filter(chat => chat === CHAT))

    ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
      expeditionView: {
        chats,
        onChats: (callback: () => void) => {
          changed = callback

          return () => {}
        },
        onModelRefused: () => () => {}
      }
    }

    const off = connectExpeditionChats()

    await vi.waitFor(() => expect($expeditionChats.get().has(CHAT)).toBe(true))
    expect(chats).toHaveBeenCalledWith([CHAT])
    changed()
    await vi.waitFor(() => expect(chats).toHaveBeenCalledTimes(2))
    off()
  })
})
