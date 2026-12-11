// F26 slice 05: main checks again that the model which asked for an HPC request may use the HPC tools. The plugin
// sends the route it admitted (where the model request went); main admits it only when it is a model the verified
// client config allows, on the forward main holds. Anything else is answered `model_not_allowed` and recorded.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { type HpcModelRoute, hpcRouteModel, profileGatewayUrl, readModelRoute } from './hpc-model-route'
import { hpcRefusalRecorder } from './hpc-refusal-record'
import { hpcModelRefusedHandler, HpcSocketServer } from './hpc-socket'
import { HPC_SOCKET_ERRORS, type HpcSocketRequest } from './hpc-socket-types'
import { readPointer, request } from './hpc-socket.test-helper'
import { HPC_MODEL_REFUSED_CHANNEL } from './hpc-view-types'

const PORT = 49731
const SERVED = 'DevQuasar/Qwen.Qwen3.8-27B-GGUF'
const LOCAL: HpcModelRoute = { base_url: `http://127.0.0.1:${PORT}/v1`, model: SERVED }
const GATEWAY: HpcModelRoute = { base_url: 'https://athena-app-01.internal.example/v1', model: 'gpt-6-luna' }

const config = (hpc: Record<string, unknown> = {}) => ({
  hpc,
  local_models: {
    enabled: true,
    models: { deepseek: { name: 'deepseek-v4f-moe', server: 'hpc-llm' }, qwen: { name: SERVED } },
    servers: { 'hpc-llm': { host: '172.20.22.0', port: 9071 } },
    target_host: 'cn3825.ccm.sickkids.ca',
    target_port: 9931
  },
  models: {
    allowed: [
      { id: 'gpt-6-luna', label: 'Luna' },
      { id: 'qwen', label: 'Qwen', provider: 'bridge' },
      { id: 'deepseek', label: 'DeepSeek', provider: 'bridge' }
    ],
    default: 'gpt-6-luna'
  }
})

const bridge = {
  address: '127.0.0.1',
  connectedAt: '2026-12-11T00:00:00Z',
  port: PORT,
  servers: { default: PORT, 'hpc-llm': 49732 }
}

const state = (hpc: Record<string, unknown> = {}, hpcBridge: null | typeof bridge = bridge) => ({
  snapshot: { config: config(hpc), ...(hpcBridge ? { hpcBridge } : {}) }
})

describe('hpcRouteModel', () => {
  test('a local model on the forward main holds is allowed', () => {
    expect(hpcRouteModel(LOCAL, state())).toBe('qwen')
    expect(hpcRouteModel({ base_url: 'http://127.0.0.1:49732/v1', model: 'deepseek-v4f-moe' }, state())).toBe(
      'deepseek'
    )
    expect(hpcRouteModel({ base_url: `http://[::1]:${PORT}/v1`, model: SERVED }, state())).toBe('qwen')
    expect(hpcRouteModel({ base_url: `http://localhost:${PORT}/v1/`, model: SERVED }, state())).toBe('qwen')
  })

  test.each<[string, HpcModelRoute | null]>([
    ['no route', null],
    ['a gateway model', GATEWAY],
    ['the forward, another model', { ...LOCAL, model: 'gpt-6-luna' }],
    ['loopback, not the forward', { ...LOCAL, base_url: `http://127.0.0.1:${PORT + 5}/v1` }],
    ["the other server's forward", { ...LOCAL, base_url: 'http://127.0.0.1:49732/v1' }],
    ['not loopback', { ...LOCAL, base_url: `http://10.0.0.5:${PORT}/v1` }],
    ['https', { ...LOCAL, base_url: `https://127.0.0.1:${PORT}/v1` }],
    ['not an address', { ...LOCAL, base_url: 'not a url' }]
  ])('refused: %s', (_why, route) => {
    expect(hpcRouteModel(route, state())).toBeNull()
  })

  test('with no bridge up, no local model is allowed', () => {
    expect(hpcRouteModel(LOCAL, state({}, null))).toBeNull()
  })

  test('the list decides: empty, or leaving the model out, refuses it', () => {
    expect(hpcRouteModel(LOCAL, state({ allowed_models: [] }))).toBeNull()
    expect(hpcRouteModel(LOCAL, state({ allowed_models: ['deepseek'] }))).toBeNull()
    expect(hpcRouteModel(LOCAL, state({ allowed_models: ['qwen'] }))).toBe('qwen')
  })

  test('a gateway model an admin listed is admitted on the gateway address only (slice 13)', () => {
    const listed = { ...state({ allowed_models: ['gpt-6-luna'] }), gatewayUrl: `${GATEWAY.base_url}/` }

    expect(hpcRouteModel(GATEWAY, listed)).toBe('gpt-6-luna')
    expect(hpcRouteModel({ ...GATEWAY, model: 'gpt-6-sol' }, listed)).toBeNull() // another alias on the same address
    expect(hpcRouteModel({ ...GATEWAY, base_url: 'https://elsewhere.example/v1' }, listed)).toBeNull()
    expect(hpcRouteModel(GATEWAY, { ...state({ allowed_models: ['gpt-6-luna'] }), gatewayUrl: null })).toBeNull()
    expect(hpcRouteModel(GATEWAY, { ...state(), gatewayUrl: GATEWAY.base_url })).toBeNull() // not listed
    // Taken off the list: refused at its next request.
    expect(hpcRouteModel(GATEWAY, { ...state({ allowed_models: ['qwen'] }), gatewayUrl: GATEWAY.base_url })).toBeNull()
  })

  test('with no snapshot, nothing is allowed', () => {
    expect(hpcRouteModel(LOCAL, { snapshot: null })).toBeNull()
  })
})

