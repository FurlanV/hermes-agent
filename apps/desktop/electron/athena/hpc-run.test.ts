// F19 slices 17, 18 and 19: `hpc_run` from end to end. The `run` operation behind the local socket in main (feature row F19),
// a sweep for a marker password over everything the socket answers, the log and the files when a command prints
// it, and the real `athena_hpc` plugin's `hpc_run` against this build. The login node is the one that runs real
// commands in a throwaway home (hpc-shell.test-helper.ts). Since slice 19 a chat runs nothing before its session is
// accepted: each test here accepts one first, in a stand-in window (hpc-agent-session.test-helper.ts).
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { HPC_SCRUBBED } from './hpc-scrub'
import { alive, realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { HpcSocketServer, installAthenaHpcSocket } from './hpc-socket'
import { ask, everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcStatusOp } from './hpc-status'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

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

/** The socket as main installs it, over the harness's cluster, with feature row F19 as given. */
function install(h: ShellHarness, feature: 'off' | 'on' = 'on') {
  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: feature },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const quit: (() => void)[] = []
  const log: string[] = []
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
    log: line => log.push(line),
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  const quitApp = () => quit.forEach(listener => listener())

  closers.push(quitApp)

  return {
    /** The user accepts the session the chat proposes, as it is shown. */
    accept: async (chat: string) =>
      expect(await acceptSession(readPointer(h.athenaDir), window, { chat })).toMatchObject({
        result: { environment: 'applied', status: 'accepted' }
      }),
    log,
    quit: quitApp,
    server,
    window
  }
}

