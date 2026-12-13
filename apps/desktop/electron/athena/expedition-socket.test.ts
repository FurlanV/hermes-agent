// F28 slice 14: the Expedition socket, the second socket server of main, which the `athena_expedition` plugin asks
// over. With row F28 off there is no pointer file and every request is refused. Its one operation, `status`, answers
// one of five words: not configured, no key, key refused, unreachable or connected (as the user the workbench named),
// mapped from main's finer state. No answer holds the key, the key list or anything else the workbench said.
//
// Main is installed as in the app (`installAthenaExpedition` behind the real IPC guard, expedition.test-helper.ts)
// on a throwaway Profile, with the socket over the same `Expedition`; the workbench is the stand-in on loopback
// (expedition-standin.ts). The protocol's other half is the Node helper (hpc-socket.test-helper.ts) and, when an
// athena checkout is present, the real plugin.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_SOCKET_ERRORS, EXPEDITION_SOCKET_FILES } from './expedition-socket'
import { freePort, installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  type ExpeditionStandinOptions,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_STATUS_WORDS, expeditionStatusOf } from './expedition-status-op'
import { EXPEDITION_CHANNELS, type ExpeditionState } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_SOCKET_ERRORS, HPC_SOCKET_FILES } from './hpc-socket-types'
import { request } from './hpc-socket.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-14bb'
const OTHER_KEY = 'fake-expedition-key-for-tests-1111-not-real-14cc'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexs-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  standins = []
  closers = []
  certificates ??= newCertificates()
})

afterEach(async () => {
  for (const close of closers.splice(0)) {
    close()
  }

  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

async function standinWith(options: ExpeditionStandinOptions = {}): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates, ...options })
  standins.push(standin)

  return standin
}

interface Start {
  /** Slice 17: main's own model check (default: stood aside, as for the tests of other rules). */
  checkModels?: boolean
  config?: Record<string, unknown>
  features?: Record<string, string>
}

/**
 * Main with Expedition and its socket, reaching the workbench at `baseUrl`. `rowOff()` turns row F28 off under the
 * socket without telling it (its `admit` must ask), `policiesChanged()` tells it as a config sync does.
 */
async function start(baseUrl: string, options: Start = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: options.config,
    features: options.features
  })

  closers.push(app.quit)
  started = app

  return { ...app, rowOff: () => app.configure({ features: { F28: 'off' } }) }
}

/** The app the test started last. */
let started: Awaited<ReturnType<typeof installExpeditionSocketForTest>> | null = null

const pointerFile = () => path.join(athenaDir, EXPEDITION_SOCKET_FILES.pointer)
const readPointer = () => started!.pointer()

/** One `status` request over the socket, as the plugin sends it: the result line. */
const status = (args: Record<string, unknown> = { chat: 'chat-1' }) => started!.ask('status', args)

const statusReads = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => request.path === '/api/v2/auth/validate_key')

/** Every text a test can see: answers, pushes, log lines and the files main wrote, but the key's own. */
function seen(app: Awaited<ReturnType<typeof start>>, answers: unknown[]): string {
  return JSON.stringify([answers, app.sent, app.log])
}

