// F28 slice 12: Test connection from Settings › Expedition, against the stand-in workbench on loopback
// (expedition-standin.ts). One call, `POST /api/v2/auth/validate_key`, sent by expedition-http.ts, the one place that
// adds the key. Each failure kind gives its text; a redirect to another host is not followed and the key is not sent
// there; a typed key can be tested before it is saved and a failed test saves nothing; after a 401 the key stays in
// its file, is marked refused and is not sent by itself again; a valid key names its user; a key without the
// audience "API" gets the text that names it; no answer and no log line holds the key.
//
// The stand-in has an address with a port, which the signed config refuses, and an authority the system does not
// trust: main is given both (`workbench`), as only a test does. The config still names its default workbench.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { validateExpeditionKey } from './expedition-connection'
import { EXPEDITION_CREDENTIAL_FILE } from './expedition-credential'
import {
  EXPEDITION_CALLS,
  EXPEDITION_HTTP_LIMITS,
  expeditionNetworkFailure,
  expeditionRequest,
  expeditionUrl
} from './expedition-http'
import { type ExpeditionStandin, newCertificates, startExpeditionStandin } from './expedition-standin'
import {
  EXPEDITION_CHANNELS,
  EXPEDITION_NETWORK_SENTENCE,
  EXPEDITION_TEST_FAILURES,
  type ExpeditionTestFailure,
  expeditionTestPassed,
  type ExpeditionTestResult
} from './expedition-types'
import { installExpeditionForTest } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const KEY = 'fake-expedition-key-for-tests-0000-not-real-7c4d'
const WRONG_KEY = 'fake-expedition-key-for-tests-9999-not-real-0b1e'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-test-'))
  athenaDir = path.join(home, 'athena')
  cipher = testCipher()
  standins = []
})

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

async function standinWith(options: Parameters<typeof startExpeditionStandin>[0] = {}): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, ...options })
  standins.push(standin)

  return standin
}

/** Main with row F28 on, reaching the stand-in. Started again by calling it again, with the same Profile. */
const start = (standin: ExpeditionStandin, config?: Record<string, unknown>) =>
  installExpeditionForTest({
    athenaDir,
    cipher,
    config,
    features: { F28: 'on' },
    install: { httpLimits: { timeoutMs: 1500 }, workbench: { baseUrl: standin.url, ca: standin.ca } }
  })

const test$ = async (app: ReturnType<typeof start>, key?: string) =>
  (await app.invoke(EXPEDITION_CHANNELS.test, key === undefined ? undefined : { key })) as ExpeditionTestResult

const failureOf = (result: ExpeditionTestResult): ExpeditionTestFailure | null =>
  'failure' in result ? result.failure : null

/** The key, and pieces of it a careless mask would show. */
function holdsNoPiece(text: string): void {
  for (const piece of [KEY, KEY.slice(0, 8), KEY.slice(-8), WRONG_KEY]) {
    expect(text.includes(piece), `holds ${piece}`).toBe(false)
  }
}

describe('Test connection with the saved key', () => {
  test('a valid key: one call to validate_key with the key and the audience "API", and the user the workbench named', async () => {
    const standin = await standinWith()
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    const result = await test$(app)

    expect(result).toMatchObject({ ok: true, username: 'researcher1' })
    expect(expeditionTestPassed('researcher1')).toBe('Connected to the workbench as researcher1.')
    expect(standin.requests).toHaveLength(1)
    expect(standin.requests[0]).toMatchObject({
      body: '{"audience":"API"}',
      keyMatched: true,
      method: 'POST',
      path: '/api/v2/auth/validate_key',
      status: 200
    })
    expect(standin.requests[0]!.headers['content-type']).toBe('application/json')
    expect(EXPEDITION_CALLS.validateKey).toEqual({ method: 'POST', path: '/api/v2/auth/validate_key' })
    holdsNoPiece(JSON.stringify(result))
  })

  test('not configured: a config whose section Athena refuses sends nothing', async () => {
    const standin = await standinWith()
    const app = start(standin, { expedition: { base_url: 'http://research.apps.dap.sickkids.ca' } })

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    expect(failureOf(await test$(app))).toBe('not_configured')
    expect(standin.requests).toEqual([])
  })

  test('no key saved and none typed: nothing is sent', async () => {
    const standin = await standinWith()

    expect(failureOf(await test$(start(standin)))).toBe('no_key')
    expect(standin.requests).toEqual([])
  })

  test('after a 401 the key is still in its file, the view says refused, and it is not sent by itself until tested or replaced', async () => {
    const standin = await standinWith()
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    standin.refuseKey()

    const result = await test$(app)
    expect(failureOf(result)).toBe('key_refused')
    expect(result.state.key).toEqual({ canSave: true, refused: true, saved: true })
    expect(existsSync(path.join(athenaDir, EXPEDITION_CREDENTIAL_FILE))).toBe(true)
    expect(app.expedition.credential.usableKey()).toBeNull()
    expect(app.sent.at(-1)).toEqual([EXPEDITION_CHANNELS.changed, result.state])

    // Started again: still refused, still kept.
    const again = start(standin)
    expect(again.expedition.state().key).toMatchObject({ refused: true, saved: true })
    expect(again.expedition.credential.usableKey()).toBeNull()

    // The user tests it again once the workbench takes it: the mark is cleared.
    standin.refuseKey(false)
    expect(await test$(again)).toMatchObject({ ok: true, state: { key: { canSave: true, saved: true } } })
    expect(again.expedition.credential.usableKey()).toBe(KEY)
  })

  test('a timeout, an unreachable workbench or a bad certificate never marks the key refused', async () => {
    const standin = await standinWith()
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    standin.answerSlowly(Infinity)

    expect(failureOf(await test$(app))).toBe('no_answer')
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
  })
})

