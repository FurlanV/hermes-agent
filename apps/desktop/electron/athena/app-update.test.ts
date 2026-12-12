// F27 slice 04: a running Athena asks the athena CLI every hour whether a newer build is served, keeps the answer,
// and sends it to every window. A check that does not reach the server keeps the last answer.
import { describe, expect, test, vi } from 'vitest'

import {
  appUpdateAllowed,
  type AppUpdateOptions,
  AthenaAppUpdate,
  CHECK_EVERY_MS,
  type CliResult,
  FIRST_CHECK_MS,
  installAthenaAppUpdate,
  parseCheck
} from './app-update'
import { APP_UPDATE_CHANNELS, type AppUpdateState, offeredVersion } from './app-update-types'

const ROOT = '/Users/me/Library/Application Support/Athena'
const CLI = `${ROOT}/tools/bin/athena`

const available = {
  status: 'available',
  message: 'Athena 0.2.0-alpha.13 is available (installed: 0.2.0-alpha.12)',
  installed: '0.2.0-alpha.12',
  version: '0.2.0-alpha.13',
  min_version: '0.2.0-alpha.1',
  notes: 'Faster HPC pages.\nA new About card.',
  installer: null
}

/** A fake clock and a timer queue the test advances by hand. */
function clock(start = 1_000_000) {
  let now = start
  const queue: { at: number; run: () => void; id: number }[] = []
  let ids = 0

  return {
    now: () => now,
    timers: {
      setTimeout: (run: () => void, ms: number) => {
        const id = ++ids
        queue.push({ at: now + ms, id, run })

        return id
      },
      clearTimeout: (handle: unknown) => {
        const index = queue.findIndex(entry => entry.id === handle)

        if (index >= 0) {
          queue.splice(index, 1)
        }
      }
    },
    /** Moves the clock on and runs every timer that fell due, in order. */
    async advance(ms: number) {
      const end = now + ms

      for (;;) {
        queue.sort((a, b) => a.at - b.at)
        const next = queue[0]

        if (!next || next.at > end) {
          break
        }

        queue.shift()
        now = next.at
        next.run()
        await vi.waitFor(() => undefined)
        await new Promise(resolve => setImmediate(resolve))
      }

      now = end
    },
    pending: () => queue.length,
    /** Jumps the clock without running timers (a sleep). */
    sleep(ms: number) {
      now += ms
    }
  }
}

function answer(doc: unknown, extra: Partial<CliResult> = {}): CliResult {
  return { code: 0, stderr: '', stdout: `${JSON.stringify(doc)}\n`, ...extra }
}

function updater(options: Partial<AppUpdateOptions> & { answers?: CliResult[] } = {}) {
  const answers = options.answers ?? [answer(available)]
  const calls: { args: string[]; env: Record<string, string | undefined>; file: string }[] = []
  const states: AppUpdateState[] = []
  const log: string[] = []

  const run = vi.fn(async (file: string, args: string[], env: Record<string, string | undefined>) => {
    calls.push({ args, env, file })

    return answers.length > 1 ? (answers.shift() as CliResult) : (answers[0] as CliResult)
  })

  const updates = new AthenaAppUpdate({
    env: { ATHENA_CLI: CLI, ATHENA_INSTALL_ROOT: ROOT, HERMES_HOME: `${ROOT}/profile`, PATH: '/usr/bin' },
    isExecutable: file => file === CLI,
    log: line => log.push(line),
    onChange: state => states.push(state),
    platform: 'darwin',
    readText: file => (file === `${ROOT}/VERSION` ? '0.2.0-alpha.12\n' : null),
    run,
    ...options
  })

  return { calls, log, run, states, updates }
}

