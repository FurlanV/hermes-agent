// F19 slice 09: the HPC cluster's login host comes from the signed client config (`hpc.login_host`,
// `hpc.login_port`), and from the bundled default when the laptop has no verified config or the config has no such
// section. The local-models bridge keeps reading `local_models.login_host`. No host is contacted.
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { bridgePlan, bridgeTarget } from './hpc-bridge'
import { hpcClusterLogin, hpcHosts, hpcSlurmSite } from './hpc-cluster-config'

const DEFAULT = { host: 'slogin.ccm.sickkids.ca', port: 22 }
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

const LOCAL_MODELS = {
  enabled: true,
  login_host: 'login5.ccm.sickkids.ca',
  target_host: 'cn3825.ccm.sickkids.ca',
  target_port: 9931
}

describe('the bundled default', () => {
  test('names the cluster login host and port', () => {
    expect(bundled.hpc).toEqual({ login_host: 'slogin.ccm.sickkids.ca', login_port: 22 })
  })
})

describe('hpcClusterLogin', () => {
  test('reads the host and port of the snapshot', () => {
    const config = { ...bundled, hpc: { login_host: 'login3.ccm.sickkids.ca', login_port: 2222 } }

    expect(hpcClusterLogin({ config })).toEqual({ host: 'login3.ccm.sickkids.ca', port: 2222 })
  })

  test('with no snapshot, the bundled default', () => {
    expect(hpcClusterLogin(null)).toEqual(DEFAULT)
  })

  test('a config without the section, or with part of it, gets the default for what is absent', () => {
    const { hpc: _hpc, ...without } = bundled

    expect(hpcClusterLogin({ config: without })).toEqual(DEFAULT)
    expect(hpcClusterLogin({ config: { ...bundled, hpc: { login_host: 'login3.ccm.sickkids.ca' } } })).toEqual({
      host: 'login3.ccm.sickkids.ca',
      port: 22
    })
    expect(hpcClusterLogin({ config: { ...bundled, hpc: { login_port: 2222 } } })).toEqual({
      host: DEFAULT.host,
      port: 2222
    })
  })

  test.each([
    ['a section that is not an object', 'slogin.ccm.sickkids.ca'],
    ['a host that is not a host name', { login_host: 'slogin; rm -rf', login_port: 22 }],
    ['a host that is not a string', { login_host: 5, login_port: 22 }],
    ['a port out of range', { login_host: DEFAULT.host, login_port: 70000 }],
    ['a port that is not a number', { login_host: DEFAULT.host, login_port: '22' }]
  ])('%s reads as absent', (_name, hpc) => {
    expect(hpcClusterLogin({ config: { ...bundled, hpc } })).toEqual(DEFAULT)
  })

  test('the local-models host is not the cluster host, and the bridge still reads its own', () => {
    const config = {
      ...bundled,
      hpc: { login_host: 'login3.ccm.sickkids.ca', login_port: 2222 },
      local_models: LOCAL_MODELS
    }

    expect(hpcClusterLogin({ config: { ...bundled, local_models: LOCAL_MODELS } })).toEqual(DEFAULT)
    expect(bridgeTarget(config)).toMatchObject({ loginHost: 'login5.ccm.sickkids.ca', loginPort: 22 })
    expect(bridgePlan(config)).toMatchObject({ loginHost: 'login5.ccm.sickkids.ca', loginPort: 22 })
    expect(bridgePlan({ ...bundled, hpc: config.hpc })).toBeNull()
  })
})

