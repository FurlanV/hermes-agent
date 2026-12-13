// F28 slice 47: a warning before one of the user's workbench keys expires. Once a day while connected, main reads
// the user's key list (`GET /api/v2/users/{username}/v2_keys`) and tells the window the comment and expiry date of
// each key that expires within 14 days. With no key near its end there is no warning. Nothing else of the list
// leaves main: it is never written to a file, logged, or given to anything but the window.
//
// Main is installed as in the app on a throwaway Profile; the workbench is the stand-in on loopback
// (expedition-standin.ts), whose address and authority main is given as only a test does.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_KEY_EXPIRY_TIMINGS, expeditionExpiringKeys, readExpeditionKeyList } from './expedition-key-expiry'
import { type ExpeditionStandin, type StandinKeyDetails, startExpeditionStandin } from './expedition-standin'
import { EXPEDITION_CHANNELS, EXPEDITION_EXPIRY_WARNING_DAYS, type ExpeditionState } from './expedition-types'
import { installExpeditionForTest } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const KEY = 'fake-expedition-key-for-tests-0000-not-real-47aa'
const DAY = 86_400_000
const SOON_COMMENT = 'Athena on the laptop, made in December'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-expedition-expiry-'))
  athenaDir = path.join(home, 'athena')
  cipher = testCipher()
  standins = []
})

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

const keyDetails = (comment: string, expiresInMs: number, id: string): StandinKeyDetails => ({
  audiences: ['API'],
  comments: comment,
  created_at: new Date(Date.now() - 30 * DAY).toISOString(),
  expiry_date: new Date(Date.now() + expiresInMs).toISOString(),
  key_id: id
})

async function standinWith(keys?: StandinKeyDetails[]): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, ...(keys ? { keys } : {}) })
  standins.push(standin)

  return standin
}

/** Main with row F28 on and the key saved in an earlier run, started now: it reads at launch. */
function startWithKey(standin: ExpeditionStandin, everyMs = 60_000) {
  const install = {
    expiryTimings: { everyMs },
    httpLimits: { timeoutMs: 1500 },
    statusTimings: { backoffMs: [60_000] },
    workbench: { baseUrl: standin.url, ca: standin.ca }
  }

  const before = installExpeditionForTest({
    athenaDir,
    cipher,
    features: { F28: 'on' },
    install: { ...install, app: { whenReady: () => new Promise(() => {}) } }
  })

  before.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

  return installExpeditionForTest({
    athenaDir,
    cipher,
    features: { F28: 'on' },
    install: { ...install, app: { whenReady: () => Promise.resolve() } }
  })
}

const keyListReads = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => request.path.endsWith('/v2_keys'))

/** Every file under a folder, with its bytes. */
function filesUnder(dir: string): { bytes: Buffer; file: string }[] {
  return readdirSync(dir).flatMap(name => {
    const file = path.join(dir, name)

    return statSync(file).isDirectory() ? filesUnder(file) : [{ bytes: readFileSync(file), file }]
  })
}

describe('which keys are warned of', () => {
  test('a key that expires within 14 days, the soonest first; not one already expired, nor one further off', () => {
    const now = Date.parse('2026-12-13T12:00:00Z')

    expect(EXPEDITION_EXPIRY_WARNING_DAYS).toBe(14)
    expect(EXPEDITION_KEY_EXPIRY_TIMINGS.everyMs).toBe(DAY)
    expect(
      expeditionExpiringKeys(
        [
          { comment: 'far', expiresAt: now + 15 * DAY },
          { comment: 'in ten days', expiresAt: now + 10 * DAY },
          { comment: 'gone', expiresAt: now - DAY },
          { comment: 'tomorrow', expiresAt: now + DAY },
          { comment: 'on the fourteenth day', expiresAt: now + 14 * DAY }
        ],
        now
      )
    ).toEqual([
      { comment: 'tomorrow', expiresAt: '2026-12-14T12:00:00.000Z' },
      { comment: 'in ten days', expiresAt: '2026-12-23T12:00:00.000Z' },
      { comment: 'on the fourteenth day', expiresAt: '2026-12-27T12:00:00.000Z' }
    ])
  })

  test('only the comment and the date are kept from the list; a comment is one line and cut short', async () => {
    const standin = await standinWith([
      { ...keyDetails('two\nlines', 3 * DAY, 'k1') },
      { ...keyDetails('x'.repeat(500), 4 * DAY, 'k2') },
      { ...keyDetails('no date', 0, 'k3'), expiry_date: '' },
      { ...keyDetails('', 5 * DAY, 'k4') }
    ])

    const list = await readExpeditionKeyList({ baseUrl: standin.url, ca: standin.ca }, KEY, 'researcher1')

    expect('keys' in list && list.keys.map(key => Object.keys(key).sort())).toEqual([
      ['comment', 'expiresAt'],
      ['comment', 'expiresAt'],
      ['comment', 'expiresAt']
    ])
    expect('keys' in list && list.keys.map(key => key.comment.length <= 200)).toEqual([true, true, true])
    expect('keys' in list && list.keys[0]!.comment).toBe('two lines')
    expect(standin.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'GET /api/v2/users/researcher1/v2_keys'
    ])
  })

  test('another user`s list is not read: the workbench refuses, and a name that is not one sends nothing', async () => {
    const standin = await standinWith()
    const target = { baseUrl: standin.url, ca: standin.ca }

    expect(await readExpeditionKeyList(target, KEY, 'someone-else')).toEqual({ failure: 'not_permitted' })
    expect(await readExpeditionKeyList(target, KEY, '../projects')).toEqual({ failure: 'bad_parameter' })
    expect(standin.requests).toHaveLength(1)
  })
})

