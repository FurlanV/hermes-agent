// F28 slice 13: the status read at launch, for the Expedition item in the status bar. Once the app is ready, with
// row F28 on and a key saved, main makes one read (`POST /api/v2/auth/validate_key`) and tells the windows the user
// the workbench named. With no saved key nothing is sent. Off the VPN the read ends unreachable, the key stays, and it
// is read again on a backoff. A key the workbench refuses is marked refused and not sent again.
//
// Main is installed as in the app on a throwaway Profile, started twice for a restart; the workbench is the stand-in
// on loopback (expedition-standin.ts), whose address and authority main is given as only a test does. Backoffs are
// shortened to milliseconds.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_CREDENTIAL_FILE } from './expedition-credential'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_STATUS_TIMINGS } from './expedition-status'
import { EXPEDITION_CHANNELS, type ExpeditionState } from './expedition-types'
import { installExpeditionForTest } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const KEY = 'fake-expedition-key-for-tests-0000-not-real-13aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-status-'))
  athenaDir = path.join(home, 'athena')
  cipher = testCipher()
  standins = []
  certificates ??= newCertificates()
})

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

async function standinWith(options: Parameters<typeof startExpeditionStandin>[0] = {}): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates, ...options })
  standins.push(standin)

  return standin
}

/** A port on 127.0.0.1 that nothing listens on (until a test starts the stand-in there): the workbench off the VPN. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>(resolve => server.close(() => resolve()))

  return port
}

interface Start {
  backoffMs?: number[]
  features?: Record<string, string>
  /** Whether the app says it is ready (default: at once). */
  ready?: boolean
}

/** Main with row F28 on, reaching the workbench at `baseUrl`. Started again by calling it again: a restart. */
function start(baseUrl: string, options: Start = {}) {
  return installExpeditionForTest({
    athenaDir,
    cipher,
    features: options.features ?? { F28: 'on' },
    install: {
      app: { whenReady: () => (options.ready === false ? new Promise(() => {}) : Promise.resolve()) },
      httpLimits: { timeoutMs: 1500 },
      statusTimings: { backoffMs: options.backoffMs ?? [60_000] },
      workbench: { baseUrl, ca: certificates.ca }
    }
  })
}

/** Save the key, in an app that is not ready yet, so nothing is read: what a user did in an earlier run. */
function saveKeyBefore(baseUrl: string): void {
  const app = start(baseUrl, { ready: false })

  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
  expect(app.expedition.state().connection).toBeUndefined()
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** The status reads the stand-in saw (once connected, main also reads the key list: slice 47). */
const statusReads = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => request.path === '/api/v2/auth/validate_key')

const pushed = (app: ReturnType<typeof start>): ExpeditionState[] =>
  app.sent.filter(([channel]) => channel === EXPEDITION_CHANNELS.changed).map(([, state]) => state as ExpeditionState)

