// F19 slice 02: the HPC session. One SSH connection to a login host that several users work over: each is told
// when it comes, goes and comes back, and opens its own channels on the live client. The sign-in is one object for
// every session, so one password entered once serves two login hosts, and a refused one is gone for both.
// Everything runs against stand-in login nodes on loopback (hpc-bridge.test-helper.ts); no real host is contacted.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Client } from 'ssh2'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { BridgeKeyProvider } from './hpc-bridge-keys'
import { readBridgeUser } from './hpc-bridge-user'
import {
  keyLine,
  type KeyPair,
  type LoginAccount,
  type LoginNode,
  newKeyPair,
  startLoginNode
} from './hpc-bridge.test-helper'
import { HpcSession, type HpcSessionUser, HpcSignIn } from './hpc-session'

const HOST = '127.0.0.1'
const USER = 'researcher1'
const PASSWORD = 'correct horse battery staple'

const TIMINGS = {
  backoffMs: [20, 40, 80],
  hostKeyRetryMs: 60_000,
  keepaliveCountMax: 2,
  keepaliveIntervalMs: 80,
  readyTimeoutMs: 5000
}

let home: string
let login: LoginNode
let other: LoginNode
let account: LoginAccount
let userKey: KeyPair
let sessions: HpcSession[]
let log: string[]

const pinsOf = (...nodes: LoginNode[]) =>
  Object.fromEntries(nodes.map(node => [`${HOST}:${node.port}`, [keyLine(node.hostKey.public)]]))

const signInWith = (keyProvider: BridgeKeyProvider = () => null) =>
  new HpcSignIn({ athenaDir: home, keyProvider, log: line => log.push(line) })

function sessionTo(node: LoginNode, signIn: HpcSignIn, hostKeys = pinsOf(login, other)): HpcSession {
  const session = new HpcSession({
    host: HOST,
    hostKeys,
    log: line => log.push(line),
    port: node.port,
    signIn,
    timings: TIMINGS
  })

  sessions.push(session)

  return session
}

interface Watcher {
  /** Each client the user was handed, in order. */
  clients: Client[]
  /** What the user was told, in order: `connected`, `disconnected:<reason>`, `blocked:<state>`… */
  seen: string[]
  user: HpcSessionUser
}

/** A stub user: it does nothing over the connection but write down what the session tells it. */
function watcher(): Watcher {
  const seen: string[] = []
  const clients: Client[] = []

  return {
    clients,
    seen,
    user: {
      blocked: (state, reason) => seen.push(`blocked:${state}${reason ? `:${reason}` : ''}`),
      closed: () => seen.push('closed'),
      connected: client => {
        clients.push(client)
        seen.push('connected')
      },
      connecting: () => seen.push('connecting'),
      disconnected: (reason, auth) => seen.push(`disconnected:${reason}:${auth}`)
    }
  }
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const told = (who: Watcher, what: string[]) => vi.waitFor(() => expect(who.seen).toEqual(what), { timeout: 5000 })

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-session-'))
  userKey = newKeyPair()
  account = { password: PASSWORD, username: USER }
  login = await startLoginNode({ account, authorizedKey: userKey.public, route: () => null })
  other = await startLoginNode({ account, authorizedKey: userKey.public, route: () => null })
  sessions = []
  log = []
})

afterEach(async () => {
  for (const session of sessions) {
    session.close()
  }

  await login.close()
  await other.close()
  rmSync(home, { force: true, recursive: true })
})