describe.skipIf(!posix)('the Expedition socket', () => {
  test('its files are its own, beside the HPC`s, and its pipe is the one the plugin expects', () => {
    expect(EXPEDITION_SOCKET_FILES).toEqual({
      pointer: 'expedition-socket.json',
      socket: 'expedition.sock',
      stem: 'expedition'
    })
    expect(EXPEDITION_SOCKET_FILES.pointer).not.toBe(HPC_SOCKET_FILES.pointer)
    // The plugin's PIPE_PREFIX is `\\.\pipe\athena-expedition-` (athena `athena_expedition/constants.py`); the server
    // names the pipe `athena-<stem>-<16 hex>` (hpc-socket-endpoint.ts).
    expect(`\\\\.\\pipe\\athena-${EXPEDITION_SOCKET_FILES.stem}-`).toBe('\\\\.\\pipe\\athena-expedition-')
  })

  test('every error has a text of its own about Expedition, never the HPC`s, and none says Hermes', () => {
    expect(Object.keys(EXPEDITION_SOCKET_ERRORS).sort()).toEqual(Object.keys(HPC_SOCKET_ERRORS).sort())

    for (const [code, text] of Object.entries(EXPEDITION_SOCKET_ERRORS)) {
      expect(text, code).toMatch(/Expedition|workbench/)
      expect(text, code).not.toMatch(/HPC|cluster|hermes|password|token|api key/i)
    }
  })

  test('with row F28 off main does not listen and writes no pointer file', async () => {
    const standin = await standinWith()
    const app = await start(standin.url, { features: { F28: 'off' } })

    expect(app.server.listening).toBe(false)
    expect(existsSync(pointerFile())).toBe(false)
  })

  test('with row F28 off under a listening socket, every request is refused, and none reaches the workbench', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    app.rowOff()

    for (const op of ['status', 'session', 'projects', 'nothing']) {
      expect(await request(readPointer(), op, {})).toMatchObject({
        result: { error: 'unavailable', message: EXPEDITION_SOCKET_ERRORS.unavailable, ok: false }
      })
    }

    expect(standin.requests).toEqual([])

    // A config sync tells the socket: it stops, and the pointer file goes.
    app.policiesChanged()
    expect(app.server.listening).toBe(false)
    expect(existsSync(pointerFile())).toBe(false)
  })

  test('with the row on, the pointer file is the user`s only and names a socket the server proves it holds', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.server.listening).toBe(true)
    expect(statSync(pointerFile()).mode & 0o777).toBe(0o600)
    expect(readPointer()).toMatchObject({ transport: 'unix', v: 1 })
    expect(app.log.some(line => line.startsWith('[athena] expedition socket: listening on '))).toBe(true)
    expect(existsSync(path.join(athenaDir, HPC_SOCKET_FILES.pointer))).toBe(false)
    expect(await request(readPointer(), 'unknown-op')).toMatchObject({
      result: { error: 'unknown_op', message: EXPEDITION_SOCKET_ERRORS.unknown_op, ok: false }
    })
  })

  test('the app quitting stops it and removes the pointer file', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    closers.splice(0).forEach(close => close())
    expect(app.server.listening).toBe(false)
    expect(existsSync(pointerFile())).toBe(false)
  })
})

describe.skipIf(!posix)('`status` answers each state against the stand-in', () => {
  test('the five words are the plugin`s', () => {
    expect([...EXPEDITION_STATUS_WORDS].sort()).toEqual(
      ['connected', 'key_refused', 'no_key', 'not_configured', 'unreachable'].sort()
    )
  })

  test('not configured: the config names no workbench Athena can use, and nothing is sent', async () => {
    const standin = await standinWith()
    const app = await start(standin.url, { config: { expedition: { level: 'admin' } } })

    expect(await status()).toMatchObject({ ok: true, result: { status: 'not_configured' } })
    expect(standin.requests).toEqual([])
    expect(app.expedition.state().baseUrl).toBeNull()
  })

  test('no key: none saved, and nothing is sent', async () => {
    const standin = await standinWith()
    await start(standin.url)

    expect(await status()).toEqual({ id: expect.any(String), ok: true, result: { status: 'no_key' }, type: 'result' })
    expect(standin.requests).toEqual([])
  })

  test('connected: a saved key not read yet is read once, then the answer comes from what main knows', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(statusReads(standin)).toHaveLength(0)

    const first = await status()
    expect(first).toEqual({
      id: expect.any(String),
      ok: true,
      result: { status: 'connected', username: 'researcher1' },
      type: 'result'
    })
    expect(statusReads(standin)).toHaveLength(1)
    // The status bar was told too: it is the same read.
    expect(app.expedition.state().connection).toEqual({ state: 'connected', username: 'researcher1' })

    const second = await status({})
    expect(second).toMatchObject({ result: { status: 'connected', username: 'researcher1' } })
    expect(statusReads(standin)).toHaveLength(1)
    expect(seen(app, [first, second])).not.toContain(KEY)
  })

  test('connected: a read already under way (the launch read) is waited for, not made twice', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    standin.answerSlowly(300)

    const launch = app.expedition.readAtLaunch()
    expect(app.expedition.state().connection).toEqual({ state: 'checking' })
    expect(await status()).toMatchObject({ result: { status: 'connected', username: 'researcher1' } })
    await launch
    expect(statusReads(standin)).toHaveLength(1)
  })

  test('key refused: a key the workbench refuses (401) is marked, and is not sent again', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: OTHER_KEY })).toMatchObject({ ok: true })

    const first = await status()
    expect(first).toMatchObject({ ok: true, result: { status: 'key_refused' } })
    expect((first?.result as Record<string, unknown>) ?? {}).not.toHaveProperty('username')
    expect(app.expedition.state().key.refused).toBe(true)

    const second = await status()
    expect(second).toMatchObject({ result: { status: 'key_refused' } })
    expect(statusReads(standin)).toHaveLength(1)
    expect(seen(app, [first, second])).not.toContain(OTHER_KEY)
  })

  test('key refused: a key without the audience "API" counts as refused too', async () => {
    const standin = await standinWith({ audiences: ['DSE'] })
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await status()).toMatchObject({ result: { status: 'key_refused' } })
    expect(app.expedition.state().key.refused).toBe(true)
  })

  test('key refused: the workbench refusing a key that was connected says so on the next read', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await status()).toMatchObject({ result: { status: 'connected' } })

    // The user's own test finds the key deleted on the workbench.
    standin.refuseKey()
    await app.invoke(EXPEDITION_CHANNELS.test)
    expect(await status()).toMatchObject({ result: { status: 'key_refused' } })
  })

  test('unreachable: off the VPN the key stays, and the next status reads again at once', async () => {
    const port = await freePort()
    const app = await start(`https://127.0.0.1:${port}`)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await status()).toMatchObject({ ok: true, result: { status: 'unreachable' } })
    expect(app.expedition.state()).toMatchObject({
      connection: { failure: 'unreachable', state: 'unreachable' },
      key: { saved: true }
    })
    expect(app.expedition.state().key.refused).toBeUndefined()

    // Back on the VPN: the agent asks again, and does not wait for the backoff (a minute here).
    const standin = await standinWith({ port })
    expect(await status()).toMatchObject({ result: { status: 'connected', username: 'researcher1' } })
    expect(statusReads(standin)).toHaveLength(1)
  })

  test.each([
    ['a page that is not the workbench', (standin: ExpeditionStandin) => standin.answerNotAWorkbench()],
    ['a 403', (standin: ExpeditionStandin) => standin.failWith(403)],
    ['an error of the workbench', (standin: ExpeditionStandin) => standin.failWith(503)]
  ])('unreachable: %s, which the settings page names, is unreachable to the agent', async (_name, control) => {
    const standin = await standinWith()
    const app = await start(standin.url)

    control(standin)
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await status()).toMatchObject({ result: { status: 'unreachable' } })
    expect(app.expedition.state().key.refused).toBeUndefined()
  })

  test('no answer holds the key, the key list or its dates, even with a key about to expire', async () => {
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString()

    const standin = await standinWith({
      keys: [
        {
          audiences: ['API'],
          comments: 'athena laptop key COMMENT-MARKER',
          created_at: new Date().toISOString(),
          expiry_date: soon,
          key_id: 'key-id-marker'
        }
      ]
    })

    const app = await start(standin.url)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    const first = await status()
    // Once connected, main reads the key list for the window (slice 47).
    await vi.waitFor(() => expect(app.expedition.state().expiring).toHaveLength(1))

    const second = await status()
    expect(second?.result).toEqual({ status: 'connected', username: 'researcher1' })

    const answers = JSON.stringify([first, second])

    for (const marker of [KEY, 'COMMENT-MARKER', 'key-id-marker', soon, 'expir', 'audience']) {
      expect(answers).not.toContain(marker)
    }

    expect(JSON.stringify(app.log)).not.toContain(KEY)
  })
})

