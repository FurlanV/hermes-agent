// F19 slice 24: the hermes backend is not started with the variable that makes hermes skip every approval card,
// while feature row F19 is on in an Athena build. And main.ts hands every local gateway start through it
// (P22 slice 02: through `athenaGatewayParentEnv`, one hook per call site).
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { profileBackendParentEnv } from '../backend-env'

import { ATHENA_APPROVAL_BYPASS_ENV, athenaBackendParentEnv, athenaGatewayParentEnv } from './backend-approval-env'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

const snapshot = (row: 'off' | 'on', variant: 'athena' | 'stock' = 'athena') => ({
  config: { ...bundled, features: { ...(bundled.features as object), F19: row } },
  variant
})

// The environment a Desktop started from a shell with `HERMES_YOLO_MODE=1` has.
const started = {
  HERMES_HOME: '/home/u/.hermes',
  HERMES_YOLO_MODE: '1',
  PATH: '/usr/bin',
  TERMINAL_CWD: '/home/u/work'
}

describe('the environment the hermes backend is started with', () => {
  test('with row F19 on, HERMES_YOLO_MODE is not handed on, and everything else is', () => {
    const env = athenaBackendParentEnv(started, snapshot('on'))

    expect(env).toEqual({ HERMES_HOME: '/home/u/.hermes', PATH: '/usr/bin', TERMINAL_CWD: '/home/u/work' })
    expect('HERMES_YOLO_MODE' in env).toBe(false)
    // The Desktop's own environment is not changed.
    expect(started.HERMES_YOLO_MODE).toBe('1')
    expect(ATHENA_APPROVAL_BYPASS_ENV).toEqual(['HERMES_YOLO_MODE'])
  })

  test.each(['1', 'true', 'yes', '0', ''])('whatever its value (%j)', value => {
    expect('HERMES_YOLO_MODE' in athenaBackendParentEnv({ ...started, HERMES_YOLO_MODE: value }, snapshot('on'))).toBe(
      false
    )
  })

  test('with the row off, in a stock build, and with no config yet, the environment is handed on as it is', () => {
    expect(athenaBackendParentEnv(started, snapshot('off'))).toBe(started)
    expect(athenaBackendParentEnv(started, snapshot('on', 'stock'))).toBe(started)
    expect(athenaBackendParentEnv(started, null)).toBe(started)
  })

  // F28 slice 14: the Expedition tools' cards are approval cards too.
  test('with row F28 on and row F19 off, HERMES_YOLO_MODE is not handed on either', () => {
    const expedition = (row: 'off' | 'on', variant: 'athena' | 'stock' = 'athena') => ({
      config: { ...bundled, features: { ...(bundled.features as object), F19: 'off', F28: row } },
      variant
    })

    expect(athenaBackendParentEnv(started, expedition('on'))).toEqual({
      HERMES_HOME: '/home/u/.hermes',
      PATH: '/usr/bin',
      TERMINAL_CWD: '/home/u/work'
    })
    expect(athenaBackendParentEnv(started, expedition('off'))).toBe(started)
    expect(athenaBackendParentEnv(started, expedition('on', 'stock'))).toBe(started)
  })

  test('an environment without the variable is the same with the row on', () => {
    const { HERMES_YOLO_MODE: _yolo, ...clean } = started

    expect(athenaBackendParentEnv(clean, snapshot('on'))).toEqual(clean)
  })

  test('on Windows the name is matched whatever its case, as the system reads it', () => {
    const env = { Hermes_Yolo_Mode: '1', Path: 'C:\\Windows' }

    expect(athenaBackendParentEnv(env, snapshot('on'), 'win32')).toEqual({ Path: 'C:\\Windows' })
    // Elsewhere a name in another case is another variable, which hermes does not read.
    expect(athenaBackendParentEnv(env, snapshot('on'), 'linux')).toEqual(env)
  })
})

// P22 slice 02: one Athena function gives every local gateway start its parent environment.
describe('the parent environment of a local gateway start or restart', () => {
  const homes: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    homes.splice(0).forEach(home => rmSync(home, { force: true, recursive: true }))
  })

  function hermesHome(): string {
    const home = mkdtempSync(path.join(os.tmpdir(), 'athena-gateway-env-'))
    mkdirSync(path.join(home, 'profiles', 'research'), { recursive: true })
    homes.push(home)

    return home
  }

  // A pooled or primary start names the profile it starts; a restart names the profile owning the gateway.
  test.each(['default', 'research'])('is what the three call sites built before, for profile %s', profile => {
    vi.stubEnv('HERMES_YOLO_MODE', '1')
    const home = hermesHome()

    for (const config of [snapshot('on'), snapshot('off'), snapshot('on', 'stock'), null]) {
      expect(athenaGatewayParentEnv(home, profile, config)).toEqual(
        athenaBackendParentEnv(profileBackendParentEnv({ hermesHome: home, profile }), config)
      )
    }

    expect(athenaGatewayParentEnv(home, profile, snapshot('on')).HERMES_YOLO_MODE).toBeUndefined()
    expect(athenaGatewayParentEnv(home, profile, snapshot('off')).HERMES_YOLO_MODE).toBe('1')
  })
})

describe('main.ts', () => {
  const main = readFileSync(path.resolve(import.meta.dirname, '../main.ts'), 'utf8')

  test('every local gateway start and restart gets its parent environment through it', () => {
    // Upstream v0.23.5: the three `hermes gateway ensure|restart` clients (a pooled profile, the primary, a stale
    // owner's restart) go through one preflight runner, which builds the parent environment of the default-plugins
    // preflight and of the gateway alike. Athena's one hook is that runner's `buildParentEnv` (P22 slices 02, 05).
    expect(main).toMatch(/createPreflightGatewayRunner\(\{ buildParentEnv: athenaGatewayParentEnv, /)
    expect(main.match(/preflightGateway\.(run|prepare)\(/g)).toHaveLength(3)
    expect(main).toContain('runEnsure: runGatewayEnsure')
    expect(main.match(/runGatewayEnsure\(/g)).toBeNull()
    // The one other parent environment is the browser sign-in export's, which starts no backend.
    expect(main.match(/profileBackendParentEnv\(\{ hermesHome: HERMES_HOME, profile[^}]*\}\)/g)).toHaveLength(1)
    expect(main).toContain(
      'return athenaGatewayParentEnvFor(HERMES_HOME, profile, athenaClientConfig()?.snapshot() ?? null)'
    )
  })
})
