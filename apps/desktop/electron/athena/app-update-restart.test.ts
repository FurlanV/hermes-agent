// F27 slice 08: "Restart to update" checks once more, starts the launcher's update mode detached (with the downloaded
// payload), and quits the app the way upstream's update hand-off does. Anything that goes wrong before the quit
// leaves the app as it was and says why. The CLI and the launcher are stand-ins.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { AthenaAppUpdate, type CliResult } from './app-update'
import { startLauncher } from './app-update-restart'
import type { HandoffCommand } from './launcher-handoff'
import { updateLauncherCommand } from './launcher-handoff'

const CLI = '/root/tools/bin/athena'

const available = {
  installed: '0.2.0-alpha.12',
  message: 'Athena 0.2.0-alpha.13 is available',
  min_version: '0.2.0-alpha.1',
  notes: 'Notes.',
  status: 'available',
  version: '0.2.0-alpha.13'
}

const answer = (doc: unknown): CliResult => ({ code: 0, stderr: '', stdout: `${JSON.stringify(doc)}\n` })

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true })
  }
})

/** An install root holding a finished download of 0.2.0-alpha.13. */
function rootWithPayload(): { payload: string; root: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'athena-f27-restart-'))
  const dir = path.join(root, 'desktop', 'update-cache', '0.2.0-alpha.13')

  roots.push(root)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(root, 'VERSION'), '0.2.0-alpha.12\n')
  writeFileSync(path.join(dir, 'athena-payload.tar.gz'), 'payload')

  return { payload: path.join(dir, 'athena-payload.tar.gz'), root }
}

function restarter(root: string, answers: CliResult[], options: { launcher?: HandoffCommand | null; start?: () => Promise<void> } = {}) {
  const quit = vi.fn()
  const started: HandoffCommand[] = []

  const command = vi.fn((_root: string, payload: null | string) =>
    options.launcher === null
      ? null
      : (options.launcher ?? { args: ['launcher', '--update', ...(payload ? ['--payload', payload] : [])], command: '/bin/bash', env: {}, logFile: null, noteFile: null, pidFile: null })
  )

  const updates = new AthenaAppUpdate({
    env: { ATHENA_CLI: CLI, ATHENA_INSTALL_ROOT: root, PATH: '/usr/bin' },
    isExecutable: file => file === CLI,
    launcherCommand: command,
    log: () => undefined,
    platform: 'darwin',
    quitForUpdate: quit,
    run: async () => (answers.length > 1 ? (answers.shift() as CliResult) : (answers[0] as CliResult)),
    startLauncher: async run => {
      started.push(run)
      await options.start?.()
    }
  })

  return { command, quit, started, updates }
}

describe('restart to update in main', () => {
  test('checks once more, starts the update mode with the downloaded payload, then quits', async () => {
    const { payload, root } = rootWithPayload()
    const { command, quit, started, updates } = restarter(root, [answer(available)])

    expect((await updates.check()).download).toMatchObject({ payload, phase: 'ready' })

    const state = await updates.restart()

    expect(command).toHaveBeenCalledWith(root, payload)
    expect(started[0]?.args).toEqual(['launcher', '--update', '--payload', payload])
    expect(quit).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ restartError: null, restarting: true })
  })

  test('with no download ready it does nothing', async () => {
    const { root } = rootWithPayload()

    rmSync(path.join(root, 'desktop'), { force: true, recursive: true })

    const { quit, started, updates } = restarter(root, [answer(available)])

    await updates.check()
    await updates.restart()

    expect(started).toHaveLength(0)
    expect(quit).not.toHaveBeenCalled()
  })

  test('a newer build found by the check stops it: nothing quits, and the item is "available" for the new build', async () => {
    const { root } = rootWithPayload()
    const { quit, started, updates } = restarter(root, [answer(available), answer({ ...available, version: '0.2.0-alpha.14' })])

    await updates.check()
    const state = await updates.restart()

    expect(started).toHaveLength(0)
    expect(quit).not.toHaveBeenCalled()
    expect(state).toMatchObject({ download: { phase: 'idle' }, restarting: false, version: '0.2.0-alpha.14' })
  })

  test('a server that does not answer stops it and says so', async () => {
    const { root } = rootWithPayload()

    const { quit, started, updates } = restarter(root, [
      answer(available),
      answer({ message: 'the releases service did not answer (ConnectError)', status: 'unreachable' })
    ])

    await updates.check()
    const state = await updates.restart()

    expect(started).toHaveLength(0)
    expect(quit).not.toHaveBeenCalled()
    expect(state.restartError).toContain('could not reach the update server')
    expect(state.download.phase).toBe('ready')
  })

  test('a launcher that cannot be started leaves the app as it was and says why', async () => {
    const { root } = rootWithPayload()

    const { quit, updates } = restarter(root, [answer(available)], {
      start: () => Promise.reject(new Error('spawn /bin/bash ENOENT'))
    })

    await updates.check()
    const state = await updates.restart()

    expect(quit).not.toHaveBeenCalled()
    expect(state).toMatchObject({ restarting: false })
    expect(state.restartError).toContain('spawn /bin/bash ENOENT')
  })

  test('no update mode on this system (no command) leaves the app as it was and says so', async () => {
    const { root } = rootWithPayload()
    const { quit, updates } = restarter(root, [answer(available)], { launcher: null })

    await updates.check()
    const state = await updates.restart()

    expect(quit).not.toHaveBeenCalled()
    expect(state.restartError).toContain('cannot update Athena from the app')
  })

  test('a release with no payload restarts with no --payload', async () => {
    const { root } = rootWithPayload()

    rmSync(path.join(root, 'desktop'), { force: true, recursive: true })

    const { started, updates } = restarter(root, [answer(available)])
    const internal = updates as unknown as { current: { download: unknown } }

    await updates.check()
    internal.current.download = { payload: null, phase: 'ready', version: '0.2.0-alpha.13' }
    await updates.restart()

    expect(started[0]?.args).toEqual(['launcher', '--update'])
  })
})