describe('the update check in main', () => {
  test('knows the installed Athena build from VERSION before any check, and the system', () => {
    const { updates } = updater()

    expect(updates.state()).toMatchObject({
      checkedAt: null,
      installed: '0.2.0-alpha.12',
      platform: 'macos',
      status: null,
      supported: true
    })
  })

  test('runs `athena update check --json` with the app environment and keeps the answer', async () => {
    const { calls, updates } = updater({ now: () => 42 })

    const state = await updates.check()

    expect(calls).toHaveLength(1)
    expect(calls[0]?.file).toBe(CLI)
    expect(calls[0]?.args).toEqual(['update', 'check', '--json'])
    expect(calls[0]?.env.ATHENA_INSTALL_ROOT).toBe(ROOT)
    expect(state).toMatchObject({
      checkedAt: 42,
      checking: false,
      checkError: null,
      installed: '0.2.0-alpha.12',
      minVersion: '0.2.0-alpha.1',
      notes: 'Faster HPC pages.\nA new About card.',
      status: 'available',
      version: '0.2.0-alpha.13'
    })
    expect(offeredVersion(state)).toBe('0.2.0-alpha.13')
  })

  test('every window hears each change: checking, then the answer', async () => {
    const { states, updates } = updater()

    await updates.check()

    expect(states.map(state => [state.checking, state.status])).toEqual([
      [true, null],
      [false, 'available']
    ])
  })

  test('the first check runs a minute after start, then one every hour', async () => {
    const time = clock()
    const { calls, updates } = updater({ now: time.now, timers: time.timers })

    updates.start()
    await time.advance(FIRST_CHECK_MS - 1)
    expect(calls).toHaveLength(0)

    await time.advance(1)
    expect(calls).toHaveLength(1)

    await time.advance(CHECK_EVERY_MS - 1)
    expect(calls).toHaveLength(1)

    await time.advance(1)
    expect(calls).toHaveLength(2)

    await time.advance(CHECK_EVERY_MS * 3)
    expect(calls).toHaveLength(5)
    expect(time.pending()).toBe(1)
  })

  test('after a wake that follows an hour without a check, it checks once at once; after a short one it does not', async () => {
    const time = clock()
    const { calls, updates } = updater({ now: time.now, timers: time.timers })

    updates.start()
    await time.advance(FIRST_CHECK_MS)
    expect(calls).toHaveLength(1)

    time.sleep(10 * 60_000)
    updates.resumed()
    await vi.waitFor(() => undefined)
    expect(calls).toHaveLength(1)

    time.sleep(CHECK_EVERY_MS)
    updates.resumed()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    // One schedule is left, an hour on: the wake did not add a second one.
    expect(time.pending()).toBe(1)
  })

  test('a check that does not reach the server keeps the last answer, writes one line and says nothing', async () => {
    const { log, updates } = updater({
      answers: [
        answer(available),
        answer({ status: 'unreachable', message: 'the releases service did not answer (ConnectError)' })
      ],
      now: () => 7
    })

    await updates.check()
    const state = await updates.check()

    expect(state).toMatchObject({ checkError: null, checkedAt: 7, status: 'available', version: '0.2.0-alpha.13' })
    expect(log.at(-1)).toContain('unreachable')
    expect(log.at(-1)).toContain('keeping the last answer')
  })

  test('a check the user asked for says why it failed; the next check that reaches the server clears it', async () => {
    const { updates } = updater({
      answers: [
        answer({ status: 'unreachable', message: 'the releases service did not answer (ConnectError)' }),
        answer({ ...available, status: 'up_to_date', version: '0.2.0-alpha.12' })
      ]
    })

    expect((await updates.check({ asked: true })).checkError).toBe(
      'the releases service did not answer (ConnectError)'
    )
    expect(await updates.check()).toMatchObject({ checkError: null, status: 'up_to_date' })
  })

  test('a CLI that answers nothing usable, or fails, keeps the state and nothing throws', async () => {
    const { updates } = updater({
      answers: [{ code: 1, stderr: 'Traceback: boom', stdout: 'not json' }]
    })

    const state = await updates.check({ asked: true })

    expect(state).toMatchObject({ checking: false, status: null })
    expect(state.checkError).toBe('Traceback: boom')
  })

  test('a check started while one runs joins it', async () => {
    const { calls, updates } = updater()

    await Promise.all([updates.check(), updates.check()])

    expect(calls).toHaveLength(1)
  })

  test('in a dev checkout (no install root) there is nothing to compare: no check, no schedule', async () => {
    const time = clock()
    const { calls, updates } = updater({ env: { ATHENA_CLI: CLI, PATH: '/usr/bin' }, timers: time.timers })

    updates.start()

    expect(updates.state()).toMatchObject({ installed: null, status: 'not_installed', supported: false })
    expect(await updates.check({ asked: true })).toMatchObject({ status: 'not_installed' })
    expect(calls).toHaveLength(0)
    expect(time.pending()).toBe(0)
  })

  test('with no athena CLI it is not supported and nothing throws', async () => {
    const { calls, updates } = updater({ env: { ATHENA_INSTALL_ROOT: ROOT, PATH: '/nowhere' }, isExecutable: () => false })

    expect(updates.state().supported).toBe(false)
    expect(await updates.check()).toMatchObject({ supported: false })
    expect(calls).toHaveLength(0)
  })

  test('a scheduled check does not run while the row is off, and the schedule goes on', async () => {
    const time = clock()
    let on = false
    const { calls, updates } = updater({ enabled: () => on, now: time.now, timers: time.timers })

    updates.start()
    await time.advance(FIRST_CHECK_MS + CHECK_EVERY_MS)
    expect(calls).toHaveLength(0)

    on = true
    await time.advance(CHECK_EVERY_MS)
    expect(calls).toHaveLength(1)
  })

  test('parseCheck takes the last JSON line with a known status', () => {
    expect(parseCheck('warning: something\n{"status":"up_to_date","message":"ok"}\n')).toMatchObject({
      status: 'up_to_date'
    })
    expect(parseCheck('{"status":"nonsense"}')).toBeNull()
    expect(parseCheck('')).toBeNull()
  })
})

