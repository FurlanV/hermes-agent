// F20 slice 03: connect at launch with a saved password. Once the app is ready, with rows F19 and F20 on, the HPC
// cluster settings saved and a password saved on this computer, the cluster asks for its connection as a holder
// (`HpcCluster.connectAtLaunch`, over `HpcSessions.onSavedReadable`). Nobody is asked anything: with no saved
// password nothing is dialed, and a saved one the login host refuses is sent to one login host, once, and removed.
// Main is installed as in the app (the sessions, the local-models bridge, the cluster, the local socket) on a
// throwaway Profile; the login hosts are stand-ins on loopback (hpc-cluster.test-helper.ts) and the secret store is
// a stand-in (`testCipher`). No real host is contacted and the real secret store is never asked.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket, connect as tcpConnect } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { HPC_BRIDGE_CHANNELS, installAthenaHpcBridge } from './hpc-bridge'
import { writeBridgeUser } from './hpc-bridge-user'
import { keyLine, type ModelServer, startModelServer } from './hpc-bridge.test-helper'
import { installAthenaHpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHANNELS, type HpcClusterState } from './hpc-cluster-types'
import {
  type ClusterAccount,
  type ClusterNode,
  startClusterNode,
  type TestCipher,
  testCipher
} from './hpc-cluster.test-helper'
import { HPC_CREDENTIAL_FILE, HpcCredentialStore } from './hpc-credential'
import { HpcJobWatch } from './hpc-job-watch'
import { keepHpcJob } from './hpc-jobs'
import { installAthenaHpcSessions } from './hpc-sessions'
import { writeHpcPaused, writeHpcSettingsFile } from './hpc-settings'
import { installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_ERRORS } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { HPC_VIEW_CHANNELS } from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const HOST = '127.0.0.1'
const USER = 'researcher1'
const PASSWORD = 'correct horse battery staple'
const TARGET_HOST = 'model-node.test'
const TARGET_PORT = 9931
const FAST = { backoffMs: [20, 40, 80], hostKeyRetryMs: 60_000, keepaliveCountMax: 2, keepaliveIntervalMs: 80 }

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

let home: string
let athenaDir: string
let account: ClusterAccount
/** The cluster's login host. */
let node: ClusterNode
/** The login host of the local models, when it is not the cluster's. */
let other: ClusterNode
let model: ModelServer
let cipher: TestCipher
let closers: (() => unknown)[]

const credential = () => path.join(athenaDir, HPC_CREDENTIAL_FILE)
const quiet = (ms = 200) => new Promise(resolve => setTimeout(resolve, ms))
const route = (host: string, port: number) => (host === TARGET_HOST && port === TARGET_PORT ? model.port : null)

/** A password saved on this computer by an earlier run, for the remembered user name. */
function savePassword(password = PASSWORD): void {
  expect(new HpcCredentialStore({ athenaDir, cipher, enabled: () => true }).save(USER, password)).toBe(true)
  cipher.asked = 0
}

interface Launch {
  /** The cluster's login port (default: the node's). */
  clusterPort?: number
  /** Rows to set; the bundled config has F19 and F20 on. */
  features?: Record<string, 'off' | 'on'>
  /** The local models: off, or on with this login host. */
  localModels?: ClusterNode | null
  /** Whether the HPC cluster settings are saved (default: yes). */
  settings?: boolean
  variant?: 'stock'
}

