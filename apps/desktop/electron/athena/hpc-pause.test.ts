// F19 slice 36: "Pause cluster access", from end to end. The switch is `HpcCluster.setPaused` (the settings page
// reaches it over `athena:hpc:pause`); the stopping is in the local socket in main (hpc-socket.ts). Turned on
// while a command runs, the command is cut off and the request is answered `paused`; every operation answers
// `paused`, for requests written straight to the socket; a process the agent left on the node (a job) is not
// touched, and neither is another holder of the same connection (as the local-models bridge is); turned back, the
// next command runs with no new sign-in, in the chat's session and with the chat's state; the switch is still on
// after the app is started again; and with row F19 off, or in a stock build, the switch's channel is not there.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts).
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { HpcCluster, installAthenaHpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHANNELS } from './hpc-cluster-types'
import { hpcExec } from './hpc-exec'
import { HpcSessions } from './hpc-sessions'
import { HPC_SETTINGS_FILE, readHpcPaused, readHpcSettingsFile } from './hpc-settings'
import { alive, realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { HpcSocketServer, installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_ERRORS } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { installIpcPolicyGuard, setMainPolicySeams } from './policy-seams'
import type { DesktopVariant } from './variant'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>
const PAUSED = { error: 'paused', message: HPC_SOCKET_ERRORS.paused, ok: false }

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** The socket as main installs it over the harness's cluster, set up and signed in. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on' },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const quit: (() => void)[] = []
  const window = fakeAthenaWindow()

  applyMainPolicies(source.snapshot())

  const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  const pointer = () => readPointer(h.athenaDir)
  const call = async (op: string, args: Record<string, unknown> = {}) => (await request(pointer(), op, args)).result

  return {
    call,
    h,
    pause: (paused: boolean) => h.cluster.setPaused({ paused }),
    pointer,
    run: (command: string, chat = 'chat-1') => call('run', { chat, command }),
    window
  }
}

const pidIn = (h: ShellHarness, file: string) => Number(readFileSync(path.join(h.clusterHome, file), 'utf8'))

