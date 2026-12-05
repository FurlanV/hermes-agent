// F19 slice 14: "Test connection". The HPC cluster signs in to its login host over the app's HPC sessions and says
// the first thing that is wrong: the host key, the sign-in, the project folder, Slurm. The password is asked once,
// kept in memory, sent once and written nowhere. After a test that signed in the cluster stays signed in.
// Everything runs against a stand-in login node on loopback (hpc-cluster.test-helper.ts) that runs each command
// with this machine's shell in a made-up home; no real host is contacted and no key of the developer's is read.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { HPC_BRIDGE_CHANNELS, installAthenaHpcBridge } from './hpc-bridge'
import type { BridgeKeyProvider } from './hpc-bridge-keys'
import { BRIDGE_USER_FILE } from './hpc-bridge-user'
import { keyLine, type ModelServer, newKeyPair, startModelServer } from './hpc-bridge.test-helper'
import { HpcCluster, installAthenaHpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHANNELS, HPC_TEST_FAILURES, type HpcClusterState, type HpcTestResult } from './hpc-cluster-types'
import {
  type ClusterAccount,
  type ClusterNode,
  type ExecHandler,
  type FakeSlurm,
  installFakeSlurm,
  localShell,
  startClusterNode
} from './hpc-cluster.test-helper'
import { HpcSessions, installAthenaHpcSessions } from './hpc-sessions'
import { HPC_SETTINGS_FILE } from './hpc-settings'
import { applyMainPolicies } from './main-policy'
import { installIpcPolicyGuard, setMainPolicySeams } from './policy-seams'

const HOST = '127.0.0.1'
const USER = 'researcher1'
const PASSWORD = 'correct horse battery staple'
const SLURM: FakeSlurm = { accounts: ['tcag', 'otherlab'], partitions: ['cpu', 'gpu'] }

const FAST = { backoffMs: [20, 40, 80], hostKeyRetryMs: 60_000, keepaliveCountMax: 2, keepaliveIntervalMs: 80 }
const posix = process.platform !== 'win32'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

let home: string
let athenaDir: string
/** The user's home on the stand-in cluster. */
let clusterHome: string
/** The user's project folder there. */
let project: string
let node: ClusterNode
let account: ClusterAccount
let exec: ExecHandler
let closers: (() => unknown)[]

const pins = (key = node.hostKey.public) => ({ [`${HOST}:${node.port}`]: [keyLine(key)] })
const config = (): Record<string, unknown> => ({ ...bundled, hpc: { login_host: HOST, login_port: node.port } })

interface Harness {
  changes: HpcClusterState[]
  cluster: HpcCluster
  log: string[]
  sessions: HpcSessions
}

function harness(
  options: { hostKeys?: Record<string, string[]>; keyProvider?: BridgeKeyProvider; timeoutMs?: number } = {}
): Harness {
  const log: string[] = []
  const changes: HpcClusterState[] = []

  const sessions = new HpcSessions({
    athenaDir,
    hostKeys: options.hostKeys ?? pins(),
    keyProvider: options.keyProvider ?? (() => null),
    log: line => log.push(line),
    timings: FAST
  })

  const cluster = new HpcCluster({
    athenaDir,
    log: line => log.push(line),
    onChange: state => changes.push(state),
    sessions,
    snapshot: () => ({ config: config() }),
    timings: { commandTimeoutMs: options.timeoutMs ?? 10_000, signInTimeoutMs: 5000 }
  })

  closers.push(() => cluster.stop())

  return { changes, cluster, log, sessions }
}

/** A cluster whose settings are saved: the user, the project folder, and what else the test names. */
function saved(settings: { account?: string; partition?: string; projectFolder?: string } = {}, options = {}): Harness {
  const h = harness(options)

  expect(h.cluster.save({ projectFolder: project, username: USER, ...settings })).toMatchObject({ ok: true })

  return h
}