describe('the warning in main', () => {
  test('with a key that expires within 14 days, the window is told its comment and date, once connected', async () => {
    const soon = keyDetails(SOON_COMMENT, 5 * DAY, 'key-soon')

    const standin = await standinWith([
      keyDetails('Athena desktop', 90 * DAY, 'key-later'),
      soon,
      keyDetails('Old notebook key', -2 * DAY, 'key-gone')
    ])

    const app = startWithKey(standin)

    await vi.waitFor(() =>
      expect(app.expedition.state().expiring).toEqual([{ comment: SOON_COMMENT, expiresAt: soon.expiry_date }])
    )
    expect(standin.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'POST /api/v2/auth/validate_key',
      'GET /api/v2/users/researcher1/v2_keys'
    ])
    expect(keyListReads(standin)[0]!.keyMatched).toBe(true)

    const status = app.invoke(EXPEDITION_CHANNELS.status) as ExpeditionState

    expect(status).toMatchObject({
      connection: { state: 'connected', username: 'researcher1' },
      expiring: [{ comment: SOON_COMMENT, expiresAt: soon.expiry_date }]
    })
    expect((app.sent.at(-1)![1] as ExpeditionState).expiring).toEqual(status.expiring)

    // Only dates and comments leave main: no id, no audience, no other key's comment.
    const told = JSON.stringify(app.sent)

    for (const piece of [
      'key-soon',
      'key-later',
      'Athena desktop',
      'Old notebook key',
      'audiences',
      'created_at',
      KEY
    ]) {
      expect(told, piece).not.toContain(piece)
    }

    // Never in a file, never in the log.
    expect(filesUnder(home).filter(({ bytes }) => bytes.includes(SOON_COMMENT))).toEqual([])
    expect(app.log.filter(line => line.includes(SOON_COMMENT) || line.includes('key-soon'))).toEqual([])
    expect(app.log).toContain('[athena] expedition: key list read: read')
  })

  test('with no key near its end there is no warning', async () => {
    const standin = await standinWith([
      keyDetails('Athena', 90 * DAY, 'k1'),
      keyDetails('Other', 15 * DAY + 3_600_000, 'k2')
    ])

    const app = startWithKey(standin)

    await vi.waitFor(() => expect(keyListReads(standin)).toHaveLength(1))
    await vi.waitFor(() => expect(app.log).toContain('[athena] expedition: key list read: read'))
    expect(app.expedition.state()).not.toHaveProperty('expiring')
    expect(app.invoke(EXPEDITION_CHANNELS.status)).not.toHaveProperty('expiring')
  })

  test('the list is read again a day later while connected, and not at all while not connected', async () => {
    const standin = await standinWith([keyDetails(SOON_COMMENT, 3 * DAY, 'k1')])
    const app = startWithKey(standin, 150)

    await vi.waitFor(() => expect(keyListReads(standin).length).toBeGreaterThanOrEqual(2), { timeout: 3000 })

    // The key goes: no more reads, and the warning goes with it.
    app.invoke(EXPEDITION_CHANNELS.remove)
    const reads = keyListReads(standin).length

    expect(app.expedition.state()).not.toHaveProperty('expiring')
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(keyListReads(standin)).toHaveLength(reads)
  })

  test('while the workbench is unreachable or refuses the key, the list is not read', async () => {
    const refusing = await standinWith([keyDetails(SOON_COMMENT, 3 * DAY, 'k1')])

    refusing.refuseKey()
    const app = startWithKey(refusing)

    await vi.waitFor(() => expect(app.expedition.state().key.refused).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(keyListReads(refusing)).toEqual([])
    expect(app.expedition.state()).not.toHaveProperty('expiring')
  })

  test('a passing Test connection starts the reads too', async () => {
    const standin = await standinWith([keyDetails(SOON_COMMENT, 3 * DAY, 'k1')])

    const app = installExpeditionForTest({
      athenaDir,
      cipher,
      features: { F28: 'on' },
      install: { httpLimits: { timeoutMs: 1500 }, workbench: { baseUrl: standin.url, ca: standin.ca } }
    })

    await app.invoke(EXPEDITION_CHANNELS.test, { key: KEY })
    await vi.waitFor(() => expect(app.expedition.state().expiring).toHaveLength(1))
    expect(keyListReads(standin)).toHaveLength(1)
  })
})
