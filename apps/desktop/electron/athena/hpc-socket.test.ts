// F19 slice 16: the local socket of Electron main, the one way from the `athena_hpc` hermes plugin to the cluster.
// Where it listens, who may use it, the handshake, the pings, the deadline, and what a request gets when something
// is wrong. The plugin's half is played by a second implementation (hpc-socket.test-helper.ts). The operations here
// are stand-ins; the real one, `status`, has its own file (hpc-status.test.ts). POSIX only: a Windows named pipe
// cannot be opened here, so of Windows only the choice of the pipe's name is tested.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync
} from 'node:fs'
import { createServer } from 'node:net'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { HpcSocketServer } from './hpc-socket'
import { chooseHpcSocketEndpoint, MAX_SOCKET_PATH_BYTES } from './hpc-socket-endpoint'
import { HPC_SOCKET_ERRORS, HPC_SOCKET_MAX_DEADLINE_MS, HpcSocketError, type HpcSocketOps } from './hpc-socket-types'
import { ask, dial, readPointer, request } from './hpc-socket.test-helper'

const posix = process.platform !== 'win32'
const FAST = { handshakeMs: 150, pingMs: 20, probeMs: 200 }
const mode = (file: string) => statSync(file).mode & 0o777

let home: string
let athenaDir: string
let log: string[]
let enabled: boolean
let servers: HpcSocketServer[]
/** What the stand-in operations saw. */
let seen: { aborted: unknown[]; release: (() => void)[]; started: number }

const ops: HpcSocketOps = {
  big: { deadlineMs: 5000, run: async () => ({ text: 'x'.repeat(8 * 1024 * 1024) }) },
  boom: {
    deadlineMs: 5000,
    run: async () => {
      throw new Error('ENOENT: /Users/someone/private-path')
    }
  },
  echo: { deadlineMs: 5000, run: async args => ({ echo: args }) },
  picky: {
    deadlineMs: 5000,
    run: async () => {
      throw new HpcSocketError('bad_request')
    }
  },
  short: { deadlineMs: 60, run: (_args, call) => waitFor(call.signal) },
  slow: { deadlineMs: 5000, run: (_args, call) => waitFor(call.signal) },
  // More than main ever allows: capped at 360 s.
  week: { deadlineMs: 7 * 24 * 3600 * 1000, run: (_args, call) => waitFor(call.signal) }
}

/** An operation that works until the test lets it end, and records why its signal aborted. */
function waitFor(signal: AbortSignal): Promise<Record<string, unknown>> {
  seen.started += 1
  signal.addEventListener('abort', () => seen.aborted.push(signal.reason), { once: true })

  return new Promise(resolve => seen.release.push(() => resolve({ done: true })))
}

function server(options: { dir?: string; runtimeDir?: string } = {}): HpcSocketServer {
  const made = new HpcSocketServer({
    athenaDir: options.dir ?? athenaDir,
    enabled: () => enabled,
    log: line => log.push(line),
    ops,
    runtimeDir: options.runtimeDir,
    timings: FAST
  })

  servers.push(made)

  return made
}

async function started(options: { dir?: string; runtimeDir?: string } = {}): Promise<HpcSocketServer> {
  const made = server(options)

  await made.start()
  expect(made.listening).toBe(true)

  return made
}

beforeEach(() => {
  // Short on purpose: a socket path has a hard limit, and the system temp folder of macOS uses half of it.
  home = mkdtempSync('/tmp/ahs-')
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
  log = []
  enabled = true
  servers = []
  seen = { aborted: [], release: [], started: 0 }
})

afterEach(() => {
  vi.useRealTimers()

  for (const made of servers) {
    made.stop()
  }

  rmSync(home, { force: true, recursive: true })
})