describe('the HPC session', () => {
  test('two users see the connection come, go and come back, and each works on the live client', async () => {
    const signIn = signInWith()
    const session = sessionTo(login, signIn)
    const forwards = watcher()
    const runner = watcher()
    session.attach(forwards.user)
    session.attach(runner.user)

    expect(session.client).toBeNull()
    signIn.enter(USER, PASSWORD)
    await session.open()

    await told(forwards, ['connecting', 'connected'])
    await told(runner, ['connecting', 'connected'])
    expect(runner.clients[0]).toBe(forwards.clients[0])
    expect(session.client).toBe(runner.clients[0])

    // The second user opens a channel of its own on the connection the first one uses.
    await new Promise<void>(resolve => session.client!.forwardOut(HOST, 0, 'node.test', 7, () => resolve()))
    expect(login.forwards).toEqual([{ host: 'node.test', port: 7 }])

    login.drop()

    const dropped = ['connecting', 'connected', 'disconnected:connection_lost:password', 'connected']
    await told(forwards, dropped)
    await told(runner, dropped)
    expect(runner.clients[1]).toBe(forwards.clients[1])
    expect(runner.clients[1]).not.toBe(runner.clients[0])
    expect(session.client).toBe(runner.clients[1])

    // The reconnect asked nobody: the password came from the sign-in's memory, once per connection.
    expect(login.passwords).toEqual([PASSWORD, PASSWORD])
    expect(login.connections).toBe(2)
    expect(readBridgeUser(home)).toBe(USER)
  })

  test('a user that left is told nothing more; close tells the others and stops the reconnect', async () => {
    const signIn = signInWith()
    const session = sessionTo(login, signIn)
    const stays = watcher()
    const leaves = watcher()
    session.attach(stays.user)
    const detach = session.attach(leaves.user)

    signIn.enter(USER, PASSWORD)
    await session.open()
    await told(leaves, ['connecting', 'connected'])

    detach()
    session.close()

    expect(stays.seen).toEqual(['connecting', 'connected', 'closed'])
    expect(leaves.seen).toEqual(['connecting', 'connected'])
    expect(session.client).toBeNull()

    await pause(150)
    expect(login.connections).toBe(1)
    expect(stays.seen).toEqual(['connecting', 'connected', 'closed'])
    // Closing a session is not signing out: the sign-in still holds what the next open needs.
    expect(signIn.credential()).toBe('password')
  })

  test('one sign-in serves the sessions of two login hosts', async () => {
    const signIn = signInWith()
    const models = sessionTo(login, signIn)
    const cluster = sessionTo(other, signIn)
    const first = watcher()
    const second = watcher()
    models.attach(first.user)
    cluster.attach(second.user)

    // Before the dialog: neither has anything to sign in with, and neither host is contacted.
    await Promise.all([models.open(), cluster.open()])
    expect([first.seen, second.seen]).toEqual([['blocked:no_key'], ['blocked:no_key']])
    expect(login.connections + other.connections).toBe(0)

    signIn.enter(USER, PASSWORD)
    await Promise.all([models.open(), cluster.open()])

    await told(first, ['blocked:no_key', 'connecting', 'connected'])
    await told(second, ['blocked:no_key', 'connecting', 'connected'])
    expect(models.client).not.toBe(cluster.client)
    expect([login.passwords, other.passwords]).toEqual([[PASSWORD], [PASSWORD]])
  })

  test('a password one login host refuses is forgotten for every session and never sent again', async () => {
    const signIn = signInWith()
    const models = sessionTo(login, signIn)
    const cluster = sessionTo(other, signIn)
    const first = watcher()
    const second = watcher()
    models.attach(first.user)
    cluster.attach(second.user)

    signIn.enter(USER, 'not the password')
    await models.open()

    await told(first, ['connecting', 'disconnected:auth_failed:password'])
    expect(signIn.credential()).toBe('none')
    expect(signIn.username).toBeNull()
    expect(readBridgeUser(home)).toBeNull()

    await cluster.open()
    expect(second.seen).toEqual(['blocked:no_key'])

    await pause(150)
    expect(login.passwords).toEqual(['not the password'])
    expect(login.connections).toBe(1)
    expect(other.connections).toBe(0)
    expect(log.join('\n')).not.toContain('not the password')
  })

  test('a configured key signs in every session, and a password entered beside it is dropped unused', async () => {
    const signIn = signInWith(() => ({ privateKey: userKey.private, username: USER }))
    const session = sessionTo(login, signIn)
    const user = watcher()
    session.attach(user.user)

    signIn.enter(USER, PASSWORD)
    await session.open()

    await told(user, ['connecting', 'connected'])
    expect(signIn.credential()).toBe('key')
    expect(login.passwords).toEqual([])
    expect(login.auth.every(entry => entry.method === 'publickey')).toBe(true)

    login.drop()
    await told(user, ['connecting', 'connected', 'disconnected:connection_lost:key', 'connected'])
  })

  test('a host without a pinned key is never contacted, and one with another key is sent nothing', async () => {
    const signIn = signInWith()
    signIn.enter(USER, PASSWORD)

    const unpinned = sessionTo(login, signIn, pinsOf(other))
    const first = watcher()
    unpinned.attach(first.user)
    await unpinned.open()

    expect(first.seen).toEqual(['blocked:host_key_unknown'])
    expect(login.connections).toBe(0)

    const wrongKey = sessionTo(login, signIn, { [`${HOST}:${login.port}`]: [keyLine(other.hostKey.public)] })
    const second = watcher()
    wrongKey.attach(second.user)
    await wrongKey.open()

    await told(second, ['connecting', 'disconnected:host_key_mismatch:password'])
    expect(login.auth).toEqual([])
    expect(login.passwords).toEqual([])
    // The host's fault, not the password's: it is kept for when the host answers with the pinned key.
    expect(signIn.credential()).toBe('password')
  })

  test('nothing is dialed while no user has a use for a connection', async () => {
    const signIn = signInWith()
    const session = sessionTo(login, signIn)
    const user = watcher()
    let wanted = false
    let asked = 0

    session.attach({
      ...user.user,
      prepare: async () => {
        asked += 1

        return wanted
      }
    })

    signIn.enter(USER, PASSWORD)
    await session.open()
    await vi.waitFor(() => expect(asked).toBeGreaterThan(1))
    expect(login.connections).toBe(0)
    expect(user.seen).toEqual([])

    // Asked again on the retry backoff: the session connects once a user wants it. A user with no `prepare`
    // always does.
    wanted = true
    await told(user, ['connected'])
    expect(login.connections).toBe(1)
  })
})
