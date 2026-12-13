// F28 slice 38: a Desktop started for development reaches the stand-in workbench (expedition-standin.ts) through its
// dev overrides, as athena's docs/f28/try-it does it: the stand-in writes `dev-overrides.json` (its loopback address,
// with a port) and `ca.pem` (its authority); the Desktop is started with `ATHENA_DEV_OVERRIDES=1`,
// `ATHENA_DEV_OVERRIDES_FILE` and `ATHENA_EXPEDITION_CA_FILE`. Here main is installed as main.ts installs it, with
// that environment and an install stamp, and none of the tests' own `workbench` seam.
//
// The other side: a managed release ignores all of it, and so does a start without `ATHENA_DEV_OVERRIDES=1`. There
// the config's rule holds (no port: Expedition is not configured, and nothing is sent) and only the system's
// authorities are trusted. With dev overrides and no authority file, the stand-in's certificate is refused.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { DEV_OVERRIDES_ENV, DEV_OVERRIDES_FILE_ENV, devOverridesFromEnv } from './client-config'
import { EXPEDITION_BASE_URL, expeditionConfig, expeditionConfigOf } from './expedition-config'
import {
  EXPEDITION_DEV_CA_FILE_ENV,
  EXPEDITION_DEV_CA_MAX_BYTES,
  expeditionDevAuthority,
  isExpeditionDevAddress
} from './expedition-dev'
import { type ExpeditionStandin, newCertificates, startExpeditionStandin } from './expedition-standin'
import { EXPEDITION_CHANNELS, type ExpeditionTestResult } from './expedition-types'
import { installExpeditionForTest } from './expedition.test-helper'

const KEY = 'fake-expedition-key-for-tests-0038-not-real-5e2a'
const MANAGED_RELEASE = Object.freeze({ athenaManagedRelease: true })

let home: string
let standins: ExpeditionStandin[]

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-dev-'))
  standins = []
})

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

/** The stand-in, with what its CLI (dev/expedition-standin.ts) writes beside it: the overrides and the authority. */
async function standinFiles(): Promise<{ caFile: string; overridesFile: string; standin: ExpeditionStandin }> {
  const standin = await startExpeditionStandin({ key: KEY, tls: newCertificates() })
  standins.push(standin)
  const caFile = path.join(home, 'ca.pem')
  const overridesFile = path.join(home, 'dev-overrides.json')
  writeFileSync(caFile, standin.ca)
  writeFileSync(overridesFile, `${JSON.stringify({ expedition: { base_url: standin.url } }, null, 2)}\n`)

  return { caFile, overridesFile, standin }
}

/** Main as main.ts installs it: the environment and the install stamp decide the dev overrides; row F28 on. */
function startMain(env: Record<string, string>, installStamp: unknown, config?: Record<string, unknown>) {
  return installExpeditionForTest({
    athenaDir: path.join(home, 'athena'),
    config,
    devOverrides: devOverridesFromEnv(env, installStamp, home),
    features: { F28: 'on' },
    install: { env, httpLimits: { timeoutMs: 1500 }, installStamp }
  })
}

const testConnection = async (app: ReturnType<typeof startMain>) => {
  app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

  return (await app.invoke(EXPEDITION_CHANNELS.test)) as ExpeditionTestResult
}

