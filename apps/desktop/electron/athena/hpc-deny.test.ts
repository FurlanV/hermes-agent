// F19 slice 21: the deny list from end to end, behind the local socket in main (feature row F19). The requests
// here are written straight to the socket, with no plugin: the check is main's. `sudo`, `scancel` of another user
// and a write to `.bashrc` are refused with the rule named, nothing reaches the login node for them, and each is a
// line in `policy-decisions.jsonl`; the user's own `squeue` and `scancel`, reading a shell startup file and a
// command the rules do not know run; a program the signed client config names is refused once the config says so,
// with no restart, and no config takes a built-in entry off; and a session's environment setup passes the same
// check. The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts).
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { hpcDeniedCommands } from './hpc-cluster-config'
import { HPC_MAX_DENIED_COMMANDS, hpcRefusalMessage } from './hpc-deny-list'
import { hpcRefusalRecorder } from './hpc-refusal-record'
import { realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { POLICY_DECISIONS_FILE } from './policy-decisions'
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

/** The socket as main installs it over the harness's cluster. `hpc` is the config's section, which a test changes. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const hpc: Record<string, unknown> = { login_host: '127.0.0.1', login_port: h.node.port }

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on' },
    hpc,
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
    // Each call reads the config as it is now: what a config sync brings.
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config: { ...config, hpc: { ...hpc } } }) }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  const pointer = () => readPointer(h.athenaDir)

  const run = async (command: string, chat = 'chat-1') =>
    ((await request(pointer(), 'run', { chat, command })).result as { result: Record<string, unknown> }).result

  /** The lines of the policy-decisions file. */
  const decisions = (): Record<string, unknown>[] => {
    const file = path.join(h.athenaDir, POLICY_DECISIONS_FILE)

    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
  }

  return { decisions, h, hpc, pointer, run, window }
}

