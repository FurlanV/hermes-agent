// F28 slice 17: the Expedition tools answer only a model an admin allows, F26's rule with its own list. The plugin
// sends with each request the route its hook admitted (where the model request went); main checks it again, by the
// HPC's own check (hpc-model-route.ts `routeModelOf`), against the verified config's `expedition.allowed_models` (left
// out: the role's local models; empty: none). A request with no route or a wrong one, as a program that is not the
// plugin sends it, is answered `model_not_allowed` with a fixed text that names no model, and written to
// `policy-decisions.jsonl` with surface `expedition` as `model_not_allowed:<op>`.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts, with `checkModels`); the
// workbench is the stand-in on loopback.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { EXPEDITION_MODEL_REFUSED_OP, EXPEDITION_SOCKET_ERRORS, expeditionRouteModel } from './expedition-socket'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { type HpcModelRoute, hpcRouteModel } from './hpc-model-route'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-17aa'
const PORT = 49733
const SERVED = 'DevQuasar/Qwen.Qwen3.8-27B-GGUF'
const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'
const LOCAL: HpcModelRoute = { base_url: `http://127.0.0.1:${PORT}/v1`, model: SERVED }
const GATEWAY: HpcModelRoute = { base_url: GATEWAY_URL, model: 'gpt-6-luna' }

const models = {
  allowed: [
    { id: 'gpt-6-luna', label: 'Luna' },
    { id: 'qwen', label: 'Qwen', provider: 'bridge' }
  ],
  default: 'gpt-6-luna'
}

const localModels = { enabled: true, models: { qwen: { name: SERVED } } }
const bridge = { address: '127.0.0.1', connectedAt: '2026-12-13T00:00:00Z', port: PORT, servers: { default: PORT } }

/** A snapshot whose config has `sections` (an `expedition` section, an `hpc` one), with the bridge up. */
const state = (sections: Record<string, unknown> = {}, gatewayUrl: null | string = GATEWAY_URL) => ({
  gatewayUrl,
  snapshot: { config: { local_models: localModels, models, ...sections }, hpcBridge: bridge }
})

describe('expeditionRouteModel', () => {
  test('a list left out allows the role`s local models, on the forward main holds, and no other', () => {
    expect(expeditionRouteModel(LOCAL, state())).toBe('qwen')
    expect(expeditionRouteModel(GATEWAY, state())).toBeNull()
    expect(expeditionRouteModel({ ...LOCAL, base_url: `http://127.0.0.1:${PORT + 1}/v1` }, state())).toBeNull()
    expect(expeditionRouteModel(LOCAL, { ...state(), snapshot: { ...state().snapshot, hpcBridge: null } })).toBeNull()
  })

  test('an empty list allows none', () => {
    expect(expeditionRouteModel(LOCAL, state({ expedition: { allowed_models: [] } }))).toBeNull()
    expect(expeditionRouteModel(GATEWAY, state({ expedition: { allowed_models: [] } }))).toBeNull()
  })

  test('a listed gateway model is admitted on the gateway address only', () => {
    const listed = state({ expedition: { allowed_models: ['gpt-6-luna'] } })

    expect(expeditionRouteModel(GATEWAY, listed)).toBe('gpt-6-luna')
    expect(expeditionRouteModel({ ...GATEWAY, base_url: 'https://elsewhere.example/v1' }, listed)).toBeNull()
    expect(expeditionRouteModel(GATEWAY, { ...listed, gatewayUrl: null })).toBeNull()
    expect(expeditionRouteModel(LOCAL, listed)).toBeNull() // the local model is not on this list
  })

  test('the two lists are apart: the HPC`s says nothing of Expedition, and back', () => {
    const sections = { expedition: { allowed_models: ['gpt-6-luna'] }, hpc: { allowed_models: [] } }

    expect(expeditionRouteModel(GATEWAY, state(sections))).toBe('gpt-6-luna')
    expect(hpcRouteModel(GATEWAY, state(sections))).toBeNull()
    expect(hpcRouteModel(LOCAL, state({ expedition: { allowed_models: [] } }))).toBe('qwen')
  })

  test('no route, no snapshot, or a section Athena refuses: nothing is allowed', () => {
    expect(expeditionRouteModel(null, state())).toBeNull()
    expect(expeditionRouteModel(LOCAL, { snapshot: null })).toBeNull()
    expect(expeditionRouteModel(LOCAL, state({ expedition: { allowed_models: ['not-a-model'] } }))).toBeNull()
    expect(expeditionRouteModel(LOCAL, state({ expedition: { level: 'admin' } }))).toBeNull()
  })
})

// ── The socket ───────────────────────────────────────────────────────────────

let home: string
let athenaDir: string
let cipher: TestCipher
let standin: ExpeditionStandin
let certificates: StandinCertificates
let quits: (() => void)[]

