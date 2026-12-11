// F26 slices 23 to 25: a chat whose model may not use the HPC tools gets a dialog that offers the allowed models and
// switches the chat to the one picked. Nothing is said above the chat input any more.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { runComposerMiddleware } from '@/app/chat/composer/contrib'
import { Slot } from '@/contrib/react/slot'
import { $activeSessionId, $currentModel } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import { stubResizeObserver } from '@/test/jsdom'

import { setClientConfigSnapshot } from './client-config'
import { $clusterChats } from './hpc-cluster-chat'
import {
  $hpcModelDialog,
  $hpcRefusedChats,
  AthenaHpcModelDialog,
  connectHpcModelRefusals,
  HPC_MODEL_DIALOG,
  hpcModelOptions,
  resetHpcModelDialog,
  setHpcModelDialogSelector
} from './hpc-model-dialog'
import { hpcFixtureSnapshot } from './hpc-view-fixture'
import { BRIDGE_PROVIDER, QWEN, QWEN_NAME } from './managed-models-fixture'
import { enforcedModels, managedModelsForSnapshot } from './model-policy'
import { installNoModelGate } from './model-switch'

const CHAT = 'stored-1'
const OTHER = 'stored-2'

const models = (bridgeUp: boolean) =>
  enforcedModels(managedModelsForSnapshot(hpcFixtureSnapshot({ bridgeUp, localModels: true })))

const session = (storedSessionId: string, busy = false) => ({ busy, model: 'gpt-6-sol', storedSessionId }) as never

let deliver: (refusal: unknown) => void = () => {}

let disconnect: () => void = () => {}
const select = vi.fn(async (_selection: { model: string; provider: string; sessionId?: string }) => true)