const failureOf = async (result: Promise<HpcTestResult>) => (await result).failure ?? 'passed'
const slurmCalls = () => readFileSync(path.join(clusterHome, 'slurm-calls.log'), 'utf8').trim().split('\n')

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-connection-'))
  athenaDir = path.join(home, 'hermes', 'athena')
  clusterHome = path.join(home, 'cluster', 'home', USER)
  project = path.join(home, 'cluster', 'projects', USER)
  mkdirSync(athenaDir, { recursive: true })
  mkdirSync(clusterHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  installFakeSlurm(clusterHome, SLURM)
  account = { password: PASSWORD, username: USER }
  exec = localShell(clusterHome)
  node = await startClusterNode({ account, exec: command => exec(command) })
  closers = []
})

afterEach(async () => {
  for (const close of closers.reverse()) {
    await close()
  }

  setMainPolicySeams(null)
  await node.close()
  rmSync(home, { force: true, recursive: true })
})

describe('signing in for the test', () => {
  test('before the settings are saved the test says so and connects to nothing', async () => {
    const h = harness()

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({ failure: 'not_configured', ok: false })
    expect(node.connections).toBe(0)
  })

  test('with nothing to sign in with, the dialog has to ask: nothing is dialed', async () => {
    const h = saved()

    expect(await h.cluster.test()).toMatchObject({ failure: 'sign_in_needed', ok: false, state: { signedIn: false } })
    expect(node.connections).toBe(0)
  })

  test('a login host without a pinned key is never contacted: unknown host key', async () => {
    const h = saved({}, { hostKeys: {} })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('host_key_unknown')
    expect(node.connections).toBe(0)
    // Nothing is kept of a sign-in that never happened.
    expect(h.sessions.signIn.credential()).toBe('none')
  })

  test('a login host that answers with another key is sent nothing: host key mismatch', async () => {
    const h = saved({}, { hostKeys: pins(newKeyPair().public) })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('host_key_mismatch')
    expect(node.auth).toEqual([])
    expect(node.passwords).toEqual([])
    expect(h.sessions.signIn.credential()).toBe('none')
  })

  test('a wrong password is sent once, forgotten, and never sent again', async () => {
    const h = saved()

    expect(await h.cluster.test({ password: 'not the password' })).toMatchObject({
      failure: 'wrong_password',
      ok: false,
      state: { signedIn: false }
    })
    expect(node.passwords).toEqual(['not the password'])
    expect(await failureOf(h.cluster.test())).toBe('sign_in_needed')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(node.passwords).toEqual(['not the password'])
    expect(node.commands).toEqual([])
  })

  test.each(['password', 'keyboard-interactive'] as const)(
    'a login host that asks for a second factor after the %s: not supported yet, and not a wrong password',
    async ask => {
      account.ask = ask
      account.secondFactor = true
      const h = saved()

      expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('second_factor')
      expect(node.passwords).toEqual([PASSWORD])
      expect(h.sessions.signIn.credential()).toBe('none')
      expect(HPC_TEST_FAILURES.second_factor).toContain('not support that yet')
    }
  )

  test('a login host that cannot be reached says so, and the password is not kept for later', async () => {
    const h = saved()
    await node.close()

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('unreachable')
    expect(h.sessions.signIn.credential()).toBe('none')

    node = await startClusterNode({ account, exec })
  })

  test('a login host that never finishes the sign-in is given up on', async () => {
    const h = saved()

    const stalled = new HpcCluster({
      athenaDir,
      sessions: h.sessions,
      snapshot: () => ({ config: config() }),
      timings: { signInTimeoutMs: 1 }
    })

    expect(await failureOf(stalled.test({ password: PASSWORD }))).toBe('unreachable')
    expect(stalled.state().signedIn).toBe(false)
  })
})