/** Main as the app installs it. Nothing is ready until `ready()`: the secret store answers only from then on. */
function launch(options: Launch = {}) {
  const sent: { channel: string; payload: unknown }[] = []
  const log: string[] = []
  const quit: (() => void)[] = []
  const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>()
  const clusterPort = options.clusterPort ?? node.port

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F05: 'on', ...options.features },
    hpc: { login_host: HOST, login_port: clusterPort },
    local_models: {
      enabled: Boolean(options.localModels),
      login_host: HOST,
      login_port: (options.localModels ?? node).port,
      target_host: TARGET_HOST,
      target_port: TARGET_PORT
    },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  applyMainPolicies(source.snapshot())

  // One window of the app: the cluster's channels answer its main frame only.
  const mainFrame = { name: 'main frame' }

  const webContents = {
    isDestroyed: () => false,
    mainFrame,
    send: (channel: string, payload: unknown) => sent.push({ channel, payload })
  }

  const event = { sender: webContents, senderFrame: mainFrame }
  const windows = () => [{ isDestroyed: () => false, webContents } as never]

  let nowReady: () => void = () => {}
  const whenReady = new Promise<void>(resolve => (nowReady = resolve))
  const app = { on: (_event: string, listener: () => void) => quit.push(listener), whenReady: () => whenReady }
  const ipcMain = { handle: (channel: string, listener: never) => void handlers.set(channel, listener) }

  const clientConfig = () => ({
    refresh: () => source.refresh(),
    snapshot: () => ({ ...source.snapshot(), config, ...(options.variant ? { variant: options.variant } : {}) })
  })

  if (options.settings !== false) {
    // Saved by an earlier run, with the user name the sign-in remembers.
    writeHpcSettingsFile(athenaDir, {
      account: null,
      partition: null,
      projectFolder: '/projects/lab',
      writeFolders: []
    })
  }

  cipher.available = false

  const sessions = installAthenaHpcSessions({
    app,
    athenaDir,
    clientConfig: clientConfig as never,
    credentialCipher: cipher,
    env: {},
    hostKeys: {
      [`${HOST}:${clusterPort}`]: [keyLine(node.hostKey.public)],
      [`${HOST}:${other.port}`]: [keyLine(other.hostKey.public)]
    },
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
    ipcMain: ipcMain as never,
    log: line => log.push(line),
    sessions,
    timings: { ...FAST, applyDebounceMs: 10 }
  })

  const cluster = installAthenaHpcCluster({
    allWindows: windows,
    app,
    athenaDir,
    clientConfig: clientConfig as never,
    ipcMain: ipcMain as never,
    log: line => log.push(line),
    sessions,
    timings: { commandTimeoutMs: 5000, signInTimeoutMs: 3000 }
  })

  const socket = installAthenaHpcSocket({
      modelAllowed: everyModel,
    allWindows: windows,
    app,
    athenaDir,
    clientConfig: clientConfig as never,
    cluster,
    ipcMain: ipcMain as never,
    log: line => log.push(line),
    timings: { handshakeMs: 500, pingMs: 20 },
    watchTimings: { paceMs: 30, readTimeoutMs: 2000 }
  })

  closers.push(() => quit.forEach(listener => listener()))

  const invoke = (channel: string, payload?: unknown) => {
    const handler = handlers.get(channel)

    if (!handler) {
      throw new Error(`No handler registered for '${channel}'`)
    }

    return payload === undefined ? handler(event) : handler(event, payload)
  }

  return {
    bridge,
    cluster,
    /** The states main pushed to the windows on `athena:hpc:changed`. */
    clusterChanges: () =>
      sent.filter(message => message.channel === HPC_CLUSTER_CHANNELS.changed).map(m => m.payload as HpcClusterState),
    invoke,
    log,
    /** The app is ready: the secret store answers, and main does what it does at that moment. */
    ready: async () => {
      cipher.available = true
      nowReady()
      await whenReady
      await Promise.resolve()
    },
    sent,
    sessions,
    socket
  }
}

/** Everything main sent to a window is a pushed state: nothing asks the window for a password, or to open a dialog. */
function nothingAsked(app: ReturnType<typeof launch>): void {
  expect(
    [...new Set(app.sent.map(message => message.channel))].filter(channel => !channel.endsWith(':changed'))
  ).toEqual([])
  expect(JSON.stringify(app.sent)).not.toContain(PASSWORD)
  expect(app.log.join('\n')).not.toContain(PASSWORD)
}

const connectedAtLaunch = (app: ReturnType<typeof launch>) =>
  vi.waitFor(() => expect(app.cluster.state().signedIn).toBe(true), { timeout: 5000 })

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-launch-'))
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
  account = { password: PASSWORD, username: USER }
  model = await startModelServer()
  node = await startClusterNode({ account, exec: () => ({ stdout: '' }), route })
  other = await startClusterNode({ account, exec: () => ({ stdout: '' }), route })
  cipher = testCipher()
  closers = []
  // The user name an accepted sign-in of an earlier run left.
  writeBridgeUser(athenaDir, USER)
})