beforeAll(() => {
  stubResizeObserver()
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

beforeEach(() => {
  setClientConfigSnapshot(hpcFixtureSnapshot({ bridgeUp: true, localModels: true }))
  $sessionStates.set({ 'runtime-1': session(CHAT), 'runtime-2': session(OTHER) })
  $activeSessionId.set('runtime-1')
  $currentModel.set('gpt-6-sol')
  $clusterChats.set(new Set())
  resetHpcModelDialog()
  select.mockClear()
  select.mockImplementation(async () => true)
  setHpcModelDialogSelector(select)
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcView: {
      onModelRefused: (callback: (refusal: unknown) => void) => {
        deliver = callback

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

const dialog = () => screen.queryByTestId('athena-hpc-model-dialog')
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('hpcModelOptions', () => {
  test('the allowed models the pickers list now', () => {
    expect(hpcModelOptions(models(true), [QWEN.id]).map(o => [o.entry.label, o.offline])).toEqual([[QWEN.label, false]])
  })

  test('a local model whose connection is down is offered, to be connected first', () => {
    expect(hpcModelOptions(models(false), [QWEN.id]).map(o => [o.entry.label, o.offline])).toEqual([[QWEN.label, true]])
  })

  test('an allowed gateway model is offered; an empty list offers none', () => {
    expect(hpcModelOptions(models(false), ['gpt-6-sol']).map(o => o.entry.id)).toEqual(['gpt-6-sol'])
    expect(hpcModelOptions(models(true), [])).toEqual([])
    expect(hpcModelOptions(null, [QWEN.id])).toEqual([])
  })
})

describe('a refused HPC call', () => {
  test('of the open chat opens the dialog with the text and the allowed models', () => {
    render(<AthenaHpcModelDialog />)
    expect(dialog()).toBeNull()

    act(() => deliver({ chat: CHAT }))

    expect(screen.getByText(HPC_MODEL_DIALOG.title)).toBeTruthy()
    expect(screen.getByTestId('athena-hpc-model-dialog-text').textContent).toBe(HPC_MODEL_DIALOG.refused)
    expect(screen.getByRole('combobox').textContent).toContain(QWEN.label)
    expect($hpcRefusedChats.get().size).toBe(0)
  })

  test('of a chat that is not open waits until the user goes to it, and opens once', () => {
    render(<AthenaHpcModelDialog />)

    act(() => deliver({ chat: OTHER }))
    expect(dialog()).toBeNull()

    act(() => $activeSessionId.set('runtime-2'))
    expect(dialog()).toBeTruthy()

    fireEvent.click(button(HPC_MODEL_DIALOG.notNow))
    expect(dialog()).toBeNull()

    act(() => $activeSessionId.set('runtime-1'))
    act(() => $activeSessionId.set('runtime-2'))
    expect(dialog()).toBeNull()
  })

  test('several of one turn open it once; a later turn opens it again', () => {
    $sessionStates.set({ 'runtime-1': session(CHAT, true) })
    render(<AthenaHpcModelDialog />)

    act(() => deliver({ chat: CHAT }))
    fireEvent.click(button(HPC_MODEL_DIALOG.notNow))
    act(() => deliver({ chat: CHAT }))
    expect(dialog()).toBeNull()

    act(() => $sessionStates.set({ 'runtime-1': session(CHAT) }))
    act(() => $sessionStates.set({ 'runtime-1': session(CHAT, true) }))
    act(() => deliver({ chat: CHAT }))
    expect(dialog()).toBeTruthy()
    expect(screen.getByTestId('athena-hpc-model-dialog-busy').textContent).toBe(HPC_MODEL_DIALOG.busy)
  })

  test('opens nothing when the chat is already on an allowed model', () => {
    $currentModel.set(QWEN_NAME)
    render(<AthenaHpcModelDialog />)

    act(() => deliver({ chat: CHAT }))
    expect(dialog()).toBeNull()
  })
})

describe('the dialog', () => {
  const open = () => {
    render(<AthenaHpcModelDialog />)
    act(() => deliver({ chat: CHAT }))
  }

  test('Switch makes the pick with the chat session id, and closes', async () => {
    open()

    await act(async () => {
      fireEvent.click(button(HPC_MODEL_DIALOG.switchModel))
    })

    expect(select).toHaveBeenCalledWith({ model: QWEN_NAME, provider: BRIDGE_PROVIDER, sessionId: 'runtime-1' })
    expect(dialog()).toBeNull()
  })

  test('the combobox picks among the allowed models', async () => {
    const snapshot = hpcFixtureSnapshot({ bridgeUp: true, localModels: true })

    setClientConfigSnapshot({
      ...snapshot,
      config: { ...snapshot.config, hpc: { allowed_models: [QWEN.id, 'gpt-6-luna'] } }
    })
    open()

    // The first allowed model in the config's order is picked.
    expect(screen.getByRole('combobox').textContent).toContain('GPT-6 Luna')

    fireEvent.click(screen.getByRole('combobox'))
    fireEvent.click(screen.getByRole('option', { name: QWEN.label }))

    await act(async () => {
      fireEvent.click(button(HPC_MODEL_DIALOG.switchModel))
    })

    expect(select.mock.calls[0]?.[0].model).toBe(QWEN_NAME)
  })

  test('"Not now" and Escape send nothing and change no model', () => {
    open()
    fireEvent.click(button(HPC_MODEL_DIALOG.notNow))
    expect(dialog()).toBeNull()

    act(() => $hpcModelDialog.set({ reason: 'refused', sessionId: 'runtime-1' }))
    fireEvent.keyDown(screen.getByTestId('athena-hpc-model-dialog'), { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  test('a local model whose connection is down says so, and Switch hands the pick over and closes', async () => {
    setClientConfigSnapshot(hpcFixtureSnapshot({ bridgeUp: false, localModels: true }))
    // The app's pick offers the connection first and answers false: the pick is made when the connection is up.
    select.mockImplementation(async () => false)
    open()

    expect(screen.getByTestId('athena-hpc-model-dialog-connect').textContent).toBe(HPC_MODEL_DIALOG.connectFirst)

    await act(async () => {
      fireEvent.click(button(HPC_MODEL_DIALOG.switchModel))
    })

    expect(select.mock.calls[0]?.[0].model).toBe(QWEN_NAME)
    expect(dialog()).toBeNull()
  })

  test('a pick that fails keeps the dialog open and says so', async () => {
    select.mockImplementation(async () => false)
    open()

    await act(async () => {
      fireEvent.click(button(HPC_MODEL_DIALOG.switchModel))
    })

    expect(screen.getByRole('alert').textContent).toBe(HPC_MODEL_DIALOG.failed)
  })

  test('with no allowed model offered, Switch is disabled and the dialog says what to do', () => {
    const snapshot = hpcFixtureSnapshot({ bridgeUp: true, localModels: true })

    setClientConfigSnapshot({ ...snapshot, config: { ...snapshot.config, hpc: { allowed_models: [] } } })
    open()

    expect(screen.getByTestId('athena-hpc-model-dialog-none').textContent).toBe(HPC_MODEL_DIALOG.noModel)
    expect(button(HPC_MODEL_DIALOG.switchModel).disabled).toBe(true)
  })

  test('with the view of F20 off, or in a stock build, it is not shown', () => {
    for (const setup of [{ f20: 'off' as const }, { variant: 'stock' as const }]) {
      setClientConfigSnapshot(hpcFixtureSnapshot({ bridgeUp: true, localModels: true, ...setup }))
      render(<AthenaHpcModelDialog />)
      act(() => deliver({ chat: CHAT }))
      expect(dialog()).toBeNull()
      cleanup()
      resetHpcModelDialog()
    }
  })
})

describe('a send in a chat that used the cluster (slice 24)', () => {
  let removeGate: () => void = () => {}

  beforeEach(() => {
    removeGate = installNoModelGate()
  })

  afterEach(() => removeGate())

  const send = () => runComposerMiddleware({ attachments: [], text: 'run it' } as never)

  test('on a model not allowed there opens the dialog with its sentence, and the send is refused', async () => {
    $clusterChats.set(new Set([CHAT]))
    render(<AthenaHpcModelDialog />)

    let sent: unknown

    await act(async () => {
      sent = await send()
    })

    expect(sent).toBeNull()
    expect(screen.getByTestId('athena-hpc-model-dialog-text').textContent).toBe(HPC_MODEL_DIALOG.clusterChat)
  })

  test('after Switch the next send goes', async () => {
    $clusterChats.set(new Set([CHAT]))
    select.mockImplementation(async selection => {
      $currentModel.set(selection.model)

      return true
    })
    render(<AthenaHpcModelDialog />)

    await act(async () => {
      await send()
    })
    await act(async () => {
      fireEvent.click(button(HPC_MODEL_DIALOG.switchModel))
    })

    expect(dialog()).toBeNull()
    expect(await send()).not.toBeNull()
  })

  test('a chat that never used the cluster sends as before', async () => {
    render(<AthenaHpcModelDialog />)
    expect(await send()).not.toBeNull()
    expect(dialog()).toBeNull()
  })
})

test('nothing about the HPC is said above the chat input (slice 25)', () => {
  $clusterChats.set(new Set([CHAT]))
  $hpcRefusedChats.set(new Set([CHAT]))
  const removeGate = installNoModelGate()

  render(<Slot area="composer.top" />)
  expect(screen.queryByTestId('athena-hpc-model-line')).toBeNull()
  removeGate()
})
