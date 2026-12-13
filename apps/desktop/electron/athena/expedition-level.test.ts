// F28 slice 15: the role's level, checked in main. Each socket operation and each window channel declares the level
// it needs; a role at `read` is refused what needs `full`, in the socket's `admit` and in the window's channel guard,
// even for a program that speaks the socket itself. A refusal answers a fixed text that says an administrator sets
// the level, and is written to `policy-decisions.jsonl` with surface `expedition`, once per ten minutes for the same
// decision, never with the key. A config sync that changes the level takes effect with no restart.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), with a stand-in operation
// declared `full` (no tool needs `full` yet); the workbench is the stand-in on loopback.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { expeditionWindowChannel } from './expedition'
import {
  EXPEDITION_CHANNEL_LEVELS,
  EXPEDITION_LEVEL_REFUSED_TEXT,
  expeditionLevelAllows,
  expeditionLevelOf,
  ExpeditionLevelRefused,
  expeditionRefusalRecorder
} from './expedition-level'
import { EXPEDITION_SESSION_CHANNELS } from './expedition-session-types'
import { EXPEDITION_SOCKET_ERRORS, expeditionSocketOps, type ExpeditionSocketOps } from './expedition-socket'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_SUBMIT_CHANNELS } from './expedition-submit-types'
import { EXPEDITION_TRASH_CHANNELS } from './expedition-trash-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { EXPEDITION_VIEW_CHANNELS } from './expedition-view-types'
import { EXPEDITION_CALLED } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HpcScrubber } from './hpc-scrub'
import { HpcSocketServer } from './hpc-socket'
import { request } from './hpc-socket.test-helper'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-15ee'

let home: string
let athenaDir: string
let cipher: TestCipher
let standin: ExpeditionStandin
let certificates: StandinCertificates
let quits: (() => void)[]
/** How many times the stand-in operation ran. */
let ran: number

/** A stand-in operation that would write on the workbench: declared `full`. */
const STAND_IN_OPS: ExpeditionSocketOps = {
  write_standin: {
    deadlineMs: 5000,
    level: 'full',
    run: async () => {
      ran += 1

      return { written: true }
    },
    tool: 'expedition_standin'
  }
}

beforeEach(async () => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexl-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  quits = []
  ran = 0
  certificates ??= newCertificates()
  standin = await startExpeditionStandin({ key: KEY, tls: certificates })
})

afterEach(async () => {
  quits.splice(0).forEach(quit => quit())
  await standin.close()
  rmSync(home, { force: true, recursive: true })
})

async function start(config?: Record<string, unknown>) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    cipher,
    config,
    socketOps: STAND_IN_OPS
  })

  quits.push(app.quit)

  return app
}

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

const REFUSED = { error: 'level_not_allowed', message: EXPEDITION_LEVEL_REFUSED_TEXT, ok: false }