describe('readModelRoute', () => {
  test('reads the plugin route and nothing that is not one', () => {
    expect(readModelRoute({ base_url: `${LOCAL.base_url}/`, model: SERVED })).toEqual(LOCAL)
    expect(readModelRoute(undefined)).toBeNull()
    expect(readModelRoute({ base_url: LOCAL.base_url })).toBeNull()
    expect(readModelRoute({ base_url: 7, model: SERVED })).toBeNull()
    expect(readModelRoute({ base_url: '', model: SERVED })).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('the socket refuses what the check refuses', () => {
  let athenaDir: string
  let server: HpcSocketServer
  let paused: boolean
  let refused: HpcSocketRequest[]

  beforeEach(async () => {
    athenaDir = mkdtempSync(path.join(tmpdir(), 'hmr-'))
    paused = false
    refused = []
    const record = hpcRefusalRecorder({ athenaDir })

    server = new HpcSocketServer({
      athenaDir,
      enabled: () => true,
      modelAllowed: request => hpcRouteModel(request.route, state()) !== null,
      onModelRefused: request => {
        refused.push(request)
        record('hpc_status', { code: 'model_not_allowed', subject: request.op })
      },
      ops: { status: { deadlineMs: 5000, run: async () => ({ status: 'connected' }) } },
      paused: () => paused,
      timings: { handshakeMs: 500, pingMs: 20 }
    })
    await server.start()
    await vi.waitFor(() => expect(server.listening).toBe(true))
  })

  afterEach(() => {
    server.stop()
    rmSync(athenaDir, { force: true, recursive: true })
  })

  const status = (extra: Record<string, unknown> = {}) =>
    request(readPointer(athenaDir), 'status', {}, undefined, extra).then(answer => answer.result)

  test('a request on the forward is answered; one with no route or a gateway route is refused and recorded once', async () => {
    expect(await status({ route: LOCAL })).toMatchObject({ ok: true, result: { status: 'connected' } })

    for (const extra of [{}, { route: GATEWAY }, { route: 'x' }]) {
      expect(await status(extra)).toMatchObject({
        error: 'model_not_allowed',
        message: HPC_SOCKET_ERRORS.model_not_allowed,
        ok: false
      })
    }

    expect(refused.map(r => r.op)).toEqual(['status', 'status', 'status'])
    const lines = readFileSync(path.join(athenaDir, 'policy-decisions.jsonl'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({
      action: 'refused',
      id: 'hpc_status',
      surface: 'hpc',
      target: 'model_not_allowed:status'
    })
    expect(lines[0]).not.toContain(SERVED)
    expect(lines[0]).not.toContain('gpt-6-luna')
  })

  test('paused wins over model_not_allowed', async () => {
    paused = true
    expect(await status({ route: GATEWAY })).toMatchObject({ error: 'paused', ok: false })
    expect(refused).toEqual([])
  })

  test('a check that throws refuses', async () => {
    server.stop()
    server = new HpcSocketServer({
      athenaDir,
      enabled: () => true,
      modelAllowed: () => {
        throw new Error('boom')
      },
      ops: { status: { deadlineMs: 5000, run: async () => ({ status: 'connected' }) } },
      timings: { handshakeMs: 500, pingMs: 20 }
    })
    await server.start()
    expect(await status({ route: LOCAL })).toMatchObject({ error: 'model_not_allowed', ok: false })
  })
})

describe('hpcModelRefusedHandler', () => {
  const windows = () => {
    const sent: { channel: string; payload: unknown }[] = []

    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) }
    }

    return { all: () => [win] as never, sent }
  }

  const snapshot = (features: Record<string, string> = {}) => ({
    snapshot: () => ({ config: { ...config(), features: { F19: 'on', F20: 'on', ...features } } }) as never
  })

  test('records the refused tool and tells the windows which chat it was', () => {
    const win = windows()
    const recorded: [string, unknown][] = []

    const handle = hpcModelRefusedHandler({
      allWindows: win.all,
      clientConfig: () => snapshot(),
      record: (tool, refusal) => recorded.push([tool, refusal])
    })

    handle({ args: { chat: 'chat-1', tool: 'hpc_run' }, id: '1', op: 'model_refused', route: GATEWAY })
    handle({ args: {}, id: '2', op: 'files', route: null })
    handle({ args: { tool: 'not_a_tool' }, id: '3', op: 'model_refused', route: null })

    expect(recorded).toEqual([
      ['hpc_run', { code: 'model_not_allowed', subject: 'call' }],
      ['hpc_files', { code: 'model_not_allowed', subject: 'files' }],
      ['hpc_status', { code: 'model_not_allowed', subject: 'call' }]
    ])
    expect(win.sent).toEqual([
      { channel: HPC_MODEL_REFUSED_CHANNEL, payload: { chat: 'chat-1' } },
      { channel: HPC_MODEL_REFUSED_CHANNEL, payload: { chat: null } },
      { channel: HPC_MODEL_REFUSED_CHANNEL, payload: { chat: null } }
    ])
  })

  test('with row F20 off the windows are told nothing; the refusal is still recorded', () => {
    const win = windows()
    const recorded: unknown[] = []

    const handle = hpcModelRefusedHandler({
      allWindows: win.all,
      clientConfig: () => snapshot({ F20: 'off' }),
      record: (...args) => recorded.push(args)
    })

    handle({ args: { chat: 'chat-1' }, id: '1', op: 'status', route: null })
    expect(recorded).toHaveLength(1)
    expect(win.sent).toEqual([])
  })
})

describe('profileGatewayUrl', () => {
  test("reads the Profile's gateway address, and again when the file changes", () => {
    const home = mkdtempSync(path.join(tmpdir(), 'hgw-'))
    const athena = path.join(home, 'athena')

    try {
      expect(profileGatewayUrl(athena)).toBeNull()
      writeFileSync(
        path.join(home, 'config.yaml'),
        `providers:\n  athena-gateway:\n    base_url: ${GATEWAY.base_url}/\n`
      )
      expect(profileGatewayUrl(athena)).toBe(GATEWAY.base_url)
      writeFileSync(
        path.join(home, 'config.yaml'),
        'providers:\n  athena-gateway:\n    base_url: not-a-url-but-longer\n'
      )
      expect(profileGatewayUrl(athena)).toBeNull()
      writeFileSync(path.join(home, 'config.yaml'), ': [')
      expect(profileGatewayUrl(athena)).toBeNull()
    } finally {
      rmSync(home, { force: true, recursive: true })
    }
  })
})
