// F19 slice 31: the primary window puts a job-end notice into the chat that submitted the job, the way Quick Entry
// sends to a stored chat (resume in the background, then submit), and says how it went: `delivered` only when the
// chat that accepted it is the one asked for, `unknown` when it was sent and the answer was lost, `failed` when
// nothing was sent.
import { describe, expect, test, vi } from 'vitest'

import { deliverHpcJobNotice } from './hpc-job'

const NOTICE = { chat: 'local-abc', text: '[Athena notice, not from the user] Slurm job 1001 … has ended: COMPLETED.' }

function delegate(options: { accepted?: null | string; resume?: 'fails'; submit?: 'fails' } = {}) {
  return {
    resumeTile: vi.fn(async (chat: string) => {
      if (options.resume === 'fails') {
        throw new Error('no such session')
      }

      return `runtime-of-${chat}`
    }),
    submitToSession: vi.fn(async (runtimeId: string) => {
      if (options.submit === 'fails') {
        throw new Error('the backend did not answer')
      }

      return {
        runtimeSessionId: runtimeId,
        storedSessionId: options.accepted === undefined ? NOTICE.chat : options.accepted
      }
    })
  }
}

describe('a job-end notice, put into its chat by the primary window', () => {
  test('the chat is resumed in the background and the notice submitted there: delivered', async () => {
    const tiles = delegate()

    expect(await deliverHpcJobNotice(NOTICE, tiles)).toBe('delivered')
    expect(tiles.resumeTile).toHaveBeenCalledWith('local-abc')
    expect(tiles.submitToSession).toHaveBeenCalledWith('runtime-of-local-abc', NOTICE.text)
  })

  test('nothing sent is failed; sent with no proof of the chat is unknown', async () => {
    expect(await deliverHpcJobNotice(NOTICE, null)).toBe('failed')
    expect(await deliverHpcJobNotice(NOTICE, delegate({ resume: 'fails' }))).toBe('failed')
    expect(await deliverHpcJobNotice(NOTICE, delegate({ submit: 'fails' }))).toBe('unknown')
    expect(await deliverHpcJobNotice(NOTICE, delegate({ accepted: 'local-other' }))).toBe('unknown')
    expect(await deliverHpcJobNotice(NOTICE, delegate({ accepted: null }))).toBe('unknown')
  })
})
