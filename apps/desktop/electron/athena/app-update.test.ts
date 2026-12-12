// F27 slice 04: a running Athena asks the athena CLI every hour whether a newer build is served, keeps the answer,
// and sends it to every window. A check that does not reach the server keeps the last answer.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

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
import type { DownloadResult, StartDownload } from './app-update-download'
import { APP_UPDATE_CHANNELS, type AppUpdateState, downloadPercent, offeredVersion } from './app-update-types'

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

  test('registers the status, check, download and cancel channels, and sends each change to the windows', async () => {
    const { event, handlers, sent } = install({})

    expect([...handlers.keys()]).toEqual([
      APP_UPDATE_CHANNELS.status,
      APP_UPDATE_CHANNELS.check,
      APP_UPDATE_CHANNELS.download,
      APP_UPDATE_CHANNELS.cancel,
      APP_UPDATE_CHANNELS.apply
    ])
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

// ── F27 slice 07: the download ──────────────────────────────────────────────

describe('the payload download in main', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { force: true, recursive: true })
    }
  })

  function realRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'athena-f27-'))

    roots.push(root)
    writeFileSync(path.join(root, 'VERSION'), '0.2.0-alpha.12\n')

    return root
  }

  /** A stand-in for the CLI's download the test drives by hand. */
  function fakeDownloads() {
    const started: {
      args: string[]
      cancel: ReturnType<typeof vi.fn>
      finish: (result: DownloadResult) => void
      progress: (bytes: number, total: null | number) => void
    }[] = []

    const start: StartDownload = (_file, args, _env, onProgress) => {
      let finish: (result: DownloadResult) => void = () => undefined

      const done = new Promise<DownloadResult>(resolve => {
        finish = resolve
      })

      const cancel = vi.fn(() => finish({ error: 'cancelled', message: 'cancelled', ok: false }))

      started.push({ args, cancel, finish, progress: (bytes, total) => onProgress({ bytes, total }) })

      return { cancel, done }
    }

    return { start, started }
  }

  function downloader(root: string, answers: CliResult[] = [answer(available)], platform: NodeJS.Platform = 'darwin') {
    const downloads = fakeDownloads()
    const states: AppUpdateState[] = []

    const updates = new AthenaAppUpdate({
      env: { ATHENA_CLI: CLI, ATHENA_INSTALL_ROOT: root, PATH: '/usr/bin' },
      isExecutable: file => file === CLI,
      log: () => undefined,
      onChange: state => states.push(state),
      platform,
      run: async () => (answers.length > 1 ? (answers.shift() as CliResult) : (answers[0] as CliResult)),
      startDownload: downloads.start
    })

    return { downloads, states, updates }
  }

  const settle = () => new Promise(resolve => setImmediate(resolve))
  const cacheOf = (root: string) => path.join(root, 'desktop', 'update-cache')

  test('downloads the offered build into <root>/desktop/update-cache/<version> with the CLI, showing progress', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    expect(updates.download().download).toEqual({ bytes: 0, phase: 'downloading', total: null, version: '0.2.0-alpha.13' })

    const dir = path.join(cacheOf(root), '0.2.0-alpha.13')

    expect(downloads.started[0]?.args).toEqual(['update', 'fetch', '--payload', '--to', dir, '--json', '--progress'])
    expect(existsSync(dir)).toBe(true)

    downloads.started[0]?.progress(42, 100)
    expect(updates.state().download).toEqual({ bytes: 42, phase: 'downloading', total: 100, version: '0.2.0-alpha.13' })
    expect(downloadPercent(updates.state().download)).toBe(42)

    downloads.started[0]?.finish({ ok: true, path: path.join(dir, 'payload.tar.gz'), version: '0.2.0-alpha.13' })
    await settle()
    expect(updates.state().download).toEqual({
      payload: path.join(dir, 'payload.tar.gz'),
      phase: 'ready',
      version: '0.2.0-alpha.13'
    })
  })

  test('a second "Download update" while one runs starts nothing', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    updates.download()
    updates.download()

    expect(downloads.started).toHaveLength(1)
  })

  test('cancel ends the download and removes the partial file', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    updates.download()

    const part = path.join(cacheOf(root), '0.2.0-alpha.13', '.payload.tar.gz.part')

    writeFileSync(part, 'half')
    expect(updates.cancel().download).toEqual({ phase: 'idle' })
    expect(downloads.started[0]?.cancel).toHaveBeenCalled()
    await settle()
    expect(existsSync(part)).toBe(false)
  })

  test('a failed download says why, removes the partial file, and can be tried again', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    updates.download()

    const part = path.join(cacheOf(root), '0.2.0-alpha.13', '.payload.tar.gz.part')

    writeFileSync(part, 'half')
    downloads.started[0]?.finish({ error: 'mismatch', message: 'the downloaded file does not match', ok: false })
    await settle()

    expect(updates.state().download).toEqual({
      message: 'the downloaded file does not match',
      phase: 'failed',
      version: '0.2.0-alpha.13'
    })
    expect(existsSync(part)).toBe(false)

    updates.download()
    expect(downloads.started).toHaveLength(2)
    expect(updates.state().download.phase).toBe('downloading')
  })

  test('a release with no payload for this system is ready at once, with nothing to point to', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    updates.download()
    downloads.started[0]?.finish({ error: 'no_payload', message: 'no payload', ok: false })
    await settle()

    expect(updates.state().download).toEqual({ payload: null, phase: 'ready', version: '0.2.0-alpha.13' })
  })

  test('a newer build found by a later check drops the older download and its folder: "available" again', async () => {
    const root = realRoot()
    const newer = answer({ ...available, notes: 'Newer.', version: '0.2.0-alpha.14' })
    const { downloads, updates } = downloader(root, [answer(available), newer])

    await updates.check()
    updates.download()

    const dir = path.join(cacheOf(root), '0.2.0-alpha.13')

    writeFileSync(path.join(dir, 'payload.tar.gz'), 'x')
    downloads.started[0]?.finish({ ok: true, path: path.join(dir, 'payload.tar.gz'), version: '0.2.0-alpha.13' })
    await settle()
    expect(updates.state().download.phase).toBe('ready')

    const state = await updates.check()

    expect(state).toMatchObject({ download: { phase: 'idle' }, version: '0.2.0-alpha.14' })
    expect(existsSync(dir)).toBe(false)
  })

  test('a newer build found while downloading ends that download', async () => {
    const root = realRoot()
    const newer = answer({ ...available, version: '0.2.0-alpha.14' })
    const { downloads, updates } = downloader(root, [answer(available), newer])

    await updates.check()
    updates.download()
    await updates.check()

    expect(downloads.started[0]?.cancel).toHaveBeenCalled()
    expect(updates.state().download).toEqual({ phase: 'idle' })
  })

  test('up to date after an update: the cache is emptied', async () => {
    const root = realRoot()
    const old = path.join(cacheOf(root), '0.2.0-alpha.12')

    mkdirSync(old, { recursive: true })
    writeFileSync(path.join(old, 'payload.tar.gz'), 'x')

    const { updates } = downloader(root, [answer({ ...available, status: 'up_to_date', version: '0.2.0-alpha.12' })])

    await updates.check()
    expect(existsSync(old)).toBe(false)
  })

  test('a payload a finished download left for the offered build is ready at the first check', async () => {
    const root = realRoot()
    const dir = path.join(cacheOf(root), '0.2.0-alpha.13')

    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'payload.tar.gz'), 'x')

    const { updates } = downloader(root)

    expect((await updates.check()).download).toEqual({
      payload: path.join(dir, 'payload.tar.gz'),
      phase: 'ready',
      version: '0.2.0-alpha.13'
    })
  })

  test('at start, partial files are removed, whatever version they were for', () => {
    const root = realRoot()
    const dir = path.join(cacheOf(root), '0.2.0-alpha.13')

    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, '.payload.tar.gz.part'), 'half')

    const time = clock()

    const updates = new AthenaAppUpdate({
      env: { ATHENA_CLI: CLI, ATHENA_INSTALL_ROOT: root, PATH: '/usr/bin' },
      isExecutable: file => file === CLI,
      log: () => undefined,
      platform: 'darwin',
      timers: time.timers
    })

    updates.start()
    expect(existsSync(path.join(dir, '.payload.tar.gz.part'))).toBe(false)
    updates.stop()
  })

  test('stop (the app quits) ends a download that runs', async () => {
    const root = realRoot()
    const { downloads, updates } = downloader(root)

    await updates.check()
    updates.download()
    updates.stop()

    expect(downloads.started[0]?.cancel).toHaveBeenCalled()
  })

  test('nothing is downloaded on Linux, with nothing offered, or when not supported', async () => {
    const root = realRoot()
    const linux = downloader(root, [answer(available)], 'linux')

    await linux.updates.check()
    expect(linux.updates.download().download).toEqual({ phase: 'idle' })
    expect(linux.downloads.started).toHaveLength(0)

    const upToDate = downloader(root, [answer({ ...available, status: 'up_to_date' })])

    await upToDate.updates.check()
    expect(upToDate.updates.download().download).toEqual({ phase: 'idle' })
    expect(upToDate.downloads.started).toHaveLength(0)
  })
})