describe.skipIf(!posix)('`run` on the socket in main', () => {
  test('runs a command for a request that read the pointer file, and keeps the chat`s state', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

    const app = install(h)

    await vi.waitFor(() => expect(app.server.listening).toBe(true))

    const run = async (args: unknown) => (await request(readPointer(h.athenaDir), 'run', args)).result

    // Nothing runs before the chat's session is accepted.
    expect(await run({ chat: 'chat-1', command: 'echo no > ~/ran.txt' })).toMatchObject({
      ok: true,
      result: { status: 'session_required' }
    })
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
    await app.accept('chat-1')

    expect(await run({ chat: 'chat-1', command: 'cd /tmp; export SAMPLE=NA12878' })).toMatchObject({
      ok: true,
      result: { exit_code: 0, output: '', shell: 'chat', status: 'done' }
    })
    expect(await run({ chat: 'chat-1', command: 'pwd; echo $SAMPLE; exit 7' })).toEqual({
      id: expect.any(String),
      ok: true,
      result: {
        binary: false,
        dropped_bytes: 0,
        exit_code: 7,
        output: '/tmp\nNA12878\n',
        shell: 'chat',
        status: 'done',
        truncated: false
      },
      type: 'result'
    })
    expect(await run({ chat: 'chat-1' })).toMatchObject({ error: 'bad_request', ok: false })
    // The log names no command and no output.
    expect(app.log.join('\n')).not.toMatch(/SAMPLE|NA12878/)
  })

  test('the plugin closing its connection does not end the command; the app quitting does', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

    const app = install(h)

    await vi.waitFor(() => expect(app.server.listening).toBe(true))

    const pointer = readPointer(h.athenaDir)

    await app.accept('c')

    const command = 'echo $$ > ~/q.pid; echo begun; sleep 47.4242'
    const asked = await ask(pointer, 'run', { chat: 'c', command })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'q.pid'))).toBe(true))

    const pid = Number(readFileSync(path.join(h.clusterHome, 'q.pid'), 'utf8'))

    // hermes cancelled the tool call: the plugin closes its connection.
    asked.close()
    await asked.closed
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(alive(pid)).toBe(true)
    // The command is still the chat's: it can be asked about, and nothing it printed was lost.
    expect((await request(pointer, 'run', { action: 'wait', chat: 'c', wait_seconds: 0 })).result).toMatchObject({
      result: { exit_code: null, output: 'begun', status: 'running' }
    })
    expect((await request(pointer, 'run', { chat: 'c', command: 'echo no' })).result).toMatchObject({
      result: { status: 'busy' }
    })

    app.quit()
    await vi.waitFor(() => expect(alive(pid)).toBe(false))
    expect(h.node.running()).toBe(0)
  })

  test('a long command over the socket: running, then the rest; and one that is interrupted', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

    const app = install(h)

    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    await app.accept('c')

    const run = async (args: Record<string, unknown>) =>
      ((await request(readPointer(h.athenaDir), 'run', { chat: 'c', ...args })).result as { result: unknown }).result

    expect(await run({ command: 'echo one; sleep 0.8; echo two; exit 5', wait_seconds: 0.3 })).toMatchObject({
      elapsed_seconds: 0,
      exit_code: null,
      output: 'one',
      status: 'running'
    })
    expect(await run({ action: 'wait', wait_seconds: 10 })).toMatchObject({
      exit_code: 5,
      output: '\ntwo\n',
      status: 'done'
    })
    expect(await run({ action: 'wait' })).toEqual({ status: 'no_command' })

    expect(await run({ command: 'export KEPT=1; sleep 47.4242', wait_seconds: 0.3 })).toMatchObject({
      status: 'running'
    })
    // With the pauses main really uses: a command that listens to INT ends at once.
    expect(await run({ action: 'interrupt' })).toMatchObject({ exit_code: 130, status: 'interrupted' })
    expect(await run({ command: 'echo $KEPT' })).toMatchObject({ output: '1\n', status: 'done' })
    await vi.waitFor(() => expect(h.node.running()).toBe(0))
  })

  test('with row F19 off there is no socket to ask', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

    const app = install(h, 'off')

    expect(app.server.listening).toBe(false)
    expect(existsSync(path.join(h.athenaDir, 'hpc-socket.json'))).toBe(false)
  })

  test('a marker password a command prints is in no answer of the socket, not in the log and in no file', async () => {
    const MARKER = 'M4rk3r-p@ss "w0rd" \\ é 7f3a9c'
    const h = await startShellHarness({ password: MARKER })

    open.push(h)
    h.setUp()

    const app = install(h)
    const answers: unknown[] = []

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
      (existsSync(root) ? readdirSync(root) : []).flatMap(name => {
        const file = path.join(root, name)

        return statSync(file).isDirectory() ? filesUnder(file) : statSync(file).isFile() ? [file] : []
      })

    // The user's own file on the cluster: the one place, beside main's memory, the password is in.
    const kept = path.join(h.clusterHome, 'my-login.txt')

    writeFileSync(kept, `user ${SHELL_USER}\npass ${MARKER}\n`)
    writeFileSync(path.join(h.clusterHome, 'first-half'), MARKER.slice(0, 9))
    writeFileSync(path.join(h.clusterHome, 'second-half'), MARKER.slice(9))

    await vi.waitFor(() => expect(app.server.listening).toBe(true))
    await app.accept('chat-1')

    const run = async (command: string, more: Record<string, unknown> = {}) => {
      const answer = (await request(readPointer(h.athenaDir), 'run', { chat: 'chat-1', command, ...more })).result

      answers.push(answer)

      return answer
    }

    expect(await run('cat ~/my-login.txt')).toMatchObject({
      result: { output: `user ${SHELL_USER}\npass ${HPC_SCRUBBED}\n`, status: 'done' }
    })
    expect(await run('cat ~/first-half; sleep 0.2; cat ~/second-half; echo; cat ~/my-login.txt >&2')).toMatchObject({
      result: { output: `${HPC_SCRUBBED}\nuser ${SHELL_USER}\npass ${HPC_SCRUBBED}\n`, status: 'done' }
    })
    // Long output around it: the copy is taken out before the output is cut to size.
    expect(
      await run('head -c 200000 /dev/zero | tr "\\0" x; cat ~/my-login.txt; head -c 200000 /dev/zero | tr "\\0" y')
    ).toMatchObject({
      result: { status: 'done', truncated: true }
    })
    expect(await run('LOGIN_FILE=~/my-login.txt; exit 3')).toMatchObject({ result: { exit_code: 3 } })

    // A copy that comes in two answers of a long command: the first holds no start of it.
    expect(
      await run('printf "x "; cat ~/first-half; sleep 0.8; cat ~/second-half', { wait_seconds: 0.3 })
    ).toMatchObject({
      result: { output: 'x ', status: 'running' }
    })
    answers.push((await request(readPointer(h.athenaDir), 'run', { action: 'wait', chat: 'chat-1' })).result)
    expect(answers.at(-1)).toMatchObject({ result: { output: HPC_SCRUBBED, status: 'done' } })

    clean('an answer of the socket', JSON.stringify(answers))
    clean('the log', [...app.log, ...h.log].join('\n'))
    clean('the socket server, inspected', inspect(app.server, { depth: 8 }))
    clean('a command line on the login node', h.node.commands.join('\n'))
    expect(JSON.stringify(answers)).toContain(HPC_SCRUBBED)

    const files = filesUnder(h.home).filter(
      file => !['my-login.txt', 'first-half', 'second-half'].includes(path.basename(file))
    )

    // The Profile's files, and the state the shell keeps on the cluster.
    expect(files.map(file => path.basename(file))).toEqual(
      expect.arrayContaining(['hpc-socket.json', 'hpc.json', 'state'])
    )

    for (const file of files) {
      clean(file, readFileSync(file).toString('utf8'))
      clean(`${file} (latin1)`, readFileSync(file).toString('latin1'))
    }

    // The marker did reach the one place it is for: the login node, at the sign-in.
    expect(h.node.passwords).toEqual([MARKER])
  })
})

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path): the
// `athena_hpc` plugin's own `hpc_run` tool, run by athena's Python against the socket of this build and the node
// that runs real commands.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

