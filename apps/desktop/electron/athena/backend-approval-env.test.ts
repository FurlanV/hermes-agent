// F19 slice 24: the hermes backend is not started with the variable that makes hermes skip every approval card,
// while feature row F19 is on in an Athena build. And main.ts hands every local gateway start through it.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { ATHENA_APPROVAL_BYPASS_ENV, athenaBackendParentEnv } from './backend-approval-env'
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

describe('main.ts', () => {
  const main = readFileSync(path.resolve(import.meta.dirname, '../main.ts'), 'utf8')

  test('every local gateway start and restart gets its parent environment through it', () => {
    const parents = main.match(/profileBackendParentEnv\(\{ hermesHome: HERMES_HOME, profile[^}]*\}\)/g) ?? []

    const wrapped =
      main.match(/athenaBackendEnv\(profileBackendParentEnv\(\{ hermesHome: HERMES_HOME, profile[^}]*\}\)\)/g) ?? []

    // The three `hermes gateway ensure|restart` clients; the fourth use is the browser sign-in export, not a backend.
    expect(wrapped).toHaveLength(3)
    expect(parents).toHaveLength(4)
    expect(main.match(/runGatewayEnsure\(/g)).toHaveLength(3)
    expect(main).toContain('return athenaBackendParentEnv(env, athenaClientConfig()?.snapshot() ?? null)')
  })
})
