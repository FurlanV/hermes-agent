// F19 slice 16: what the agent's `hpc_status` tool is told. The `status` operation of the local socket, in each
// state of the cluster; the sign-in main tries by itself, with only what it already holds, so the user is never
// asked from a tool; the socket in main behind feature row F19; and a sweep for a marker password over everything
// the socket answers, the pointer file and the log. The login node is the stand-in on loopback
// (hpc-cluster.test-helper.ts); the plugin's half of the socket is the one of hpc-socket.test-helper.ts.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import type { BridgeKeyProvider } from './hpc-bridge-keys'
import { keyLine, newKeyPair } from './hpc-bridge.test-helper'
import { HpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHATS_FILE, HpcClusterChats } from './hpc-cluster-chats'
import {
  type ClusterAccount,
  type ClusterNode,
  installFakeSlurm,
  localShell,
  startClusterNode,
  type TestCipher,
  testCipher
} from './hpc-cluster.test-helper'
import { HPC_CREDENTIAL_FILE, HpcCredentialStore } from './hpc-credential'
import { HpcSessions } from './hpc-sessions'
import { HpcSocketServer, installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_POINTER_FILE } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcStatusOp, type HpcStatusResult } from './hpc-status'
import { HPC_CLUSTER_CHATS_CHANNELS } from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import type { DesktopVariant } from './variant'

const HOST = '127.0.0.1'
const USER = 'researcher1'
const PASSWORD = 'correct horse battery staple'
const NODE_NAME = 'hpf-login3.ccm.sickkids.ca'
const FAST = { backoffMs: [20, 40, 80], hostKeyRetryMs: 60_000, keepaliveCountMax: 2, keepaliveIntervalMs: 80 }
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

let home: string
let athenaDir: string
let clusterHome: string
let project: string
let node: ClusterNode
let account: ClusterAccount
/** What the node's `hostname` prints. */
let hostname: string
let closers: (() => unknown)[]

const pins = (key = node.hostKey.public) => ({ [`${HOST}:${node.port}`]: [keyLine(key)] })
const config = (): Record<string, unknown> => ({ ...bundled, hpc: { login_host: HOST, login_port: node.port } })
const hostnameAsked = () => node.commands.filter(command => command.includes('$(hostname)')).length

interface Harness {
  cluster: HpcCluster
  log: string[]
  sessions: HpcSessions
  /** One `status` request, as the socket's operation answers it. */
  status: () => Promise<HpcStatusResult>
}

interface HarnessOptions {
  cipher?: TestCipher
  hostKeys?: Record<string, string[]>
  keyProvider?: BridgeKeyProvider
}

/** One launch of the app on the Profile: its sessions, its cluster and the `status` operation over them. */
function launch(options: HarnessOptions = {}): Harness {
  const log: string[] = []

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
    sessions,
    snapshot: () => ({ config: config() }),
    timings: { commandTimeoutMs: 10_000, signInTimeoutMs: 3000 }
  })

  const op = hpcStatusOp(cluster, { commandTimeoutMs: 3000 })

  closers.push(() => cluster.stop())

  return {
    cluster,
    log,
    sessions,
    status: () => op.run({}, { signal: new AbortController().signal }) as Promise<HpcStatusResult>
  }
}

/** A launch whose settings form was saved. */
function saved(options: HarnessOptions = {}, settings: { account?: string; partition?: string } = {}): Harness {
  const h = launch(options)

  expect(h.cluster.save({ projectFolder: project, username: USER, ...settings })).toMatchObject({ ok: true })

  return h
}

const SETTINGS = () => ({ account: null, host: HOST, partition: null, project_folder: project, username: USER })