describe.skipIf(!posix)('Pause cluster access', () => {
  test('turned on while a command runs, the command is cut off and the agent is told access is paused', async () => {
    const { h, pause, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    const asked = request(pointer(), 'run', {
      chat: 'chat-1',
      command: 'echo $$ > ~/cmd.pid; echo begun; sleep 47.4242'
    })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'cmd.pid'))).toBe(true))

    const pid = pidIn(h, 'cmd.pid')

    expect(alive(pid)).toBe(true)
    expect(pause(true)).toMatchObject({ paused: true, signedIn: true })

    // The request that was waiting for the command is answered now, with the fixed text.
    expect((await asked).result).toMatchObject(PAUSED)
    await vi.waitFor(() => expect(alive(pid)).toBe(false))
    await vi.waitFor(() => expect(h.node.running()).toBe(0))

    // And nobody can ask about the command, or start another.
    expect(await run('echo no > ~/ran.txt')).toMatchObject(PAUSED)
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
    expect(HPC_SOCKET_ERRORS.paused).toMatch(/paused/)
    expect(HPC_SOCKET_ERRORS.paused).toMatch(/do not try again/)
    expect(HPC_SOCKET_ERRORS.paused).not.toMatch(/hermes/i)
  })

  test('every operation answers `paused`, for requests written straight to the socket, and nothing reaches the node', async () => {
    const { call, h, pause, pointer, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    pause(true)

    const sent = h.node.commands.length
    const connections = h.node.connections

    for (const [op, args] of [
      ['status', {}],
      ['status', { chat: 'chat-1' }],
      ['session', { chat: 'chat-1' }],
      ['session', { chat: 'chat-2', working_directory: h.project }],
      ['run', { chat: 'chat-1', command: 'ls' }],
      ['run', { command: 'ls' }],
      ['run', { action: 'wait', chat: 'chat-1' }],
      ['run', { action: 'interrupt', chat: 'chat-1' }],
      // Whatever is asked: the answer is the same before the operation is even looked up, or its arguments read.
      ['transfer', { path: '/etc/passwd' }],
      ['run', { command: 5 }]
    ] as const) {
      expect(await call(op, args)).toEqual({ ...PAUSED, id: expect.any(String), type: 'result' })
    }

    expect(h.node.commands.length).toBe(sent)
    expect(h.node.connections).toBe(connections)
    expect(window.requests()).toEqual([])
  })

  test('a process left on the node keeps running, the sign-in is kept, and another holder of the connection is not cut', async () => {
    const { h, pause, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    // What stands in for a job: a process the agent started that outlives its command.
    expect(await run('nohup sleep 43.4242 > /dev/null 2>&1 & echo $! > ~/job.pid')).toMatchObject({
      result: { status: 'done' }
    })

    const job = pidIn(h, 'job.pid')

    closers.push(() => {
      try {
        process.kill(job)
      } catch {
        // it ended by itself
      }
    })

    // What stands in for the local-models bridge: another holder of the session of the same login host.
    const bridge = h.sessions.hold('127.0.0.1', h.node.port, {})

    closers.push(() => bridge.release())
    await bridge.open()
    await vi.waitFor(() => expect(bridge.client).not.toBeNull())

    const client = h.cluster.client
    const connections = h.node.connections
    const passwords = h.node.passwords.length

    pause(true)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(alive(job)).toBe(true)
    expect(h.cluster.client).toBe(client)
    expect(h.cluster.state()).toMatchObject({ paused: true, signedIn: true })
    expect(bridge.client).toBe(client)
    expect((await hpcExec(bridge.client!, 'echo forwards-ok', { timeoutMs: 5000 })).stdout).toContain('forwards-ok')

    // "Test connection" from the form still works, over the same sign-in: it signs in, finds the project folder and
    // goes on to Slurm, which this node does not have.
    expect(await h.cluster.test()).toMatchObject({
      failure: 'slurm_unavailable',
      state: { paused: true, signedIn: true }
    })
    expect([h.node.connections, h.node.passwords.length]).toEqual([connections, passwords])
  })

  test('turned back, the next command runs with no new sign-in, in the chat`s session and with the chat`s state', async () => {
    const { call, h, pause, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1', environment_setup: 'export FROM_SETUP=yes' })
    expect(await run('cd /tmp; export SAMPLE=NA12878')).toMatchObject({ result: { exit_code: 0, status: 'done' } })

    const connections = h.node.connections
    const passwords = h.node.passwords.length

    pause(true)
    expect(await run('pwd')).toMatchObject(PAUSED)
    expect(pause(false)).not.toHaveProperty('paused')

    expect(await run('pwd; echo "$SAMPLE $FROM_SETUP"')).toMatchObject({
      ok: true,
      result: { exit_code: 0, output: '/tmp\nNA12878 yes\n', status: 'done' }
    })
    expect(await call('status', { chat: 'chat-1' })).toMatchObject({
      result: { session: { environment: 'applied', working_directory: h.project }, status: 'connected' }
    })
    // No dialog was needed again, and nothing signed in again.
    expect(window.requests()).toEqual([])
    expect([h.node.connections, h.node.passwords.length]).toEqual([connections, passwords])
  })

  test('a command that was cut off left the chat`s shell usable, with the state of the commands before it', async () => {
    const { h, pause, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    await run('export KEPT=before')

    const asked = request(pointer(), 'run', { chat: 'chat-1', command: 'echo $$ > ~/cut.pid; sleep 47.4242' })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'cut.pid'))).toBe(true))
    pause(true)
    expect((await asked).result).toMatchObject(PAUSED)
    await vi.waitFor(() => expect(h.node.running()).toBe(0))
    pause(false)

    expect(await run('echo "$KEPT"')).toMatchObject({ result: { output: 'before\n', status: 'done' } })
  })

  test('an open session dialog is closed and its request answered `paused`; no session is accepted while paused', async () => {
    const { call, pause, pointer, window } = await install()

    const asked = request(pointer(), 'session', { chat: 'chat-1' })
    const shown = await waitForRequest(window)

    pause(true)
    expect((await asked).result).toMatchObject(PAUSED)
    expect(window.requests()).toEqual([])
    // An answer that comes late from a window finds nothing to accept.
    expect(window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({
      ok: false,
      reason: 'gone'
    })

    pause(false)
    expect(await call('run', { chat: 'chat-1', command: 'ls' })).toMatchObject({
      result: { status: 'session_required' }
    })
    expect(await acceptSession(pointer(), window, { chat: 'chat-1' })).toMatchObject({
      result: { status: 'accepted' }
    })
  })

  test('the switch tells every listener once per change, and anything that is not a switch position changes nothing', async () => {
    const h = await startShellHarness()
    const told: boolean[] = []

    open.push(h)

    const off = h.cluster.onPause(now => told.push(now))

    for (const input of [undefined, null, {}, { paused: 'yes' }, { paused: 1 }, 'true', { paused: false }]) {
      expect(h.cluster.setPaused(input)).not.toHaveProperty('paused')
    }

    expect(h.cluster.setPaused({ paused: true })).toMatchObject({ paused: true })
    expect(h.cluster.setPaused({ paused: true })).toMatchObject({ paused: true })
    expect(h.cluster.setPaused({ paused: false })).not.toHaveProperty('paused')
    off()
    h.cluster.setPaused({ paused: true })
    expect(told).toEqual([true, false])
    expect(h.cluster.paused).toBe(true)
  })
})