describe('installing the update check in main', () => {
  function windows() {
    const sent: { channel: string; state: unknown }[] = []

    const webContents = {
      isDestroyed: () => false,
      mainFrame: { id: 'main' },
      send: (channel: string, state: unknown) => sent.push({ channel, state })
    }

    const window = { isDestroyed: () => false, webContents }

    return { event: { sender: webContents, senderFrame: webContents.mainFrame }, sent, window }
  }

  function install(config: unknown, variant = 'athena') {
    const handlers = new Map<string, (event?: unknown, payload?: unknown) => unknown>()
    const { event, sent, window } = windows()

    const updates = installAthenaAppUpdate({
      allWindows: () => [window as never],
      clientConfig: () => ({ snapshot: () => ({ config, variant }) as never }),
      env: { ATHENA_CLI: CLI, ATHENA_INSTALL_ROOT: ROOT, PATH: '/usr/bin' },
      ipcMain: { handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never,
      log: () => undefined,
      platform: 'darwin'
    })

    updates.stop()

    return { event, handlers, sent, updates }
  }

  test('registers the status and check channels, and sends each change to the windows', async () => {
    const { event, handlers, sent } = install({})

    expect([...handlers.keys()]).toEqual([APP_UPDATE_CHANNELS.status, APP_UPDATE_CHANNELS.check])
    expect(handlers.get(APP_UPDATE_CHANNELS.status)?.(event)).toMatchObject({ installed: null, supported: false })
    expect(sent).toEqual([])
  })

  test('with row F27 off, or in a stock build, the channels refuse', () => {
    const off = install({ features: { F27: 'off' } })
    const stock = install({}, 'stock')

    expect(() => off.handlers.get(APP_UPDATE_CHANNELS.status)?.(off.event)).toThrow(/refused_by_policy/)
    expect(() => stock.handlers.get(APP_UPDATE_CHANNELS.check)?.(stock.event)).toThrow(/refused_by_policy/)
  })

  test('a call from outside the main frame of an app window is refused', () => {
    const { handlers } = install({})

    expect(() => handlers.get(APP_UPDATE_CHANNELS.status)?.({ sender: {}, senderFrame: {} })).toThrow(
      /refused_by_policy/
    )
  })

  test('appUpdateAllowed follows the row, and is false with no client config', () => {
    expect(appUpdateAllowed(() => ({ snapshot: () => ({ config: {}, variant: 'athena' }) as never }))).toBe(true)
    expect(
      appUpdateAllowed(() => ({ snapshot: () => ({ config: { features: { F27: 'off' } }, variant: 'athena' }) as never }))
    ).toBe(false)
    expect(appUpdateAllowed(() => null)).toBe(false)
  })
})