describe('the level', () => {
  test('`full` allows everything, `read` only what needs `read`, and what declares nothing needs `full`', () => {
    expect(expeditionLevelAllows('full', 'full')).toBe(true)
    expect(expeditionLevelAllows('full', 'read')).toBe(true)
    expect(expeditionLevelAllows('read', 'read')).toBe(true)
    expect(expeditionLevelAllows('read', 'full')).toBe(false)
    expect(expeditionLevelAllows('read', undefined)).toBe(false)
    expect(expeditionLevelAllows('full', undefined)).toBe(true)
  })

  test('is the verified config`s, `read` when it says none, and `read` for a section Athena refuses', () => {
    const of = (expedition?: unknown) => expeditionLevelOf({ config: expedition === undefined ? {} : { expedition } })

    expect(of()).toBe('read')
    expect(of({})).toBe('read')
    expect(of({ level: 'full' })).toBe('full')
    expect(of({ level: 'read' })).toBe('read')
    expect(of({ level: 'admin' })).toBe('read')
    expect(expeditionLevelOf(null)).toBe('read')
  })

  test('the refusal says an administrator sets the level, and nothing of Hermes or a credential', () => {
    expect(EXPEDITION_LEVEL_REFUSED_TEXT).toMatch(/administrator sets/)
    expect(EXPEDITION_LEVEL_REFUSED_TEXT).not.toMatch(/hermes|password|token|api key/i)
    expect(EXPEDITION_SOCKET_ERRORS.level_not_allowed).toBe(EXPEDITION_LEVEL_REFUSED_TEXT)
    expect(new ExpeditionLevelRefused().message).toBe(EXPEDITION_LEVEL_REFUSED_TEXT)
  })

  test('every socket operation declares its level and its tool; `status`, `projects` and reading files need `read`, writing `full`', () => {
    const ops = expeditionSocketOps(
      {
        call: async () => ({ failure: 'no_key' }),
        download: async () => ({ failure: 'no_key' }),
        downloadTo: async () => ({ failure: 'no_key' }),
        onPause: () => () => {},
        paused: false,
        readConnection: async () => {},
        scrubber: () => new HpcScrubber(() => null),
        state: () => ({ baseUrl: null, key: { canSave: true, saved: false } })
      },
      null,
      // Slice 30: the job dialogs' operation, as main installs it.
      { athenaDir: '/nonexistent/athena', submits: { op: () => ({ deadlineMs: 1000, run: async () => ({}) }) } }
    )

    expect(ops.submit?.session).toBe('write')
    // Slice 34: stopping a run needs `full`, and no session, as `hpc_cancel` needs none.
    expect(ops.cancel?.session).toBeUndefined()
    expect(Object.fromEntries(Object.entries(ops).map(([name, op]) => [name, [op.level, op.tool]]))).toEqual({
      cancel: ['full', 'expedition_cancel'],
      cancel_ask: ['full', 'expedition_cancel'],
      files_ask: ['full', 'expedition_files'],
      files_delete: ['full', 'expedition_files'],
      files_list: ['read', 'expedition_files'],
      files_read: ['read', 'expedition_files'],
      files_restore: ['full', 'expedition_files'],
      files_write: ['full', 'expedition_files'],
      jobs: ['read', 'expedition_jobs'],
      projects: ['read', 'expedition_projects'],
      status: ['read', 'expedition_status'],
      submit: ['full', 'expedition_submit'],
      transfer: ['full', 'expedition_transfer'],
      transfer_ask: ['full', 'expedition_transfer']
    })
  })

  test('every window channel declares its level: only Restore, "Empty trash" (slice 26), Submit (slice 30) and the page`s Stop (slice 35) need `full`', () => {
    expect(Object.keys(EXPEDITION_CHANNEL_LEVELS).sort()).toEqual(
      [
        ...EXPEDITION_CALLED,
        EXPEDITION_SESSION_CHANNELS.answer,
        EXPEDITION_SESSION_CHANNELS.pending,
        EXPEDITION_SESSION_CHANNELS.sessions,
        EXPEDITION_SUBMIT_CHANNELS.answer,
        EXPEDITION_SUBMIT_CHANNELS.pending,
        EXPEDITION_TRASH_CHANNELS.empty,
        EXPEDITION_TRASH_CHANNELS.list,
        EXPEDITION_TRASH_CHANNELS.restore,
        // Slice 44: which chats used Expedition.
        EXPEDITION_VIEW_CHANNELS.chats,
        // Slice 35: the Expedition page.
        EXPEDITION_VIEW_CHANNELS.jobs,
        EXPEDITION_VIEW_CHANNELS.output,
        EXPEDITION_VIEW_CHANNELS.overview,
        EXPEDITION_VIEW_CHANNELS.stop,
        // Slice 36: End of a chat's session.
        EXPEDITION_VIEW_CHANNELS.end
      ].sort()
    )
    expect(
      Object.entries(EXPEDITION_CHANNEL_LEVELS)
        .filter(([, level]) => level === 'full')
        .map(([channel]) => channel)
        .sort()
    ).toEqual(
      [
        EXPEDITION_SUBMIT_CHANNELS.answer,
        EXPEDITION_TRASH_CHANNELS.empty,
        EXPEDITION_TRASH_CHANNELS.restore,
        EXPEDITION_VIEW_CHANNELS.stop
      ].sort()
    )
    expect(new Set(Object.values(EXPEDITION_CHANNEL_LEVELS))).toEqual(new Set(['read', 'full']))
  })
})