beforeEach(async () => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexm-')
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

/** Main with the model rule as in the app, a config that lists the gateway model for Expedition, and a Profile that
 * names the gateway's address. */
async function start(expedition: Record<string, unknown> = { allowed_models: ['gpt-6-luna'] }) {
  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(
    path.join(home, 'hermes', 'config.yaml'),
    `providers:\n  athena-gateway:\n    base_url: ${GATEWAY_URL}\n`
  )

  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: true,
    cipher,
    config: { expedition, models }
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

const REFUSED = { error: 'model_not_allowed', message: EXPEDITION_SOCKET_ERRORS.model_not_allowed, ok: false }

describe.skipIf(!posix)('the socket refuses a request whose route is not an allowed model', () => {
  test('the refusal names no model and says not to reach the workbench another way', () => {
    const text = EXPEDITION_SOCKET_ERRORS.model_not_allowed

    expect(text).toContain('Nothing was sent to the workbench')
    expect(text).toContain('do not try to reach the workbench another way')
    expect(text).not.toMatch(/gpt|qwen|hermes|password|token|api key/i)
  })

  test('with no route, or a wrong one, as a program that is not the plugin sends it: refused before anything runs', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    const calls = standin.requests.length

    expect(await app.ask('status', { chat: 'chat-1' })).toMatchObject(REFUSED)
    expect(await app.ask('status', { chat: 'chat-1' }, { route: LOCAL })).toMatchObject(REFUSED) // not on this list
    expect(await app.ask('status', { chat: 'chat-1' }, { route: { ...GATEWAY, model: 'gpt-6-sol' } })).toMatchObject(
      REFUSED
    )
    expect(
      await app.ask('status', { chat: 'chat-1' }, { route: { ...GATEWAY, base_url: 'https://elsewhere.example/v1' } })
    ).toMatchObject(REFUSED)
    expect(await app.ask('status', { chat: 'chat-1' }, { route: 'not a route' })).toMatchObject(REFUSED)
    expect(await app.ask('no_such_op', {})).toMatchObject(REFUSED) // before the operation is looked up

    // Nothing reached the workbench.
    expect(standin.requests.length).toBe(calls)
  })

  test('the route of an allowed model is admitted, and a list left out admits the local models only', async () => {
    const app = await start()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await app.ask('status', { chat: 'chat-1' }, { route: { ...GATEWAY, base_url: `${GATEWAY_URL}/` } })).toEqual(
      { id: expect.any(String), ok: true, result: { status: 'connected', username: 'researcher1' }, type: 'result' }
    )

    // Left out: the role's local models and no other. The gateway model is refused; with no bridge up, the local
    // model's route names no forward main holds, so it is refused too.
    app.configure({ expedition: {} })
    expect(await app.ask('status', { chat: 'chat-1' }, { route: GATEWAY })).toMatchObject(REFUSED)
    expect(await app.ask('status', { chat: 'chat-1' }, { route: LOCAL })).toMatchObject(REFUSED)

    // An empty list: none. A config sync takes effect at the next request.
    app.configure({ expedition: { allowed_models: [] } })
    expect(await app.ask('status', { chat: 'chat-1' }, { route: GATEWAY })).toMatchObject(REFUSED)
  })

  test('the pause and the row answer first, as for the HPC', async () => {
    const app = await start()

    app.expedition.setPaused({ paused: true })
    expect(await app.ask('status', { chat: 'chat-1' })).toMatchObject({ error: 'paused' })
    app.expedition.setPaused({ paused: false })
    app.configure({ features: { F28: 'off' } })
    expect(await app.ask('status', { chat: 'chat-1' })).toMatchObject({ error: 'unavailable' })
    expect(decisions()).toEqual([])
  })

  test('each refusal is in policy-decisions.jsonl with surface `expedition`, under the tool, once for the same decision', async () => {
    const app = await start()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await app.ask('status', { chat: 'chat-1' }, { route: LOCAL })).toMatchObject(REFUSED)
    }

    // The plugin's own refusal: its hook's notice, with the refused route and the tool, is refused in turn.
    expect(
      await app.ask(EXPEDITION_MODEL_REFUSED_OP, { chat: 'chat-1', tool: 'expedition_status' }, { route: LOCAL })
    ).toMatchObject(REFUSED)
    // A notice naming a tool that is not Expedition's is recorded under the operation's (none: `expedition_status`).
    expect(await app.ask(EXPEDITION_MODEL_REFUSED_OP, { chat: 'chat-1', tool: 'hpc_run' })).toMatchObject(REFUSED)

    const common = { action: 'refused', id: 'expedition_status', kind: 'tool', mode: 'enforce', source: 'desktop' }

    expect(decisions()).toEqual([
      { ...common, surface: 'expedition', target: 'model_not_allowed:status', ts: expect.any(String) },
      { ...common, surface: 'expedition', target: 'model_not_allowed:call', ts: expect.any(String) }
    ])

    const file = readFileSync(path.join(athenaDir, POLICY_DECISIONS_FILE), 'utf8')
    expect(file).not.toContain(SERVED)
    expect(file).not.toContain('127.0.0.1')
  })
})
