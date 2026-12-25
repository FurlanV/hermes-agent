// F37 slice 01: the row sets `data-athena-look` on <html> before the first render, and follows a new config.
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { ClientConfigSnapshot } from '../managed/client-config'

const snapshot = (f37: 'off' | 'on' | null, variant: 'athena' | 'stock' = 'athena'): ClientConfigSnapshot => ({
  config: { features: f37 ? { F37: f37 } : {}, role: 'researcher' },
  configVersion: 7,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant,
  verifiedAt: '2026-12-23T12:00:00Z'
})

const hasLook = () => document.documentElement.hasAttribute('data-athena-look')
let stop = () => {}

/** Boot a window as `boot.ts` does: main's snapshot first, then the look. */
async function boot(first: ClientConfigSnapshot | null, search = '') {
  vi.resetModules()
  window.history.replaceState(null, '', `/${search}`)
  const { $clientConfig } = await import('../managed/client-config')
  const { installAthenaLook } = await import('./look')

  $clientConfig.set(first)
  stop = installAthenaLook()

  return (next: ClientConfigSnapshot) => $clientConfig.set(next)
}

afterEach(() => {
  stop()
  window.history.replaceState(null, '', '/')
})

describe('the look follows row F37', () => {
  test('on by default, at once', async () => {
    await boot(snapshot(null))
    expect(hasLook()).toBe(true)
  })

  test('off for a role: never set', async () => {
    await boot(snapshot('off'))
    expect(hasLook()).toBe(false)
  })

  test('a new config turns it off and on again without a restart', async () => {
    const config = await boot(snapshot('on'))
    config(snapshot('off'))
    expect(hasLook()).toBe(false)
    config(snapshot('on'))
    expect(hasLook()).toBe(true)
  })

  test('the stock variant never has it', async () => {
    await boot(snapshot('on', 'stock'))
    expect(hasLook()).toBe(false)
  })

  test.each(['hud', 'overlay', 'quick', 'wake'])('the %s window does not get it', async win => {
    await boot(snapshot('on'), `?win=${win}`)
    expect(hasLook()).toBe(false)
  })

  test('a chat in its own window does', async () => {
    await boot(snapshot('on'), '?win=secondary')
    expect(hasLook()).toBe(true)
  })
})