afterEach(async () => {
  for (const close of closers.reverse()) {
    await close()
  }

  setMainPolicySeams(null)
  await node.close()
  await other.close()
  await model.close()
  rmSync(home, { force: true, recursive: true })
})

describe('with the cluster set up and a password saved on this computer', () => {
  test('the cluster is connected once the app is ready: no click, no dialog, and the windows are told', async () => {
    savePassword()
    const app = launch()

    // Before the app is ready the saved password cannot be read: nothing is dialed.
    await quiet(100)
    expect(node.connections).toBe(0)
    expect(app.cluster.state()).toMatchObject({ passwordSaving: { saved: true }, saved: true, signedIn: false })

    await app.ready()
    await connectedAtLaunch(app)

    expect(app.clusterChanges().at(-1)).toMatchObject({ signedIn: true, settings: { username: USER } })
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
    expect(existsSync(credential())).toBe(true)
    nothingAsked(app)

    // What needs the connection next finds it up: nothing is dialed anew.
    expect(await app.cluster.signInQuietly()).toBeNull()
    expect(node.connections).toBe(1)
  })

  test('with the agent`s cluster access paused the connection still opens, and a tool is still told paused', async () => {
    savePassword()
    writeHpcPaused(athenaDir, true)
    const app = launch()

    await vi.waitFor(() => expect(app.socket.listening).toBe(true))
    await app.ready()
    await connectedAtLaunch(app)

    expect(app.clusterChanges().at(-1)).toMatchObject({ paused: true, signedIn: true })
    expect((await request(readPointer(athenaDir), 'status')).result).toMatchObject({
      error: 'paused',
      message: HPC_SOCKET_ERRORS.paused,
      ok: false
    })
    expect(node.commands).toEqual([])
    nothingAsked(app)
  })

  test('a saved password the login host refuses is sent once, removed, and nothing is tried again', async () => {
    savePassword()
    account.password = 'changed on the cluster since'
    const app = launch()

    await app.ready()
    await vi.waitFor(() => expect(existsSync(credential())).toBe(false))
    await vi.waitFor(() => expect(app.clusterChanges().at(-1)).toMatchObject({ signedIn: false }))
    await quiet()

    expect(node.passwords).toEqual([PASSWORD])
    expect(node.connections).toBe(1)
    expect(app.cluster.state()).toMatchObject({ passwordSaving: { saved: false }, signedIn: false })
    expect(app.sessions.signIn.credential()).toBe('none')
    nothingAsked(app)

    // The cluster let go of its session: the next sign-in has to ask.
    expect(await app.cluster.signInQuietly()).toBe('sign_in_needed')
    expect(node.connections).toBe(1)
  })

  test('two login hosts: a refused saved password is sent to one of them, once', async () => {
    savePassword()
    account.password = 'changed on the cluster since'
    const app = launch({ localModels: other })

    await vi.waitFor(() => expect(app.bridge.status().state).toBe('no_key'))
    await app.ready()
    await vi.waitFor(() => expect(existsSync(credential())).toBe(false))
    await quiet()

    expect([...node.passwords, ...other.passwords]).toEqual([PASSWORD])
    expect(node.connections + other.connections).toBe(1)
    expect(app.cluster.state()).toMatchObject({ passwordSaving: { saved: false }, signedIn: false })
    expect(app.bridge.status()).toMatchObject({ credential: 'none', reason: 'auth_failed', state: 'down' })
    nothingAsked(app)
  })

  test('two login hosts: one accepts the saved password, then the other is opened with it', async () => {
    savePassword()
    const app = launch({ localModels: other })

    await vi.waitFor(() => expect(app.bridge.status().state).toBe('no_key'))
    await app.ready()
    await connectedAtLaunch(app)
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))

    expect(node.passwords).toEqual([PASSWORD])
    expect(other.passwords).toEqual([PASSWORD])
    nothingAsked(app)
  })

  test('the same login host as the local models: one connection, one password sent', async () => {
    savePassword()
    const app = launch({ localModels: node })

    await vi.waitFor(() => expect(app.bridge.status().state).toBe('no_key'))
    await app.ready()
    await connectedAtLaunch(app)
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))
    await quiet(100)

    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('after a sign-out nothing connects by itself again', async () => {
    savePassword()
    const app = launch()

    await app.ready()
    await connectedAtLaunch(app)

    expect(app.invoke(HPC_CLUSTER_CHANNELS.signOut)).toMatchObject({
      passwordSaving: { saved: false },
      signedIn: false
    })
    await vi.waitFor(() => expect(node.open()).toBe(0))
    await quiet()

    expect(node.connections).toBe(1)
    expect(app.cluster.state().signedIn).toBe(false)
    expect(await app.cluster.signInQuietly()).toBe('sign_in_needed')
  })

  test('after Disconnect in the local models nothing connects by itself again', async () => {
    savePassword()
    const app = launch({ localModels: node })

    await app.ready()
    await connectedAtLaunch(app)
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))

    app.invoke(HPC_BRIDGE_CHANNELS.disconnect)
    await vi.waitFor(() => expect(node.open()).toBe(0))
    await quiet()

    expect(node.connections).toBe(1)
    expect(app.cluster.state()).toMatchObject({ passwordSaving: { saved: false }, signedIn: false })
    expect(app.clusterChanges().at(-1)).toMatchObject({ signedIn: false })
  })

  test('after "Delete settings" nothing connects by itself again, and saving them anew does not connect', async () => {
    savePassword()
    const app = launch()

    await app.ready()
    await connectedAtLaunch(app)

    expect(app.invoke(HPC_CLUSTER_CHANNELS.delete)).toMatchObject({ saved: false, signedIn: false })
    await vi.waitFor(() => expect(node.open()).toBe(0))
    expect(app.invoke(HPC_CLUSTER_CHANNELS.save, { projectFolder: '/projects/lab', username: USER })).toMatchObject({
      ok: true
    })
    await quiet()

    expect(node.connections).toBe(1)
    expect(app.cluster.state()).toMatchObject({ saved: true, signedIn: false })
  })

  test('a connection that drops later comes back by itself, as any session of the cluster`s', async () => {
    savePassword()
    const app = launch()

    await app.ready()
    await connectedAtLaunch(app)
    node.drop()

    await vi.waitFor(() => expect(node.connections).toBe(2))
    await connectedAtLaunch(app)
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
  })

  // The leak sweep of F20 slice 12 for the connection at launch; the view's channels are swept in
  // hpc-view-sweep.test.ts.
  test('a saved marker password is in nothing main sends, answers, logs or writes when it connects at launch', async () => {
    const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'

    // The five forms of the bridge's sweep (hpc-bridge-password.test.ts).
    const forms = [
      MARKER,
      Buffer.from(MARKER).toString('base64'),
      Buffer.from(MARKER).toString('hex'),
      encodeURIComponent(MARKER),
      JSON.stringify(MARKER).slice(1, -1)
    ]

    const clean = (what: string, text: string) => {
      for (const form of forms) {
        expect(text.includes(form), `${what} holds the password`).toBe(false)
      }
    }

    const filesUnder = (root: string): string[] =>
      readdirSync(root, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(root, entry.name)

        return entry.isDirectory() ? filesUnder(file) : entry.isFile() ? [file] : []
      })

    account.password = MARKER
    savePassword(MARKER)

    // The local models use the same login host: the bridge connects with the same saved password.
    const app = launch({ localModels: node })
    const answers: unknown[] = []

    const sweep = async (when: string) => {
      // What a window reads once it is told: the two states, the view's lists, the trash, and the agent's status.
      answers.push(
        app.invoke(HPC_CLUSTER_CHANNELS.status),
        app.invoke(HPC_BRIDGE_CHANNELS.status),
        await app.invoke(HPC_VIEW_CHANNELS.sessions),
        await app.invoke(HPC_VIEW_CHANNELS.jobs, { refresh: true }),
        await app.invoke(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' }),
        await app.invoke(HPC_CLUSTER_CHANNELS.trash, { action: 'list' }),
        (await request(readPointer(athenaDir), 'status', {})).result
      )

      clean(`${when}: an IPC answer`, JSON.stringify(answers))
      clean(`${when}: a message to a window`, JSON.stringify(app.sent))
      clean(`${when}: the log`, app.log.join('\n'))
      clean(`${when}: the cluster state`, JSON.stringify(app.cluster.state()))
      clean(`${when}: the cluster, inspected`, inspect(app.cluster, { depth: 8 }))
      clean(`${when}: a command on the login host`, node.commands.join('\n'))

      const files = filesUnder(home)

      expect(files.map(file => path.basename(file))).toContain(HPC_CREDENTIAL_FILE)

      for (const file of files) {
        clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
        clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
      }
    }

    await vi.waitFor(() => expect(app.socket.listening).toBe(true))
    await sweep('before the app is ready')

    await app.ready()
    await connectedAtLaunch(app)
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))
    expect(app.clusterChanges().at(-1)).toMatchObject({ signedIn: true })
    await sweep('connected at launch')

    node.drop()
    await vi.waitFor(() => expect(node.connections).toBe(2))
    await connectedAtLaunch(app)
    await sweep('connected again after a drop')

    // The windows were told, and asked nothing; the marker went to the login host only.
    nothingAsked(app)
    expect(new Set(node.passwords)).toEqual(new Set([MARKER]))
    expect(answers.some(answer => JSON.stringify(answer).includes('"signedIn":true'))).toBe(true)
  })
})