describe('each failure kind, against the stand-in', () => {
  async function failureFor(
    arrange: (standin: ExpeditionStandin) => Promise<void> | void,
    options: { audiences?: string[]; ca?: string; closed?: boolean } = {}
  ): Promise<{ app: ReturnType<typeof start>; failure: ExpeditionTestFailure | null; standin: ExpeditionStandin }> {
    const standin = await standinWith(options.audiences ? { audiences: options.audiences } : {})

    const app = installExpeditionForTest({
      athenaDir,
      cipher,
      features: { F28: 'on' },
      install: { httpLimits: { timeoutMs: 1000 }, workbench: { baseUrl: standin.url, ca: options.ca ?? standin.ca } }
    })

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    await arrange(standin)

    if (options.closed) {
      await standin.close()
    }

    return { app, failure: failureOf(await test$(app)), standin }
  }

  test('unreachable: nothing listens there, and the text says the workbench is reached only on the hospital network or its VPN', async () => {
    const { app, failure } = await failureFor(() => {}, { closed: true })

    expect(failure).toBe('unreachable')
    expect(EXPEDITION_TEST_FAILURES.unreachable).toContain(EXPEDITION_NETWORK_SENTENCE)
    expect(EXPEDITION_NETWORK_SENTENCE).toBe('The workbench is reached only from the hospital network or its VPN.')
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
  })

  test('certificate: an authority this computer does not trust, and the key is not sent', async () => {
    const { app, failure, standin } = await failureFor(() => {}, { ca: newCertificates().ca })

    expect(failure).toBe('certificate')
    expect(standin.requests).toEqual([])
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
  })

  test('key refused: 401', async () => {
    expect((await failureFor(standin => standin.refuseKey())).failure).toBe('key_refused')
  })

  test('a key without the audience "API": the text names the audience, and the key is marked refused', async () => {
    const { app, failure } = await failureFor(() => {}, { audiences: ['ML'] })

    expect(failure).toBe('no_audience')
    expect(EXPEDITION_TEST_FAILURES.no_audience).toContain('the audience "API"')
    expect(app.expedition.state().key).toMatchObject({ refused: true })
  })

  test('not permitted: 403', async () => {
    expect((await failureFor(standin => standin.failWith(403))).failure).toBe('not_permitted')
  })

  test('not a workbench: a sign-in page, a 404, or a redirect', async () => {
    expect((await failureFor(standin => standin.answerNotAWorkbench())).failure).toBe('not_a_workbench')
    expect((await failureFor(standin => standin.failWith(404))).failure).toBe('not_a_workbench')
    expect((await failureFor(standin => standin.redirectTo('https://127.0.0.1:1'))).failure).toBe('not_a_workbench')
  })

  test('no answer: nothing within the limit', async () => {
    expect((await failureFor(standin => standin.answerSlowly(Infinity))).failure).toBe('no_answer')
  })

  test('another error of the workbench', async () => {
    expect((await failureFor(standin => standin.failWith(500))).failure).toBe('workbench_error')
  })

  test('every kind has its own fixed text', () => {
    const texts = Object.values(EXPEDITION_TEST_FAILURES)

    expect(new Set(texts).size).toBe(texts.length)
    expect(Object.keys(EXPEDITION_TEST_FAILURES).sort()).toEqual([
      'certificate',
      'key_refused',
      'no_answer',
      'no_audience',
      'no_key',
      'not_a_workbench',
      'not_configured',
      'not_permitted',
      'unreachable',
      'workbench_error'
    ])
  })
})

describe('a redirect', () => {
  test('to another host is not followed, and the key is not sent there', async () => {
    const elsewhere = await standinWith({ key: 'fake-elsewhere-key-not-real' })
    const standin = await standinWith()
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    standin.redirectTo(elsewhere.url)

    expect(failureOf(await test$(app))).toBe('not_a_workbench')
    expect(standin.requests.map(request => request.status)).toEqual([302])
    expect(elsewhere.requests).toEqual([])
    // A redirect is not the workbench refusing the key.
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
  })
})

