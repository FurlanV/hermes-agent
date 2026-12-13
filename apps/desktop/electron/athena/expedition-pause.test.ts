// F28 slice 16: "Pause Expedition access", from end to end. The switch is `Expedition.setPaused` (Settings › Expedition
// reaches it over `athena:expedition:pause`); the stopping is in the Expedition socket in main (expedition-socket.ts).
// Paused, every request of the agent's tools is answered `paused`, also one written straight to the socket, and
// nothing reaches the workbench; a request under way is answered at once; the agent's dialogs are told to close
// (`onPause`); Test connection and the window's own calls still work; the pause is in `expedition.json` and still on
// after the app is started again; removing the key keeps it; turned back, the next request is answered.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), started twice for a
// restart; the workbench is the stand-in on loopback (expedition-standin.ts).
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_SETTINGS_FILE, readExpeditionPaused, writeExpeditionKeyRefused } from './expedition-settings'
import { EXPEDITION_SOCKET_ERRORS } from './expedition-socket'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS, type ExpeditionState } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-16dd'
const PAUSED = { error: 'paused', message: EXPEDITION_SOCKET_ERRORS.paused, ok: false }

let home: string
let athenaDir: string
let cipher: TestCipher
let standin: ExpeditionStandin
let certificates: StandinCertificates
let quits: (() => void)[]

beforeEach(async () => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexp-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  quits = []
  certificates ??= newCertificates()
  standin = await startExpeditionStandin({ key: KEY, tls: certificates })
})

afterEach(async () => {
  quits.splice(0).forEach(quit => quit())
  await standin.close()
  rmSync(home, { force: true, recursive: true })
})

/** Main with row F28 on and its socket. Started again by calling it again: a restart (the one before quits). */
async function start(features: Record<string, string> = { F28: 'on' }) {
  quits.splice(0).forEach(quit => quit())

  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    cipher,
    features
  })

  quits.push(app.quit)

  return app
}

const pause = (app: Awaited<ReturnType<typeof start>>, paused: unknown) =>
  app.invoke(EXPEDITION_CHANNELS.pause, { paused }) as ExpeditionState

