// F19 slice 31: main hands a job-end notice to the primary window and takes the window's word for how it went. Only
// an answer from the main frame of one of the app's windows, naming a delivery main made, counts; no window, no
// answer in time, or row F19 off is `failed`.
import { afterEach, describe, expect, test } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { installHpcJobNotices } from './hpc-job-notice'
import { HPC_JOB_CHANNELS, type HpcJobNotice } from './hpc-job-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

const config = (feature: 'off' | 'on') => ({
  ...bundled,
  features: { ...(bundled.features as object), F19: feature },
  managed: { ...(bundled.managed as object), features: 'enforce' }
})

const snapshot = (feature: 'off' | 'on') => ({
  snapshot: () => ({ config: config(feature), source: 'bundled', variant: 'managed' }) as never
})

afterEach(() => setMainPolicySeams(null))

function setUp(options: { feature?: 'off' | 'on'; primary?: boolean; timeoutMs?: number } = {}) {
  const window = fakeAthenaWindow()
  const feature = options.feature ?? 'on'

  applyMainPolicies(snapshot(feature).snapshot())

  const deliver = installHpcJobNotices({
    allWindows: window.allWindows,
    clientConfig: () => snapshot(feature),
    ipcMain: window.ipcMain,
    primaryWindow: () => (options.primary === false ? null : (window.allWindows()[0] ?? null)),
    timeoutMs: options.timeoutMs ?? 2000
  })

  const sentNotices = () =>
    window.sent
      .filter(message => message.channel === HPC_JOB_CHANNELS.notice)
      .map(message => message.payload as HpcJobNotice)

  return { deliver, sentNotices, window }
}

describe('a job-end notice, handed to the primary window', () => {
  test('the window is sent the chat and the text, and its answer is the outcome', async () => {
    const { deliver, sentNotices, window } = setUp()

    for (const outcome of ['delivered', 'failed', 'unknown'] as const) {
      const delivering = deliver({ chat: 'chat-1', text: 'Slurm job 1001 has ended.' })
      const [sent] = sentNotices().slice(-1)

      expect(sent).toEqual({
        chat: 'chat-1',
        id: expect.stringMatching(/^[0-9a-f]{32}$/),
        text: 'Slurm job 1001 has ended.'
      })
      expect(window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: sent!.id, outcome })).toEqual({ ok: true })
      expect(await delivering).toBe(outcome)
      // Answered once: a second answer names nothing.
      expect(window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: sent!.id, outcome: 'delivered' })).toEqual({ ok: false })
    }
  })

  test('an answer that names no delivery, or no outcome, settles nothing', async () => {
    const { deliver, sentNotices, window } = setUp({ timeoutMs: 300 })
    const delivering = deliver({ chat: 'chat-1', text: 'ended' })
    const [sent] = sentNotices()

    expect(window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: 'made-up', outcome: 'delivered' })).toEqual({ ok: false })
    expect(window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: sent!.id, outcome: 'yes' })).toEqual({ ok: false })
    expect(await delivering).toBe('failed')
  })

  test('only the main frame of an app window answers; row F19 off refuses the channel', async () => {
    const { deliver, sentNotices, window } = setUp({ timeoutMs: 300 })
    const delivering = deliver({ chat: 'chat-1', text: 'ended' })
    const [sent] = sentNotices()

    expect(() =>
      window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: sent!.id, outcome: 'delivered' }, { sender: {}, senderFrame: {} })
    ).toThrow()
    expect(await delivering).toBe('failed')

    const off = setUp({ feature: 'off' })

    expect(() => off.window.invoke(HPC_JOB_CHANNELS.noticeAck, { id: 'x', outcome: 'delivered' })).toThrow()
  })

  test('with no primary window, or no answer in time, it failed: the watch offers it again later', async () => {
    const none = setUp({ primary: false })

    expect(await none.deliver({ chat: 'chat-1', text: 'ended' })).toBe('failed')
    expect(none.sentNotices()).toEqual([])

    const silent = setUp({ timeoutMs: 100 })

    expect(await silent.deliver({ chat: 'chat-1', text: 'ended' })).toBe('failed')
    expect(silent.sentNotices()).toHaveLength(1)
  })
})