describe.skipIf(!posix)('the socket refuses what the role`s level does not allow', () => {
  test('an operation declared `full` is refused under `read`, for a program that speaks the socket itself, and runs under `full`', async () => {
    const read = await start()

    expect(await read.ask('write_standin', { path: 'x' })).toMatchObject(REFUSED)
    expect(ran).toBe(0)
    // What needs `read` still runs.
    expect(await read.ask('status')).toMatchObject({ ok: true, result: { status: 'no_key' } })
    // The refusal is the socket's, not the plugin's: the request was sent straight.
    expect(await request(read.pointer(), 'write_standin', {})).toMatchObject({ result: REFUSED })

    read.quit()

    const full = await start({ expedition: { level: 'full' } })

    expect(await full.ask('write_standin', { path: 'x' })).toMatchObject({ ok: true, result: { written: true } })
    expect(ran).toBe(1)
  })

  test('a config sync that changes the level takes effect at the next request, with no restart', async () => {
    const app = await start()

    expect(await app.ask('write_standin')).toMatchObject(REFUSED)

    app.configure({ expedition: { level: 'full' } })
    expect(await app.ask('write_standin')).toMatchObject({ ok: true, result: { written: true } })

    app.configure({ expedition: { level: 'read' } })
    expect(await app.ask('write_standin')).toMatchObject(REFUSED)

    // A section Athena refuses reads as `read`.
    app.configure({ expedition: { level: 'everything' } })
    expect(await app.ask('write_standin')).toMatchObject(REFUSED)
    expect(ran).toBe(1)
  })

  test('the row, the pause and the operation`s name come first', async () => {
    const app = await start()

    expect(await app.ask('no_such_op')).toMatchObject({ error: 'unknown_op' })

    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })
    expect(await app.ask('write_standin')).toMatchObject({ error: 'paused' })
    app.invoke(EXPEDITION_CHANNELS.pause, { paused: false })

    app.configure({ features: { F28: 'off' } })
    expect(await app.ask('write_standin')).toMatchObject({ error: 'unavailable' })

    // None of these is a level refusal: nothing was recorded.
    expect(decisions()).toEqual([])
    expect(ran).toBe(0)
  })

  test('the refusal is in policy-decisions.jsonl with surface `expedition`, once for the same decision, never with the key', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await app.ask('write_standin', { key: KEY, path: '/etc/passwd' })).toMatchObject(REFUSED)
    }

    expect(decisions()).toEqual([
      {
        action: 'refused',
        id: 'expedition_standin',
        kind: 'tool',
        mode: 'enforce',
        source: 'desktop',
        surface: 'expedition',
        target: 'level_not_allowed:write_standin',
        ts: expect.any(String)
      }
    ])

    const file = readFileSync(path.join(athenaDir, POLICY_DECISIONS_FILE), 'utf8')
    expect(file).not.toContain(KEY)
    expect(file).not.toContain('/etc/passwd')
    expect(standin.requests).toEqual([])
  })
})

describe('the recorder', () => {
  test('writes surface `expedition`, the same decision once per ten minutes, and again after', () => {
    mkdirSync(athenaDir, { recursive: true })
    let now = Date.parse('2026-12-13T10:00:00Z')
    const record = expeditionRefusalRecorder({ athenaDir, now: () => now })
    const refusal = { code: 'level_not_allowed', subject: 'write_standin' }

    record('expedition_standin', refusal)
    now += 9 * 60_000
    record('expedition_standin', refusal)
    // Another decision is its own line.
    record('athena:expedition:standin', { code: 'level_not_allowed', subject: 'ipc' })
    now += 2 * 60_000
    record('expedition_standin', refusal)

    expect(decisions().map(line => [line.id, line.surface, line.target, line.ts])).toEqual([
      ['expedition_standin', 'expedition', 'level_not_allowed:write_standin', '2026-12-13T10:00:00.000Z'],
      ['athena:expedition:standin', 'expedition', 'level_not_allowed:ipc', '2026-12-13T10:09:00.000Z'],
      ['expedition_standin', 'expedition', 'level_not_allowed:write_standin', '2026-12-13T10:11:00.000Z']
    ])
  })
})