describe.skipIf(!posix)('where main listens', () => {
  test('the socket is in the Profile, and the pointer file names it once main listens; both are the user`s only', async () => {
    await started()

    const pointer = readPointer(athenaDir)

    expect(pointer).toEqual({
      path: path.join(athenaDir, 'hpc.sock'),
      pid: process.pid,
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      transport: 'unix',
      v: 1
    })
    expect(lstatSync(pointer.path).isSocket()).toBe(true)
    expect(mode(pointer.path)).toBe(0o600)
    expect(mode(path.join(athenaDir, 'hpc-socket.json'))).toBe(0o600)
    // Nothing else was left in the folder (no temporary file).
    expect(readdirSync(athenaDir).sort()).toEqual(['hpc-socket.json', 'hpc.sock'])
    expect(log).toEqual([`[athena] hpc socket: listening on ${pointer.path}`])
  })

  test('the socket is 0600 from the moment it is bound, whatever the process`s umask', async () => {
    const before = process.umask(0o000)

    try {
      await started()
      expect(mode(readPointer(athenaDir).path)).toBe(0o600)
      expect(process.umask()).toBe(0o000)
    } finally {
      process.umask(before)
    }
  })

  test('stopping removes the pointer file and the socket; the next start has another token', async () => {
    const first = await started()
    const { path: socketPath, token } = readPointer(athenaDir)

    first.stop()
    expect(first.listening).toBe(false)
    expect(existsSync(path.join(athenaDir, 'hpc-socket.json'))).toBe(false)
    expect(existsSync(socketPath)).toBe(false)
    await expect(dial(socketPath)).rejects.toThrow()

    await first.start()
    expect(readPointer(athenaDir).token).not.toBe(token)
    expect((await request(readPointer(athenaDir), 'echo', { n: 1 })).result).toMatchObject({ ok: true })
  })

  test('stopping cuts the open connections and aborts what was being done for them', async () => {
    const made = await started()
    const asked = await ask(readPointer(athenaDir), 'slow')

    await vi.waitFor(() => expect(seen.started).toBe(1))
    made.stop()
    await asked.closed
    await vi.waitFor(() => expect(seen.aborted).toHaveLength(1))
  })

  test('a socket file a crash left is replaced', async () => {
    // A socket nobody listens on: bound under another name, moved into place, and its listener closed.
    const crashed = createServer()
    const elsewhere = path.join(athenaDir, 'old.sock')

    await new Promise<void>(resolve => crashed.listen(elsewhere, resolve))
    renameSync(elsewhere, path.join(athenaDir, 'hpc.sock'))
    await new Promise(resolve => crashed.close(resolve))
    expect(lstatSync(path.join(athenaDir, 'hpc.sock')).isSocket()).toBe(true)
    await expect(dial(path.join(athenaDir, 'hpc.sock'))).rejects.toThrow(/ECONNREFUSED/)

    await started()
    expect((await request(readPointer(athenaDir), 'echo')).result).toMatchObject({ ok: true })
  })

  test('a socket another Athena listens on is not taken, and its pointer file is left alone', async () => {
    const first = await started()
    const pointer = readPointer(athenaDir)
    const second = server()

    await second.start()
    expect(second.listening).toBe(false)
    expect(log.at(-1)).toBe(
      `[athena] hpc socket: not listening: ${pointer.path} is in use (another Athena is running?)`
    )
    expect(readPointer(athenaDir)).toEqual(pointer)

    // The second one quitting does not take the first one's pointer file with it.
    second.stop()
    expect(readPointer(athenaDir)).toEqual(pointer)
    expect(first.listening).toBe(true)
    expect((await request(pointer, 'echo')).result).toMatchObject({ ok: true })
  })

  test('a file that is not a socket is never removed to listen in its place', async () => {
    mkdirSync(path.join(athenaDir, 'hpc.sock'))

    const made = server()

    await made.start()
    expect(made.listening).toBe(false)
    expect(existsSync(path.join(athenaDir, 'hpc-socket.json'))).toBe(false)
    expect(lstatSync(path.join(athenaDir, 'hpc.sock')).isDirectory()).toBe(true)
  })

  describe('a Profile whose path is too long for a socket', () => {
    let longDir: string
    let runtimeDir: string

    beforeEach(() => {
      longDir = path.join(home, 'a-profile-folder-with-a-long-name'.repeat(3), 'hermes', 'athena')
      runtimeDir = path.join(home, 'run')
      mkdirSync(longDir, { recursive: true })
      mkdirSync(runtimeDir)
      expect(Buffer.byteLength(path.join(longDir, 'hpc.sock'))).toBeGreaterThan(MAX_SOCKET_PATH_BYTES)
    })

    test('the socket goes to a short path in a folder of the user`s own, and the pointer file names it', async () => {
      await started({ dir: longDir, runtimeDir })

      const pointer = readPointer(longDir)
      const folder = path.join(runtimeDir, `athena-${userInfo().uid}`)

      expect(pointer.path).toMatch(new RegExp(`^${folder}/hpc-[0-9a-f]{12}\\.sock$`))
      expect(Buffer.byteLength(pointer.path)).toBeLessThanOrEqual(MAX_SOCKET_PATH_BYTES)
      expect(mode(folder)).toBe(0o700)
      expect(mode(pointer.path)).toBe(0o600)
      expect(mode(path.join(longDir, 'hpc-socket.json'))).toBe(0o600)
      expect(existsSync(path.join(longDir, 'hpc.sock'))).toBe(false)
      expect((await request(pointer, 'echo', { n: 2 })).result).toMatchObject({ ok: true, result: { echo: { n: 2 } } })
    })

    test('two Profiles get two sockets in that folder', () => {
      const other = `${longDir}-other`

      expect(chooseHpcSocketEndpoint({ athenaDir: other, runtimeDir }).path).not.toBe(
        chooseHpcSocketEndpoint({ athenaDir: longDir, runtimeDir }).path
      )
    })

    test('a folder left open to others is closed before main listens in it', async () => {
      const folder = path.join(runtimeDir, `athena-${userInfo().uid}`)

      mkdirSync(folder)
      chmodSync(folder, 0o777)
      await started({ dir: longDir, runtimeDir })
      expect(mode(folder)).toBe(0o700)
    })

    test('a link where the folder should be is not followed: main does not listen', async () => {
      const elsewhere = path.join(home, 'elsewhere')

      mkdirSync(elsewhere)
      symlinkSync(elsewhere, path.join(runtimeDir, `athena-${userInfo().uid}`))

      const made = server({ dir: longDir, runtimeDir })

      await made.start()
      expect(made.listening).toBe(false)
      expect(log.at(-1)).toMatch(/^\[athena\] hpc socket: not listening: .* is not a folder of this user$/)
      expect(existsSync(path.join(longDir, 'hpc-socket.json'))).toBe(false)
      expect(readdirSync(elsewhere)).toEqual([])
    })
  })
})

