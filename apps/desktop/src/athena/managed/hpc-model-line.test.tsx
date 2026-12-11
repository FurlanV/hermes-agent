// F26 slice 07: a chat on a model that may not use the HPC tools says why above its composer, once it has touched
// the cluster (a session, or a call main refused); the HPC settings name the rule.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ComposerSessionProvider } from '@/app/chat/composer/scope'
import { $activeSessionId, $currentModel } from '@/store/session'

import { setClientConfigSnapshot } from './client-config'
import {
  $hpcRefusedChats,
  connectHpcModelRefusals,
  HPC_MODEL_LINE,
  HpcModelLine,
  hpcModelLine,
  HpcModelNote,
  hpcReadSentence
} from './hpc-model-line'
import { $hpcSessionsView } from './hpc-view'
import { hpcFixtureSession, hpcFixtureSnapshot } from './hpc-view-fixture'
import { QWEN, QWEN_NAME } from './managed-models-fixture'
import { enforcedModels, managedModelsForSnapshot } from './model-policy'

const CHAT = 'stored-chat-1'

const models = (bridgeUp: boolean) =>
  enforcedModels(managedModelsForSnapshot(hpcFixtureSnapshot({ bridgeUp, localModels: true })))

describe('hpcModelLine', () => {
  test('a chat that never touched the cluster: no line', () => {
    expect(hpcModelLine('gpt-6-sol', models(true), [QWEN.id], false)).toBeNull()
  })

  test('a chat on an allowed model: no line', () => {
    expect(hpcModelLine(QWEN_NAME, models(true), [QWEN.id], true)).toBeNull()
  })

  test('a chat on a gateway model names the allowed models the picker offers', () => {
    expect(hpcModelLine('gpt-6-sol', models(true), [QWEN.id], true)).toEqual({ labels: [QWEN.label] })
  })

  test('with none offered now (the bridge is down), no label: the line offers Connect', () => {
    expect(hpcModelLine('gpt-6-sol', models(false), [QWEN.id], true)).toEqual({ labels: [] })
  })

  test('an admin who allows a gateway model: a chat on it has no line', () => {
    expect(hpcModelLine('gpt-6-sol', models(true), ['gpt-6-sol'], true)).toBeNull()
  })
})

describe('the line above the composer', () => {
  beforeEach(() => {
    setClientConfigSnapshot(hpcFixtureSnapshot({ bridgeUp: true, localModels: true }))
    $activeSessionId.set('runtime-1')
    $currentModel.set('gpt-6-sol')
    $hpcSessionsView.set([])
    $hpcRefusedChats.set(new Set())
  })

  afterEach(() => {
    cleanup()
  })

  const show = () =>
    render(
      <ComposerSessionProvider value={{ sessionId: 'runtime-1', storedSessionId: CHAT }}>
        <HpcModelLine />
      </ComposerSessionProvider>
    )

  test('shows after main says a call of the chat was refused, and goes when the chat is on an allowed model', () => {
    show()
    expect(screen.queryByTestId('athena-hpc-model-line')).toBeNull()

    const offRefusals = (() => {
      let deliver: (refusal: unknown) => void = () => {}

      ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
        hpcView: {
          onModelRefused: (callback: (refusal: unknown) => void) => {
            deliver = callback

            return () => {}
          }
        }
      }
      const off = connectHpcModelRefusals()
      deliver({ chat: CHAT })

      return off
    })()

    cleanup()
    show()
    expect(screen.getByTestId('athena-hpc-model-line').textContent).toBe(
      `${HPC_MODEL_LINE.notAllowed} ${HPC_MODEL_LINE.switchTo([QWEN.label])}`
    )

    $currentModel.set(QWEN_NAME)
    cleanup()
    show()
    expect(screen.queryByTestId('athena-hpc-model-line')).toBeNull()
    offRefusals()
  })

  test('a chat that holds a session on the cluster shows it too', () => {
    $hpcSessionsView.set([hpcFixtureSession(CHAT)])
    show()
    expect(screen.getByTestId('athena-hpc-model-line')).toBeTruthy()
  })

  test('with the bridge down it offers Connect', () => {
    setClientConfigSnapshot(hpcFixtureSnapshot({ bridgeUp: false, localModels: true }))
    $hpcRefusedChats.set(new Set([CHAT]))
    show()
    expect(screen.getByTestId('athena-hpc-model-line').textContent).toContain(HPC_MODEL_LINE.connectFor)
    expect(screen.getByRole('button', { name: HPC_MODEL_LINE.connect })).toBeTruthy()
  })
})

test('the settings note names the rule', () => {
  render(<HpcModelNote />)
  expect(screen.getByTestId('athena-hpc-model-note').textContent).toBe(HPC_MODEL_LINE.settings)
  cleanup()
  vi.restoreAllMocks()
})

describe('hpcReadSentence (slice 14)', () => {
  const config = (hpc: Record<string, unknown> = {}) => ({
    hpc,
    models: {
      allowed: [
        { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
        { id: QWEN.id, label: QWEN.label, provider: 'bridge' }
      ]
    }
  })

  test('names the allowed models by label, a gateway model marked as not local', () => {
    expect(hpcReadSentence(config())).toBe(HPC_MODEL_LINE.readsGoTo([QWEN.label]))
    expect(hpcReadSentence(config({ allowed_models: ['gpt-6-sol', QWEN.id] }))).toBe(
      HPC_MODEL_LINE.readsGoTo([`GPT-6 Sol (${HPC_MODEL_LINE.notLocal})`, QWEN.label])
    )
  })

  test('an empty list, or no config: no model may use the cluster', () => {
    expect(hpcReadSentence(config({ allowed_models: [] }))).toBe(HPC_MODEL_LINE.noModel)
    expect(hpcReadSentence(null)).toBe(HPC_MODEL_LINE.noModel)
  })
})
