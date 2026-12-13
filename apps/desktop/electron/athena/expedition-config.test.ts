// F28 slice 08: the Cloudera AI Workbench in the signed client config (`expedition`): its address, the level and the
// models whose requests may call the Expedition tools. The shared cases are athena's
// (`tests/client/fixtures/expedition-config.json`, copied byte for byte): athena's schema and resolvers pass the same
// ones. A section athena's server refuses is refused here as a whole (null). No host is contacted.
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import {
  EXPEDITION_BASE_URL,
  EXPEDITION_DEFAULT_LEVEL,
  EXPEDITION_LEVELS,
  expeditionConfig,
  expeditionConfigOf
} from './expedition-config'
import { hpcAllowedModelIdsOf } from './hpc-allowed-models'

interface Case {
  config: Record<string, unknown>
  expect: 'refused' | { allowed_models: string[]; base_url: string; level: string }
  name: string
}

const FIXTURES = path.join(__dirname, 'fixtures')

const CASES = (JSON.parse(readFileSync(path.join(FIXTURES, 'expedition-config.json'), 'utf8')) as { cases: Case[] })
  .cases

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>
const WORKBENCH = 'https://workbench.example.org'

const MODELS = {
  allowed: [
    { id: 'gpt-6-luna', label: 'Luna' },
    { id: 'qwen', label: 'Qwen', provider: 'bridge' }
  ],
  default: 'gpt-6-luna'
}

describe('the shared cases', () => {
  test('cover the three answers', () => {
    expect(CASES.some(c => c.expect === 'refused')).toBe(true)
    expect(CASES.some(c => !('expedition' in c.config))).toBe(true)
    expect(new Set(CASES.map(c => c.name)).size).toBe(CASES.length)
  })

  test.each(CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const read = expeditionConfigOf(c.config)

    if (c.expect === 'refused') {
      expect(read).toBeNull()
    } else {
      expect(read).toEqual({
        allowedModels: c.expect.allowed_models,
        baseUrl: c.expect.base_url,
        level: c.expect.level
      })
    }
  })
})

describe('expeditionConfigOf', () => {
  test('the defaults are athena’s', () => {
    expect(EXPEDITION_BASE_URL).toBe('https://research.apps.dap.sickkids.ca')
    expect(EXPEDITION_DEFAULT_LEVEL).toBe('read')
    expect(EXPEDITION_LEVELS).toEqual(['read', 'full'])
  })

  test('the model list follows the HPC rule on its own section', () => {
    const hpcCases = (
      JSON.parse(readFileSync(path.join(FIXTURES, 'hpc-allowed-models.json'), 'utf8')) as {
        cases: { config: Record<string, unknown>; expect: string[]; name: string }[]
      }
    ).cases

    for (const c of hpcCases) {
      const { hpc, ...rest } = c.config
      const renamed = hpc === undefined ? rest : { ...rest, expedition: hpc }
      const read = expeditionConfigOf(renamed)

      // A list naming a model models.allowed does not list is refused here; the HPC reader drops the id.
      if (read !== null) {
        expect(read.allowedModels, c.name).toEqual(c.expect)
      }

      expect(expeditionConfigOf(rest)?.allowedModels, c.name).toEqual(hpcAllowedModelIdsOf(rest))
    }
  })

  test('the Expedition list is apart from the HPC list', () => {
    const config = { models: MODELS, hpc: { allowed_models: ['gpt-6-luna'] }, expedition: { allowed_models: [] } }

    expect(hpcAllowedModelIdsOf(config)).toEqual(['gpt-6-luna'])
    expect(expeditionConfigOf(config)?.allowedModels).toEqual([])
    expect(expeditionConfigOf({ models: MODELS, hpc: { allowed_models: [] } })?.allowedModels).toEqual(['qwen'])
  })

  test('a field this build does not know is ignored', () => {
    expect(expeditionConfigOf({ models: MODELS, expedition: { level: 'full', from_a_later_server: 1 } })).toEqual({
      allowedModels: ['qwen'],
      baseUrl: EXPEDITION_BASE_URL,
      level: 'full'
    })
  })

  test('null model list reads as left out', () => {
    expect(expeditionConfigOf({ models: MODELS, expedition: { allowed_models: null } })?.allowedModels).toEqual([
      'qwen'
    ])
  })

  test.each([
    ['a section that is not an object', 'full'],
    ['a null section', null],
    ['a null address', { base_url: null }],
    ['an address that is not a string', { base_url: 5 }],
    ['an address with a user and password', { base_url: 'https://user:pw@research.apps.dap.sickkids.ca' }],
    ['the scheme in capitals', { base_url: 'HTTPS://research.apps.dap.sickkids.ca' }],
    ['an address with no host', { base_url: 'https://' }],
    ['an address that is not a host name', { base_url: 'https://-bad.example.org' }],
    ['another scheme', { base_url: 'ftp://research.example.org' }],
    ['an address with a space', { base_url: 'https://research example.org' }],
    ['an address that is too long', { base_url: `https://${'a'.repeat(254)}` }],
    ['a level in all capitals', { level: 'READ' }],
    ['an empty level', { level: '' }],
    ['a null level', { level: null }],
    ['a level that is a list', { level: ['full'] }],
    ['a model list that is not a list', { allowed_models: 'gpt-6-luna' }],
    ['a model id that is not a string', { allowed_models: [5] }],
    ['a model id that is not a model alias', { allowed_models: ['not an alias'] }],
    ['more than 64 models', { allowed_models: Array.from({ length: 65 }, () => 'gpt-6-luna') }]
  ])('%s is refused', (_name, expedition) => {
    expect(expeditionConfigOf({ models: MODELS, expedition })).toBeNull()
  })

  test('a document that is not an object reads as one without the section', () => {
    expect(expeditionConfigOf(null)).toEqual({ allowedModels: [], baseUrl: EXPEDITION_BASE_URL, level: 'read' })
  })
})

