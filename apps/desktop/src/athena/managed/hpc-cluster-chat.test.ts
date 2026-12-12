// F26 slice 20: a chat that used the HPC cluster continues only on models allowed for it. The pickers list only
// those, sending on another is refused, and a model switch moves the chat only to one of them.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $activeSessionId } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { setClientConfigSnapshot } from './client-config'
import {
  $activeClusterKey,
  $clusterChats,
  clusterAllowed,
  clusterChatAllows,
  clusterChatBlocked,
  connectHpcClusterChats
} from './hpc-cluster-chat'
import { hpcFixtureSnapshot } from './hpc-view-fixture'
import { QWEN, QWEN_NAME } from './managed-models-fixture'
import { enforcedModels, managedModelsForSnapshot, modelPolicyFor } from './model-policy'
import { clusterTarget } from './model-switch'

const snapshot = () => hpcFixtureSnapshot({ bridgeUp: true, localModels: true })
const models = () => enforcedModels(managedModelsForSnapshot(snapshot()))

beforeEach(() => {
  setClientConfigSnapshot(snapshot())
  $sessionStates.set({ 'runtime-1': { storedSessionId: 'stored-1' } as never })
  $activeSessionId.set('runtime-1')
  $clusterChats.set(new Set())
})

afterEach(() => {
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('in a chat that used the cluster', () => {
  test('the key names the allowed models only for a cluster chat', () => {
    expect($activeClusterKey.get()).toBe('')
    $clusterChats.set(new Set(['stored-1']))
    expect(clusterAllowed($activeClusterKey.get())).toEqual([QWEN.id])
  })

  test('the pickers list only the allowed models; elsewhere they list every model', () => {
    const everywhere = modelPolicyFor(models())
    const inCluster = modelPolicyFor(models(), [QWEN.id])
    const catalog = [{ models: ['gpt-6-sol', QWEN_NAME], name: 'x', slug: 'x' }] as never

    expect(everywhere.selectable({ model: 'gpt-6-sol', provider: 'custom:athena-gateway' })).toBe(true)
    expect(inCluster.selectable({ model: 'gpt-6-sol', provider: 'custom:athena-gateway' })).toBe(false)
    expect(JSON.stringify(inCluster.rows!(catalog))).not.toContain('gpt-6-sol')
    expect(clusterChatAllows(models(), [QWEN.id], QWEN_NAME)).toBe(true)
  })

  test('sending on a model that is not allowed is refused, and on an allowed one is not', () => {
    expect(clusterChatBlocked(models(), 'gpt-6-sol')).toBe(false) // not a cluster chat
    $clusterChats.set(new Set(['stored-1']))
    expect(clusterChatBlocked(models(), 'gpt-6-sol')).toBe(true)
    expect(clusterChatBlocked(models(), QWEN_NAME)).toBe(false)
  })

  test('a model switch moves it only to an allowed model, or nowhere', () => {
    expect(clusterTarget(models()!, [QWEN.id])).toBe(QWEN_NAME)
    expect(clusterTarget(models()!, [])).toBeNull()
  })
})

describe('connectHpcClusterChats', () => {
  test('asks main about the open chats, and again when main says the list changed', async () => {
    let changed: () => void = () => {}

    const clusterChats = vi.fn(async (chats: readonly string[]) => chats.filter(chat => chat === 'stored-1'))

    ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
      hpcView: {
        clusterChats,
        onClusterChats: (callback: () => void) => {
          changed = callback

          return () => {}
        }
      }
    }

    const off = connectHpcClusterChats()

    await vi.waitFor(() => expect($clusterChats.get().has('stored-1')).toBe(true))
    expect(clusterChats).toHaveBeenCalledWith(['stored-1'])
    changed()
    await vi.waitFor(() => expect(clusterChats).toHaveBeenCalledTimes(2))
    off()
  })
})