describe('a login host that cannot be reached at launch', () => {
  /** A port in front of the login node that can be down: connections are then cut at once. */
  async function door() {
    let up = false
    let knocks = 0
    const open = new Set<Socket>()

    const server: Server = createServer(socket => {
      knocks += 1

      if (!up) {
        socket.destroy()

        return
      }

      const far = tcpConnect(node.port, HOST)

      open.add(socket).add(far)
      socket.pipe(far).pipe(socket)
      socket.on('error', () => far.destroy())
      far.on('error', () => socket.destroy())
      socket.on('close', () => far.destroy())
      far.on('close', () => socket.destroy())
    })

    await new Promise<void>(resolve => server.listen(0, HOST, resolve))
    closers.push(() => {
      open.forEach(socket => socket.destroy())
      server.close()
    })

    return {
      knocks: () => knocks,
      port: (server.address() as { port: number }).port,
      raise: () => {
        up = true
      }
    }
  }

  test('the session tries again with its backoff, and the cluster is connected once the host answers', async () => {
    savePassword()
    const front = await door()
    const app = launch({ clusterPort: front.port })

    await app.ready()
    // The backoff of the session (here 20, 40, 80 ms, the last one repeating): several attempts, no sign-in.
    await vi.waitFor(() => expect(front.knocks()).toBeGreaterThanOrEqual(3))
    expect(app.cluster.state().signedIn).toBe(false)
    expect(node.passwords).toEqual([])
    expect(existsSync(credential())).toBe(true)
    nothingAsked(app)

    front.raise()
    await connectedAtLaunch(app)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a sign-out ends the attempts', async () => {
    savePassword()
    const front = await door()
    const app = launch({ clusterPort: front.port })

    await app.ready()
    await vi.waitFor(() => expect(front.knocks()).toBeGreaterThanOrEqual(2))
    app.invoke(HPC_CLUSTER_CHANNELS.signOut)
    await quiet(50)
    const knocks = front.knocks()

    front.raise()
    await quiet()
    expect(front.knocks()).toBe(knocks)
    expect(node.passwords).toEqual([])
  })
})