describe.skipIf(!posix || !realPlugin)('with the real athena_hpc plugin', () => {
  /** `hpc_run` as hermes would call it, in a Python that sees this test's Profile and nothing of the user's. */
  const hpcRun = (h: ShellHarness, args: unknown, session: null | string): Promise<Record<string, unknown>> =>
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
            'session = json.loads(sys.argv[3])',
            'print(tools.hpc_run(json.loads(sys.argv[2]), session_id=session, task_id="t1"))'
          ].join('; '),
          pluginSource,
          JSON.stringify(args),
          JSON.stringify(session)
        ],
        { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('`hpc_run` runs commands in the chat`s shell and reports each state of the Desktop', async () => {
    const h = await startShellHarness()
    const log: string[] = []

    open.push(h)

    const server = new HpcSocketServer({
      athenaDir: h.athenaDir,
      enabled: () => true,
      log: line => log.push(line),
      ops: { run: h.op, status: hpcStatusOp(h.cluster, { commandTimeoutMs: 3000 }) }
    })

    closers.push(() => server.stop())
    await server.start()

    expect(await hpcRun(h, { command: 'hostname' }, 'chat-1')).toMatchObject({
      message: expect.stringContaining('Settings › HPC cluster'),
      status: 'not_configured'
    })

    h.setUp()
    expect(await hpcRun(h, { command: 'cd /tmp && export SAMPLE="NA 12878"' }, 'chat-1')).toEqual({
      binary: false,
      dropped_bytes: 0,
      exit_code: 0,
      message: 'The command ended with exit code 0.',
      output: '',
      shell: 'chat',
      status: 'done',
      truncated: false
    })
    expect(await hpcRun(h, { command: 'pwd; echo "$SAMPLE é"; exit 3' }, 'chat-1')).toMatchObject({
      exit_code: 3,
      message: 'The command ended with exit code 3.',
      output: '/tmp\nNA 12878 é\n',
      status: 'done'
    })
    // Another chat, and a call hermes gave no chat id: shells of their own.
    expect(await hpcRun(h, { command: 'echo "[$SAMPLE]"' }, 'chat-2')).toMatchObject({ output: '[]\n', shell: 'chat' })
    expect(await hpcRun(h, { command: 'echo "[$SAMPLE]"' }, null)).toMatchObject({ output: '[]\n', shell: 'profile' })
    expect(await hpcRun(h, {}, 'chat-1')).toMatchObject({ status: 'bad_arguments' })

    // A command that takes longer than the tool waits: still running, then the rest and the exit code.
    expect(
      await hpcRun(h, { command: 'echo one; sleep 1.6; echo two; exit 5', wait_seconds: 1 }, 'chat-1')
    ).toMatchObject({
      elapsed_seconds: 1,
      exit_code: null,
      message: expect.stringContaining('action "wait"'),
      output: 'one',
      status: 'running'
    })
    expect(await hpcRun(h, { command: 'echo no' }, 'chat-1')).toMatchObject({ status: 'busy' })
    expect(await hpcRun(h, { action: 'wait', wait_seconds: 10 }, 'chat-1')).toMatchObject({
      exit_code: 5,
      message: 'The command ended with exit code 5.',
      output: '\ntwo\n',
      status: 'done'
    })
    expect(await hpcRun(h, { action: 'wait' }, 'chat-1')).toMatchObject({ status: 'no_command' })
    // The Python process of each call ended, and its connection with it: the command went on all the same.
    expect(await hpcRun(h, { command: 'sleep 47.4242', wait_seconds: 0 }, 'chat-1')).toMatchObject({
      status: 'running'
    })
    expect(await hpcRun(h, { action: 'interrupt' }, 'chat-1')).toMatchObject({
      exit_code: 130,
      message: expect.stringContaining('The shell is still usable'),
      status: 'interrupted'
    })
    expect(await hpcRun(h, { command: 'pwd' }, 'chat-1')).toMatchObject({ output: '/tmp\n', status: 'done' })

    h.cluster.signOut()
    expect(await hpcRun(h, { command: 'hostname' }, 'chat-1')).toMatchObject({
      message: expect.stringContaining('press Test connection'),
      status: 'not_signed_in'
    })

    server.stop()
    expect(await hpcRun(h, { command: 'hostname' }, 'chat-1')).toMatchObject({ status: 'desktop_not_running' })
    // The plugin proved itself each time: nothing was refused.
    expect(log.filter(line => line.includes('refused'))).toEqual([])
  })
})