describe.skipIf(!posix)('the deny list on the socket in main', () => {
  test('sudo, scancel of another user and a write to .bashrc are refused with the rule named, and recorded', async () => {
    const { decisions, h, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    const sent = h.node.commands.length

    expect(await run('sudo touch ~/as-root.txt')).toEqual({
      code: 'denied_program',
      message: hpcRefusalMessage({ code: 'denied_program', program: 'sudo', subject: 'sudo' }),
      program: 'sudo',
      status: 'refused'
    })
    expect(await run('echo before > ~/ran.txt; scancel -u someoneelse')).toMatchObject({
      code: 'other_user',
      program: 'scancel',
      status: 'refused'
    })
    expect(await run('echo "export PATH=/x:$PATH" >> ~/.bashrc')).toMatchObject({
      code: 'shell_config_write',
      message: expect.stringContaining('".bashrc"'),
      program: 'echo',
      status: 'refused'
    })

    // Nothing of a refused command ran, not even its first part: nothing was sent to the login node.
    expect(h.node.commands.length).toBe(sent)
    expect(existsSync(path.join(h.clusterHome, 'ran.txt'))).toBe(false)
    expect(existsSync(path.join(h.clusterHome, '.bashrc'))).toBe(false)

    // Each is a policy decision, where the Guard's refusals are: the tool and the rule, never the command.
    expect(decisions()).toEqual([
      expect.objectContaining({ id: 'hpc_run', target: 'denied_program:sudo' }),
      expect.objectContaining({ id: 'hpc_run', target: 'other_user:scancel' }),
      expect.objectContaining({ id: 'hpc_run', target: 'shell_config_write:.bashrc' })
    ])
    expect(decisions()[0]).toEqual({
      action: 'refused',
      id: 'hpc_run',
      kind: 'tool',
      mode: 'enforce',
      source: 'desktop',
      surface: 'hpc',
      target: 'denied_program:sudo',
      ts: expect.stringMatching(/^\d{4}-\d\d-\d\dT/)
    })
    expect(JSON.stringify(decisions())).not.toMatch(/someoneelse|as-root|PATH/)
    expect(statSync(path.join(h.athenaDir, POLICY_DECISIONS_FILE)).mode & 0o777).toBe(0o600)
  })

  test('a refused command is refused before anything else is asked: with no session, and for a chat nobody named', async () => {
    const { h, pointer, run } = await install()

    expect(await run('sudo ls', 'no-session')).toMatchObject({ program: 'sudo', status: 'refused' })
    expect((await request(pointer(), 'run', { command: 'su -' })).result).toMatchObject({
      ok: true,
      result: { code: 'denied_program', program: 'su', status: 'refused' }
    })
    expect(await run('ls', 'no-session')).toMatchObject({ status: 'session_required' })
    expect(h.node.commands).toEqual([])
  })

  test('the user`s own squeue and scancel, reading a shell startup file, and a command the rules do not know run', async () => {
    const { decisions, h, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    // The node has no Slurm: the commands ran, and bash answered that it does not know them (127).
    for (const command of [
      'squeue',
      `squeue -u ${SHELL_USER}`,
      'squeue -u $USER',
      'scancel 123456',
      `scancel -u ${SHELL_USER}`
    ]) {
      expect(await run(command)).toMatchObject({ exit_code: 127, status: 'done' })
    }

    expect(
      await run('echo "alias ll=ls" > ~/startup.txt; cp ~/startup.txt ~/.bashrc.copy; cat ~/.bashrc.copy')
    ).toMatchObject({
      exit_code: 0,
      output: 'alias ll=ls\n',
      status: 'done'
    })
    expect(await run('cat ~/.bash_profile; grep -c . ~/.bash_profile > /dev/null; echo read')).toMatchObject({
      output: expect.stringContaining('read'),
      status: 'done'
    })
    expect(await run('frobnicate --all 2>/dev/null; echo sudo; echo "it ran" > ~/unknown.txt')).toMatchObject({
      exit_code: 0,
      output: 'sudo\n',
      status: 'done'
    })
    expect(readFileSync(path.join(h.clusterHome, 'unknown.txt'), 'utf8')).toBe('it ran\n')
    expect(decisions()).toEqual([])
  })

  test('a program the signed client config names is refused once the config says so, with no restart', async () => {
    const { decisions, hpc, pointer, run, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' })

    // Before the config names it, it is a command like any other.
    expect(await run('sbcast a b')).toMatchObject({ exit_code: 127, status: 'done' })

    hpc.denied_commands = ['sbcast', 'not a program', '/bin/ls']

    for (const command of ['sbcast a b', 'ls | sbcast a b', 'ls; sbcast a b', 'true && sbcast a b']) {
      expect(await run(command)).toMatchObject({
        code: 'denied_by_admin',
        message: expect.stringContaining('administrator'),
        program: 'sbcast',
        status: 'refused'
      })
    }

    // An entry that is not a program's name refuses nothing.
    expect(await run('ls > /dev/null')).toMatchObject({ exit_code: 0, status: 'done' })
    // The same decision is one line.
    expect(decisions()).toEqual([expect.objectContaining({ id: 'hpc_run', target: 'denied_by_admin:sbcast' })])

    // The list empty or gone: the built-in list is what it was. No value takes an entry off it.
    for (const list of [[], undefined, ['!sudo'], 'none', { sudo: false }]) {
      hpc.denied_commands = list
      expect(await run('sbcast a b')).toMatchObject({ exit_code: 127, status: 'done' })
      expect(await run('sudo ls')).toMatchObject({ code: 'denied_program', status: 'refused' })
      expect(await run('echo x >> ~/.profile')).toMatchObject({ code: 'shell_config_write', status: 'refused' })
    }
  })

  test('a session`s environment setup passes the same check, from the agent and from the dialog', async () => {
    const { decisions, h, hpc, pointer, window } = await install()

    hpc.denied_commands = ['sbcast']

    // From the agent: nothing is shown to the user.
    for (const setup of ['module load R; sudo ls', 'echo "module load R" >> ~/.bashrc', 'sbcast a b']) {
      expect((await request(pointer(), 'session', { chat: 'c', environment_setup: setup })).result).toMatchObject({
        result: { problems: { environment_setup: 'not_allowed' }, status: 'invalid' }
      })
    }

    expect(window.requests()).toEqual([])

    // From the dialog: the request stays open and says what is wrong; a setup without the command is accepted.
    const asked = request(pointer(), 'session', { chat: 'c', environment_setup: 'export A=1' })
    const shown = await waitForRequest(window)

    expect(
      window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, environmentSetup: 'su - other' } })
    ).toEqual({ ok: false, problems: { environmentSetup: 'not_allowed' } })
    expect(window.requests()).toHaveLength(1)
    expect(window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    expect((await asked).result).toMatchObject({ result: { environment: 'applied', status: 'accepted' } })

    expect(decisions().map(line => [line.id, line.target])).toEqual([
      ['hpc_session', 'denied_program:sudo'],
      ['hpc_session', 'shell_config_write:.bashrc'],
      ['hpc_session', 'denied_by_admin:sbcast'],
      ['hpc_session', 'denied_program:su']
    ])
    expect(existsSync(path.join(h.clusterHome, '.bashrc'))).toBe(false)
  })
})

describe('the programs the signed client config adds', () => {
  const read = (hpc: unknown) => hpcDeniedCommands({ config: { ...bundled, hpc } })

  test('are read from the snapshot: bare program names, each once', () => {
    expect(read({ denied_commands: ['sbcast', 'scontrol', 'g++', 'run.sh', 'sbcast'] })).toEqual([
      'sbcast',
      'scontrol',
      'g++',
      'run.sh'
    ])
  })

  test('none with no snapshot, no section, no list, or the bundled default', () => {
    expect(hpcDeniedCommands(null)).toEqual([])
    expect(hpcDeniedCommands({ config: bundled })).toEqual([])
    expect((bundled.hpc as Record<string, unknown>).denied_commands).toBeUndefined()

    for (const hpc of [undefined, null, 'x', [], {}, { denied_commands: null }, { denied_commands: 'sudo' }]) {
      expect(read(hpc)).toEqual([])
    }
  })

  test('what is not a program`s name is dropped, and so is everything past the limit', () => {
    expect(
      read({
        denied_commands: ['/bin/rm', 'rm -rf', 'r*', '', '-x', 'a;b', '$(ls)', 5, null, ['rm'], 'a'.repeat(65), 'ok']
      })
    ).toEqual(['ok'])

    const many = Array.from({ length: 200 }, (_value, index) => `p${index}`)

    expect(read({ denied_commands: many })).toEqual(many.slice(0, HPC_MAX_DENIED_COMMANDS))
  })
})

describe('where a refusal is recorded', () => {
  test('the same decision is written once in ten minutes; another rule, tool or subject is a line of its own', async () => {
    const h = await startShellHarness()

    open.push(h)

    let now = Date.parse('2026-12-05T12:00:00Z')
    const record = hpcRefusalRecorder({ athenaDir: h.athenaDir, now: () => now })
    const sudo = { code: 'denied_program', program: 'sudo', subject: 'sudo' } as const

    const lines = () =>
      readFileSync(path.join(h.athenaDir, POLICY_DECISIONS_FILE), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { id: string; target: string; ts: string })

    record('hpc_run', sudo)
    record('hpc_run', sudo)
    now += 9 * 60_000
    record('hpc_run', sudo)
    record('hpc_run', { code: 'denied_program', program: 'su', subject: 'su' })
    record('hpc_session', sudo)
    record('hpc_run', { code: 'shell_config_write', program: null, subject: '.profile' })
    now += 2 * 60_000
    record('hpc_run', sudo)

    expect(lines().map(line => [line.id, line.target])).toEqual([
      ['hpc_run', 'denied_program:sudo'],
      ['hpc_run', 'denied_program:su'],
      ['hpc_session', 'denied_program:sudo'],
      ['hpc_run', 'shell_config_write:.profile'],
      ['hpc_run', 'denied_program:sudo']
    ])
    expect(lines()[0]!.ts).toBe('2026-12-05T12:00:00.000Z')
  })
})
