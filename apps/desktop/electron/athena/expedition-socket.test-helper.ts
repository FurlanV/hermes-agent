// The Expedition socket in main for the tests (F28 slices 14 to 16): `installExpeditionForTest` (expedition.test-helper.ts)
// with `installAthenaExpeditionSocket` over the same `Expedition` and client config, reaching the stand-in workbench
// (expedition-standin.ts) at the address and with the authority a test gives. The plugin's half of the protocol is
// hpc-socket.test-helper.ts. The model rule (slice 17) is stood aside (`everyModel`), as the HPC's tests of other
// rules do, unless a test asks for main's own check (`checkModels`).
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'

import { expect, vi } from 'vitest'

import {
  type ExpeditionAgentSessions,
  type ExpeditionAgentSessionTimings,
  installAthenaExpeditionSessions
} from './expedition-agent-session'
import { type ExpeditionChatMarks, installAthenaExpeditionChats } from './expedition-chats'
import type { ExpeditionOverview } from './expedition-overview'
import type { ExpeditionRunTimings } from './expedition-project-runs'
import {
  EXPEDITION_SOCKET_FILES,
  type ExpeditionSocketOps,
  type ExpeditionSocketOpsOptions,
  installAthenaExpeditionSocket
} from './expedition-socket'
import {
  type ExpeditionSubmits,
  type ExpeditionSubmitTimings,
  installAthenaExpeditionSubmits
} from './expedition-submit'
import { type ExpeditionTestApp, type ExpeditionTestOptions, installExpeditionForTest } from './expedition.test-helper'
import type { HpcSocketServer } from './hpc-socket'
import { everyModel, type Pointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'

/** Short socket timings, so a test does not wait for the app's. */
export const EXPEDITION_SOCKET_FAST = { handshakeMs: 500, pingMs: 50, probeMs: 200 }

export interface ExpeditionSocketTestOptions extends Omit<ExpeditionTestOptions, 'features'> {
  /** The stand-in's address (`standin.url`), or one where nothing listens. */
  baseUrl: string
  /** The stand-in's authority. */
  ca: string
  /** Default: row F28 on. */
  features?: Record<string, string>
  /** Stand-in operations added to the socket's (slice 15: one declared `full`). */
  socketOps?: ExpeditionSocketOps
  /**
   * Slice 17: check each request's route against the verified config, as main does. Default: off (`everyModel`), for
   * the tests of other rules, whose requests carry no route.
   */
  checkModels?: boolean
  /** Slice 21: the sessions' timings (a short wait for the user's answer). */
  sessionTimings?: Partial<ExpeditionAgentSessionTimings>
  /** Slice 21: whether a window is there to show a dialog in (default: yes). */
  hasWindow?: boolean
  /** Slice 27: the transfer's limits (a smaller largest file). */
  transfer?: ExpeditionSocketOpsOptions['transfer']
  /** Slice 30: the job dialog's timings (a short wait for the user's answer). */
  submitTimings?: Partial<ExpeditionSubmitTimings>
  /** Slice 29: makes the overview the socket shares (one with a test clock); default: the socket's own. */
  overview?: (expedition: ExpeditionTestApp['expedition']) => ExpeditionOverview
  /** What main installs before Expedition: the record of the projects' runs (F39 slice 18). */
  before?: (app: ExpeditionTestApp) => void
  /** The pace of that record's looks at the workbench. */
  runTimings?: Partial<ExpeditionRunTimings>
}

export interface ExpeditionSocketTestApp extends ExpeditionTestApp {
  /** Tell main the policies changed, as a config sync does (the socket starts or stops with row F28). */
  policiesChanged: () => void
  /** The pointer file the plugin reads. */
  pointer: () => Pointer
  /** The app quits: the socket stops and its pointer file goes. */
  quit: () => void
  server: HpcSocketServer
  /** Slice 44: the chats that used Expedition, installed as in the app over the same window. */
  chats: ExpeditionChatMarks
  /** The agents' sessions (slice 21), installed as in the app over the same `Expedition` and window. */
  sessions: ExpeditionAgentSessions
  /** The jobs the agent proposes (slice 30), installed as in the app over the same `Expedition` and window. */
  submits: ExpeditionSubmits
  /**
   * One request over the socket, as the plugin sends it: the result line (null when there was none). `extra` adds
   * fields to the request (slice 17: its `route`).
   */
  ask: (
    op: string,
    args?: Record<string, unknown>,
    extra?: Record<string, unknown>
  ) => Promise<null | Record<string, unknown>>
}

/** Main with Expedition and its socket, as in the app. Resolves once the socket listens (with row F28 on). */
export async function installExpeditionSocketForTest(
  options: ExpeditionSocketTestOptions
): Promise<ExpeditionSocketTestApp> {
  const features = options.features ?? { F28: 'on' }

  const { before, checkModels, hasWindow, overview, runTimings, sessionTimings, socketOps, submitTimings, transfer, ...rest } = options

  const app = installExpeditionForTest({
    ...rest,
    features,
    install: {
      httpLimits: { timeoutMs: 1500 },
      statusTimings: { backoffMs: [60_000] },
      workbench: { baseUrl: options.baseUrl, ca: options.ca },
      ...options.install
    }
  })

  const quits: (() => void)[] = []

  before?.(app)

  const sessions = installAthenaExpeditionSessions({
    allWindows: () => (hasWindow === false ? [] : app.allWindows()),
    athenaDir: options.athenaDir,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    ipcMain: app.ipcMain,
    log: line => app.log.push(line),
    timings: sessionTimings
  })

  const submits = installAthenaExpeditionSubmits({
    allWindows: () => (hasWindow === false ? [] : app.allWindows()),
    athenaDir: options.athenaDir,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    ipcMain: app.ipcMain,
    log: line => app.log.push(line),
    runTimings,
    timings: submitTimings
  })

  const chats = installAthenaExpeditionChats({
    allWindows: () => (hasWindow === false ? [] : app.allWindows()),
    athenaDir: options.athenaDir,
    clientConfig: () => app.clientConfig,
    ipcMain: app.ipcMain
  })

  const server = installAthenaExpeditionSocket({
    app: { on: (_event, listener) => quits.push(listener) },
    athenaDir: options.athenaDir,
    chats,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    log: line => app.log.push(line),
    modelAllowed: checkModels ? undefined : everyModel,
    ops: socketOps,
    overview: overview?.(app.expedition),
    sessions,
    submits,
    timings: EXPEDITION_SOCKET_FAST,
    transfer
  })

  // The first start runs in the background, as in the app.
  if (features.F28 === 'on' && options.variant !== 'stock') {
    await vi.waitFor(() => expect(server.listening).toBe(true))
  }

  const pointer = (): Pointer =>
    JSON.parse(readFileSync(path.join(options.athenaDir, EXPEDITION_SOCKET_FILES.pointer), 'utf8')) as Pointer

  return {
    ...app,
    ask: async (op, args = {}, extra = {}) => (await request(pointer(), op, args, undefined, extra)).result,
    chats,
    policiesChanged: () => applyMainPolicies(app.clientConfig.snapshot()),
    pointer,
    quit: () => quits.splice(0).forEach(quit => quit()),
    server,
    sessions,
    submits
  }
}

/** A port on 127.0.0.1 that nothing listens on (until a test starts the stand-in there): the workbench off the VPN. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>(resolve => server.close(() => resolve()))

  return port
}