describe('a typed key', () => {
  test('can be tested before it is saved; it is saved once the workbench takes it', async () => {
    const standin = await standinWith()
    const app = start(standin)

    const result = await test$(app, `  ${KEY}\n`)

    expect(result).toMatchObject({ ok: true, state: { key: { canSave: true, saved: true } }, username: 'researcher1' })
    expect(standin.requests[0]!.keyMatched).toBe(true)
    expect(start(standin).expedition.credential.key()).toBe(KEY)
  })

  test('a failed test saves nothing, marks nothing, and leaves the saved key as it was', async () => {
    const standin = await standinWith()
    const app = start(standin)

    expect(failureOf(await test$(app, WRONG_KEY))).toBe('key_refused')
    expect(existsSync(path.join(athenaDir, EXPEDITION_CREDENTIAL_FILE))).toBe(false)
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: false })

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    expect(failureOf(await test$(app, WRONG_KEY))).toBe('key_refused')
    expect(app.expedition.state().key).toEqual({ canSave: true, saved: true })
    expect(app.expedition.credential.key()).toBe(KEY)
    expect(standin.requests.map(request => request.keyMatched)).toEqual([false, false])
  })

  test('one that is not a key is refused before anything is sent', async () => {
    const standin = await standinWith()
    const app = start(standin)

    expect(await test$(app, 'two words')).toMatchObject({ ok: false, problem: 'invalid' })
    expect(standin.requests).toEqual([])
  })
})

describe('the key stays in main', () => {
  test('no answer, no push and no log line holds the key, whatever the test said', async () => {
    const standin = await standinWith()
    const app = start(standin)
    const answers: unknown[] = []

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    answers.push(await test$(app))
    standin.refuseKey()
    answers.push(await test$(app))
    standin.resetControls()
    standin.failWith(500, `echo ${KEY}`)
    answers.push(await test$(app))
    standin.resetControls()
    answers.push(await test$(app, WRONG_KEY))
    standin.redirectTo('https://127.0.0.1:1')
    answers.push(await test$(app))
    standin.resetControls()
    answers.push(app.invoke(EXPEDITION_CHANNELS.status))

    holdsNoPiece(JSON.stringify(answers))
    holdsNoPiece(JSON.stringify(app.sent))
    holdsNoPiece(app.log.join('\n'))
    expect(app.log.filter(line => line.includes('connection test'))).toEqual([
      '[athena] expedition: connection test: passed',
      '[athena] expedition: connection test: key_refused',
      '[athena] expedition: connection test: workbench_error',
      '[athena] expedition: connection test: key_refused',
      '[athena] expedition: connection test: not_a_workbench'
    ])
    // And the file never holds it in clear.
    expect(readFileSync(path.join(athenaDir, EXPEDITION_CREDENTIAL_FILE)).includes(KEY)).toBe(false)
  })

  test('a second Test connection while one runs gets its answer: one call', async () => {
    const standin = await standinWith()
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    const [first, second] = await Promise.all([test$(app), test$(app)])

    expect(first).toEqual(second)
    expect(standin.requests).toHaveLength(1)
  })
})

describe('expedition-http.ts', () => {
  test('sends only over https to the workbench`s own origin, on the call`s fixed path', () => {
    expect(expeditionUrl('https://research.apps.dap.sickkids.ca', 'validateKey').href).toBe(
      'https://research.apps.dap.sickkids.ca/api/v2/auth/validate_key'
    )
    expect(expeditionUrl('https://research.apps.dap.sickkids.ca/some/path?q=1', 'validateKey').href).toBe(
      'https://research.apps.dap.sickkids.ca/api/v2/auth/validate_key'
    )
    expect(() => expeditionUrl('http://research.apps.dap.sickkids.ca', 'validateKey')).toThrow(/https/)
    expect(() => expeditionUrl('https://user:pass@research.apps.dap.sickkids.ca', 'validateKey')).toThrow(/https/)
  })

  test('a 30 s limit and a 1 MiB cap; an answer over the cap is cut off', async () => {
    expect(EXPEDITION_HTTP_LIMITS).toEqual({ maxBytes: 1024 * 1024, timeoutMs: 30_000 })

    const standin = await standinWith()
    standin.failWith(500, 'x'.repeat(4000))

    expect(
      await expeditionRequest({ baseUrl: standin.url, ca: standin.ca }, 'validateKey', KEY, {
        body: { audience: 'API' },
        limits: { maxBytes: 1000 }
      })
    ).toEqual({ failure: 'too_large' })
    expect(await validateExpeditionKey({ baseUrl: standin.url, ca: standin.ca }, KEY, { maxBytes: 1000 })).toEqual({
      failure: 'not_a_workbench'
    })
  })

  test('names a failure from Node`s error by its code only', () => {
    for (const code of [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNREFUSED',
      'ECONNRESET',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ETIMEDOUT'
    ]) {
      expect(expeditionNetworkFailure(Object.assign(new Error('x'), { code })), code).toBe('unreachable')
    }

    for (const code of [
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'ERR_SSL_WRONG_VERSION_NUMBER'
    ]) {
      expect(expeditionNetworkFailure(Object.assign(new Error('x'), { code })), code).toBe('certificate')
    }

    expect(expeditionNetworkFailure(null)).toBe('unreachable')
  })
})