describe('hpcSlurmSite', () => {
  const site = (hpc: unknown) => hpcSlurmSite({ config: { hpc } })

  test('says nothing by default', () => {
    for (const nothing of [null, { config: {} }, { config: { hpc: null } }, { config: { hpc: { slurm_owners: 'slurm' } } }]) {
      expect(hpcSlurmSite(nothing)).toEqual({ folder: null, owners: [] })
    }
  })

  test('takes accounts and a full folder', () => {
    expect(site({ slurm_folder: '/opt/slurm/bin', slurm_owners: ['slurm', 'sys-apps', 'slurm'] })).toEqual({
      folder: '/opt/slurm/bin',
      owners: ['slurm', 'sys-apps']
    })
  })

  test('drops what the schema would not take', () => {
    expect(site({ slurm_owners: ['Slurm', '0', '-u', 'a b', '$(id)', '', 7, `a${'b'.repeat(32)}`, 'ok'] }).owners).toEqual(['ok'])
    expect(site({ slurm_owners: ['a', 'b', 'c', 'd', 'e'] }).owners).toHaveLength(4)

    for (const slurm_folder of ['opt/slurm', '/', '/opt/../home', '/opt/slurm/', '/opt/a\nb', 7]) {
      expect(site({ slurm_folder }).folder).toBeNull()
    }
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
  function store(extra: Record<string, unknown>) {
    const header = b64({ alg: 'EdDSA', kid: KID, typ: 'athena-client-config+jws' })

    const body = b64({
      schema_version: '1.0',
      config_version: 118,
      issued_at: '2026-12-04T19:00:00Z',
      expires_at: '2026-12-05T19:00:00Z',
      aud: 'athena-desktop',
      sub: OID,
      role: 'researcher',
      models: { allowed: [{ id: 'gpt-6-sol', label: 'GPT-6 Sol' }], default: 'gpt-6-sol' },
      ...extra
    })

    const signature = sign(null, Buffer.from(`${header}.${body}`), signer.privateKey).toString('base64url')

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
    home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-cluster-'))
    athenaDir = path.join(home, 'hermes', 'athena')
    mkdirSync(athenaDir, { recursive: true })

    const accessToken = `${b64({ alg: 'none' })}.${b64({ oid: OID, iat: 1 })}.sig`

    writeFileSync(path.join(athenaDir, 'token.json'), JSON.stringify({ access_token: accessToken, expires_at: 0 }))
  })

  afterEach(() => rmSync(home, { force: true, recursive: true }))

  test('with no signed config on disk, the snapshot carries the bundled host', () => {
    const snapshot = source().snapshot()

    expect(snapshot.source).toBe('bundled')
    expect(hpcClusterLogin(snapshot)).toEqual(DEFAULT)
  })

  test('a verified config that names the host is the one read', () => {
    store({ hpc: { login_host: 'login3.ccm.sickkids.ca', login_port: 2222 } })

    const snapshot = source().snapshot()

    expect([snapshot.source, snapshot.error, snapshot.configVersion]).toEqual(['server', null, 118])
    expect(hpcClusterLogin(snapshot)).toEqual({ host: 'login3.ccm.sickkids.ca', port: 2222 })
  })

  test('a verified config without the section gets the bundled host', () => {
    store({})

    const snapshot = source().snapshot()

    expect(snapshot.source).toBe('server')
    expect(hpcClusterLogin(snapshot)).toEqual(DEFAULT)
  })
})

// ── Every host of the cluster ───────────────────────────────────────────────

const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const guard = path.join(athenaRepo, 'client', 'athena_guard', 'src')
const python = path.join(athenaRepo, '.venv', 'bin', 'python')

describe('hpcHosts', () => {
  const configs = [
    bundled,
    { ...bundled, hpc: { login_host: 'Login3.ccm.sickkids.ca ' }, local_models: LOCAL_MODELS },
    { ...bundled, hpc: 'none', local_models: { login_host: 5 } }
  ]

  test('has the login host, the data mover and the host of the local models', () => {
    expect(hpcHosts(null)).toEqual(['data.ccm.sickkids.ca', 'slogin.ccm.sickkids.ca'])
    expect(hpcHosts({ config: configs[1]! })).toEqual([
      'data.ccm.sickkids.ca',
      'login3.ccm.sickkids.ca',
      'login5.ccm.sickkids.ca',
      'slogin.ccm.sickkids.ca'
    ])
  })

  test.skipIf(!existsSync(python) || !existsSync(guard))('is the list the Guard has', () => {
    const said = execFileSync(
      python,
      ['-c', 'import json, sys; from athena_guard.config import hpc_hosts; print(json.dumps([sorted(hpc_hosts(c)) for c in json.load(sys.stdin)]))'],
      { encoding: 'utf8', env: { ...process.env, PYTHONPATH: guard }, input: JSON.stringify(configs) }
    )

    expect(configs.map(config => hpcHosts({ config }))).toEqual(JSON.parse(said))
  })
})
