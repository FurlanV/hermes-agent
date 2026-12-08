// F19 slice 14: the app's HPC sessions. One owner of the sign-in and of one session per login host, for those who
// work over a connection (the local-models bridge, the HPC cluster). A holder that comes while the connection is up
// is handed it; one that leaves does not cut what another is doing; the last one leaving closes it. Signing out is
// of the HPC as a whole. And one command on the login host (hpc-exec.ts): its output, its exit code, its time limit.
// Everything runs against a stand-in login node on loopback (hpc-cluster.test-helper.ts); no real host is contacted.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Client } from 'ssh2'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { BridgeKeyProvider } from './hpc-bridge-keys'
import { readBridgeUser } from './hpc-bridge-user'
import { keyLine, newKeyPair } from './hpc-bridge.test-helper'
import {
  type ClusterAccount,
  type ClusterNode,
  type ExecHandler,
  localShell,
  startClusterNode
} from './hpc-cluster.test-helper'
import { hpcExec, shellQuote } from './hpc-exec'
import type { HpcSessionUser } from './hpc-session'
import { type HpcSessionHold, HpcSessions } from './hpc-sessions'

const HOST = '127.0.0.1'
const USER = 'researcher1'
const PASSWORD = 'correct horse battery staple'
const FAST = { backoffMs: [20, 40, 80], hostKeyRetryMs: 60_000, keepaliveCountMax: 2, keepaliveIntervalMs: 80 }

let home: string
let node: ClusterNode
let account: ClusterAccount
let exec: ExecHandler
let owners: { holds: HpcSessionHold[] }[]

function owner(keyProvider: BridgeKeyProvider = () => null) {
  const holds: HpcSessionHold[] = []

  const sessions = new HpcSessions({
    athenaDir: home,
    hostKeys: { [`${HOST}:${node.port}`]: [keyLine(node.hostKey.public)] },
    keyProvider,
    timings: FAST
  })

  owners.push({ holds })

  return {
    hold: (user: HpcSessionUser) => {
      const hold = sessions.hold(HOST, node.port, user)
      holds.push(hold)

      return hold
    },
    sessions
  }
}

interface Watcher {
  clients: Client[]
  /** What the holder was told, in order. */
  seen: string[]
  user: HpcSessionUser
}

function watcher(wanted = true): Watcher {
  const seen: string[] = []
  const clients: Client[] = []

  return {
    clients,
    seen,
    user: {
      blocked: (state, reason) => void seen.push(`blocked:${state}${reason ? `:${reason}` : ''}`),
      closed: () => void seen.push('closed'),
      connected: client => {
        clients.push(client)
        seen.push('connected')
      },
      connecting: () => void seen.push('connecting'),
      disconnected: reason => void seen.push(`disconnected:${reason}`),
      prepare: async () => {
        seen.push('prepare')

        return wanted
      }
    }
  }
}

const told = (who: Watcher, what: string, times = 1) =>
  vi.waitFor(() => expect(who.seen.filter(entry => entry === what)).toHaveLength(times), { timeout: 5000 })

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'athena-hpc-sessions-'))
  account = { password: PASSWORD, username: USER }
  exec = () => ({ code: 0 })
  node = await startClusterNode({ account, exec: command => exec(command) })
  owners = []
})

afterEach(async () => {
  for (const { holds } of owners) {
    holds.forEach(hold => hold.release())
  }

  await node.close()
  rmSync(home, { force: true, recursive: true })
})