describe('the bundled default', () => {
  test('names the workbench, level read', () => {
    expect(bundled.expedition).toEqual({ base_url: 'https://research.apps.dap.sickkids.ca', level: 'read' })
  })

  test('with no snapshot: the default address, level read and no model', () => {
    expect(expeditionConfig(null)).toEqual({ allowedModels: [], baseUrl: EXPEDITION_BASE_URL, level: 'read' })
  })
})

describe('the client-config snapshot', () => {
  const OID = '00000000-0000-0000-0000-0000000000aa'
  const KID = 'test-kid'
  const NOW = Date.parse('2026-12-04T20:00:00Z')
  const signer = generateKeyPairSync('ed25519')
  const trusted: ReadonlyMap<string, KeyObject> = new Map([[KID, signer.publicKey]])

  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

  let home: string
  let athenaDir: string

  /** A signed config as the server issues it, stored where `athena config sync` stores it. */
  function store(extra: Record<string, unknown>, key = signer.privateKey) {
    const header = b64({ alg: 'EdDSA', kid: KID, typ: 'athena-client-config+jws' })

    const body = b64({
      schema_version: '1.0',
      config_version: 118,
      issued_at: '2026-12-04T19:00:00Z',
      expires_at: '2026-12-05T19:00:00Z',
      aud: 'athena-desktop',
      sub: OID,
      role: 'researcher',
      models: MODELS,
      ...extra
    })

    const signature = sign(null, Buffer.from(`${header}.${body}`), key).toString('base64url')

    writeFileSync(path.join(athenaDir, 'client-config.jws'), `${header}.${body}.${signature}`)
  }

  const source = () =>
    new AthenaClientConfig({
      athenaDir,
      devOverrides: { allowed: false, file: path.join(home, 'overrides.json') },
      now: () => NOW,
      trusted
    })

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-config-'))
    athenaDir = path.join(home, 'hermes', 'athena')
    mkdirSync(athenaDir, { recursive: true })

    const accessToken = `${b64({ alg: 'none' })}.${b64({ oid: OID, iat: 1 })}.sig`

    writeFileSync(path.join(athenaDir, 'token.json'), JSON.stringify({ access_token: accessToken, expires_at: 0 }))
  })

  afterEach(() => rmSync(home, { force: true, recursive: true }))

  test('with no signed config on disk, the snapshot carries the bundled section', () => {
    const snapshot = source().snapshot()

    expect(snapshot.source).toBe('bundled')
    expect(expeditionConfig(snapshot)).toEqual({ allowedModels: [], baseUrl: EXPEDITION_BASE_URL, level: 'read' })
  })

  test('a verified config that names the workbench is the one read', () => {
    store({ expedition: { base_url: WORKBENCH, level: 'full', allowed_models: ['gpt-6-luna'] } })

    const snapshot = source().snapshot()

    expect([snapshot.source, snapshot.error, snapshot.configVersion]).toEqual(['server', null, 118])
    expect(expeditionConfig(snapshot)).toEqual({ allowedModels: ['gpt-6-luna'], baseUrl: WORKBENCH, level: 'full' })
  })

  test('a verified config without the section: the default address, level read, the local models', () => {
    store({})

    const snapshot = source().snapshot()

    expect(snapshot.source).toBe('server')
    expect(expeditionConfig(snapshot)).toEqual({ allowedModels: ['qwen'], baseUrl: EXPEDITION_BASE_URL, level: 'read' })
  })

  test('a config signed by a key it does not trust is not read: the bundled section is', () => {
    store({ expedition: { base_url: WORKBENCH, level: 'full' } }, generateKeyPairSync('ed25519').privateKey)

    const snapshot = source().snapshot()

    expect(snapshot.source).toBe('bundled')
    expect(expeditionConfig(snapshot)).toEqual({ allowedModels: [], baseUrl: EXPEDITION_BASE_URL, level: 'read' })
  })
})
