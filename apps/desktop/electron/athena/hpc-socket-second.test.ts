// F28 slice 05: the socket server is not the HPC's alone. A second server, with its own pointer file, socket, error
// texts and operations, listens beside the HPC's in the same Profile, and each answers only its own operations. The
// HPC socket's own rules are tested in hpc-socket.test.ts, which this slice left as it was.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { HpcSocketServer } from './hpc-socket'
import { chooseHpcSocketEndpoint, MAX_SOCKET_PATH_BYTES } from './hpc-socket-endpoint'
import {
  HPC_SOCKET_ERRORS,
  HPC_SOCKET_FILES,
  type HpcSocketErrorTexts,
  type HpcSocketFiles,
  type HpcSocketOps
} from './hpc-socket-types'
import { type Pointer, readPointer, request } from './hpc-socket.test-helper'

const posix = process.platform !== 'win32'
const FAST = { handshakeMs: 150, pingMs: 20, probeMs: 200 }
const mode = (file: string) => statSync(file).mode & 0o777

const OTHER_FILES: HpcSocketFiles = { pointer: 'other-socket.json', socket: 'other.sock', stem: 'other' }

const OTHER_ERRORS: HpcSocketErrorTexts = Object.fromEntries(
  Object.keys(HPC_SOCKET_ERRORS).map(code => [code, `The other tools: ${code}.`])
) as HpcSocketErrorTexts

const HPC_OPS: HpcSocketOps = { echo: { deadlineMs: 5000, run: async args => ({ hpc: args }) } }
const OTHER_OPS: HpcSocketOps = { greet: { deadlineMs: 5000, run: async args => ({ other: args }) } }

let home: string
let athenaDir: string
let log: string[]
let servers: HpcSocketServer[]

const readOtherPointer = (dir: string): Pointer =>
  JSON.parse(readFileSync(path.join(dir, OTHER_FILES.pointer), 'utf8')) as Pointer

async function started(kind: 'hpc' | 'other', options: { dir?: string; runtimeDir?: string } = {}) {
  const made = new HpcSocketServer({
    athenaDir: options.dir ?? athenaDir,
    enabled: () => true,
    log: line => log.push(line),
    runtimeDir: options.runtimeDir,
    timings: FAST,
    ...(kind === 'hpc'
      ? { ops: HPC_OPS }
      : { errors: OTHER_ERRORS, files: OTHER_FILES, label: 'other socket', ops: OTHER_OPS })
  })

  servers.push(made)
  await made.start()
  expect(made.listening).toBe(true)

  return made
}

beforeEach(() => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/ahs2-')
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
  log = []
  servers = []
})

afterEach(() => {
  for (const made of servers) {
    made.stop()
  }

  rmSync(home, { force: true, recursive: true })
})