describe('nothing is dialed at launch', () => {
  test('with no saved password: no connection attempt, the secret store is not asked, nobody is asked', async () => {
    const app = launch()

    await app.ready()
    await quiet()

    expect(node.connections).toBe(0)
    expect(cipher.asked).toBe(0)
    expect(app.cluster.state()).toMatchObject({ passwordSaving: { saved: false }, saved: true, signedIn: false })
    expect(app.log.join('\n')).not.toContain('connecting at launch')
    nothingAsked(app)
  })

  test('with no saved password and local models on: the bridge waits for the dialog, as before', async () => {
    const app = launch({ localModels: node })

    await app.ready()
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('no_key'))
    await quiet()

    expect(node.connections).toBe(0)
    expect(app.cluster.state().signedIn).toBe(false)
    nothingAsked(app)
  })

  test('with a password saved for another user name: the file is removed and nothing is dialed', async () => {
    expect(new HpcCredentialStore({ athenaDir, cipher, enabled: () => true }).save('someone-else', PASSWORD)).toBe(true)
    const app = launch()

    await app.ready()
    await vi.waitFor(() => expect(existsSync(credential())).toBe(false))
    await quiet()

    expect(node.connections).toBe(0)
    expect(app.cluster.state().signedIn).toBe(false)
    nothingAsked(app)
  })

  test.each<[string, Launch]>([
    ['row F20 off', { features: { F20: 'off' } }],
    ['row F19 off', { features: { F19: 'off' } }],
    ['a stock build', { variant: 'stock' }]
  ])('with %s: launch is as before, the saved password waits for something to need it', async (_name, options) => {
    savePassword()
    const app = launch(options)

    await app.ready()
    await quiet()

    expect(node.connections).toBe(0)
    expect(cipher.asked).toBe(0)
    expect(app.cluster.state().signedIn).toBe(false)
    expect(app.clusterChanges()).toEqual([])
    expect(existsSync(credential())).toBe(true)
  })

  test('with row F20 off the saved password still signs in when something asks, as before', async () => {
    savePassword()
    const app = launch({ features: { F20: 'off' } })

    await app.ready()
    await quiet(100)
    expect(node.connections).toBe(0)

    expect(await app.cluster.signInQuietly()).toBeNull()
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('with row F20 off and local models on, the bridge connects with the saved password, as before', async () => {
    savePassword()
    const app = launch({ features: { F20: 'off' }, localModels: other })

    await app.ready()
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))
    await quiet(100)

    expect(other.passwords).toEqual([PASSWORD])
    expect(node.connections).toBe(0)
    expect(app.cluster.state().signedIn).toBe(false)
  })
})