describe.skipIf(!posix)('the pause, kept', () => {
  /** Another launch of the app on the same Profile. */
  const relaunch = (h: ShellHarness) =>
    new HpcCluster({
      athenaDir: h.athenaDir,
      sessions: new HpcSessions({ athenaDir: h.athenaDir, hostKeys: {}, keyProvider: () => null }),
      snapshot: () => ({ config: bundled })
    })

  const file = (h: ShellHarness) => path.join(h.athenaDir, HPC_SETTINGS_FILE)
  const saved = (h: ShellHarness) => JSON.parse(readFileSync(file(h), 'utf8')) as Record<string, unknown>

  test('is in the settings file, for the user only, and is still on after the app is started again', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()
    expect(relaunch(h).paused).toBe(false)

    h.cluster.setPaused({ paused: true })
    expect(saved(h)).toEqual({ paused: true, projectFolder: h.project, v: 1 })
    expect(statSync(file(h)).mode & 0o777).toBe(0o600)
    expect(readHpcPaused(h.athenaDir)).toBe(true)

    const next = relaunch(h)

    expect(next.paused).toBe(true)
    expect(next.state()).toMatchObject({ paused: true, saved: true, settings: { projectFolder: h.project } })

    // Saving the form keeps the pause, and the pause keeps the form.
    expect(next.save({ account: 'tcag', projectFolder: h.project, username: SHELL_USER })).toMatchObject({
      ok: true,
      state: { paused: true }
    })
    expect(saved(h)).toEqual({ account: 'tcag', paused: true, projectFolder: h.project, v: 1 })

    next.setPaused({ paused: false })
    expect(saved(h)).toEqual({ account: 'tcag', projectFolder: h.project, v: 1 })
    expect(relaunch(h).paused).toBe(false)
  })

  test('Delete removes the settings and keeps the pause: only the switch turns it off', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()
    h.cluster.setPaused({ paused: true })

    expect(h.cluster.delete()).toMatchObject({ paused: true, saved: false })
    expect(saved(h)).toEqual({ paused: true, v: 1 })
    expect(readHpcSettingsFile(h.athenaDir)).toBeNull()
    expect(relaunch(h).state()).toMatchObject({ paused: true, saved: false })

    // With nothing else to keep, turning the switch off leaves no file.
    h.cluster.setPaused({ paused: false })
    expect(existsSync(file(h))).toBe(false)

    // Not paused, Delete removes the file as before.
    h.setUp()
    h.cluster.delete()
    expect(existsSync(file(h))).toBe(false)
  })

  test('a paused cluster refuses the agent from the first request after a restart, with nothing signed in', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()
    h.cluster.setPaused({ paused: true })

    const next = relaunch(h)
    let ran = 0

    const server = new HpcSocketServer({
      athenaDir: h.athenaDir,
      enabled: () => true,
      ops: {
        status: {
          deadlineMs: 1000,
          run: async () => {
            ran += 1

            return {}
          }
        }
      },
      paused: () => next.paused
    })

    closers.push(() => server.stop())
    await server.start()

    expect((await request(readPointer(h.athenaDir), 'status')).result).toMatchObject(PAUSED)
    expect(ran).toBe(0)
    next.setPaused({ paused: false })
    expect((await request(readPointer(h.athenaDir), 'status')).result).toMatchObject({ ok: true })
    expect(ran).toBe(1)
  })

  test('a request being worked on when the switch is turned is answered `paused`, and its operation is told to stop waiting', async () => {
    const h = await startShellHarness()
    let paused = false
    let stopped: unknown = null

    open.push(h)

    const server = new HpcSocketServer({
      athenaDir: h.athenaDir,
      enabled: () => true,
      ops: {
        slow: {
          deadlineMs: 30_000,
          run: (_args, { signal }) =>
            new Promise(() => {
              signal.addEventListener('abort', () => {
                stopped = signal.reason
              })
            })
        }
      },
      paused: () => paused
    })

    closers.push(() => server.stop())
    await server.start()

    const asked = request(readPointer(h.athenaDir), 'slow')

    await new Promise(resolve => setTimeout(resolve, 100))
    paused = true
    server.pause()

    expect((await asked).result).toMatchObject(PAUSED)
    expect(stopped).toMatchObject({ code: 'paused' })
  })
})