describe('holding a session', () => {
  test('nothing connects until a holder opens; a second holder is handed the connection that is up', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const second = watcher()
    const a = hold(first.user)
    const b = hold(second.user)
    sessions.signIn.enter(USER, PASSWORD)

    expect(a.client).toBeNull()
    expect(node.connections).toBe(0)

    await a.open()
    await told(first, 'connected')
    // The one who only holds is told nothing and has no connection.
    expect(second.seen).toEqual([])
    expect(b.client).toBeNull()

    await b.open()
    expect(second.seen).toEqual(['prepare', 'connecting', 'connected'])
    expect(second.clients[0]).toBe(first.clients[0])
    expect(b.client).toBe(a.client)
    // Nothing was dialed anew, and the first holder was not disturbed.
    expect(first.seen).toEqual(['prepare', 'connecting', 'connected'])
    expect(node.connections).toBe(1)
    expect(node.passwords).toEqual([PASSWORD])
  })

  test('a holder that leaves does not cut the other; the last one leaving closes the connection', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const second = watcher()
    const a = hold(first.user)
    const b = hold(second.user)
    sessions.signIn.enter(USER, PASSWORD)
    await a.open()
    await told(first, 'connected')
    await b.open()

    a.release()
    expect(a.client).toBeNull()
    expect(b.client).toBe(second.clients[0])
    expect((await hpcExec(b.client!, 'true', { timeoutMs: 2000 })).code).toBe(0)
    expect(node.open()).toBe(1)

    // The one that left comes back: the same connection again.
    await a.open()
    expect(first.clients.at(-1)).toBe(second.clients[0])

    a.release()
    b.release()
    expect(second.seen.at(-1)).not.toBe('closed')
    await vi.waitFor(() => expect(node.open()).toBe(0))
    expect(node.connections).toBe(1)
  })

  test('alone on the session, opening again connects anew, as a session does', async () => {
    const { hold, sessions } = owner()
    const only = watcher()
    const a = hold(only.user)
    sessions.signIn.enter(USER, PASSWORD)
    await a.open()
    await told(only, 'connected')
    await a.open()
    await told(only, 'connected', 2)

    expect(only.clients[1]).not.toBe(only.clients[0])
    expect(node.connections).toBe(2)
  })

  test('a holder with no use for the connection is not handed it, and one overtaken while it prepared neither', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const idle = watcher(false)
    const a = hold(first.user)
    const b = hold(idle.user)
    sessions.signIn.enter(USER, PASSWORD)
    await a.open()
    await told(first, 'connected')

    await b.open()
    expect(idle.seen).toEqual(['prepare'])

    const late = watcher()
    const c = hold(late.user)
    const opening = c.open()
    c.release()
    await opening
    expect(late.seen).toEqual(['prepare'])
  })

  test('when the connection drops every holder is told, and each gets the new one', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const second = watcher()
    sessions.signIn.enter(USER, PASSWORD)
    await hold(first.user).open()
    await told(first, 'connected')
    await hold(second.user).open()

    node.drop()
    await told(first, 'connected', 2)
    await told(second, 'connected', 2)

    expect(second.seen).toContain('disconnected:connection_lost')
    expect(second.clients[1]).toBe(first.clients[1])
    expect(node.passwords).toEqual([PASSWORD, PASSWORD])
  })
})

describe('the sign-in of every session', () => {
  test('the password is kept while a holder wants a session, and forgotten when none does', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const second = watcher()
    const a = hold(first.user)
    const b = hold(second.user)
    sessions.signIn.enter(USER, PASSWORD)
    await a.open()
    await told(first, 'connected')
    await b.open()

    sessions.forgetPasswordUnlessHeld(first.user)
    expect(sessions.signIn.credential()).toBe('password')

    b.release()
    sessions.forgetPasswordUnlessHeld()
    expect(sessions.signIn.credential()).toBe('password')

    sessions.forgetPasswordUnlessHeld(first.user)
    expect(sessions.signIn.credential()).toBe('none')
  })

  test('signing out forgets the password, closes the connection and tells everyone but the one who asked', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const heard: string[] = []
    const asked = () => void heard.push('the one who asked')
    sessions.onSignedOut(asked)
    const off = sessions.onSignedOut(() => void heard.push('gone'))
    sessions.onSignedOut(() => void heard.push('another'))
    off()
    sessions.signIn.enter(USER, PASSWORD)
    await hold(first.user).open()
    await told(first, 'connected')

    sessions.signOut(asked)

    expect(heard).toEqual(['another'])
    expect(first.seen.at(-1)).toBe('closed')
    expect(sessions.signIn.credential()).toBe('none')
    expect(sessions.signIn.username).toBe(USER)
    await vi.waitFor(() => expect(node.open()).toBe(0))
  })

  test('saving the same user name signs nobody out; another name does, and Forget does', async () => {
    const { hold, sessions } = owner()
    const first = watcher()
    const heard: string[] = []
    sessions.onSignedOut(() => void heard.push('signed out'))
    sessions.signIn.enter(USER, PASSWORD)
    await hold(first.user).open()
    await told(first, 'connected')

    expect(sessions.rememberUser(USER)).toBe(false)
    expect([heard, first.seen.at(-1), sessions.signIn.credential()]).toEqual([[], 'connected', 'password'])

    expect(sessions.rememberUser('someone2')).toBe(true)
    expect([heard, first.seen.at(-1), sessions.signIn.credential()]).toEqual([['signed out'], 'closed', 'none'])
    expect([sessions.signIn.username, readBridgeUser(home)]).toEqual(['someone2', 'someone2'])

    sessions.forgetUser()
    expect(heard).toEqual(['signed out', 'signed out'])
    expect([sessions.signIn.username, readBridgeUser(home)]).toEqual([null, null])
  })

  test('a connection on a configured key is not closed by a sign-out', async () => {
    const key = newKeyPair()
    await node.close()
    node = await startClusterNode({ authorizedKey: key.public })
    const { hold, sessions } = owner(() => ({ privateKey: key.private, username: USER }))
    const first = watcher()
    const a = hold(first.user)
    await a.open()
    await told(first, 'connected')

    sessions.signOut()

    expect(first.seen.at(-1)).toBe('connected')
    expect(a.client).toBe(first.clients[0])
  })
})

