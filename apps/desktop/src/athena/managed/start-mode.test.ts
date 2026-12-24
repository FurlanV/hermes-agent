// F36 slice 14: a role's new installs start in Simple mode, once, at the first sign-in (row F36, off by default).
// "New" is decided on the first load of this build, before the app's modules load (`noteFirstStart`), and stored. The
// tests keep localStorage across `start()` calls as an install keeps it across restarts, and drop the module graph.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { ClientConfigSnapshot } from './client-config'

const MODE_KEY = 'hermes.desktop.interfaceMode.v1'
/** What upstream writes on every load of the app, whatever the user does (`applyTheme`). */
const TRACE_OF_A_LOAD = 'hermes-boot-background'

const signedIn = (f36: 'off' | 'on' | null, patch: Partial<ClientConfigSnapshot> = {}): ClientConfigSnapshot => ({
  config: { features: f36 ? { F36: f36 } : {}, role: 'researcher' },
  configVersion: 7,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant: 'athena',
  verifiedAt: '2026-12-23T12:00:00Z',
  ...patch
})

const signedOut = (): ClientConfigSnapshot =>
  signedIn('on', { configVersion: null, error: 'missing', role: null, source: 'bundled', verifiedAt: null })

const flush = () => new Promise(resolve => setTimeout(resolve, 5))

let stop = () => {}

/** One start of the app, as `entry.ts`, `boot.ts` and `main.tsx` do it, with the config main had at that moment. */
async function start(snapshot: ClientConfigSnapshot | null, search = '') {
  stop()
  vi.resetModules()
  window.history.replaceState(null, '', `/${search}`)

  const { noteFirstStart } = await import('./first-start')
  noteFirstStart()

  const { $clientConfig } = await import('./client-config')
  const { $interfaceMode, setInterfaceMode } = await import('@/store/interface-mode')
  const { installStartMode } = await import('./start-mode')

  $clientConfig.set(snapshot)
  stop = installStartMode()
  window.localStorage.setItem(TRACE_OF_A_LOAD, '#ffffff')
  await flush()

  return {
    config: async (next: ClientConfigSnapshot) => {
      $clientConfig.set(next)
      await flush()
    },
    mode: () => $interfaceMode.get(),
    pick: setInterfaceMode
  }
}

beforeEach(() => window.localStorage.clear())

afterEach(() => {
  stop()

  stop = () => {}
  Reflect.deleteProperty(window, 'hermesDesktop')
  window.history.replaceState(null, '', '/')
})

describe('a new install, with the row on', () => {
  test('starts in Simple mode after its first sign-in, and stays there', async () => {
    const app = await start(signedOut())
    expect(app.mode()).toBe('advanced')

    await app.config(signedIn('on'))
    expect(app.mode()).toBe('simple')
    expect((await start(signedIn('on'))).mode()).toBe('simple')
  })

  test('also when it was signed in before the first start', async () => {
    expect((await start(signedIn('on'))).mode()).toBe('simple')
  })

  test('also when it was restarted, and used for days, before the first sign-in', async () => {
    await start(signedOut())
    window.localStorage.setItem('hermes.desktop.lastSessionId.profile.default', 'tried-to-chat')
    await start(signedOut())
    const app = await start(null)

    await app.config(signedIn('on', { source: 'last-good' }))
    expect(app.mode()).toBe('simple')
  })

  test('a user who then picks Advanced stays in Advanced after restarts and config changes', async () => {
    const app = await start(signedIn('on'))
    app.pick('advanced')

    await app.config(signedIn('on', { configVersion: 8 }))
    expect(app.mode()).toBe('advanced')

    const later = await start(signedIn('on', { configVersion: 9 }))
    await later.config(signedIn('on', { configVersion: 10, role: 'clinician' }))
    expect(later.mode()).toBe('advanced')
  })

  test('a mode the user chose before signing in wins', async () => {
    const app = await start(signedOut())
    app.pick('simple')
    app.pick('advanced')

    await app.config(signedIn('on'))
    expect(app.mode()).toBe('advanced')
    expect((await start(signedIn('on'))).mode()).toBe('advanced')
  })

  test.each(['?win=secondary', '?win=browser', '?win=hud', '?win=quick', '?win=overlay', '?win=wake', '?peer=1'])(
    'a %s window does not apply it; the primary window still does',
    async search => {
      expect((await start(signedIn('on'), search)).mode()).toBe('advanced')
      expect((await start(signedIn('on'))).mode()).toBe('simple')
    }
  )

  test('a stock build does not apply it', async () => {
    expect((await start(signedIn('on', { variant: 'stock' }))).mode()).toBe('advanced')
  })
})

describe('an install used before this build', () => {
  test('keeps Advanced, though it never stored a mode', async () => {
    window.localStorage.setItem(TRACE_OF_A_LOAD, '#ffffff')

    expect((await start(signedIn('on'))).mode()).toBe('advanced')
    expect(window.localStorage.getItem(MODE_KEY)).toBeNull()
    expect((await start(signedIn('on'))).mode()).toBe('advanced')
  })

  test('keeps Simple', async () => {
    window.localStorage.setItem(MODE_KEY, 'simple')

    expect((await start(signedIn('off'))).mode()).toBe('simple')
  })

  test("is also known by the machine's shared preferences, with its browser data gone", async () => {
    window.hermesDesktop = {
      uiPreferences: { snapshot: { exists: true, generation: 'g', revision: 1, values: {} } }
    } as unknown as typeof window.hermesDesktop

    expect((await start(signedIn('on'))).mode()).toBe('advanced')
  })
})

describe('with the row off', () => {
  test.each([null, 'off'] as const)('a new install starts in Advanced (%s)', async flag => {
    expect((await start(signedIn(flag))).mode()).toBe('advanced')
    expect(window.localStorage.getItem(MODE_KEY)).toBeNull()
  })

  test('turning it on later does not reach an install that has signed in', async () => {
    await start(signedIn('off'))

    expect((await start(signedIn('on'))).mode()).toBe('advanced')
  })

  test('"report" and "off" for the features switch do not turn it on', async () => {
    const report = signedIn(null)
    report.config = { ...report.config, managed: { features: 'report' } }

    expect((await start(report)).mode()).toBe('advanced')
  })
})

test('the mode reaches the machine store: it is written after its sync has started', async () => {
  const written: Record<string, null | string>[] = []
  const snapshot = { exists: false, generation: '', revision: 0, values: {} }

  await start(signedOut())
  vi.resetModules()
  const { $clientConfig } = await import('./client-config')
  const { installStartMode } = await import('./start-mode')
  const { startUiPreferencesSync } = await import('@/lib/ui-preferences/sync')

  $clientConfig.set(signedIn('on'))
  stop = installStartMode()

  const stopSync = startUiPreferencesSync({
    read: async () => snapshot,
    snapshot,
    write: async payload => {
      written.push(payload.values)

      return { ...snapshot, exists: true, generation: 'g', revision: 1, values: { [MODE_KEY]: 'simple' } }
    }
  })

  await vi.waitFor(() => expect(written.some(values => values[MODE_KEY] === 'simple')).toBe(true))
  stopSync()
})