describe('the window`s channels refuse what the role`s level does not allow', () => {
  /** A channel guard over a config with `level`, a stand-in channel declared `full`, and its refusals. */
  function guardWith(level?: string) {
    const mainFrame = { name: 'main frame' }
    const webContents = { isDestroyed: () => false, mainFrame }
    const event = { sender: webContents, senderFrame: mainFrame }
    const refused: string[] = []

    let config: Record<string, unknown> = {
      features: { F28: 'on' },
      managed: { features: 'enforce' },
      ...(level ? { expedition: { level } } : {})
    }

    const guard = expeditionWindowChannel(
      () => ({ snapshot: () => ({ config, variant: 'athena' }) as never }),
      () => [{ isDestroyed: () => false, webContents } as never],
      {
        levels: { ...EXPEDITION_CHANNEL_LEVELS, 'athena:expedition:standin-full': 'full' },
        onRefused: channel => refused.push(channel)
      }
    )

    return {
      call: (channel: string) => guard(channel, () => 'ran')(event),
      refused,
      setLevel: (next: string) => {
        config = { ...config, expedition: { level: next } }
      }
    }
  }

  test('a channel declared `full` is refused under `read` with the fixed text, and runs under `full`', () => {
    const read = guardWith()

    expect(() => read.call('athena:expedition:standin-full')).toThrow(EXPEDITION_LEVEL_REFUSED_TEXT)
    expect(() => read.call('athena:expedition:standin-full')).toThrow(ExpeditionLevelRefused)
    expect(read.refused).toEqual(['athena:expedition:standin-full', 'athena:expedition:standin-full'])
    // What needs `read` runs.
    expect(read.call(EXPEDITION_CHANNELS.status)).toBe('ran')

    const full = guardWith('full')
    expect(full.call('athena:expedition:standin-full')).toBe('ran')
    expect(full.refused).toEqual([])
  })

  test('a channel that declares no level needs `full`', () => {
    expect(() => guardWith().call('athena:expedition:undeclared')).toThrow(ExpeditionLevelRefused)
    expect(guardWith('full').call('athena:expedition:undeclared')).toBe('ran')
  })

  test('a config sync that changes the level takes effect at the next call', () => {
    const guard = guardWith()

    expect(() => guard.call('athena:expedition:standin-full')).toThrow(ExpeditionLevelRefused)
    guard.setLevel('full')
    expect(guard.call('athena:expedition:standin-full')).toBe('ran')
    guard.setLevel('read')
    expect(() => guard.call('athena:expedition:standin-full')).toThrow(ExpeditionLevelRefused)
  })

  test('the installed channels all answer under `read`, and nothing is recorded', async () => {
    const app = await start()

    // Every channel of the app needs `read`: under `read` they all answer.
    expect(app.invoke(EXPEDITION_CHANNELS.status)).toMatchObject({ key: { saved: false } })
    expect(app.invoke(EXPEDITION_CHANNELS.pause, { paused: false })).toMatchObject({ key: { saved: false } })
    expect(decisions()).toEqual([])
  })
})

describe('the HPC`s server has no level', () => {
  test.skipIf(!posix)('a level check that throws refuses, and the server`s own text is answered', async () => {
    const server = new HpcSocketServer({
      athenaDir,
      enabled: () => true,
      levelAllowed: () => {
        throw new Error('broken')
      },
      ops: { echo: { deadlineMs: 5000, run: async () => ({ ran: true }) } },
      timings: { handshakeMs: 500, pingMs: 50, probeMs: 200 }
    })

    quits.push(() => server.stop())
    await server.start()

    const pointer = JSON.parse(readFileSync(path.join(athenaDir, 'hpc-socket.json'), 'utf8'))
    expect(await request(pointer, 'echo')).toMatchObject({ result: { error: 'level_not_allowed', ok: false } })
  })
})