describe('the status read at launch', () => {
  test('the backoff starts at half a minute and grows to a quarter of an hour', () => {
    expect(EXPEDITION_STATUS_TIMINGS.backoffMs).toEqual([30_000, 60_000, 120_000, 300_000, 600_000, 900_000])
  })

  test('with no saved key, a start sends nothing to the workbench', async () => {
    const standin = await standinWith()
    const app = start(standin.url)

    await pause(100)
    expect(standin.requests).toEqual([])
    expect(app.invoke(EXPEDITION_CHANNELS.status)).not.toHaveProperty('connection')
    expect(app.sent).toEqual([])
  })

  test('with a saved key, a start sends one read and the window is told the user', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)
    expect(standin.requests).toEqual([])

    const app = start(standin.url)

    await vi.waitFor(() =>
      expect(app.expedition.state().connection).toEqual({ state: 'connected', username: 'researcher1' })
    )
    expect(statusReads(standin)).toHaveLength(1)
    expect(standin.requests[0]).toMatchObject({
      body: '{"audience":"API"}',
      keyMatched: true,
      method: 'POST',
      path: '/api/v2/auth/validate_key'
    })
    expect(app.invoke(EXPEDITION_CHANNELS.status)).toMatchObject({
      connection: { state: 'connected', username: 'researcher1' },
      key: { saved: true }
    })
    // The windows were told it was being read, then who is connected.
    expect(pushed(app).map(state => state.connection)).toEqual([
      { state: 'checking' },
      { state: 'connected', username: 'researcher1' }
    ])

    // Once: connected, nothing more is read.
    await pause(100)
    expect(statusReads(standin)).toHaveLength(1)
    expect(app.log.filter(line => line.includes('status read'))).toEqual([
      '[athena] expedition: status read: connected'
    ])

    for (const line of app.log) {
      expect(line).not.toContain(KEY)
    }

    expect(JSON.stringify(app.sent)).not.toContain(KEY)
  })

  test('the read waits for the app to be ready', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)
    start(standin.url, { ready: false })

    await pause(100)
    expect(standin.requests).toEqual([])
  })

  test('off the VPN the item says unreachable, the key stays, and the read is tried again later until it connects', async () => {
    const port = await freePort()
    const baseUrl = `https://127.0.0.1:${port}`

    saveKeyBefore(baseUrl)

    const app = start(baseUrl, { backoffMs: [50, 100] })

    await vi.waitFor(() =>
      expect(app.expedition.state().connection).toEqual({ failure: 'unreachable', state: 'unreachable' })
    )
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
    expect(readFileSync(path.join(athenaDir, EXPEDITION_CREDENTIAL_FILE)).length).toBeGreaterThan(0)

    // Back on the VPN: the workbench answers at the same address, and the next read finds it.
    const standin = await startExpeditionStandin({ key: KEY, port, tls: certificates })
    standins.push(standin)

    await vi.waitFor(
      () => expect(app.expedition.state().connection).toEqual({ state: 'connected', username: 'researcher1' }),
      { timeout: 3000 }
    )
    expect(statusReads(standin)).toHaveLength(1)
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
    expect(app.log.filter(line => line.includes('status read'))[0]).toBe(
      '[athena] expedition: status read: unreachable'
    )
  })

  test('each read that fails waits longer, and the key is never marked refused for it', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)
    standin.failWith(503)

    const app = start(standin.url, { backoffMs: [30, 60, 5000] })

    // The third read has ended (not only reached the stand-in).
    await vi.waitFor(
      () => {
        expect(statusReads(standin)).toHaveLength(3)
        expect(app.log.filter(line => line.includes('status read'))).toHaveLength(3)
      },
      { timeout: 3000 }
    )
    expect(app.expedition.state()).toMatchObject({
      connection: { failure: 'workbench_error', state: 'unreachable' },
      key: { saved: true }
    })
    expect(app.expedition.state().key.refused).toBeUndefined()

    // The third wait is the long one: no fourth read yet.
    await pause(300)
    expect(statusReads(standin)).toHaveLength(3)
  })

  test('a key the workbench refuses is kept, marked refused, and not sent again, not even after a restart', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)
    standin.refuseKey()

    const app = start(standin.url, { backoffMs: [30] })

    await vi.waitFor(() => expect(app.expedition.state().key).toEqual({ canSave: true, refused: true, saved: true }))
    expect(app.expedition.state()).not.toHaveProperty('connection')
    expect(statusReads(standin)).toHaveLength(1)

    await pause(200)
    expect(statusReads(standin)).toHaveLength(1)

    start(standin.url, { backoffMs: [30] })
    await pause(200)
    expect(statusReads(standin)).toHaveLength(1)
  })

  test('removing the key while a read waits drops it', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)
    standin.failWith(503)

    const app = start(standin.url, { backoffMs: [150] })

    await vi.waitFor(() => expect(statusReads(standin)).toHaveLength(1))
    await vi.waitFor(() => expect(app.expedition.state().connection?.state).toBe('unreachable'))
    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(app.expedition.state()).toEqual({
      baseUrl: 'https://research.apps.dap.sickkids.ca',
      key: { canSave: true, saved: false }
    })

    await pause(400)
    expect(statusReads(standin)).toHaveLength(1)
  })

  test('a new key forgets what was known of the old one, and is not read until it is tested', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)

    const app = start(standin.url)

    await vi.waitFor(() => expect(app.expedition.state().connection?.state).toBe('connected'))
    app.invoke(EXPEDITION_CHANNELS.save, { key: `${KEY}-new` })
    expect(app.expedition.state()).not.toHaveProperty('connection')
    await pause(100)
    expect(statusReads(standin)).toHaveLength(1)
  })

  test('the user`s Test connection stands for a read: it shows the user, and an unreachable test is tried again', async () => {
    const standin = await standinWith()
    // Not ready: no read at launch, only the user's test.
    const app = start(standin.url, { backoffMs: [50], ready: false })

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    expect(app.expedition.state()).not.toHaveProperty('connection')

    standin.failWith(503)
    await app.invoke(EXPEDITION_CHANNELS.test)
    expect(app.expedition.state().connection).toEqual({ failure: 'workbench_error', state: 'unreachable' })

    standin.resetControls()
    await vi.waitFor(() =>
      expect(app.expedition.state().connection).toEqual({ state: 'connected', username: 'researcher1' })
    )
    expect(statusReads(standin)).toHaveLength(2)
  })

  test('with row F28 off a start sends nothing, even with a key saved', async () => {
    const standin = await standinWith()

    saveKeyBefore(standin.url)

    const app = start(standin.url, { features: { F28: 'off' } })

    await pause(100)
    expect(standin.requests).toEqual([])
    expect(app.expedition.state()).not.toHaveProperty('connection')
  })
})