describe('one command on the login host', () => {
  async function connected(): Promise<Client> {
    const { hold, sessions } = owner()
    const only = watcher()
    sessions.signIn.enter(USER, PASSWORD)
    await hold(only.user).open()
    await told(only, 'connected')

    return only.clients[0]
  }

  test('answers what the command printed on each output and how it ended, with no terminal and no input', async () => {
    // The command answers once its input has ended: nothing can be typed to it, so it never waits for a line.
    exec = async () => {
      await vi.waitFor(() => expect(node.inputsEnded).toBe(1))

      return { code: 3, stderr: 'to the error output', stdout: 'to the output' }
    }

    const client = await connected()

    expect(await hpcExec(client, 'anything --at all', { timeoutMs: 2000 })).toEqual({
      code: 3,
      stderr: 'to the error output',
      stdout: 'to the output',
      timedOut: false
    })
    expect(node.commands).toEqual(['anything --at all'])
    expect(node.ptys).toBe(0)
  })

  test('a command past its time limit is cut off', async () => {
    exec = () => ({ hang: true })
    const client = await connected()
    const started = Date.now()

    expect(await hpcExec(client, 'sleep forever', { timeoutMs: 80 })).toEqual({
      code: null,
      stderr: '',
      stdout: '',
      timedOut: true
    })
    expect(Date.now() - started).toBeLessThan(2000)
    // The connection is still good for the next command.
    exec = () => ({ stdout: 'next' })
    expect((await hpcExec(client, 'next', { timeoutMs: 2000 })).stdout).toBe('next')
  })

  test('output past the limit is dropped, not kept', async () => {
    exec = () => ({ stdout: 'x'.repeat(300_000) })
    const client = await connected()
    const result = await hpcExec(client, 'yes', { maxBytes: 1000, timeoutMs: 5000 })

    expect(result).toMatchObject({ code: 0, timedOut: false })
    expect(result.stdout).toBe('x'.repeat(1000))
  })

  test('a connection that is gone cannot start a command; one that goes under it ends it with no exit code', async () => {
    const client = await connected()

    exec = () => {
      node.drop()

      return { hang: true }
    }

    expect(await hpcExec(client, 'cut', { timeoutMs: 5000 })).toMatchObject({ code: null, timedOut: false })
    await expect(hpcExec(client, 'after', { timeoutMs: 1000 })).rejects.toThrow()
  })

  test('a quoted value is one word to the shell, whatever is in it', () => {
    expect(shellQuote('plain')).toBe(`'plain'`)
    expect(shellQuote(`it's`)).toBe(`'it'\\''s'`)
    expect(shellQuote('')).toBe(`''`)
  })

  test.skipIf(process.platform === 'win32')('a real shell reads a quoted value back unchanged', async () => {
    exec = localShell(home)
    const client = await connected()

    for (const value of [`it's "here" $(id) \`id\` $HOME ; & | > \\ * ~ é`, `'`, `a\nb`, ' -n ']) {
      const result = await hpcExec(client, `printf %s ${shellQuote(value)}`, { timeoutMs: 5000 })

      expect(result).toMatchObject({ code: 0, stdout: value })
    }
  })
})
