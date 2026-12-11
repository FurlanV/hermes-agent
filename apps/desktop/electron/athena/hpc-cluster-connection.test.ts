// F19 slice 14: "Test connection". The HPC cluster signs in to its login host over the app's HPC sessions and says
// the first thing that is wrong: the host key, the sign-in, the project folder, Slurm. The password is asked once,
// kept in memory, sent once and written nowhere. After a test that signed in the cluster stays signed in.
// Everything runs against a stand-in login node on loopback (hpc-cluster.test-helper.ts) that runs each command
// with this machine's shell in a made-up home; no real host is contacted and no key of the developer's is read.
//
// F19 slice 15: "Save on this computer". A password the user asked to save is written, encrypted, once the cluster
// accepted it; the next launch signs in with it; a refusal, Forget, Delete and another user name remove it. The
// secret store is a stand-in (`testCipher`): the real one is never asked.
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
  startClusterNode,
  type TestCipher,
  testCipher
} from './hpc-cluster.test-helper'
import { HPC_CREDENTIAL_FILE, HpcCredentialStore } from './hpc-credential'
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
  options: {
    /** The secret store a password may be saved with (slice 15). Without it nothing is ever saved. */
    cipher?: TestCipher
    hostKeys?: Record<string, string[]>
    keyProvider?: BridgeKeyProvider
    timeoutMs?: number
  } = {}
): Harness {
  const log: string[] = []
  const changes: HpcClusterState[] = []

  const sessions = new HpcSessions({
    athenaDir,
    hostKeys: options.hostKeys ?? pins(),
    keyProvider: options.keyProvider ?? (() => null),
    log: line => log.push(line),
    saved: options.cipher
      ? new HpcCredentialStore({ athenaDir, cipher: options.cipher, enabled: () => true, log: line => log.push(line) })
      : undefined,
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

describe('a password saved on this computer', () => {
  let cipher: TestCipher

  const credential = () => path.join(athenaDir, HPC_CREDENTIAL_FILE)

  /** The app starts again on the same Profile and the same computer: nothing is in memory. */
  const relaunch = (before: Harness, options = {}) => {
    before.cluster.stop()
    expect(before.sessions.signIn.credential()).toBe('none')

    return harness({ cipher, ...options })
  }

  beforeEach(() => {
    cipher = testCipher()
  })

  test('not ticked: nothing is written, and the next launch asks again', async () => {
    const h = saved({}, { cipher })

    expect(h.cluster.state().passwordSaving).toEqual({ canSave: true, saved: false })
    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({ ok: true })
    expect(await h.cluster.test({ password: PASSWORD, save: 'yes' })).toMatchObject({ ok: true })
    expect(existsSync(credential())).toBe(false)
    expect(cipher.asked).toBe(0)

    const next = relaunch(h)

    expect(await next.cluster.test()).toMatchObject({
      failure: 'sign_in_needed',
      state: { passwordSaving: { canSave: true, saved: false } }
    })
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('ticked: saved once the cluster accepted it, and the next launch signs in without asking', async () => {
    const h = saved({}, { cipher })

    expect(await h.cluster.test({ password: PASSWORD, save: true })).toMatchObject({
      ok: true,
      state: { passwordSaving: { canSave: true, saved: true }, signedIn: true }
    })

    if (posix) {
      expect(statSync(credential()).mode & 0o777).toBe(0o600)
    }

    const next = relaunch(h)

    // A saved password is no reason to connect: nothing is dialed, and the secret store is not asked, until
    // something needs the connection.
    cipher.asked = 0
    expect(next.cluster.state()).toMatchObject({ passwordSaving: { saved: true }, signedIn: false })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(node.connections).toBe(1)
    expect(cipher.asked).toBe(0)

    expect(await next.cluster.test()).toMatchObject({ ok: true, state: { signedIn: true } })
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    expect(next.sessions.signIn.credential()).toBe('password')
  })

  test('ticked, but the cluster refuses the password: it is never saved', async () => {
    const h = saved({}, { cipher })

    expect(await h.cluster.test({ password: 'not the password', save: true })).toMatchObject({
      failure: 'wrong_password',
      state: { passwordSaving: { saved: false } }
    })
    expect(existsSync(credential())).toBe(false)
    expect(cipher.asked).toBe(0)

    // The next password, not ticked, is not saved on the strength of the earlier tick.
    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({ ok: true })
    expect(existsSync(credential())).toBe(false)
  })

  test('ticked, but the login host never answered with its key: nothing is saved', async () => {
    const h = saved({}, { cipher, hostKeys: pins(newKeyPair().public) })

    expect(await failureOf(h.cluster.test({ password: PASSWORD, save: true }))).toBe('host_key_mismatch')
    expect(existsSync(credential())).toBe(false)
  })

  test('a saved password the cluster refuses is sent once, removed at once, and the user is asked again', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    const next = relaunch(h)
    // The password was changed on the cluster since.
    account.password = 'a new password'

    expect(await next.cluster.test()).toMatchObject({
      failure: 'wrong_password',
      state: { passwordSaving: { saved: false }, signedIn: false }
    })
    expect(existsSync(credential())).toBe(false)
    expect(next.sessions.signIn.credential()).toBe('none')
    expect(await failureOf(next.cluster.test())).toBe('sign_in_needed')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
  })

  test('Forget (the sign-out) removes the file and the copy in memory: the next sign-in asks again', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })

    expect(h.cluster.signOut()).toMatchObject({ passwordSaving: { saved: false }, saved: true, signedIn: false })
    expect(existsSync(credential())).toBe(false)
    expect(h.sessions.signIn.credential()).toBe('none')
    expect(await failureOf(h.cluster.test())).toBe('sign_in_needed')
    expect(await failureOf(relaunch(h).cluster.test())).toBe('sign_in_needed')
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('Forget before anything signed in at this launch removes the file too', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    const next = relaunch(h)

    expect(next.cluster.signOut()).toMatchObject({ passwordSaving: { saved: false } })
    expect(existsSync(credential())).toBe(false)
    expect(await failureOf(next.cluster.test())).toBe('sign_in_needed')
  })

  test('deleting the HPC settings removes the saved password with them', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })

    expect(h.cluster.delete()).toMatchObject({ passwordSaving: { saved: false }, saved: false })
    expect(existsSync(credential())).toBe(false)
    expect(h.sessions.signIn.credential()).toBe('none')

    expect(h.cluster.save({ projectFolder: project, username: USER })).toMatchObject({ ok: true })
    expect(await failureOf(h.cluster.test())).toBe('sign_in_needed')
  })

  test('saving another user name removes the password saved for the old one', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })

    expect(h.cluster.save({ projectFolder: project, username: 'researcher2' })).toMatchObject({ ok: true })
    expect(existsSync(credential())).toBe(false)
    expect(await failureOf(h.cluster.test())).toBe('sign_in_needed')
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a password saved for another user name than the remembered one is ignored and removed', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    h.cluster.stop()
    // The remembered user name changed under the app (the file was edited, or restored from elsewhere).
    writeFileSync(path.join(athenaDir, BRIDGE_USER_FILE), JSON.stringify({ username: 'researcher2' }))
    const next = harness({ cipher })

    expect(await failureOf(next.cluster.test())).toBe('sign_in_needed')
    expect(existsSync(credential())).toBe(false)
    expect(node.passwords).toEqual([PASSWORD])
    expect(next.log).toContain('[athena] hpc: the saved password cannot be used (saved for another user name); removed')
  })

  test('a file copied from another computer is treated as absent and removed', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    h.cluster.stop()
    const next = harness({ cipher: testCipher() })

    expect(await failureOf(next.cluster.test())).toBe('sign_in_needed')
    expect(existsSync(credential())).toBe(false)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a new sign-in that is not ticked replaces a saved password with nothing', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    const next = relaunch(h)
    // The secret store is locked at this launch, so the dialog asked.
    cipher.available = false
    expect(await failureOf(next.cluster.test())).toBe('sign_in_needed')
    expect(existsSync(credential())).toBe(true)

    expect(await next.cluster.test({ password: PASSWORD })).toMatchObject({ ok: true })
    expect(existsSync(credential())).toBe(false)
  })

  test.each(['basic_text', 'unknown'])(
    'Linux with no secret service (%s): not offered, nothing is written, the password stays in memory',
    async name => {
      cipher.name = name
      const h = saved({}, { cipher })

      expect(h.cluster.state().passwordSaving).toEqual({ canSave: false, reason: 'no_secret_store', saved: false })
      // Main decides, not the checkbox: a request to save is not followed.
      expect(await h.cluster.test({ password: PASSWORD, save: true })).toMatchObject({ ok: true })
      expect(readdirSync(athenaDir).sort()).toEqual([BRIDGE_USER_FILE, HPC_SETTINGS_FILE].sort())
      expect(cipher.asked).toBe(0)

      // In memory it serves a reconnect, as without the checkbox.
      node.drop()
      await vi.waitFor(() => expect(node.passwords).toEqual([PASSWORD, PASSWORD]))
      expect(await failureOf(relaunch(h).cluster.test())).toBe('sign_in_needed')
    }
  )

  test('a secret store that cannot encrypt: nothing is written, and the form is told why', async () => {
    cipher.available = false
    const h = saved({}, { cipher })

    expect(await h.cluster.test({ password: PASSWORD, save: true })).toMatchObject({
      ok: true,
      state: { passwordSaving: { canSave: false, reason: 'unavailable', saved: false }, signedIn: true }
    })
    expect(existsSync(credential())).toBe(false)
  })

  test('with a configured key nothing is saved, and a saved password is not read', async () => {
    const key = newKeyPair()
    await node.close()
    node = await startClusterNode({ account, authorizedKey: key.public, exec })
    const h = saved({}, { cipher, keyProvider: () => ({ privateKey: key.private, username: USER }) })

    expect(await h.cluster.test({ password: PASSWORD, save: true })).toMatchObject({ ok: true })
    expect(existsSync(credential())).toBe(false)
    expect(node.passwords).toEqual([])
    expect(cipher.asked).toBe(0)
  })
  // F23 slice 12: a saved password the cluster refuses (it expired, or was changed) is removed, and main says so
  // until the next password, so the dialog that asks again can say why. It is sent once: not by the next test, not
  // by the agent's tools, not after a while.
  test('a saved password the cluster refused is said to be refused until a password is entered, and sent once', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    const next = relaunch(h)
    account.password = 'a new password'

    expect(await next.cluster.test()).toMatchObject({
      failure: 'wrong_password',
      state: { passwordSaving: { canSave: true, refused: true, saved: false }, signedIn: false }
    })
    expect(existsSync(credential())).toBe(false)
    expect(next.changes.at(-1)?.passwordSaving).toEqual({ canSave: true, refused: true, saved: false })

    // The next sign-in asks, and still says why; the agent's tools sign in with nothing and dial nothing.
    expect(await next.cluster.test()).toMatchObject({
      failure: 'sign_in_needed',
      state: { passwordSaving: { refused: true, saved: false } }
    })
    expect(await next.cluster.signInQuietly()).toBe('sign_in_needed')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])

    // A password typed now that is wrong too is the typed one's refusal, not the saved one's.
    expect(await next.cluster.test({ password: 'not the password' })).toMatchObject({
      failure: 'wrong_password',
      state: { passwordSaving: { canSave: true, saved: false } }
    })
    expect(next.cluster.state().passwordSaving).not.toHaveProperty('refused')

    // The right one, saved again: all is as before.
    expect(await next.cluster.test({ password: 'a new password', save: true })).toMatchObject({
      ok: true,
      state: { passwordSaving: { canSave: true, saved: true } }
    })
    expect(next.cluster.state().passwordSaving).toEqual({ canSave: true, saved: true })
    expect(node.passwords).toEqual([PASSWORD, PASSWORD, 'not the password', 'a new password'])
  })

  test('Forget after a saved password was refused: the dialog no longer says it was', async () => {
    const h = saved({}, { cipher })
    await h.cluster.test({ password: PASSWORD, save: true })
    const next = relaunch(h)
    account.password = 'a new password'

    expect(await failureOf(next.cluster.test())).toBe('wrong_password')
    expect(next.cluster.state().passwordSaving).toMatchObject({ refused: true })
    expect(next.cluster.signOut().passwordSaving).toEqual({ canSave: true, saved: false })
  })

  test('a password typed wrong by hand, not saved, changes nothing on disk', async () => {
    const h = saved({}, { cipher })

    // What is on disk before: the settings, and no saved password.
    const disk = () =>
      Object.fromEntries(readdirSync(athenaDir).map(name => [name, readFileSync(path.join(athenaDir, name), 'hex')]))

    const before = disk()

    expect(Object.keys(before)).not.toContain(HPC_CREDENTIAL_FILE)

    for (const signIn of [{ password: 'not it' }, { password: 'not it either', save: true }]) {
      expect(await h.cluster.test(signIn)).toMatchObject({
        failure: 'wrong_password',
        state: { passwordSaving: { canSave: true, saved: false } }
      })
      expect(h.cluster.state().passwordSaving).not.toHaveProperty('refused')
      expect(disk()).toEqual(before)
    }

    expect(cipher.asked).toBe(0)
    expect(node.passwords).toEqual(['not it', 'not it either'])
  })
})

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

  function install(first: Record<string, unknown>, cipher?: TestCipher) {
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

    // One window of the app: the cluster's channels answer its main frame only.
    const mainFrame = { name: 'main frame' }
    const webContents = { isDestroyed: () => false, mainFrame, send: (...args: unknown[]) => sent.push(args) }
    const event = { sender: webContents, senderFrame: mainFrame }
    const windows = () => [{ isDestroyed: () => false, webContents } as never]

    const app = {
      on: (_event: string, listener: () => void) => quit.push(listener),
      whenReady: () => Promise.resolve()
    }

    const clientConfig = () => ({
      refresh: () => source.refresh(),
      snapshot: () => ({ ...source.snapshot(), config: current.config })
    })

    const sessions = installAthenaHpcSessions({
      app,
      athenaDir,
      clientConfig: clientConfig as never,
      credentialCipher: cipher,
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

      return payload === undefined ? handler(event) : handler(event, payload)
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

  describe('a password saved on this computer', () => {
    const credential = () => path.join(athenaDir, HPC_CREDENTIAL_FILE)
    const signIn = { password: PASSWORD, save: true, username: USER }

    const quit = (app: ReturnType<typeof install>) => {
      app.quit.forEach(listener => listener())
      expect(app.sessions.signIn.credential()).toBe('none')
    }

    test('ticked in the local-models dialog: the next launch connects the local models without asking', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await bridgeState(app, 'no_key')

      expect(app.bridge.status().passwordSaving).toEqual({ canSave: true, saved: false })
      expect(await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)).toMatchObject({
        credential: 'password',
        passwordSaving: { canSave: true, saved: true },
        state: 'connected'
      })
      expect(app.cluster.state().passwordSaving).toEqual({ canSave: true, saved: true })
      quit(app)

      const next = install(document(), cipher)
      await bridgeState(next, 'connected')

      expect(next.bridge.status()).toMatchObject({ credential: 'password', passwordSaving: { saved: true } })
      expect(await next.test()).toMatchObject({ ok: true })
      expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    })

    test('not ticked in the local-models dialog: the next launch asks again', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await bridgeState(app, 'no_key')
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, { password: PASSWORD, username: USER })
      await bridgeState(app, 'connected')
      quit(app)

      const next = install(document(), cipher)
      await bridgeState(next, 'no_key')

      expect(existsSync(credential())).toBe(false)
      expect(await next.test()).toMatchObject({ failure: 'sign_in_needed' })
      expect(node.passwords).toEqual([PASSWORD])
    })

    test('a saved password the login host refuses at launch is removed, and the dialog has to ask', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)
      quit(app)
      account.password = 'a new password'

      const next = install(document(), cipher)
      await vi.waitFor(() => expect(next.bridge.status()).toMatchObject({ reason: 'auth_failed', state: 'down' }))

      expect(next.bridge.status()).toMatchObject({ credential: 'none', passwordSaving: { saved: false } })
      expect(existsSync(credential())).toBe(false)
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    })

    test('Disconnect in the local models, and Forget there, remove the saved password', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)

      expect(app.invoke(HPC_BRIDGE_CHANNELS.disconnect)).toMatchObject({ passwordSaving: { saved: false } })
      expect(existsSync(credential())).toBe(false)
      expect(app.sent.findLast(([channel]) => channel === HPC_CLUSTER_CHANNELS.changed)).toEqual([
        HPC_CLUSTER_CHANNELS.changed,
        expect.objectContaining({ passwordSaving: { canSave: true, saved: false } })
      ])

      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)
      expect(existsSync(credential())).toBe(true)
      expect(app.invoke(HPC_BRIDGE_CHANNELS.forgetUser)).toMatchObject({ passwordSaving: { saved: false } })
      expect(existsSync(credential())).toBe(false)
    })

    test('Forget in the HPC cluster form tells the local models: their status says nothing is saved', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)

      expect(app.invoke(HPC_CLUSTER_CHANNELS.signOut)).toMatchObject({ passwordSaving: { saved: false } })
      await bridgeState(app, 'no_key')
      expect(app.bridge.status()).toMatchObject({ credential: 'none', passwordSaving: { saved: false } })
      expect(existsSync(credential())).toBe(false)
    })

    test('local models going off forgets the password in memory, not the saved one', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)

      app.current.config = document({ switchOn: false })
      app.bridge.reconcile()
      expect(app.sessions.signIn.credential()).toBe('none')
      expect(existsSync(credential())).toBe(true)

      app.current.config = document()
      app.bridge.reconcile()
      await bridgeState(app, 'connected')
      expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    })

    test('a saved password the secret store cannot open while the app starts is used once it is ready', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)
      quit(app)

      cipher.available = false
      const next = install(document(), cipher)
      await bridgeState(next, 'no_key')
      expect(existsSync(credential())).toBe(true)

      cipher.available = true
      next.sessions.openWithSaved()
      await bridgeState(next, 'connected')
      expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    })

    test('with row F19 off nothing is offered or saved, and a saved file is ignored, not removed', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)
      const before = readFileSync(credential())

      // The row goes off, and local models off and on again: nothing is in memory.
      app.current.config = document({ feature: 'off', switchOn: false })
      app.bridge.reconcile()
      app.current.config = document({ feature: 'off' })
      app.bridge.reconcile()
      await bridgeState(app, 'no_key')

      expect(app.bridge.status()).not.toHaveProperty('passwordSaving')
      expect(readFileSync(credential()).equals(before)).toBe(true)

      // A request to save is not followed: the sign-in is as it was before this plan.
      rmSync(credential())
      expect(await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)).toMatchObject({ state: 'connected' })
      expect(app.bridge.status()).not.toHaveProperty('passwordSaving')
      expect(existsSync(credential())).toBe(false)
    })

    test('without a secret store given (a bridge that makes its own sessions) nothing is ever saved', async () => {
      const app = install(document())

      expect(await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)).toMatchObject({ state: 'connected' })
      expect(app.bridge.status()).not.toHaveProperty('passwordSaving')
      expect(app.cluster.state()).not.toHaveProperty('passwordSaving')
      expect(existsSync(credential())).toBe(false)
    })

    // F23 slice 12: refused at launch, the saved password is gone, and both the cluster's state and the local
    // models' status say it was refused, so the dialog that asks says why.
    test('a saved password refused at launch: the window is told it was refused, and the next sign-in asks', async () => {
      const cipher = testCipher()
      const app = install(document(), cipher)
      await app.invoke(HPC_BRIDGE_CHANNELS.connect, signIn)
      quit(app)
      account.password = 'a new password'

      const next = install(document(), cipher)
      await vi.waitFor(() => expect(next.bridge.status()).toMatchObject({ reason: 'auth_failed', state: 'down' }))

      expect(next.bridge.status().passwordSaving).toEqual({ canSave: true, refused: true, saved: false })
      expect(next.cluster.state().passwordSaving).toEqual({ canSave: true, refused: true, saved: false })
      expect(existsSync(credential())).toBe(false)
      expect(await next.test()).toMatchObject({
        failure: 'sign_in_needed',
        state: { passwordSaving: { refused: true } }
      })
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(node.passwords).toEqual([PASSWORD, PASSWORD])

      // Signed in again by hand: nothing is said of the refusal any more.
      expect(await next.test('a new password')).toMatchObject({ state: { signedIn: true } })
      await bridgeState(next, 'connected')
      expect(next.bridge.status().passwordSaving).toEqual({ canSave: true, saved: false })
      expect(next.sent.findLast(([channel]) => channel === HPC_CLUSTER_CHANNELS.changed)).toEqual([
        HPC_CLUSTER_CHANNELS.changed,
        expect.objectContaining({ passwordSaving: { canSave: true, saved: false } })
      ])
    })

    // F23 slice 12: the marker sweep over the refused-and-forgotten path. A saved marker password the cluster no
    // longer takes is sent once at launch, removed, and is then in no file, log line, message, answer or state, in
    // any of the forms the sweeps look for; nor is the new password typed after it.
    test('a saved marker password the cluster refused is forgotten, and is in no file, log, message, answer or state', async () => {
      const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
      const NEW = 'N3w-m4rker <pw> "x" 0b9e11'
      account.password = MARKER
      const cipher = testCipher()
      const answers: unknown[] = []
      const apps: ReturnType<typeof install>[] = []

      const forms = (secret: string) => [
        secret,
        Buffer.from(secret).toString('base64'),
        Buffer.from(secret).toString('hex'),
        encodeURIComponent(secret),
        JSON.stringify(secret).slice(1, -1)
      ]

      const filesUnder = (root: string): string[] =>
        (existsSync(root) ? readdirSync(root) : []).flatMap(name => {
          const file = path.join(root, name)

          return statSync(file).isDirectory() ? filesUnder(file) : [file]
        })

      const sweep = (when: string, secrets: string[], savedNow: boolean) => {
        const clean = (what: string, text: string) => {
          for (const secret of secrets) {
            expect(text.includes(secret), `${what} holds the password`).toBe(false)
          }
        }

        const files = [path.join(home, 'hermes'), path.join(home, 'cluster')].flatMap(filesUnder)

        expect(files.map(file => path.basename(file)).includes(HPC_CREDENTIAL_FILE)).toBe(savedNow)

        for (const file of files) {
          clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
          clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
        }

        clean(`${when}: an IPC answer`, JSON.stringify(answers))
        clean(`${when}: a command on the login host`, node.commands.join('\n'))

        for (const app of apps) {
          clean(`${when}: the log`, app.log.join('\n'))
          clean(`${when}: a message to a window`, JSON.stringify(app.sent))
          clean(`${when}: the cluster state`, JSON.stringify(app.cluster.state()))
          clean(`${when}: the bridge status`, JSON.stringify(app.bridge.status()))
          clean(`${when}: the cluster, inspected`, inspect(app.cluster, { depth: 8 }))
          clean(`${when}: the sessions, inspected`, inspect(app.sessions, { depth: 8 }))
          clean(`${when}: the sessions, as JSON`, JSON.stringify(app.sessions.signIn))
        }
      }

      // Saved on one launch.
      apps.push(install(document(), cipher))
      answers.push(await apps[0]!.invoke(HPC_CLUSTER_CHANNELS.test, { password: MARKER, save: true }))
      expect(answers[0]).toMatchObject({ state: { passwordSaving: { saved: true }, signedIn: true } })
      quit(apps[0]!)

      // The password expired on the cluster: the next launch sends the saved one once, and it is refused.
      account.password = NEW
      apps.push(install(document(), cipher))
      await vi.waitFor(() => expect(apps[1]!.bridge.status()).toMatchObject({ reason: 'auth_failed', state: 'down' }))
      answers.push(apps[1]!.invoke(HPC_CLUSTER_CHANNELS.status))
      expect(answers[1]).toMatchObject({ passwordSaving: { refused: true, saved: false } })
      sweep('refused and forgotten', forms(MARKER), false)

      // The dialog asks; the user types the new one, not saved.
      answers.push(await apps[1]!.test())
      expect(answers[2]).toMatchObject({ failure: 'sign_in_needed' })
      sweep('asked again', forms(MARKER), false)
      answers.push(await apps[1]!.test(NEW))
      expect(answers[3]).toMatchObject({ state: { signedIn: true } })
      await bridgeState(apps[1]!, 'connected')
      sweep('signed in by hand', [...forms(MARKER), ...forms(NEW)], false)
      quit(apps[1]!)
      sweep('after quit', [...forms(MARKER), ...forms(NEW)], false)

      // The saved marker was sent twice, once per launch, and never after it was refused.
      expect(node.passwords).toEqual([MARKER, MARKER, NEW])
    })

    test('a saved marker password is in no file in any form, and in no log line, message, answer or state', async () => {
      const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
      const WRONG = 'Wr0ng-m4rker <pw> 51d0e2'
      account.password = MARKER
      const cipher = testCipher()
      const answers: unknown[] = []
      const apps: ReturnType<typeof install>[] = []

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

      const sweep = (when: string, savedNow: boolean) => {
        const files = [path.join(home, 'hermes'), path.join(home, 'cluster')].flatMap(filesUnder)

        expect(files.map(file => path.basename(file)).includes(HPC_CREDENTIAL_FILE)).toBe(savedNow)

        for (const file of files) {
          clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
          clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
        }

        clean(`${when}: an IPC answer`, JSON.stringify(answers))
        clean(`${when}: a command on the login host`, node.commands.join('\n'))

        for (const app of apps) {
          clean(`${when}: the log`, app.log.join('\n'))
          clean(`${when}: a message to a window`, JSON.stringify(app.sent))
          clean(`${when}: the cluster state`, JSON.stringify(app.cluster.state()))
          clean(`${when}: the bridge status`, JSON.stringify(app.bridge.status()))
          clean(`${when}: the cluster, inspected`, inspect(app.cluster, { depth: 8 }))
          clean(`${when}: the sessions, inspected`, inspect(app.sessions, { depth: 8 }))
          clean(`${when}: the sessions, as JSON`, JSON.stringify(app.sessions.signIn))
        }
      }

      // A refused password ticked to be saved, then the right one, saved.
      apps.push(install(document(), cipher))
      await bridgeState(apps[0]!, 'no_key')
      answers.push(await apps[0]!.invoke(HPC_CLUSTER_CHANNELS.test, { password: WRONG, save: true }))
      expect(answers[0]).toMatchObject({ failure: 'wrong_password' })
      sweep('refused', false)
      answers.push(await apps[0]!.invoke(HPC_CLUSTER_CHANNELS.test, { password: MARKER, save: true }))
      expect(answers[1]).toMatchObject({ ok: true, state: { passwordSaving: { saved: true } } })
      await bridgeState(apps[0]!, 'connected')
      sweep('saved', true)
      quit(apps[0]!)
      sweep('after quit', true)

      // The next launch signs in with the saved one; then a file that is not this computer's is dropped.
      apps.push(install(document(), cipher))
      await bridgeState(apps[1]!, 'connected')
      answers.push(await apps[1]!.test(), apps[1]!.invoke(HPC_CLUSTER_CHANNELS.status))
      sweep('signed in with the saved password', true)
      quit(apps[1]!)

      apps.push(install(document(), testCipher()))
      await bridgeState(apps[2]!, 'no_key')
      answers.push(await apps[2]!.test())
      sweep('a file of another computer', false)

      answers.push(await apps[2]!.invoke(HPC_BRIDGE_CHANNELS.connect, { password: MARKER, save: true, username: USER }))
      sweep('saved again', true)
      answers.push(apps[2]!.invoke(HPC_CLUSTER_CHANNELS.signOut))
      sweep('forgotten', false)

      // The marker reached the one place it is for, and the wrong one was sent once.
      expect(node.passwords).toEqual([WRONG, MARKER, MARKER, MARKER])
    })
  })
})