describe('local models only: the cluster settings are not saved (open question 11)', () => {
  test('the bridge connects at launch with the saved password; the cluster asks for nothing', async () => {
    savePassword()
    const app = launch({ localModels: other, settings: false })

    await vi.waitFor(() => expect(app.bridge.status().state).toBe('no_key'))
    await app.ready()
    await vi.waitFor(() => expect(app.bridge.status().state).toBe('connected'))
    await quiet(100)

    expect(app.bridge.status()).toMatchObject({ credential: 'password', username: USER })
    expect(other.passwords).toEqual([PASSWORD])
    expect(node.connections).toBe(0)
    expect(app.cluster.state()).toMatchObject({ saved: false, signedIn: false })
    expect(app.log.join('\n')).not.toContain('connecting at launch')
    nothingAsked(app)
  })
})

describe('the watch of Athena`s jobs', () => {
  const keep = () =>
    keepHpcJob(athenaDir, {
      asked: true,
      chat: 'a'.repeat(64),
      id: '1001',
      script: '/projects/lab/job.sh',
      submittedAt: new Date().toISOString(),
      values: {} as never
    })

  test('never signs in by itself: with a saved password and no connection it reads nothing', async () => {
    savePassword()
    keep()
    const app = launch({ features: { F20: 'off' } })

    await app.ready()
    // Several paces of the watch (30 ms here).
    await quiet()

    expect(node.connections).toBe(0)
    expect(cipher.asked).toBe(0)

    // And on its own, over a cluster that is not signed in: a look dials nothing.
    await new HpcJobWatch({ athenaDir, cluster: app.cluster, enabled: () => true }).tick()
    expect(node.connections).toBe(0)
    expect(app.cluster.state().signedIn).toBe(false)
  })

  test('once the cluster is connected at launch, it looks for the jobs at its next pace', async () => {
    savePassword()
    keep()
    const app = launch()

    await app.ready()
    await connectedAtLaunch(app)
    await vi.waitFor(() => expect(node.commands.some(command => command.startsWith('bash -lc'))).toBe(true))

    // The queue's read (hpc-queue.ts), on the connection the launch opened.
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })
})