describe('the stand-in address while dev overrides are active', () => {
  const config = (expedition: Record<string, unknown>) => ({ ...BUNDLED_DEFAULT_CONFIG, expedition })

  test('only a loopback https address with a port is a dev address', () => {
    for (const address of ['https://127.0.0.1:9443', 'https://localhost:1024', 'https://[::1]:65535']) {
      expect(isExpeditionDevAddress(address), address).toBe(true)
    }

    for (const address of [
      'https://127.0.0.1',
      'http://127.0.0.1:9443',
      'https://127.0.0.1:0',
      'https://127.0.0.1:65536',
      'https://127.0.0.1:9443/',
      'https://127.0.0.1:9443/api',
      'https://127.0.0.2:9443',
      'https://research.apps.dap.sickkids.ca:443',
      'https://workbench.example.invalid:9443',
      'https://user@127.0.0.1:9443',
      'https://127.0.0.1.example.invalid:9443',
      9443,
      null
    ]) {
      expect(isExpeditionDevAddress(address), String(address)).toBe(false)
    }
  })

  test('the address is taken only with the snapshot dev overrides active; the rest of the section is checked as ever', () => {
    const dev = config({ base_url: 'https://127.0.0.1:9443', level: 'full' })

    expect(expeditionConfig({ config: dev, devOverridesActive: true })).toMatchObject({
      baseUrl: 'https://127.0.0.1:9443',
      level: 'full'
    })
    // Production: the signed config's rule, no port, whatever names it.
    expect(expeditionConfig({ config: dev, devOverridesActive: false })).toBeNull()
    expect(expeditionConfig({ config: dev })).toBeNull()
    expect(expeditionConfigOf(dev)).toBeNull() // athena's twin never takes it
    // Dev overrides add a loopback address, nothing else.
    expect(
      expeditionConfig({
        config: config({ base_url: 'https://workbench.example.invalid:9443' }),
        devOverridesActive: true
      })
    ).toBeNull()
    expect(
      expeditionConfig({
        config: config({ base_url: 'https://127.0.0.1:9443', level: 'admin' }),
        devOverridesActive: true
      })
    ).toBeNull()
    expect(
      expeditionConfig({
        config: config({ allowed_models: ['not-a-listed-model'], base_url: 'https://127.0.0.1:9443' }),
        devOverridesActive: true
      })
    ).toBeNull()
    // An address with no port reads as before.
    expect(expeditionConfig({ config: config({}), devOverridesActive: true })?.baseUrl).toBe(EXPEDITION_BASE_URL)
  })
})

describe('the stand-in authority file', () => {
  test('read only while dev overrides are allowed, and only a PEM certificate', async () => {
    const { caFile, standin } = await standinFiles()
    const env = { [EXPEDITION_DEV_CA_FILE_ENV]: caFile }
    const log: string[] = []

    expect(expeditionDevAuthority(env, { allowed: true }, line => log.push(line))()).toBe(standin.ca)
    expect(log).toEqual([
      '[athena] expedition: development authority from ATHENA_EXPEDITION_CA_FILE (unmanaged build, dev overrides on)'
    ])
    expect(expeditionDevAuthority(env, { allowed: false })()).toBeNull()
    expect(expeditionDevAuthority({}, { allowed: true })()).toBeNull()
    expect(expeditionDevAuthority({ [EXPEDITION_DEV_CA_FILE_ENV]: '  ' }, { allowed: true })()).toBeNull()

    for (const [name, content] of [
      ['missing.pem', null],
      ['not-pem.pem', 'not a certificate\n'],
      ['huge.pem', `${standin.ca}${'x'.repeat(EXPEDITION_DEV_CA_MAX_BYTES)}`]
    ] as const) {
      const file = path.join(home, name)

      if (content !== null) {
        writeFileSync(file, content)
      }

      const lines: string[] = []

      const authority = expeditionDevAuthority({ [EXPEDITION_DEV_CA_FILE_ENV]: file }, { allowed: true }, line =>
        lines.push(line)
      )

      expect(authority(), name).toBeNull()
      expect(authority(), name).toBeNull()
      expect(
        lines.filter(line => line.includes('names no PEM certificate')),
        name
      ).toHaveLength(1)
    }
  })

  test('a managed release ignores the variable, as it ignores the dev overrides', async () => {
    const { caFile } = await standinFiles()
    const env = { [DEV_OVERRIDES_ENV]: '1', [EXPEDITION_DEV_CA_FILE_ENV]: caFile }

    expect(expeditionDevAuthority(env, devOverridesFromEnv(env, MANAGED_RELEASE, home))()).toBeNull()
    expect(
      expeditionDevAuthority(env, devOverridesFromEnv({ ...env, [DEV_OVERRIDES_ENV]: '' }, null, home))()
    ).toBeNull()
    expect(expeditionDevAuthority(env, devOverridesFromEnv(env, null, home))()).not.toBeNull()
  })
})

