// F20 slice 08: the renderer's copy of the agent's sessions on the cluster.
// - The list is read once when rows F19 and F20 are on, and replaced by what main sends after each change.
// - With a row off, or in a stock build, nothing is asked, nothing main sends is kept, and no act reaches main.
// - Each act sends the chat's id and nothing else.
// Main is a stand-in (`window.athenaDesktop.hpcView`).
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { AthenaHpcViewApi, HpcViewSession } from '../../../electron/athena/hpc-view-types'

import { type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import {
  $hpcSessionsView,
  connectHpcView,
  editHpcChat,
  endHpcChat,
  hpcSessionOfChat,
  interruptHpcChat
} from './hpc-view'
import { LUNA, managedSnapshot, SOL } from './managed-models-fixture'

const session = (chat: null | string, patch: Partial<HpcViewSession> = {}): HpcViewSession => ({
  chat,
  command: null,
  dialogOpen: false,
  environment: 'applied',
  node: 'login1',
  values: {
    account: 'lab_acct',
    environmentSetup: '',
    partition: null,
    workingDirectory: '/hpf/projects/lab/run',
    writeFolders: []
  },
  ...patch
})

const ONE = session('chat-1')
const TWO = session('chat-2', { command: { startedAt: 1_765_000_000_000, text: 'sleep 60' } })

function fakeView(sessions: HpcViewSession[]) {
  const listeners = new Set<(next: unknown) => void>()

  const api = {
    edit: vi.fn(async () => ({ ok: true as const })),
    end: vi.fn(async () => ({ ok: true as const, shellReset: true })),
    interrupt: vi.fn(async () => ({ ok: true as const })),
    onChanged: (callback: (next: unknown) => void) => {
      listeners.add(callback)

      return () => listeners.delete(callback)
    },
    sessions: vi.fn(async () => sessions)
  } satisfies Pick<AthenaHpcViewApi, 'edit' | 'end' | 'interrupt' | 'onChanged' | 'sessions'>

  return { api, listeners, send: (next: unknown) => listeners.forEach(listener => listener(next)) }
}

function snapshot(setup: { f19?: 'off'; f20?: 'off'; variant?: 'stock' } = {}): ClientConfigSnapshot {
  const base = managedSnapshot([SOL, LUNA], { default: 'gpt-6-sol' })

  return {
    ...base,
    config: {
      ...base.config,
      features: {
        ...(base.config.features as object),
        ...(setup.f19 ? { F19: setup.f19 } : {}),
        ...(setup.f20 ? { F20: setup.f20 } : {})
      }
    },
    ...(setup.variant ? { variant: setup.variant } : {})
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

let off: (() => void) | null = null

function boot(sessions: HpcViewSession[], setup: Parameters<typeof snapshot>[0] = {}) {
  const view = fakeView(sessions)

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { hpcView: view.api }
  setClientConfigSnapshot(snapshot(setup))
  off = connectHpcView()

  return view
}

afterEach(() => {
  off?.()
  off = null
  $hpcSessionsView.set([])
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the agent`s sessions in the renderer', () => {
  test('the list is read once, then follows what main sends', async () => {
    const view = boot([ONE])

    await flush()
    expect(view.api.sessions).toHaveBeenCalledTimes(1)
    expect($hpcSessionsView.get()).toEqual([ONE])

    view.send([ONE, TWO])
    expect($hpcSessionsView.get()).toEqual([ONE, TWO])
    expect(view.api.sessions).toHaveBeenCalledTimes(1)

    // By the chat's id, for the chip.
    expect(hpcSessionOfChat($hpcSessionsView.get(), 'chat-2')?.command?.text).toBe('sleep 60')
    expect(hpcSessionOfChat($hpcSessionsView.get(), 'chat-9')).toBeNull()
    expect(hpcSessionOfChat($hpcSessionsView.get(), null)).toBeNull()

    // What is not a list of sessions is not kept.
    view.send([ONE, { chat: 7 }, 'x'])
    expect($hpcSessionsView.get()).toEqual([ONE])
    view.send('nonsense')
    expect($hpcSessionsView.get()).toEqual([])
  })

  test('each act sends the chat`s id and nothing else', async () => {
    const view = boot([ONE])

    await flush()

    expect(await interruptHpcChat('chat-1')).toEqual({ ok: true })
    expect(await endHpcChat('chat-1')).toEqual({ ok: true, shellReset: true })
    expect(await editHpcChat(null)).toEqual({ ok: true })
    expect(view.api.interrupt.mock.calls).toEqual([['chat-1']])
    expect(view.api.end.mock.calls).toEqual([['chat-1']])
    expect(view.api.edit.mock.calls).toEqual([[null]])

    // Main refusing (a row went off under the call) is no answer.
    view.api.end.mockRejectedValueOnce(new Error('refused'))
    expect(await endHpcChat('chat-1')).toBeNull()
  })

  test.each([{ f20: 'off' as const }, { f19: 'off' as const }, { variant: 'stock' as const }])(
    'with %o nothing is asked, kept or done',
    async setup => {
      const view = boot([ONE], setup)

      await flush()
      expect(view.api.sessions).not.toHaveBeenCalled()

      view.send([ONE])
      expect($hpcSessionsView.get()).toEqual([])

      expect(await interruptHpcChat('chat-1')).toBeNull()
      expect(await endHpcChat('chat-1')).toBeNull()
      expect(await editHpcChat('chat-1')).toBeNull()
      expect(view.api.interrupt).not.toHaveBeenCalled()
      expect(view.api.end).not.toHaveBeenCalled()
      expect(view.api.edit).not.toHaveBeenCalled()
    }
  )

  test('a row going off empties the list, and coming on reads it again', async () => {
    const view = boot([ONE])

    await flush()
    expect($hpcSessionsView.get()).toEqual([ONE])

    setClientConfigSnapshot(snapshot({ f20: 'off' }))
    expect($hpcSessionsView.get()).toEqual([])

    setClientConfigSnapshot(snapshot())
    await flush()
    expect(view.api.sessions).toHaveBeenCalledTimes(2)
    expect($hpcSessionsView.get()).toEqual([ONE])
  })
})