describe('the switch`s channel is feature row F19`s', () => {
  function install(h: ShellHarness, features: Record<string, string>, variant: DesktopVariant = 'athena') {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const sent: unknown[][] = []

    const ipc = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener),
      on: () => ipc,
      removeHandler: (channel: string) => void handlers.delete(channel),
      removeListener: () => ipc
    }

    installIpcPolicyGuard(ipc as never, isPolicyIpcChannel)

    const source = new AthenaClientConfig({
      athenaDir: h.athenaDir,
      bundledDefault: {
        ...bundled,
        features: { ...(bundled.features as object), ...features },
        managed: { ...(bundled.managed as object), features: 'enforce' }
      },
      onChange: snapshot => applyMainPolicies(snapshot),
      variant
    })

    applyMainPolicies(source.snapshot())

    // Two windows of the app: the channels answer the main frame of one of them only.
    const mainFrame = { name: 'main frame' }

    const contents = (name: string) => ({
      isDestroyed: () => false,
      mainFrame,
      send: (...args: unknown[]) => sent.push([name, ...args])
    })

    const windows = [contents('one'), contents('two')].map(webContents => ({ isDestroyed: () => false, webContents }))
    const event = { sender: windows[0]!.webContents, senderFrame: mainFrame }

    const cluster = installAthenaHpcCluster({
      allWindows: () => windows as never,
      app: { on: () => {} },
      athenaDir: h.athenaDir,
      clientConfig: () => source,
      ipcMain: ipc as never,
      log: () => {},
      sessions: new HpcSessions({ athenaDir: h.athenaDir, hostKeys: {}, keyProvider: () => null })
    })

    return { cluster, event, handlers, sent }
  }

  test.skipIf(!posix)('with the row on, the switch is turned over IPC and every window is told', async () => {
    const h = await startShellHarness()

    open.push(h)

    const app = install(h, {})
    const turn = app.handlers.get(HPC_CLUSTER_CHANNELS.pause)!

    expect(HPC_CLUSTER_CHANNELS.pause).toBe('athena:hpc:pause')
    expect(isPolicyIpcChannel(HPC_CLUSTER_CHANNELS.pause)).toBe(true)
    expect(turn(app.event, { paused: true })).toMatchObject({ paused: true })
    expect(app.cluster.paused).toBe(true)
    expect(app.sent).toEqual([
      ['one', HPC_CLUSTER_CHANNELS.changed, expect.objectContaining({ paused: true })],
      ['two', HPC_CLUSTER_CHANNELS.changed, expect.objectContaining({ paused: true })]
    ])
    expect(app.handlers.get(HPC_CLUSTER_CHANNELS.status)!(app.event)).toMatchObject({ paused: true })
    expect(turn(app.event, { paused: false })).not.toHaveProperty('paused')
    expect(app.sent).toHaveLength(4)
    // What is not a switch position changes nothing, and tells nobody.
    expect(turn(app.event, 'on')).not.toHaveProperty('paused')
    expect(app.sent).toHaveLength(4)
  })

  test.skipIf(!posix)(
    'with the row off the channel is not registered; in a stock build the call is refused',
    async () => {
      const h = await startShellHarness()

      open.push(h)

      const off = install(h, { F19: 'off' })

      expect(off.handlers.has(HPC_CLUSTER_CHANNELS.pause)).toBe(false)
      setMainPolicySeams(null)

      const stock = install(h, {}, 'stock')

      expect(() => stock.handlers.get(HPC_CLUSTER_CHANNELS.pause)!(stock.event, { paused: true })).toThrow(
        /refused_by_policy: ipc/
      )
      expect([off.cluster.paused, stock.cluster.paused, existsSync(path.join(h.athenaDir, HPC_SETTINGS_FILE))]).toEqual(
        [false, false, false]
      )
    }
  )
})

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path): the
// `athena_hpc` plugin's tools, run by athena's Python against the socket of this build.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