describe('main reaching the stand-in', () => {
  test('a build that is not a managed release, started with the dev overrides and the authority file, reaches it', async () => {
    const { caFile, overridesFile, standin } = await standinFiles()

    const app = startMain(
      { [DEV_OVERRIDES_ENV]: '1', [DEV_OVERRIDES_FILE_ENV]: overridesFile, [EXPEDITION_DEV_CA_FILE_ENV]: caFile },
      null
    )

    expect(app.clientConfig.snapshot().devOverridesActive).toBe(true)
    expect(app.expedition.state().baseUrl).toBe(standin.url)
    expect(app.expedition.target()).toEqual({ baseUrl: standin.url, ca: standin.ca })

    const result = await testConnection(app)

    expect(result).toMatchObject({ ok: true, username: 'researcher1' })
    expect(standin.requests).toHaveLength(1)
    expect(standin.requests[0]).toMatchObject({ keyMatched: true, path: '/api/v2/auth/validate_key', status: 200 })
    expect(app.log.join('\n')).toContain('development authority from ATHENA_EXPEDITION_CA_FILE')
    expect(app.log.join('\n')).not.toContain(KEY)
  })

  test('with dev overrides and no authority file, only the system is trusted: the certificate is refused', async () => {
    const { overridesFile, standin } = await standinFiles()
    const app = startMain({ [DEV_OVERRIDES_ENV]: '1', [DEV_OVERRIDES_FILE_ENV]: overridesFile }, null)

    expect(app.expedition.target()).toEqual({ baseUrl: standin.url })
    expect(await testConnection(app)).toMatchObject({ failure: 'certificate', ok: false })
    expect(standin.requests).toEqual([]) // the key never left: the handshake failed first
  })

  test('the authority is trusted for the loopback address only, never for another workbench', async () => {
    const { caFile } = await standinFiles()
    const overridesFile = path.join(home, 'other.json')
    writeFileSync(overridesFile, JSON.stringify({ expedition: { base_url: 'https://workbench.example.invalid' } }))

    const app = startMain(
      { [DEV_OVERRIDES_ENV]: '1', [DEV_OVERRIDES_FILE_ENV]: overridesFile, [EXPEDITION_DEV_CA_FILE_ENV]: caFile },
      null
    )

    expect(app.expedition.target()).toEqual({ baseUrl: 'https://workbench.example.invalid' })
  })

  test('a managed release ignores the overrides and the authority file: the config rule and the system only', async () => {
    const { caFile, overridesFile, standin } = await standinFiles()

    const env = {
      [DEV_OVERRIDES_ENV]: '1',
      [DEV_OVERRIDES_FILE_ENV]: overridesFile,
      [EXPEDITION_DEV_CA_FILE_ENV]: caFile
    }

    // The overrides file is not read: the address is the bundled default's, and trusted as the system trusts it.
    const plain = startMain(env, MANAGED_RELEASE)

    expect(plain.clientConfig.snapshot().devOverridesActive).toBe(false)
    expect(plain.expedition.state().baseUrl).toBe(EXPEDITION_BASE_URL)
    expect(plain.expedition.target()).toEqual({ baseUrl: EXPEDITION_BASE_URL })
    expect(plain.log.join('\n')).not.toContain('development authority')

    // A config that itself names the stand-in's address keeps the rule: a port is refused, and nothing is sent.
    const named = startMain(env, MANAGED_RELEASE, { expedition: { base_url: standin.url } })

    expect(named.expedition.target()).toBeNull()
    expect(await testConnection(named)).toMatchObject({ failure: 'not_configured', ok: false })
    expect(standin.requests).toEqual([])
  })

  test('a start without ATHENA_DEV_OVERRIDES=1 is production too', async () => {
    const { caFile, overridesFile, standin } = await standinFiles()
    const env = { [DEV_OVERRIDES_FILE_ENV]: overridesFile, [EXPEDITION_DEV_CA_FILE_ENV]: caFile }
    const app = startMain(env, null, { expedition: { base_url: standin.url } })

    expect(app.clientConfig.snapshot().devOverridesActive).toBe(false)
    expect(app.expedition.target()).toBeNull()
    expect(await testConnection(app)).toMatchObject({ failure: 'not_configured', ok: false })
    expect(standin.requests).toEqual([])
  })
})