describe('on Windows (the name only: a pipe cannot be opened here)', () => {
  test('main listens on a named pipe with a new random name at every launch', () => {
    const first = chooseHpcSocketEndpoint({ athenaDir: 'C:\\Users\\r\\AppData\\hermes\\athena', platform: 'win32' })
    const second = chooseHpcSocketEndpoint({ athenaDir: 'C:\\Users\\r\\AppData\\hermes\\athena', platform: 'win32' })

    expect(first.transport).toBe('pipe')
    expect(first.path).toMatch(/^\\\\\.\\pipe\\athena-hpc-[0-9a-f]{16}$/)
    expect(second.path).not.toBe(first.path)
  })
})

describe.skipIf(!posix)('a request', () => {
  test('that proves it read the pointer file is answered by its operation, and the connection closes', async () => {
    await started()

    const asked = await ask(readPointer(athenaDir), 'echo', { folder: '/hpf/x', n: 3 })

    expect(asked.serverProved).toBe(true)
    expect(await asked.next()).toEqual({
      id: asked.id,
      ok: true,
      result: { echo: { folder: '/hpf/x', n: 3 } },
      type: 'result'
    })
    expect(await asked.next()).toBeNull()
  })

  test('made with another token is refused, and the log says so without the token or the proof', async () => {
    await started()

    const pointer = readPointer(athenaDir)
    const wrong = 'f'.repeat(64)
    const { result } = await request(pointer, 'slow', {}, wrong)

    expect(result).toMatchObject({ error: 'unauthorized', message: HPC_SOCKET_ERRORS.unauthorized, ok: false })
    expect(seen.started).toBe(0)
    expect(log.at(-1)).toBe('[athena] hpc socket: refused a request that did not prove it read the pointer file')
    expect(log.join('\n')).not.toContain(pointer.token)
    expect(log.join('\n')).not.toContain(wrong)
  })

  test('without a proof, or with one of another length, is refused the same way', async () => {
    await started()

    const pointer = readPointer(athenaDir)

    for (const proof of [undefined, '', 'abc', 42, 'é'.repeat(64)]) {
      const dialed = await dial(pointer.path)

      dialed.send({ nonce: 'aa', type: 'hello', v: 1 })
      await dialed.next()
      dialed.send({ args: {}, id: 'r1', op: 'echo', proof, type: 'request' })
      expect(await dialed.next()).toMatchObject({ error: 'unauthorized', id: 'r1', ok: false })
    }
  })

  test('for an operation this build does not have gets a fixed error', async () => {
    await started()

    for (const op of ['run', 'constructor', 'toString', '__proto__']) {
      expect((await request(readPointer(athenaDir), op)).result).toMatchObject({
        error: 'unknown_op',
        message: HPC_SOCKET_ERRORS.unknown_op,
        ok: false
      })
    }
  })

  test('that is not a request, or whose arguments the operation cannot use, gets `bad_request`', async () => {
    await started()

    const pointer = readPointer(athenaDir)

    expect((await request(pointer, 'echo', ['not', 'an', 'object'])).result).toMatchObject({ error: 'bad_request' })
    expect((await request(pointer, '')).result).toMatchObject({ error: 'bad_request' })
    expect((await request(pointer, 'picky')).result).toMatchObject({
      error: 'bad_request',
      message: HPC_SOCKET_ERRORS.bad_request
    })
  })

  test('whose operation throws gets a fixed text: nothing of the exception leaves main but in the log', async () => {
    await started()

    const { result } = await request(readPointer(athenaDir), 'boom')

    expect(result).toEqual({
      error: 'failed',
      id: expect.any(String),
      message: HPC_SOCKET_ERRORS.failed,
      ok: false,
      type: 'result'
    })
    expect(JSON.stringify(result)).not.toContain('private-path')
    expect(log.at(-1)).toBe('[athena] hpc socket: boom failed: ENOENT: /Users/someone/private-path')
  })

  test('whose answer does not fit a line gets `too_large`', async () => {
    await started()
    expect((await request(readPointer(athenaDir), 'big')).result).toMatchObject({
      error: 'too_large',
      message: HPC_SOCKET_ERRORS.too_large
    })
  })

  test('is refused once feature row F19 goes off, before its operation runs', async () => {
    await started()
    enabled = false
    expect((await request(readPointer(athenaDir), 'slow')).result).toMatchObject({
      error: 'unavailable',
      message: HPC_SOCKET_ERRORS.unavailable
    })
    expect(seen.started).toBe(0)
  })

  test('is pinged while its operation works, and answered when it ends', async () => {
    await started()

    const asked = await ask(readPointer(athenaDir), 'slow')

    for (let pings = 0; pings < 3; pings += 1) {
      expect(await asked.next()).toEqual({ type: 'ping' })
    }

    seen.release[0]!()

    let last = await asked.next()

    while (last?.type === 'ping') {
      last = await asked.next()
    }

    expect(last).toEqual({ id: asked.id, ok: true, result: { done: true }, type: 'result' })
    expect(await asked.next()).toBeNull()
    // The connection closing after the answer cuts nothing short.
    await asked.closed
    expect(seen.aborted).toEqual([])
  })

  test('that takes longer than its operation`s deadline gets `timeout`, and the operation is told to stop', async () => {
    await started()

    const { result } = await request(readPointer(athenaDir), 'short')

    expect(result).toMatchObject({ error: 'timeout', message: HPC_SOCKET_ERRORS.timeout, ok: false })
    expect(seen.aborted[0]).toBeInstanceOf(HpcSocketError)
  })

  test('is never worked on for longer than 360 s, whatever its operation asks for', async () => {
    await started()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const asked = await ask(readPointer(athenaDir), 'week')

    await vi.waitFor(() => expect(seen.started).toBe(1))
    // `waitFor` moves a faked clock by its own short steps, so the edge is looked at a few seconds wide.
    await vi.advanceTimersByTimeAsync(HPC_SOCKET_MAX_DEADLINE_MS - 5000)
    expect(seen.aborted).toEqual([])
    await vi.advanceTimersByTimeAsync(5000)
    expect(seen.aborted[0]).toBeInstanceOf(HpcSocketError)
    vi.useRealTimers()

    let last = await asked.next()

    while (last?.type === 'ping') {
      last = await asked.next()
    }

    expect(last).toMatchObject({ error: 'timeout', ok: false })
  })

  test('is cancelled by the plugin closing the connection: the operation`s signal aborts', async () => {
    await started()

    const asked = await ask(readPointer(athenaDir), 'slow')

    await vi.waitFor(() => expect(seen.started).toBe(1))
    expect(seen.aborted).toEqual([])
    asked.close()
    await vi.waitFor(() => expect(seen.aborted).toHaveLength(1))
    expect(seen.aborted[0]).not.toBeInstanceOf(HpcSocketError)
  })
})