describe('the update-mode launcher command', () => {
  const ROOT = '/Users/me/Library/Application Support/Athena'
  const env = { HOME: '/Users/me', LANG: 'en_CA.UTF-8', OPENAI_API_KEY: 'sk-secret', USER: 'me' }

  test('macOS: the install\'s launcher with --update and the payload, its basic environment and its logs', () => {
    const run = updateLauncherCommand(ROOT, 'darwin', env, `${ROOT}/desktop/update-cache/v/p.tar.gz`, () => true)

    expect(run).toEqual({
      args: [`${ROOT}/share/athena-desktop.sh`, '--update', '--payload', `${ROOT}/desktop/update-cache/v/p.tar.gz`],
      command: '/bin/bash',
      env: { ATHENA_INSTALL_ROOT: ROOT, HOME: '/Users/me', LANG: 'en_CA.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', USER: 'me' },
      logFile: `${ROOT}/logs/desktop.log`,
      noteFile: `${ROOT}/logs/athena-icon.log`,
      pidFile: `${ROOT}/desktop/launcher.pid`
    })
  })

  test('macOS with no payload: --update alone', () => {
    expect(updateLauncherCommand(ROOT, 'darwin', env, null, () => true)?.args).toEqual([
      `${ROOT}/share/athena-desktop.sh`,
      '--update'
    ])
  })

  test('Windows: the Start Menu shortcut\'s command with -Update and the payload, the app\'s environment, no log file', () => {
    const WIN = 'C:\\Users\\me\\AppData\\Local\\Athena'
    const payload = `${WIN}\\desktop\\update-cache\\v\\athena-payload-v-windows-x64.zip`
    const run = updateLauncherCommand(WIN, 'win32', { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me' }, payload, () => true)

    expect(run).toEqual({
      args: [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        `${WIN}\\share\\athena-desktop.ps1`,
        '-Update',
        '-Payload',
        payload
      ],
      command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      env: { ATHENA_INSTALL_ROOT: WIN, SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me' },
      logFile: null,
      noteFile: null,
      pidFile: null
    })
    expect(updateLauncherCommand(WIN, 'win32', {}, null, () => true)?.args.slice(-1)).toEqual(['-Update'])
    expect(updateLauncherCommand(WIN, 'win32', {}, null, () => false)).toBeNull()
  })

  test('no launcher in the install, or Linux: none', () => {
    expect(updateLauncherCommand(ROOT, 'darwin', env, null, () => false)).toBeNull()
    expect(updateLauncherCommand('/home/me/.local/share/athena', 'linux', env, null, () => true)).toBeNull()
  })
})

describe('starting the launcher detached', () => {
  test('it outlives the call, writes to the launcher log, and the promise settles once it started', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'athena-f27-spawn-'))
    const log = path.join(root, 'logs', 'desktop.log')
    const marker = path.join(root, 'ran')

    roots.push(root)

    await startLauncher({
      args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); console.log('launcher ran')`],
      command: process.execPath,
      env: { PATH: process.env.PATH ?? '' },
      logFile: log,
      noteFile: null,
      pidFile: null
    })

    await vi.waitFor(() => expect(existsSync(marker)).toBe(true))
    await vi.waitFor(() => expect(readFileSync(log, 'utf8')).toContain('launcher ran'))
  })

  test('a command that cannot start rejects', async () => {
    await expect(
      startLauncher({ args: [], command: '/nonexistent/launcher', env: {}, logFile: null, noteFile: null, pidFile: null })
    ).rejects.toThrow()
  })
})