describe('the word main`s state says by itself', () => {
  const key = { canSave: true, saved: true }
  const base = { baseUrl: 'https://workbench.example' }

  test.each<[string, ExpeditionState, unknown]>([
    ['no workbench', { baseUrl: null, key }, { status: 'not_configured' }],
    ['no key', { ...base, key: { canSave: true, saved: false } }, { status: 'no_key' }],
    ['a refused key', { ...base, key: { ...key, refused: true } }, { status: 'key_refused' }],
    [
      'connected',
      { ...base, connection: { state: 'connected', username: 'u1' }, key },
      { status: 'connected', username: 'u1' }
    ],
    [
      'connected, no user named',
      { ...base, connection: { state: 'connected', username: '' }, key },
      { status: 'connected' }
    ],
    [
      'a refusal the key does not carry yet',
      { ...base, connection: { failure: 'no_audience', state: 'unreachable' }, key },
      { status: 'key_refused' }
    ],
    ['nothing read yet', { ...base, key }, null],
    ['a read under way', { ...base, connection: { state: 'checking' }, key }, null],
    ['the last read failed', { ...base, connection: { failure: 'certificate', state: 'unreachable' }, key }, null],
    [
      'a key about to expire',
      {
        ...base,
        connection: { state: 'connected', username: 'u1' },
        expiring: [{ comment: 'c', expiresAt: '2026-12-20T00:00:00Z' }],
        key
      },
      { status: 'connected', username: 'u1' }
    ]
  ])('%s', (_name, state, word) => {
    expect(expeditionStatusOf(state)).toEqual(word)
  })
})

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path): the
// `athena_expedition` plugin's own `expedition_status` tool, run by athena's Python against the socket of this build,
// to show the two implementations speak one protocol. The plugin is stdlib only, so nothing of athena is installed.
//
// Slice 17: the model rule is on both sides, as in the app. The config lists a gateway model for Expedition and the
// Profile names the gateway's address; the plugin's `expedition-models.json` says the same (as `athena config apply`
// writes it). Each call goes as hermes makes it: the model request's route through the plugin's `llm_request`
// middleware, its `pre_tool_call` hook, then the tool, which sends main the route the hook admitted.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_expedition', 'client.py'))

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