beforeEach(async () => {
  // Short on purpose: the socket is in the Profile, and a socket path has a hard limit.
  home = mkdtempSync('/tmp/ahst-')
  athenaDir = path.join(home, 'hermes', 'athena')
  clusterHome = path.join(home, 'cluster', 'home', USER)
  project = path.join(home, 'cluster', 'projects', USER)
  mkdirSync(athenaDir, { recursive: true })
  mkdirSync(clusterHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  installFakeSlurm(clusterHome, { accounts: ['tcag'], partitions: ['cpu', 'gpu'] })
  account = { password: PASSWORD, username: USER }
  hostname = NODE_NAME

  const shell = localShell(clusterHome)

  node = await startClusterNode({
    account,
    exec: command => {
      // The node's own name is scripted; its profile prints a greeting first, as many do.
      const mark = /echo "(athena-[0-9a-f]+):\$\(hostname\)"/.exec(command)?.[1]

      return mark ? { stdout: `Welcome to the cluster\n${mark}:${hostname}\n` } : shell(command)
    }
  })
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

describe.skipIf(!posix)('the status operation', () => {
  test('before the form is saved: not configured, and nothing is dialed', async () => {
    const h = launch()

    expect(await h.status()).toEqual({ configured: false, connected: false, status: 'not_configured' })
    expect(node.connections).toBe(0)
  })

  test('a user name alone (from the local-models sign-in) is not a configured cluster', async () => {
    const h = launch()

    h.sessions.signIn.enter(USER, PASSWORD)
    expect(await h.status()).toEqual({ configured: false, connected: false, status: 'not_configured' })
    expect(node.connections).toBe(0)
  })

  test('configured, with nothing to sign in with: not signed in, nothing is dialed and nobody is asked', async () => {
    const h = saved()

    expect(await h.status()).toEqual({ ...SETTINGS(), configured: true, connected: false, status: 'not_signed_in' })
    expect(node.connections).toBe(0)
    expect(node.auth).toEqual([])
    expect(h.cluster.state().signedIn).toBe(false)
  })

  test('signed in by a connection test: connected, with the user, the settings and the node that answered', async () => {
    const h = saved({}, { account: 'tcag', partition: 'gpu' })

    expect(await h.cluster.test({ password: PASSWORD })).toMatchObject({ ok: true })
    expect(await h.status()).toEqual({
      account: 'tcag',
      configured: true,
      connected: true,
      host: HOST,
      login_node: NODE_NAME,
      partition: 'gpu',
      project_folder: project,
      status: 'connected',
      username: USER
    })
    // Over the connection the test made: nothing was dialed for the status.
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('the node is asked its name once per connection, and again after the connection was lost', async () => {
    const h = saved()

    await h.cluster.test({ password: PASSWORD })
    expect((await h.status()).status).toBe('connected')
    expect(await h.status()).toMatchObject({ login_node: NODE_NAME })
    expect(hostnameAsked()).toBe(1)

    // The next connection lands on another node of the login host.
    hostname = 'hpf-login7'
    node.drop()
    await vi.waitFor(async () => expect(await h.status()).toMatchObject({ login_node: 'hpf-login7' }), {
      timeout: 5000
    })
    expect(hostnameAsked()).toBe(2)
    expect(node.passwords).toEqual([PASSWORD, PASSWORD]) // signed in again from memory: the user was not asked
  })

  test('a node that does not give a name a host can have is reported without one, and asked again next time', async () => {
    const h = saved()

    await h.cluster.test({ password: PASSWORD })
    hostname = 'not a host; rm -rf /'
    expect(await h.status()).toMatchObject({ connected: true, login_node: null, status: 'connected' })
    hostname = NODE_NAME
    expect(await h.status()).toMatchObject({ login_node: NODE_NAME })
  })

  test('with a password saved on this computer, main signs in by itself and stays signed in', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    expect(await first.cluster.test({ password: PASSWORD, save: true })).toMatchObject({ ok: true })
    first.cluster.stop()
    expect(existsSync(path.join(athenaDir, HPC_CREDENTIAL_FILE))).toBe(true)

    // The next launch: nothing in memory, and no dialog.
    const next = launch({ cipher })

    expect(next.cluster.state().signedIn).toBe(false)
    expect(await next.status()).toMatchObject({ connected: true, login_node: NODE_NAME, status: 'connected' })
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
    expect(next.cluster.state().signedIn).toBe(true)
    expect(next.log).toContain("[athena] hpc cluster: sign-in for the agent's tools: signed in")

    // It kept its hold, as after a test: the next request dials nothing.
    expect((await next.status()).status).toBe('connected')
    expect(node.connections).toBe(2)
  })

  test('with a configured key, main signs in by itself', async () => {
    const key = newKeyPair()

    await node.close()
    node = await startClusterNode({ authorizedKey: key.public, exec: () => ({ code: 1 }) })

    const h = saved({ keyProvider: () => ({ privateKey: key.private, username: USER }) })

    // This node answers no `hostname`: connected all the same, without the node's name.
    expect(await h.status()).toMatchObject({ connected: true, login_node: null, status: 'connected', username: USER })
    expect(node.passwords).toEqual([])
    expect(h.cluster.state().signedIn).toBe(true)
  })

  test('a saved password the cluster no longer takes is sent once: not signed in, and not tried again', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    await first.cluster.test({ password: PASSWORD, save: true })
    first.cluster.stop()
    account.password = 'changed on the cluster'

    const next = launch({ cipher })

    expect(await next.status()).toMatchObject({ connected: false, status: 'not_signed_in' })
    expect(existsSync(path.join(athenaDir, HPC_CREDENTIAL_FILE))).toBe(false)
    expect(await next.status()).toMatchObject({ connected: false, status: 'not_signed_in' })
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
  })

  test('a login host this build pins no key for is never contacted: unknown host key', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    await first.cluster.test({ password: PASSWORD, save: true })
    first.cluster.stop()

    const next = launch({ cipher, hostKeys: {} })

    expect(await next.status()).toEqual({
      ...SETTINGS(),
      configured: true,
      connected: false,
      status: 'host_key_unknown'
    })
    expect(node.connections).toBe(1)
    // Also with nothing to sign in with: the missing key is the first thing wrong.
    expect(await saved({ hostKeys: {} }).status()).toMatchObject({ status: 'host_key_unknown' })
  })

  test('a login host that answers with another key is sent nothing: host key mismatch', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    await first.cluster.test({ password: PASSWORD, save: true })
    first.cluster.stop()

    const next = launch({ cipher, hostKeys: pins(newKeyPair().public) })

    expect(await next.status()).toMatchObject({ connected: false, status: 'host_key_mismatch' })
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a login host that does not answer: unreachable, and the saved password is kept for the next try', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    await first.cluster.test({ password: PASSWORD, save: true })
    first.cluster.stop()
    await node.close()

    const next = launch({ cipher, hostKeys: pins() })

    expect(await next.status()).toEqual({ ...SETTINGS(), configured: true, connected: false, status: 'unreachable' })
    expect(existsSync(path.join(athenaDir, HPC_CREDENTIAL_FILE))).toBe(true)
  })

  test('requests at once, and a connection test beside them, make one sign-in', async () => {
    const cipher = testCipher()
    const first = saved({ cipher })

    await first.cluster.test({ password: PASSWORD, save: true })
    first.cluster.stop()

    const next = launch({ cipher })

    const [one, two, tested, three] = await Promise.all([
      next.status(),
      next.status(),
      next.cluster.test(),
      next.status()
    ])

    expect([one.status, two.status, three.status]).toEqual(['connected', 'connected', 'connected'])
    expect(tested).toMatchObject({ ok: true })
    expect(node.connections).toBe(2)
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
  })

  test('after the user signs out the answer is not signed in again', async () => {
    const h = saved()

    await h.cluster.test({ password: PASSWORD })
    expect((await h.status()).status).toBe('connected')
    h.cluster.signOut()
    expect(await h.status()).toMatchObject({ connected: false, status: 'not_signed_in' })
  })
})

describe.skipIf(!posix)('the socket in main', () => {
  function install(h: Harness, options: { feature?: 'off' | 'on'; variant?: DesktopVariant } = {}) {
    const document = (feature: 'off' | 'on') => ({
      ...config(),
      features: { ...(bundled.features as object), F19: feature },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    })

    const current = { config: document(options.feature ?? 'on') }

    const source = new AthenaClientConfig({
      athenaDir,
      bundledDefault: current.config,
      onChange: snapshot => applyMainPolicies(snapshot),
      variant: options.variant
    })

    const quit: (() => void)[] = []
    const log: string[] = []

    applyMainPolicies(source.snapshot())

    const window = fakeAthenaWindow()

    const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
      allWindows: window.allWindows,
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir,
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), ...current }) }),
      cluster: h.cluster,
      ipcMain: window.ipcMain,
      log: line => log.push(line),
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    const quitApp = () => quit.forEach(listener => listener())

    closers.push(quitApp)

    return {
      log,
      quit: quitApp,
      server,
      window,
      /** The admin's flag for row F19 changes, as a new client config does it. */
      setFeature: (feature: 'off' | 'on') => {
        current.config = document(feature)
        applyMainPolicies({ ...source.snapshot(), ...current })
      }
    }
  }

  const pointerFile = () => path.join(athenaDir, HPC_SOCKET_POINTER_FILE)

  test('F26 slice 16: an admitted request that reaches the cluster marks its chat; forget_chat removes the mark', async () => {
    const h = saved()
    const app = install(h)
    const pointer = () => readPointer(athenaDir)

    const marked = () =>
      existsSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE))
        ? new HpcClusterChats(athenaDir).which(['c-status', 'c-jobs'])
        : []

    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    // Not signed in: a status says nothing of the cluster, so the chat is not marked.
    await request(pointer(), 'status', { chat: 'c-status' })
    expect(marked()).toEqual([])
    // An operation that reaches the cluster marks it, whatever it answered.
    await request(pointer(), 'jobs', { chat: 'c-jobs' })
    expect(marked()).toEqual(['c-jobs'])
    expect(readFileSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE), 'utf8')).not.toContain('c-jobs')
    // The window can ask which of its chats are cluster chats, and is told when that may have changed.
    expect(await app.window.invoke(HPC_CLUSTER_CHATS_CHANNELS.list, { chats: ['c-jobs', 'other'] })).toEqual(['c-jobs'])
    expect(app.window.sent.some(message => message.channel === HPC_CLUSTER_CHATS_CHANNELS.changed)).toBe(true)
    // The chat was deleted: the plugin's forget_chat removes the mark.
    expect((await request(pointer(), 'forget_chat', { chat: 'c-jobs' })).result).toMatchObject({
      ok: true,
      result: { forgotten: true }
    })
    expect(marked()).toEqual([])
  })

  test('answers `status` to a request that read the pointer file', async () => {
    const h = saved()
    const app = install(h)

    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    expect((await request(readPointer(athenaDir), 'status')).result).toEqual({
      id: expect.any(String),
      ok: true,
      // Since slice 19 the answer says where the asking chat stands with its session: here it has none.
      result: {
        ...SETTINGS(),
        configured: true,
        connected: false,
        session: null,
        session_dialog_open: false,
        status: 'not_signed_in'
      },
      type: 'result'
    })

    await h.cluster.test({ password: PASSWORD })
    expect((await request(readPointer(athenaDir), 'status')).result).toMatchObject({
      ok: true,
      result: { connected: true, login_node: NODE_NAME, status: 'connected', username: USER }
    })
    // Whatever the request sends as arguments, a password included, changes nothing and is not answered back.
    expect(
      JSON.stringify((await request(readPointer(athenaDir), 'status', { password: 'hunter2-from-the-model' })).result)
    ).not.toContain('hunter2')
  })

  test('knows `run`, `session`, `files`, `ask_first`, `transfer`, `submit`, `jobs`, `cancel` and `cancel_ask` beside it (each has its own test file), and no other operation', async () => {
    const app = install(saved())

    await vi.waitFor(() => expect(app.server.listening).toBe(true))

    // `job_events` was the plugin's way to hear of job ends; the Desktop tells the chat itself now (slice 31).
    for (const op of ['scancel', 'approve', 'job_events']) {
      expect((await request(readPointer(athenaDir), op)).result).toMatchObject({ error: 'unknown_op', ok: false })
    }

    // `ask_first` (slice 24), `transfer` (slice 38), `submit` (slice 27), `cancel` and `cancel_ask` (slice 29) are
    // there: a request without arguments is one they cannot use. So is `jobs` with an argument it does not take.
    for (const [op, args] of [
      ['ask_first', {}],
      ['transfer', {}],
      ['submit', {}],
      ['cancel', {}],
      ['cancel_ask', {}],
      ['jobs', { user: 'someone_else' }]
    ] as const) {
      expect((await request(readPointer(athenaDir), op, args)).result).toMatchObject({
        error: 'bad_request',
        ok: false
      })
    }

    // `run` is there: a request for it without a command is one it cannot use.
    expect((await request(readPointer(athenaDir), 'run')).result).toMatchObject({ error: 'bad_request', ok: false })
  })

  test('the pointer file and the socket go when the app quits', async () => {
    const app = install(saved())

    await vi.waitFor(() => expect(app.server.listening).toBe(true))

    const { path: socketPath } = readPointer(athenaDir)

    app.quit()
    expect(existsSync(pointerFile())).toBe(false)
    expect(existsSync(socketPath)).toBe(false)
  })

  test.each([
    ['with row F19 off', { feature: 'off' as const }],
    ['in a stock build', { variant: 'stock' as const }]
  ])('%s main does not listen: no socket and no pointer file', async (_name, options) => {
    const app = install(saved(), options)

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(app.server.listening).toBe(false)
    expect(readdirSync(athenaDir).filter(name => name.startsWith('hpc-socket') || name.endsWith('.sock'))).toEqual([])
    expect(app.log).toEqual([])
  })

  test('the row going off closes the socket and removes the pointer file; back on, main listens again', async () => {
    const app = install(saved())

    await vi.waitFor(() => expect(app.server.listening).toBe(true))

    const first = readPointer(athenaDir)

    app.setFeature('off')
    expect(app.server.listening).toBe(false)
    expect(existsSync(pointerFile())).toBe(false)
    expect(existsSync(first.path)).toBe(false)

    app.setFeature('on')
    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    expect(readPointer(athenaDir).token).not.toBe(first.token)
    expect((await request(readPointer(athenaDir), 'status')).result).toMatchObject({ ok: true })
  })

  test('a marker password is in no answer of the socket, not in the pointer file, the log or any file', async () => {
    const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
    const WRONG = 'Wr0ng-m4rker <pw> 51d0e2'
    const cipher = testCipher()
    const answers: unknown[] = []

    account.password = MARKER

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

        return statSync(file).isDirectory() ? filesUnder(file) : statSync(file).isFile() ? [file] : []
      })

    const launches: { app: ReturnType<typeof install>; h: Harness }[] = []

    const sweep = (when: string) => {
      const files = filesUnder(home)

      expect(files.map(file => path.basename(file))).toContain(HPC_SOCKET_POINTER_FILE)

      for (const file of files) {
        clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
        clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
      }

      clean(`${when}: an answer of the socket`, JSON.stringify(answers))

      for (const { app, h } of launches) {
        clean(`${when}: the log`, [...app.log, ...h.log].join('\n'))
        // What a diagnostic dump of the server in main would print.
        clean(`${when}: the socket server, inspected`, inspect(app.server, { depth: 6 }))
      }

      // What ran on the login node: no command line carries the credential.
      clean(`${when}: a command on the login node`, node.commands.join('\n'))
    }

    const asked = async (args: unknown = {}) => {
      const answer = (await request(readPointer(athenaDir), 'status', args)).result

      answers.push(answer)

      return answer
    }

    // First launch: a refused sign-in, then the right one, saved; a status in each state, and one that was handed
    // the password as an argument (a model that was told it would do that).
    const h = saved({ cipher })
    const app = install(h)

    launches.push({ app, h })
    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    expect(await asked()).toMatchObject({ result: { status: 'not_signed_in' } })
    expect(await h.cluster.test({ password: WRONG })).toMatchObject({ failure: 'wrong_password' })
    expect(await asked()).toMatchObject({ result: { status: 'not_signed_in' } })
    sweep('refused')
    expect(await h.cluster.test({ password: MARKER, save: true })).toMatchObject({ ok: true })
    expect(await asked()).toMatchObject({ result: { status: 'connected' } })
    answers.push((await request(readPointer(athenaDir), 'status', {}, WRONG)).result)
    expect(answers.at(-1)).toMatchObject({ error: 'unauthorized' })
    sweep('signed in')
    app.quit()
    h.cluster.stop()

    // Second launch: the socket signs in with the saved password, by itself.
    const next = launch({ cipher })
    const again = install(next)

    launches.push({ app: again, h: next })
    await vi.waitFor(() => expect(again.server.listening).toBe(true))
    expect(await asked()).toMatchObject({ result: { login_node: NODE_NAME, status: 'connected' } })
    sweep('signed in with the saved password')
    node.drop()
    await vi.waitFor(async () => expect(await asked()).toMatchObject({ result: { status: 'connected' } }), {
      timeout: 5000
    })
    sweep('signed in again after a drop')
    next.cluster.signOut()
    expect(await asked()).toMatchObject({ result: { status: 'not_signed_in' } })
    sweep('signed out')

    // The marker did reach the one place it is for: the login node, after its host key was checked.
    expect(node.passwords.filter(sent => sent !== MARKER)).toEqual([WRONG])
    expect(node.passwords.filter(sent => sent === MARKER).length).toBeGreaterThanOrEqual(3)
  })
})

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path): the
// `athena_hpc` plugin's own `hpc_status` tool, run by athena's Python against the socket of this build, to show the
// two implementations speak one protocol. The plugin is stdlib only, so nothing of athena has to be installed.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