describe.skipIf(!posix)('the checks, once signed in', () => {
  test('everything in order: signed in, the folder is writable, Slurm answers and knows the account and partition', async () => {
    const h = saved({ account: 'TCAG', partition: 'gpu' })
    const before = readdirSync(project)

    expect(await h.cluster.test({ password: PASSWORD })).toEqual({
      ok: true,
      state: {
        host: HOST,
        saved: true,
        settings: { account: 'TCAG', partition: 'gpu', projectFolder: project, username: USER },
        signedIn: true
      }
    })
    expect(h.changes.at(-1)).toMatchObject({ signedIn: true })
    // Two commands, neither with a terminal; the write check left nothing behind.
    expect(node.commands.map(command => command.split(' ', 2).join(' '))).toEqual(['sh -c', 'bash -lc'])
    expect(node.ptys).toBe(0)
    expect(readdirSync(project)).toEqual(before)
    expect(slurmCalls()).toEqual([
      'sinfo -h -o %R',
      `sacctmgr -nP show associations user=${userInfo().username} format=account`
    ])
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('the project folder does not exist: folder missing, and the sign-in is kept for the next try', async () => {
    const h = saved({ projectFolder: path.join(project, 'not-there') })

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({
      failure: 'folder_missing',
      ok: false,
      state: { signedIn: true }
    })

    mkdirSync(path.join(project, 'not-there'))
    expect(await h.cluster.test()).toMatchObject({ ok: true })
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a file where the folder should be is not a folder', async () => {
    writeFileSync(path.join(project, 'a-file'), 'x')
    const h = saved({ projectFolder: path.join(project, 'a-file') })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('folder_missing')
    expect(readFileSync(path.join(project, 'a-file'), 'utf8')).toBe('x')
  })

  // Root may write anywhere, so the folder cannot be made read-only for it.
  test.skipIf(process.getuid?.() === 0)(
    'the project folder cannot be written to: not writable, nothing left behind',
    async () => {
      writeFileSync(path.join(project, 'kept.txt'), 'kept')
      chmodSync(project, 0o555)
      const h = saved()

      try {
        expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('folder_not_writable')
        expect(readdirSync(project)).toEqual(['kept.txt'])
      } finally {
        chmodSync(project, 0o755)
      }
    }
  )

  test('a folder whose name the shell could misread is taken as it is written', async () => {
    const odd = path.join(project, `it's "odd" $(touch pwned) \`touch pwned\`; touch pwned & dir`)
    mkdirSync(odd)
    const h = saved({ projectFolder: odd })

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({ ok: true })
    expect(readdirSync(odd)).toEqual([])
    expect([project, clusterHome, process.cwd()].some(folder => existsSync(path.join(folder, 'pwned')))).toBe(false)
  })

  test.each<[string, FakeSlurm]>([
    ['is not installed', {}],
    ['fails', { partitions: null }]
  ])('sinfo %s: Slurm is not answering', async (_how, slurm) => {
    rmSync(path.join(clusterHome, 'slurm-bin'), { recursive: true })
    installFakeSlurm(clusterHome, slurm)
    const h = saved({ partition: 'gpu' })

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({
      failure: 'slurm_unavailable',
      state: { signedIn: true }
    })
  })

  test('a partition the cluster does not list: unknown partition', async () => {
    const h = saved({ account: 'tcag', partition: 'gpu-a100' })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('unknown_partition')
  })

  test('an account the user is not in: unknown account, said before the partition', async () => {
    const h = saved({ account: 'someone-elses', partition: 'gpu-a100' })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('unknown_account')
  })

  test.each<[string, FakeSlurm]>([
    ['is not installed', { partitions: ['cpu'] }],
    ['is refused', { accounts: null, partitions: ['cpu'] }]
  ])('sacctmgr %s: the account could not be checked, said plainly', async (_how, slurm) => {
    rmSync(path.join(clusterHome, 'slurm-bin'), { recursive: true })
    installFakeSlurm(clusterHome, slurm)

    expect(await failureOf(saved({ account: 'tcag' }).cluster.test({ password: PASSWORD }))).toBe(
      'accounts_unavailable'
    )
    // Without a default account nobody asks for the accounts, so such a cluster passes.
    expect(await failureOf(saved({ partition: 'cpu' }).cluster.test({ password: PASSWORD }))).toBe('passed')
    expect(slurmCalls().filter(call => call.startsWith('sacctmgr'))).toHaveLength(slurm.accounts === null ? 1 : 0)
  })

  test('with a configured key no password is asked for or sent', async () => {
    const key = newKeyPair()
    await node.close()
    node = await startClusterNode({ account, authorizedKey: key.public, exec })
    const h = saved({}, { keyProvider: () => ({ privateKey: key.private, username: USER }) })

    expect(await h.cluster.test()).toMatchObject({ ok: true, state: { signedIn: true } })
    expect(node.auth.map(entry => entry.method)).not.toContain('password')
    expect(node.passwords).toEqual([])
  })

  test('a key the login host does not take is not a wrong password', async () => {
    const h = saved({}, { keyProvider: () => ({ privateKey: newKeyPair().private, username: USER }) })

    expect(await failureOf(h.cluster.test({ password: PASSWORD }))).toBe('key_refused')
    expect(node.passwords).toEqual([])
  })
})

describe('a command that goes wrong', () => {
  test('a command the login host never answers is cut off: no answer', async () => {
    exec = () => ({ hang: true })
    const h = saved({}, { timeoutMs: 100 })

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({
      failure: 'no_answer',
      state: { signedIn: true }
    })
    expect(node.commands).toHaveLength(1)
  })

  test('the connection going under a command is the login host not being reached', async () => {
    exec = () => {
      node.drop()

      return { hang: true }
    }

    expect(await failureOf(saved().cluster.test({ password: PASSWORD }))).toBe('unreachable')
  })

  test('a login host that answers with noise and no result is not taken for a pass', async () => {
    exec = () => ({ code: 0, stdout: 'athena-0000000000000000:writable\nslurm:up\n' })

    expect(await failureOf(saved({}, { timeoutMs: 500 }).cluster.test({ password: PASSWORD }))).toBe('no_answer')
  })

  test('a second request while a test runs gets the same answer', async () => {
    exec = () => ({ hang: true })
    const h = saved({}, { timeoutMs: 100 })
    const first = h.cluster.test({ password: PASSWORD })

    expect(h.cluster.test()).toBe(first)
    await first
  })

  test('every outcome has words of its own for the user, and none names a credential', () => {
    const texts = Object.values(HPC_TEST_FAILURES)

    expect(new Set(texts).size).toBe(texts.length)
    expect(HPC_TEST_FAILURES.host_key_unknown).toContain('unknown host key')
    expect(HPC_TEST_FAILURES.host_key_mismatch).toContain('host key mismatch')
    expect(texts.join(' ')).not.toMatch(/\$\{|undefined/)
  })
})

// ── With the local-models bridge, as in the app ─────────────────────────────

interface FakeIpc {
  handle: (channel: string, listener: (...args: unknown[]) => unknown) => void
  handlers: Map<string, (...args: unknown[]) => unknown>
  removeHandler: (channel: string) => void
}

function fakeIpc(): FakeIpc {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()

  const ipc: FakeIpc = {
    handle: (channel, listener) => void handlers.set(channel, listener),
    handlers,
    removeHandler: channel => void handlers.delete(channel)
  }

  Object.assign(ipc, { on: () => ipc, removeListener: () => ipc })
  installIpcPolicyGuard(ipc as never, isPolicyIpcChannel)

  return ipc
}

describe.skipIf(!posix)('in the app: the cluster and the local models', () => {
  const TARGET_HOST = 'model-node.test'
  const TARGET_PORT = 9931

  let model: ModelServer
  /** The login host of the local models, when it is not the cluster's. */
  let other: ClusterNode

  const route = (host: string, port: number) => (host === TARGET_HOST && port === TARGET_PORT ? model.port : null)

  const document = (options: { feature?: 'off' | 'on'; localLogin?: ClusterNode; switchOn?: boolean } = {}) => ({
    ...config(),
    features: { ...(bundled.features as object), F05: 'on', ...(options.feature ? { F19: options.feature } : {}) },
    local_models: {
      enabled: options.switchOn ?? true,
      login_host: HOST,
      login_port: (options.localLogin ?? node).port,
      target_host: TARGET_HOST,
      target_port: TARGET_PORT
    },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  function install(first: Record<string, unknown>) {
    const current = { config: first }
    const sent: unknown[][] = []
    const log: string[] = []
    const quit: (() => void)[] = []
    const ipc = fakeIpc()

    const source = new AthenaClientConfig({
      athenaDir,
      bundledDefault: first,
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    applyMainPolicies(source.snapshot())

    const windows = () => [
      {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) }
      } as never
    ]

    const app = {
      on: (_event: string, listener: () => void) => quit.push(listener),
      whenReady: () => Promise.resolve()
    }

    const clientConfig = () => ({
      refresh: () => source.refresh(),
      snapshot: () => ({ ...source.snapshot(), config: current.config })
    })

    const sessions = installAthenaHpcSessions({
      athenaDir,
      env: {},
      hostKeys: { ...pins(), [`${HOST}:${other.port}`]: [keyLine(other.hostKey.public)] },
      installStamp: { brand: 'athena' },
      log: line => log.push(line),
      timings: FAST
    })

    const bridge = installAthenaHpcBridge({
      allWindows: windows,
      app,
      applyConfig: async () => true,
      athenaDir,
      clientConfig: clientConfig as never,
      env: {},
      installStamp: { brand: 'athena' },
      ipcMain: ipc as never,
      log: line => log.push(line),
      sessions,
      timings: { ...FAST, applyDebounceMs: 10 }
    })

    const cluster = installAthenaHpcCluster({
      allWindows: windows,
      app,
      athenaDir,
      clientConfig: clientConfig as never,
      ipcMain: ipc as never,
      log: line => log.push(line),
      sessions,
      timings: { commandTimeoutMs: 10_000, signInTimeoutMs: 5000 }
    })

    closers.push(
      () => bridge.stop(),
      () => cluster.stop()
    )

    const invoke = (channel: string, payload?: unknown) => {
      const handler = ipc.handlers.get(channel)

      if (!handler) {
        throw new Error(`No handler registered for '${channel}'`)
      }

      return payload === undefined ? handler({}) : handler({}, payload)
    }

    const test = (password?: string) =>
      invoke(HPC_CLUSTER_CHANNELS.test, password === undefined ? undefined : { password }) as Promise<HpcTestResult>

    expect(
      invoke(HPC_CLUSTER_CHANNELS.save, { partition: 'gpu', projectFolder: project, username: USER })
    ).toMatchObject({
      ok: true
    })

    return { bridge, cluster, current, invoke, ipc, log, quit, sent, sessions, source, test }
  }

  const bridgeState = (app: ReturnType<typeof install>, state: string) =>
    vi.waitFor(() => expect(app.bridge.status().state).toBe(state), { timeout: 5000 })

  beforeEach(async () => {
    model = await startModelServer()
    await node.close()
    node = await startClusterNode({ account, exec: command => exec(command), route })
    other = await startClusterNode({ account, exec: command => exec(command), route })
    closers.push(
      () => other.close(),
      () => model.close()
    )
  })

  test('the same login host: one connection, and the test`s sign-in is the local models` too', async () => {
    const app = install(document())
    await bridgeState(app, 'no_key')

    expect(await app.test()).toMatchObject({ failure: 'sign_in_needed', ok: false })
    expect(await app.test(PASSWORD)).toMatchObject({ ok: true, state: { signedIn: true } })
    await bridgeState(app, 'connected')

    expect(app.bridge.status()).toMatchObject({ credential: 'password', servers: { default: { state: 'up' } } })
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('the bridge restarting does not cut what the cluster runs, and nothing is dialed anew', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')
    const client = app.cluster.client!

    // A command of the cluster's is running while the user asks the bridge to connect again, and again.
    let answer: (() => void) | null = null
    exec = () => new Promise(resolve => (answer = () => resolve({ stdout: 'still here' })))

    const running = new Promise<string>((resolve, reject) =>
      client.exec('wait', (error, stream) =>
        error ? reject(error) : stream.on('data', (chunk: Buffer) => resolve(String(chunk)))
      )
    )

    await vi.waitFor(() => expect(answer).not.toBeNull())
    await app.invoke(HPC_BRIDGE_CHANNELS.connect)
    await app.invoke(HPC_BRIDGE_CHANNELS.connect)
    await bridgeState(app, 'connected')
    answer!()

    expect(await running).toBe('still here')
    expect(app.cluster.client).toBe(client)
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('local models going off leaves the cluster signed in, with its password for a reconnect', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')

    app.current.config = document({ switchOn: false })
    app.bridge.reconcile()

    expect(app.bridge.status()).toMatchObject({ reason: 'switch_off', state: 'off' })
    expect(app.cluster.state().signedIn).toBe(true)
    expect(node.open()).toBe(1)

    node.drop()
    await vi.waitFor(() => expect(node.passwords).toEqual([PASSWORD, PASSWORD]))
    await vi.waitFor(() => expect(app.cluster.state().signedIn).toBe(true))
    expect(app.sent.at(-1)).toEqual([HPC_CLUSTER_CHANNELS.changed, expect.objectContaining({ signedIn: true })])
  })

  test('alone on the session, local models going off closes it and forgets the password, as before', async () => {
    const app = install(document())
    await bridgeState(app, 'no_key')
    await app.invoke(HPC_BRIDGE_CHANNELS.connect, { password: PASSWORD, username: USER })
    await bridgeState(app, 'connected')

    app.current.config = document({ switchOn: false })
    app.bridge.reconcile()

    expect(app.sessions.signIn.credential()).toBe('none')
    await vi.waitFor(() => expect(node.open()).toBe(0))
  })

  test('the last holder leaving closes the connection: the bridge first, then the cluster', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')

    app.bridge.stop()
    expect(app.cluster.state().signedIn).toBe(true)
    expect(app.sessions.signIn.credential()).toBe('password')
    expect(node.open()).toBe(1)

    app.cluster.stop()
    expect(app.sessions.signIn.credential()).toBe('none')
    await vi.waitFor(() => expect(node.open()).toBe(0))
  })

  test('Disconnect in the local models signs out of the HPC as a whole', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')

    expect(app.invoke(HPC_BRIDGE_CHANNELS.disconnect)).toMatchObject({ credential: 'none', state: 'off' })
    expect(app.cluster.state().signedIn).toBe(false)
    expect(app.sent.findLast(([channel]) => channel === HPC_CLUSTER_CHANNELS.changed)).toEqual([
      HPC_CLUSTER_CHANNELS.changed,
      expect.objectContaining({ signedIn: false })
    ])
    await vi.waitFor(() => expect(node.open()).toBe(0))
    expect(await app.test()).toMatchObject({ failure: 'sign_in_needed' })
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('Sign out in the HPC cluster settings signs the local models out too', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')

    expect(app.invoke(HPC_CLUSTER_CHANNELS.signOut)).toMatchObject({ saved: true, signedIn: false })
    await bridgeState(app, 'no_key')

    expect(app.bridge.status()).toMatchObject({ credential: 'none', username: USER })
    await vi.waitFor(() => expect(node.open()).toBe(0))
    expect(app.bridge.localPort).toBeNull()
  })

  test('Delete forgets the user name and signs out, for the local models too', async () => {
    const app = install(document())
    await app.test(PASSWORD)
    await bridgeState(app, 'connected')

    expect(app.invoke(HPC_CLUSTER_CHANNELS.delete)).toMatchObject({
      saved: false,
      settings: { username: null },
      signedIn: false
    })
    await bridgeState(app, 'no_key')
    expect(app.bridge.status().username).toBeUndefined()
    expect(existsSync(path.join(athenaDir, HPC_SETTINGS_FILE))).toBe(false)
    expect(existsSync(path.join(athenaDir, BRIDGE_USER_FILE))).toBe(false)
  })

  test('two login hosts: each has its connection, and one sign-in serves both', async () => {
    const app = install(document({ localLogin: other }))
    await bridgeState(app, 'no_key')

    expect(await app.test(PASSWORD)).toMatchObject({ ok: true })
    await bridgeState(app, 'connected')

    expect([node.connections, other.connections]).toEqual([1, 1])
    expect([node.passwords, other.passwords]).toEqual([[PASSWORD], [PASSWORD]])
    expect(other.commands).toEqual([])
  })

  test('two login hosts: a wrong password is sent to one of them, once', async () => {
    const app = install(document({ localLogin: other }))
    await bridgeState(app, 'no_key')

    expect(await app.test('not the password')).toMatchObject({ failure: 'wrong_password' })
    await new Promise(resolve => setTimeout(resolve, 150))

    expect([node.passwords, other.passwords]).toEqual([['not the password'], []])
    expect(app.bridge.status()).toMatchObject({ credential: 'none', state: 'no_key' })
  })

  test('a sign-in in the local models is the cluster`s: the test asks for nothing', async () => {
    const app = install(document())
    await bridgeState(app, 'no_key')
    await app.invoke(HPC_BRIDGE_CHANNELS.connect, { password: PASSWORD, username: USER })

    expect(await app.test()).toMatchObject({ ok: true, state: { signedIn: true } })
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('with row F19 off the test and the sign-out are not there; the bridge works as before', async () => {
    const off = document({ feature: 'off' })
    const current = { config: off }
    const ipc = fakeIpc()

    const source = new AthenaClientConfig({
      athenaDir,
      bundledDefault: off,
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    applyMainPolicies(source.snapshot())

    const sessions = installAthenaHpcSessions({ athenaDir, env: {}, hostKeys: pins(), installStamp: {}, log: () => {} })
    const app = { on: () => {}, whenReady: () => Promise.resolve() }

    const clientConfig = () => ({
      refresh: () => source.refresh(),
      snapshot: () => ({ ...source.snapshot(), ...current })
    })

    const bridge = installAthenaHpcBridge({
      allWindows: () => [],
      app,
      athenaDir,
      clientConfig: clientConfig as never,
      env: {},
      installStamp: {},
      ipcMain: ipc as never,
      log: () => {},
      sessions,
      timings: { ...FAST, applyDebounceMs: 10 }
    })

    installAthenaHpcCluster({
      allWindows: () => [],
      app,
      athenaDir,
      clientConfig: clientConfig as never,
      ipcMain: ipc as never,
      log: () => {},
      sessions
    })
    closers.push(() => bridge.stop())

    expect([...ipc.handlers.keys()].filter(channel => channel.startsWith('athena:hpc:'))).toEqual([])
    expect(
      await (ipc.handlers.get(HPC_BRIDGE_CHANNELS.connect)!(
        {},
        { password: PASSWORD, username: USER }
      ) as Promise<unknown>)
    ).toMatchObject({ state: 'connected' })
    expect(node.commands).toEqual([])
  })

  test('a marker password is in no file, log line, message to a window, IPC answer, state or command', async () => {
    const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
    const WRONG = 'Wr0ng-m4rker <pw> 51d0e2'
    const userData = path.join(home, 'userData')
    mkdirSync(userData, { recursive: true })
    account.password = MARKER
    const app = install(document())
    await bridgeState(app, 'no_key')

    const answers: unknown[] = []

    // A refused sign-in, then the right one; a failed check and a passed one; a drop and a reconnect from memory.
    answers.push(await app.test(WRONG))
    expect(answers[0]).toMatchObject({ failure: 'wrong_password' })
    answers.push(app.invoke(HPC_CLUSTER_CHANNELS.save, { partition: 'nope', projectFolder: project, username: USER }))
    answers.push(await app.test(MARKER))
    expect(answers[2]).toMatchObject({ failure: 'unknown_partition', state: { signedIn: true } })
    answers.push(app.invoke(HPC_CLUSTER_CHANNELS.save, { partition: 'gpu', projectFolder: project, username: USER }))
    answers.push(await app.test())
    expect(answers[4]).toMatchObject({ ok: true })
    await bridgeState(app, 'connected')
    node.drop()
    await vi.waitFor(() => expect(node.passwords.filter(sent => sent === MARKER)).toHaveLength(2))
    await vi.waitFor(() => expect(app.cluster.state().signedIn).toBe(true), { timeout: 5000 })
    answers.push(app.invoke(HPC_CLUSTER_CHANNELS.status))

    const forms = (secret: string) => [
      secret,
      Buffer.from(secret).toString('base64'),
      Buffer.from(secret).toString('hex'),
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1)
    ]

    const secrets = [...forms(MARKER), ...forms(WRONG)]

    const clean = (what: string, text: string) => {
      for (const secret of secrets) {
        expect(text.includes(secret), `${what} holds the password`).toBe(false)
      }
    }

    const filesUnder = (root: string): string[] =>
      (existsSync(root) ? readdirSync(root) : []).flatMap(name => {
        const file = path.join(root, name)

        return statSync(file).isDirectory() ? filesUnder(file) : [file]
      })

    const sweep = (when: string) => {
      // Every file under the Profile (the settings, the remembered user name, the bridge's files, the client
      // config cache, the policy-decision queue), under the app's own data folder, and on the stand-in cluster.
      const files = [path.join(home, 'hermes'), userData, path.join(home, 'cluster')].flatMap(filesUnder)

      expect(files.map(file => path.basename(file))).toEqual(
        expect.arrayContaining([HPC_SETTINGS_FILE, BRIDGE_USER_FILE])
      )

      for (const file of files) {
        clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
        clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
      }

      clean(`${when}: the log`, app.log.join('\n'))
      clean(`${when}: a message to a window`, JSON.stringify(app.sent))
      clean(`${when}: an IPC answer`, JSON.stringify(answers))
      clean(`${when}: the cluster state`, JSON.stringify(app.cluster.state()))
      clean(`${when}: the bridge status`, JSON.stringify(app.bridge.status()))
      clean(`${when}: the client-config snapshot`, JSON.stringify(app.source.snapshot()))
      // What a diagnostic dump of the objects in main would print.
      clean(`${when}: the cluster, inspected`, inspect(app.cluster, { depth: 6 }))
      clean(`${when}: the sessions, inspected`, inspect(app.sessions, { depth: 6 }))
      clean(`${when}: the sessions, as JSON`, JSON.stringify(app.sessions.signIn))
      // What ran on the login host: no command line carries the credential.
      clean(`${when}: a command on the login host`, node.commands.join('\n'))
    }

    sweep('signed in')

    answers.push(app.invoke(HPC_CLUSTER_CHANNELS.signOut))
    sweep('signed out')

    answers.push(await app.test(MARKER))
    app.quit.forEach(listener => listener())
    sweep('after quit')

    // The marker did reach the one place it is for: the login node, after its host key was checked.
    expect(node.passwords).toEqual([WRONG, MARKER, MARKER, MARKER])
    expect(app.sessions.signIn.credential()).toBe('none')
  })
})