describe.skipIf(!posix)('a second socket server beside the HPC`s', () => {
  test('each has its own socket and pointer file, both the user`s only, with their own tokens', async () => {
    await started('hpc')
    await started('other')

    const hpc = readPointer(athenaDir)
    const other = readOtherPointer(athenaDir)

    expect(hpc.path).toBe(path.join(athenaDir, 'hpc.sock'))
    expect(other).toEqual({
      path: path.join(athenaDir, 'other.sock'),
      pid: process.pid,
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      transport: 'unix',
      v: 1
    })
    expect(other.token).not.toBe(hpc.token)
    expect(mode(other.path)).toBe(0o600)
    expect(mode(path.join(athenaDir, 'other-socket.json'))).toBe(0o600)
    expect(readdirSync(athenaDir).sort()).toEqual(['hpc-socket.json', 'hpc.sock', 'other-socket.json', 'other.sock'])
    expect(log).toEqual([
      `[athena] hpc socket: listening on ${hpc.path}`,
      `[athena] other socket: listening on ${other.path}`
    ])
  })

  test('each answers its own operation, and refuses the other`s with its own text', async () => {
    await started('hpc')
    await started('other')

    const hpc = readPointer(athenaDir)
    const other = readOtherPointer(athenaDir)

    expect((await request(hpc, 'echo', { n: 1 })).result).toMatchObject({ ok: true, result: { hpc: { n: 1 } } })
    expect((await request(other, 'greet', { n: 2 })).result).toMatchObject({ ok: true, result: { other: { n: 2 } } })
    expect((await request(hpc, 'greet')).result).toMatchObject({
      error: 'unknown_op',
      message: HPC_SOCKET_ERRORS.unknown_op,
      ok: false
    })
    expect((await request(other, 'echo')).result).toMatchObject({
      error: 'unknown_op',
      message: 'The other tools: unknown_op.',
      ok: false
    })
  })

  test('a proof made with one server`s token is refused by the other', async () => {
    await started('hpc')
    await started('other')

    const hpc = readPointer(athenaDir)
    const other = readOtherPointer(athenaDir)

    expect((await request(other, 'greet', {}, hpc.token)).result).toMatchObject({
      error: 'unauthorized',
      message: 'The other tools: unauthorized.',
      ok: false
    })
    expect(log.at(-1)).toBe('[athena] other socket: refused a request that did not prove it read the pointer file')
  })

  test('stopping one leaves the other listening, with its pointer file', async () => {
    const hpcServer = await started('hpc')
    const otherServer = await started('other')
    const other = readOtherPointer(athenaDir)

    hpcServer.stop()
    expect(existsSync(path.join(athenaDir, 'hpc-socket.json'))).toBe(false)
    expect(existsSync(path.join(athenaDir, 'hpc.sock'))).toBe(false)
    expect(readOtherPointer(athenaDir)).toEqual(other)
    expect((await request(other, 'greet')).result).toMatchObject({ ok: true })

    otherServer.stop()
    expect(readdirSync(athenaDir)).toEqual([])
  })

  test('with a Profile path too long for a socket, the two short paths differ by their word', async () => {
    const longDir = path.join(home, 'a-profile-folder-with-a-long-name'.repeat(3), 'hermes', 'athena')
    const runtimeDir = path.join(home, 'run')

    mkdirSync(longDir, { recursive: true })
    mkdirSync(runtimeDir)
    await started('hpc', { dir: longDir, runtimeDir })
    await started('other', { dir: longDir, runtimeDir })

    const folder = path.join(runtimeDir, `athena-${userInfo().uid}`)
    const hpc = readPointer(longDir)
    const other = readOtherPointer(longDir)

    expect(hpc.path).toMatch(new RegExp(`^${folder}/hpc-[0-9a-f]{12}\\.sock$`))
    expect(other.path).toMatch(new RegExp(`^${folder}/other-[0-9a-f]{12}\\.sock$`))
    expect(Buffer.byteLength(other.path)).toBeLessThanOrEqual(MAX_SOCKET_PATH_BYTES)
    expect((await request(other, 'greet')).result).toMatchObject({ ok: true })
    expect((await request(hpc, 'echo')).result).toMatchObject({ ok: true })
  })
})

describe('the names', () => {
  test('the HPC`s are the defaults: hpc-socket.json, hpc.sock, athena-hpc-<hex> on Windows', () => {
    expect(HPC_SOCKET_FILES).toEqual({ pointer: 'hpc-socket.json', socket: 'hpc.sock', stem: 'hpc' })
    expect(chooseHpcSocketEndpoint({ athenaDir: '/tmp/a', files: HPC_SOCKET_FILES, platform: 'linux' })).toEqual(
      chooseHpcSocketEndpoint({ athenaDir: '/tmp/a', platform: 'linux' })
    )
  })

  test('a second server`s pipe on Windows carries its own word', () => {
    const pipe = chooseHpcSocketEndpoint({
      athenaDir: 'C:\\Users\\r\\AppData\\hermes\\athena',
      files: OTHER_FILES,
      platform: 'win32'
    })

    expect(pipe.path).toMatch(/^\\\\\.\\pipe\\athena-other-[0-9a-f]{16}$/)
  })
})