describe.skipIf(!posix || !realPlugin)('with the real athena_hpc plugin', () => {
  /** `hpc_status` as hermes would call it, in a Python that sees this test's Profile and nothing of the user's. */
  const hpcStatus = (): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        [
          '-I',
          '-B',
          '-c',
          'import sys; sys.path.insert(0, sys.argv[1]); from athena_hpc import tools; print(tools.hpc_status({}))',
          pluginSource
        ],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('`hpc_status` reports each state the Desktop is in, and that the Desktop is closed', async () => {
    const log: string[] = []
    const h = saved()

    const server = new HpcSocketServer({
      athenaDir,
      enabled: () => true,
      log: line => log.push(line),
      ops: { status: hpcStatusOp(h.cluster, { commandTimeoutMs: 3000 }) }
    })

    closers.push(() => server.stop())
    await server.start()

    expect(await hpcStatus()).toMatchObject({
      configured: true,
      connected: false,
      message: expect.stringContaining('Settings › HPC cluster'),
      status: 'not_signed_in',
      username: USER
    })

    await h.cluster.test({ password: PASSWORD })
    expect(await hpcStatus()).toEqual({
      account: null,
      configured: true,
      connected: true,
      host: HOST,
      login_node: NODE_NAME,
      message: `Athena is connected to the HPC cluster as ${USER} on the login node ${NODE_NAME}.`,
      partition: null,
      project_folder: project,
      status: 'connected',
      username: USER
    })

    h.cluster.delete()
    expect(await hpcStatus()).toMatchObject({ configured: false, connected: false, status: 'not_configured' })

    server.stop()
    expect(await hpcStatus()).toMatchObject({ configured: null, connected: false, status: 'desktop_not_running' })
    // The plugin proved itself each time: nothing was refused.
    expect(log.filter(line => line.includes('refused'))).toEqual([])
  })
})