describe.skipIf(!posix || !realPlugin)('with the real athena_hpc plugin', () => {
  /** One of the plugin's tools as hermes would call it, in a Python that sees this test's Profile only. */
  const tool = (h: ShellHarness, name: string, args: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        [
          '-I',
          '-B',
          '-c',
          [
            'import json, sys',
            'sys.path.insert(0, sys.argv[1])',
            'from athena_hpc import tools',
            'print(getattr(tools, sys.argv[2])(json.loads(sys.argv[3]), session_id="chat-1", task_id="t1"))'
          ].join('; '),
          pluginSource,
          name,
          JSON.stringify(args)
        ],
        { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('every tool tells the agent, in the same words, that the user paused cluster access', async () => {
    const { h, pause, pointer, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })
    expect(await tool(h, 'hpc_run', { command: 'echo hello' })).toMatchObject({ output: 'hello\n', status: 'done' })
    pause(true)

    const answers = [
      await tool(h, 'hpc_status', {}),
      await tool(h, 'hpc_session', { working_directory: h.project }),
      await tool(h, 'hpc_run', { command: 'echo hello' }),
      await tool(h, 'hpc_run', { action: 'wait' })
    ]

    for (const answer of answers) {
      expect(answer).toMatchObject({ message: answers[0]!.message, status: 'paused' })
    }

    expect(answers[0]!.message).toMatch(/paused Athena's access to the HPC cluster/)
    expect(answers[0]!.message).toMatch(/do not try again/)
    expect(answers[0]!.message).toMatch(/jobs already on the cluster keep running/)

    pause(false)
    expect(await tool(h, 'hpc_run', { command: 'echo back' })).toMatchObject({ output: 'back\n', status: 'done' })
  })
})