describe.skipIf(!posix)('Pause Expedition access', () => {
  test('with the pause on, every request of the agent`s tools is answered that access is paused, and nothing reaches the workbench', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(pause(app, true)).toMatchObject({ paused: true })

    // Every operation, a known one, one this build does not know, and junk arguments: one answer.
    for (const [op, args] of [
      ['status', { chat: 'chat-1' }],
      ['status', {}],
      ['projects', { page: 1 }],
      ['nothing-of-this-build', { x: 1 }]
    ] as const) {
      expect(await app.ask(op, args), op).toMatchObject(PAUSED)
    }

    expect(standin.requests).toEqual([])
    expect(EXPEDITION_SOCKET_ERRORS.paused).toMatch(/paused/)
    expect(EXPEDITION_SOCKET_ERRORS.paused).toMatch(/do not try again/)
    expect(EXPEDITION_SOCKET_ERRORS.paused).toContain('Settings › Expedition')
    expect(EXPEDITION_SOCKET_ERRORS.paused).not.toMatch(/hermes/i)
  })

  test('Test connection and the window`s own calls still work while paused', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    pause(app, true)

    expect(await app.invoke(EXPEDITION_CHANNELS.test)).toMatchObject({
      ok: true,
      state: { connection: { state: 'connected', username: 'researcher1' }, paused: true },
      username: 'researcher1'
    })
    expect(app.invoke(EXPEDITION_CHANNELS.status)).toMatchObject({ key: { saved: true }, paused: true })
    // The status bar's own read too.
    await app.expedition.readConnection()
    expect(standin.requests.filter(request => request.path === '/api/v2/auth/validate_key')).toHaveLength(2)

    // The agent is still refused.
    expect(await app.ask('status')).toMatchObject(PAUSED)
  })

  test('turned back, the next request is answered again, with nothing to sign in to again', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await app.ask('status')).toMatchObject({ ok: true, result: { status: 'connected' } })

    pause(app, true)
    expect(await app.ask('status')).toMatchObject(PAUSED)

    expect(pause(app, false)).not.toHaveProperty('paused')
    expect(await app.ask('status')).toMatchObject({
      ok: true,
      result: { status: 'connected', username: 'researcher1' }
    })
    // Connected was known: the pause made no new read.
    expect(standin.requests.filter(request => request.path === '/api/v2/auth/validate_key')).toHaveLength(1)
  })

  test('a request being worked on when the switch is turned is answered `paused` at once', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    // The status read the request makes waits on the workbench.
    standin.answerSlowly(Infinity)

    const asked = app.ask('status')
    await vi.waitFor(() => expect(standin.requests).toHaveLength(1))

    const turned = Date.now()
    pause(app, true)
    expect(await asked).toMatchObject(PAUSED)
    expect(Date.now() - turned).toBeLessThan(1000)
  })

  test('the agent`s dialogs are told to close: every listener once per change, and anything that is not a switch position changes nothing', async () => {
    const app = await start()
    const told: boolean[] = []
    const off = app.expedition.onPause(paused => told.push(paused))

    for (const junk of [undefined, null, 'yes', 1, {}]) {
      expect(pause(app, junk)).not.toHaveProperty('paused')
    }

    expect(app.invoke(EXPEDITION_CHANNELS.pause)).not.toHaveProperty('paused')
    pause(app, true)
    pause(app, true)
    pause(app, false)
    off()
    pause(app, true)

    expect(told).toEqual([true, false])
    expect(app.log).toContain("[athena] expedition: the agent's Expedition access is paused")
    // Each change is pushed to the window.
    const pushed = app.sent.filter(([channel]) => channel === EXPEDITION_CHANNELS.changed)
    expect(pushed.map(([, state]) => (state as ExpeditionState).paused ?? false)).toEqual([true, false, true])
  })

  test('is in the settings file, for the user only, and is still on after the app is started again', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.status)).not.toHaveProperty('paused')
    pause(app, true)

    const file = path.join(athenaDir, EXPEDITION_SETTINGS_FILE)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ paused: true, v: 1 })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readExpeditionPaused(athenaDir)).toBe(true)

    // A restart: the first request of the new app is refused, with nothing read from the workbench.
    const again = await start()
    expect(again.expedition.paused).toBe(true)
    expect(again.invoke(EXPEDITION_CHANNELS.status)).toMatchObject({ paused: true })
    expect(await again.ask('status')).toMatchObject(PAUSED)
    expect(standin.requests).toEqual([])

    // Off again, the file holds nothing of the user's and goes.
    pause(again, false)
    expect(existsSync(file)).toBe(false)
  })

  test('removing the key, or a refused key, keeps the pause: only the switch turns it off', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    pause(app, true)
    writeExpeditionKeyRefused(athenaDir, true)
    expect(JSON.parse(readFileSync(path.join(athenaDir, EXPEDITION_SETTINGS_FILE), 'utf8'))).toEqual({
      keyRefused: true,
      paused: true,
      v: 1
    })

    expect(app.invoke(EXPEDITION_CHANNELS.remove)).toMatchObject({ key: { saved: false }, paused: true })
    expect(readExpeditionPaused(athenaDir)).toBe(true)
    expect((await start()).expedition.paused).toBe(true)
  })

  test('a pause that cannot be saved still takes effect at once', async () => {
    const app = await start()

    // The Profile's athena folder is a file now: nothing can be written there.
    rmSync(athenaDir, { force: true, recursive: true })
    writeFileSync(athenaDir, 'not a folder')

    expect(pause(app, true)).toMatchObject({ paused: true })
    expect(app.expedition.paused).toBe(true)
    expect(app.log.some(line => line.startsWith('[athena] expedition: the pause was not saved: '))).toBe(true)
    rmSync(athenaDir, { force: true })
  })
})

describe('the switch`s channel is feature row F28`s', () => {
  test('with row F28 off there is no channel, and in a stock build it is refused', async () => {
    const off = await start({ F28: 'off' })

    expect(() => off.invoke(EXPEDITION_CHANNELS.pause, { paused: true })).toThrow(/No handler registered/)

    const stock = await installExpeditionSocketForTest({
      athenaDir,
      baseUrl: standin.url,
      ca: certificates.ca,
      cipher,
      variant: 'stock'
    })

    quits.push(stock.quit)
    expect(() => stock.invoke(EXPEDITION_CHANNELS.pause, { paused: true })).toThrow(/refused_by_policy: ipc/)
    expect(stock.server.listening).toBe(false)
    expect(readExpeditionPaused(athenaDir)).toBe(false)
  })
})

// The real plugin, when an athena checkout with its venv is present: `expedition_status` passes the Desktop's word and
// text on.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_expedition', 'client.py'))

describe.skipIf(!posix || !realPlugin)('with the real athena_expedition plugin', () => {
  test('`expedition_status` tells the agent that the user paused Expedition access', async () => {
    const app = await start()

    pause(app, true)

    const answer = await new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(
        athenaPython,
        [
          '-I',
          '-B',
          '-c',
          'import sys; sys.path.insert(0, sys.argv[1]); from athena_expedition import tools; print(tools.expedition_status({}))',
          pluginSource
        ],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

    expect(answer).toEqual({
      configured: null,
      connected: false,
      message: EXPEDITION_SOCKET_ERRORS.paused,
      status: 'paused'
    })
  })
})