/** A config that allows the gateway model `gpt-6-luna` for Expedition. */
const allowedModelConfig = {
  expedition: { allowed_models: ['gpt-6-luna'] },
  models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
}

/** The plugin's call, as hermes makes it: the route, the hook (whose refusal is printed instead), then the tool. */
const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model=sys.argv[3], session_id="chat-1")',
  'blocked = tools.pre_tool_call(tool_name="expedition_status", args={}, session_id="chat-1", api_request_id="r1")',
  'print(json.dumps(blocked) if blocked else tools.expedition_status({}, session_id="chat-1"))'
].join('\n')

describe.skipIf(!posix || !realPlugin)('with the real athena_expedition plugin', () => {
  beforeEach(() => {
    const profile = path.join(home, 'hermes')
    mkdirSync(path.join(profile, 'athena'), { recursive: true })
    writeFileSync(path.join(profile, 'config.yaml'), `providers:\n  athena-gateway:\n    base_url: ${GATEWAY_URL}\n`)
    writeFileSync(
      path.join(profile, 'athena', 'expedition-models.json'),
      JSON.stringify({
        config_version: 1,
        delegation_allowed: true,
        models: [{ base_url: GATEWAY_URL, id: 'gpt-6-luna', kind: 'gateway', model: 'gpt-6-luna' }],
        version: 1
      })
    )
  })

  /**
   * `expedition_status` as hermes would call it, from a request to `model` at `baseUrl` (the allowed gateway model by
   * default), in a Python that sees this test's Profile and nothing of the user's.
   */
  const expeditionStatus = (baseUrl = GATEWAY_URL, model = 'gpt-6-luna'): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, baseUrl, model],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('`expedition_status` reports each state the Desktop is in, and that the Desktop is closed', async () => {
    const standin = await standinWith()
    const app = await start(standin.url, { checkModels: true, config: allowedModelConfig })
    const answers: unknown[] = []

    const asked = async () => {
      const answer = await expeditionStatus()
      answers.push(answer)

      return answer
    }

    expect(await asked()).toMatchObject({
      configured: true,
      connected: false,
      message: expect.stringContaining('Settings › Expedition'),
      status: 'no_key'
    })

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await asked()).toEqual({
      configured: true,
      connected: true,
      message: 'Athena is connected to the workbench as researcher1.',
      status: 'connected',
      username: 'researcher1'
    })

    standin.refuseKey()
    await app.invoke(EXPEDITION_CHANNELS.test)
    expect(await asked()).toMatchObject({ configured: true, connected: false, status: 'key_refused' })

    app.rowOff()
    expect(await asked()).toMatchObject({ connected: false, status: 'unavailable' })

    closers.splice(0).forEach(close => close())
    expect(await asked()).toMatchObject({ configured: null, connected: false, status: 'desktop_not_running' })

    // The plugin proved itself each time, and no answer held the key.
    expect(app.log.filter(line => line.includes('refused a request'))).toEqual([])
    expect(JSON.stringify(answers)).not.toContain(KEY)
  })

  test('`expedition_status` says unreachable as the plugin words it', async () => {
    const port = await freePort()
    const app = await start(`https://127.0.0.1:${port}`, { checkModels: true, config: allowedModelConfig })

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await expeditionStatus()).toMatchObject({
      configured: true,
      connected: false,
      message: expect.stringContaining('hospital network or its VPN'),
      status: 'unreachable'
    })
  })

  test('a model that is not on the list is refused by the plugin, and the same request without the plugin by main', async () => {
    const standin = await standinWith()
    const app = await start(standin.url, { checkModels: true, config: allowedModelConfig })

    // The plugin's hook refuses a call from another model before the tool runs, and tells main, which records it.
    const blocked = await expeditionStatus('https://elsewhere.example/v1', 'gpt-6-sol')

    expect(blocked).toEqual({ action: 'block', message: EXPEDITION_SOCKET_ERRORS.model_not_allowed })
    expect(JSON.stringify(blocked)).not.toMatch(/gpt-6/)

    // The same request written straight to the socket, with no route or another model's: refused in main.
    expect(await app.ask('status', { chat: 'chat-1' })).toMatchObject({ error: 'model_not_allowed', ok: false })
    expect(
      await app.ask('status', { chat: 'chat-1' }, { route: { base_url: GATEWAY_URL, model: 'gpt-6-sol' } })
    ).toMatchObject({ error: 'model_not_allowed', ok: false })
    expect(app.log.filter(line => line.includes('refused a request'))).toEqual([])
  })
})