describe.skipIf(!posix)('a connection', () => {
  test('that sends nothing is dropped after the handshake time', async () => {
    await started()

    const dialed = await dial(readPointer(athenaDir).path)
    const from = Date.now()

    await dialed.closed
    expect(Date.now() - from).toBeGreaterThanOrEqual(FAST.handshakeMs - 20)
    expect(Date.now() - from).toBeLessThan(2000)
  })

  test('that says hello and then nothing is dropped too', async () => {
    await started()

    const dialed = await dial(readPointer(athenaDir).path)

    dialed.send({ nonce: 'aa', type: 'hello', v: 1 })
    expect(await dialed.next()).toMatchObject({ type: 'hello', v: 1 })
    expect(await dialed.next()).toBeNull()
  })

  test('that does not speak the protocol is dropped without an answer', async () => {
    await started()

    const { path: socketPath } = readPointer(athenaDir)

    for (const first of [
      'GET / HTTP/1.1\r\n\r\n',
      '[]\n',
      '{"type":"hello","v":2,"nonce":"aa"}\n',
      '{"type":"hello","v":1}\n'
    ]) {
      const dialed = await dial(socketPath)

      dialed.raw(first)
      expect(await dialed.next()).toBeNull()
    }
  })

  test('that sends a line longer than 8 MB is dropped', async () => {
    await started()

    const dialed = await dial(readPointer(athenaDir).path)

    dialed.raw('x'.repeat(8 * 1024 * 1024 + 1))
    expect(await dialed.next()).toBeNull()
  })

  test('gets one request: what it sends after it is not read', async () => {
    await started()

    const asked = await ask(readPointer(athenaDir), 'slow')

    asked.send({ args: {}, id: 'second', op: 'slow', proof: 'x', type: 'request' })
    await vi.waitFor(() => expect(seen.started).toBe(1))
    seen.release[0]!()

    let last = await asked.next()

    while (last?.type === 'ping') {
      last = await asked.next()
    }

    expect(last).toMatchObject({ id: asked.id, ok: true })
    expect(await asked.next()).toBeNull()
    expect(seen.started).toBe(1)
  })
})
