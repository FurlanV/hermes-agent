// F19 slices 38 and 48: `hpc_transfer` from end to end. The `transfer` operation copies one file between a
// throwaway "laptop" folder and a login node that runs real commands in a throwaway home (hpc-shell.test-helper.ts):
// a file goes up and comes back byte for byte; one over the limit is refused before any byte of it is sent; an
// upload outside the write folders is refused, also through a link, and recorded; a download comes from anywhere the
// account may read (slice 48); either way is refused under a denied folder; the side on this computer stays inside the chat's working folder and out
// of dot names, the Profile and the home folder; nothing is replaced unless asked; and nothing half is left
// behind. Then behind the local socket in main, with the real `athena_hpc` plugin when an athena checkout is
// there: the tool, and the card its hook shows before a download. Every file here is under the harness's own
// throwaway folder.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type * as nodeFs from 'node:fs'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionFolders } from './hpc-agent-session'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HpcSocketError } from './hpc-socket-types'
import { everyModel, PLUGIN_MODEL_ALLOWED, readPointer, request } from './hpc-socket.test-helper'
import {
  HPC_TRANSFER_MAX_BYTES,
  HPC_TRANSFER_REFUSALS,
  hpcLocalFile,
  hpcProtectedLocalFolders,
  hpcTransferOp,
  type HpcTransferRecord,
  type HpcTransferResult
} from './hpc-transfer'
import { applyMainPolicies } from './main-policy'
import { POLICY_DECISIONS_FILE } from './policy-decisions'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** What the disk answers when a file is to be written through to it; null: it does it. */
const disk = vi.hoisted((): { fails: null | string } => ({ fails: null }))

vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof nodeFs>()

  return {
    ...real,
    fsyncSync: (handle: number) => {
      if (disk.fails) {
        throw Object.assign(new Error(disk.fails), { code: disk.fails })
      }

      real.fsyncSync(handle)
    }
  }
})

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  disk.fails = null

  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

// Where the system says a path is: the made-up computer is under `/tmp`, which macOS keeps as a link.
const real = (file: string) => file.replace(/^\/tmp\//, process.platform === 'darwin' ? '/private/tmp/' : '/tmp/')

/** The made-up laptop: a home folder with a project folder in it, and what a transfer must stay out of. */
function laptop(h: ShellHarness) {
  const home = path.join(h.home, 'laptop', 'home')

  const folders = {
    home,
    /** Another folder of the user's, beside the chat's. */
    other: path.join(home, 'work', 'other'),
    /** The chat's working folder. */
    project: path.join(home, 'work', 'project')
  }

  for (const folder of [folders.project, folders.other, path.join(home, '.ssh'), path.join(home, 'Library', 'App')]) {
    mkdirSync(folder, { recursive: true })
  }

  writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'PRIVATE KEY\n')
  writeFileSync(path.join(home, 'Library', 'App', 'data.db'), 'app data\n')
  writeFileSync(path.join(folders.other, 'notes.txt'), 'not this chat\n')
  writeFileSync(path.join(h.athenaDir, 'token.json'), '{"access_token":"secret"}')

  return folders
}

/** The folders of the made-up cluster, beside the project folder. */
function clusterFolders(h: ShellHarness) {
  const folders = {
    outside: path.join(h.home, 'cluster', 'other-lab'),
    scratch: path.join(h.home, 'cluster', 'scratch', SHELL_USER),
    software: path.join(h.home, 'cluster', 'tools')
  }

  for (const folder of Object.values(folders)) {
    mkdirSync(folder, { recursive: true })
  }

  writeFileSync(path.join(folders.software, 'modules.txt'), 'R/4.3\n')
  writeFileSync(path.join(folders.outside, 'patients.csv'), 'id,diagnosis\n1,secret\n')

  return folders
}

// One launch for the tests of the operation itself: signing in to the login node is the slow part, and they need
// nothing of it but a signed-in cluster. Each test starts from empty folders on both sides.
let shared: null | ShellHarness = null

afterAll(async () => {
  await shared?.close()
  shared = null
})

/** The launch on a node that runs real commands, signed in, with the `transfer` operation over a session given here. */
async function start(options: { maxBytes?: number; protectedFolders?: string[] } = {}) {
  if (!shared) {
    shared = await startShellHarness()
    shared.setUp()
  }

  const h = shared

  // What an earlier test left: the project folder's content, the cluster's other folders, the laptop.
  for (const folder of [
    h.project,
    path.join(h.home, 'cluster', 'other-lab'),
    path.join(h.home, 'cluster', 'scratch')
  ]) {
    rmSync(folder, { force: true, recursive: true })
  }

  rmSync(path.join(h.home, 'cluster', 'tools'), { force: true, recursive: true })
  rmSync(path.join(h.home, 'laptop'), { force: true, recursive: true })
  mkdirSync(h.project, { recursive: true })

  const cluster = clusterFolders(h)
  const local = laptop(h)
  const refusals: { code: string; subject: string }[] = []
  const records: HpcTransferRecord[] = []
  const denied: string[] = []

  const state: { session: HpcSessionFolders | null } = {
    session: {
      workingDirectory: h.project,
      write: [h.project, cluster.scratch]
    }
  }

  const op = hpcTransferOp(h.cluster, {
    athenaDir: h.athenaDir,
    deniedPaths: () => denied,
    homeDir: local.home,
    maxBytes: options.maxBytes,
    onRefused: refusal => refusals.push(refusal),
    protectedFolders: options.protectedFolders,
    record: entry => records.push(entry),
    sessions: { folders: () => state.session }
  })

  const transfer = (args: Record<string, unknown>, signal = new AbortController().signal) =>
    op.run({ chat: 'chat-1', local_folder: local.project, ...args }, { signal }) as Promise<HpcTransferResult>

  const up = (localPath: string, clusterPath: string, more: Record<string, unknown> = {}) =>
    transfer({ cluster_path: clusterPath, direction: 'upload', local_path: localPath, ...more })

  const down = (clusterPath: string, localPath: string, more: Record<string, unknown> = {}) =>
    transfer({ cluster_path: clusterPath, direction: 'download', local_path: localPath, ...more })

  return { cluster, denied, down, h, local, records, refusals, state, transfer, up }
}

const refused = (code: keyof typeof HPC_TRANSFER_REFUSALS) => ({
  code,
  message: HPC_TRANSFER_REFUSALS[code],
  status: 'refused'
})

/** Every file under a folder whose name says it is a part of a transfer that was not finished. */
const parts = (folder: string): string[] =>
  (readdirSync(folder, { recursive: true }) as string[]).filter(name => name.includes('.athena-part'))

describe.skipIf(!posix)('a file between this computer and the cluster', () => {
  test('a file within the limit is uploaded and downloaded, and its content is unchanged', async () => {
    const { down, h, local, records, up } = await start()
    // Not text: every byte value, NUL and new lines among them, no end of line at the end, and more than the
    // connection passes in one piece.
    const content = Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, at) => at)), randomBytes(3_000_000)])

    writeFileSync(path.join(local.project, 'samples.bin'), content)

    expect(await up('samples.bin', 'data/samples.bin')).toEqual({
      bytes: content.length,
      cluster_path: real(path.join(h.project, 'data', 'samples.bin')),
      local_path: real(path.join(local.project, 'samples.bin')),
      replaced: false,
      status: 'uploaded'
    })
    expect(readFileSync(path.join(h.project, 'data', 'samples.bin')).equals(content)).toBe(true)

    mkdirSync(path.join(local.project, 'results'))
    expect(await down('data/samples.bin', 'results/back.bin')).toEqual({
      bytes: content.length,
      cluster_path: real(path.join(h.project, 'data', 'samples.bin')),
      local_path: real(path.join(local.project, 'results', 'back.bin')),
      replaced: false,
      status: 'downloaded'
    })
    expect(readFileSync(path.join(local.project, 'results', 'back.bin')).equals(content)).toBe(true)

    // Nothing half is left on either side, and what is told of it is the paths and the size.
    expect(parts(local.project)).toEqual([])
    expect(parts(h.project)).toEqual([])
    expect(records).toEqual([
      {
        bytes: content.length,
        chat: 'chat-1',
        clusterPath: 'data/samples.bin',
        direction: 'upload',
        localPath: 'samples.bin',
        outcome: 'uploaded'
      },
      {
        bytes: content.length,
        chat: 'chat-1',
        clusterPath: 'data/samples.bin',
        direction: 'download',
        localPath: 'results/back.bin',
        outcome: 'downloaded'
      }
    ])
  })

  test('an empty file, a full path on each side, a name with spaces, and an added write folder', async () => {
    const { cluster, down, local, up } = await start()

    writeFileSync(path.join(local.project, 'empty file.txt'), '')
    expect(
      await up(path.join(local.project, 'empty file.txt'), path.join(cluster.scratch, 'in', 'empty file.txt'))
    ).toMatchObject({ bytes: 0, status: 'uploaded' })
    expect(readFileSync(path.join(cluster.scratch, 'in', 'empty file.txt'), 'utf8')).toBe('')

    expect(
      await down(path.join(cluster.scratch, 'in', 'empty file.txt'), path.join(local.project, 'empty back.txt'))
    ).toMatchObject({ bytes: 0, status: 'downloaded' })
    expect(readFileSync(path.join(local.project, 'empty back.txt'), 'utf8')).toBe('')

    // A shared software path can be read from, not written to.
    expect(await down(path.join(cluster.software, 'modules.txt'), 'modules.txt')).toMatchObject({
      bytes: 6,
      status: 'downloaded'
    })
  })

  test('a download to a disk that cannot be told to write through is a download; one whose disk is full is none', async () => {
    const { cluster, down, local } = await start()

    for (const code of ['EINVAL', 'ENOTSUP', 'EOPNOTSUPP']) {
      disk.fails = code
      expect(await down(path.join(cluster.software, 'modules.txt'), `${code}.txt`)).toMatchObject({ bytes: 6, status: 'downloaded' })
      expect(existsSync(path.join(local.project, `${code}.txt`))).toBe(true)
    }

    disk.fails = 'ENOSPC'
    expect((await down(path.join(cluster.software, 'modules.txt'), 'full.txt')).status).not.toBe('downloaded')
    expect(existsSync(path.join(local.project, 'full.txt'))).toBe(false)
  })

  test('a file over the limit is refused before any byte of it is sent, either way', async () => {
    const { down, h, local, records, up } = await start({ maxBytes: 1024 })

    writeFileSync(path.join(local.project, 'big.bin'), randomBytes(1025))
    writeFileSync(path.join(local.project, 'fits.bin'), randomBytes(1024))
    writeFileSync(path.join(h.project, 'big-there.bin'), randomBytes(4000))

    // Up: measured on this computer. Nothing at all is sent to the login node.
    const sent = h.node.commands.length

    expect(await up('big.bin', 'big.bin')).toEqual({ limit_bytes: 1024, size: 1025, status: 'too_large' })
    expect(h.node.commands.length).toBe(sent)
    expect(existsSync(path.join(h.project, 'big.bin'))).toBe(false)

    // Down: the node says the size and sends none of the file; nothing is made on this computer.
    expect(await down('big-there.bin', 'big-there.bin')).toEqual({ limit_bytes: 1024, size: 4000, status: 'too_large' })
    expect(readdirSync(local.project).sort()).toEqual(['big.bin', 'fits.bin'])

    // At the limit it goes.
    expect(await up('fits.bin', 'fits.bin')).toMatchObject({ bytes: 1024, status: 'uploaded' })
    expect(records.map(entry => entry.outcome)).toEqual(['too_large', 'too_large', 'uploaded'])
    expect(HPC_TRANSFER_MAX_BYTES).toBe(100 * 1024 * 1024)
  })

  test('an upload outside the write folders is refused and recorded; a download comes from anywhere the account may read; neither under a denied folder', async () => {
    const { cluster, denied, down, h, local, records, refusals, up } = await start()

    writeFileSync(path.join(local.project, 'a.txt'), 'from the laptop\n')
    symlinkSync(cluster.outside, path.join(h.project, 'shortcut'))
    mkdirSync(path.join(h.project, 'private'))
    writeFileSync(path.join(h.project, 'private', 'cases.csv'), 'denied\n')

    // Up: outside every write folder, a read-only folder, through a link, and Athena's own folder.
    expect(await up('a.txt', path.join(cluster.outside, 'a.txt'))).toEqual(refused('outside_write_folders'))
    expect(await up('a.txt', path.join(cluster.software, 'a.txt'))).toEqual(refused('outside_write_folders'))
    expect(await up('a.txt', 'shortcut/a.txt')).toEqual(refused('outside_write_folders'))
    expect(await up('a.txt', '.athena/trash/a.txt')).toEqual(refused('athena_folder'))
    expect(await up('a.txt', '../a.txt')).toEqual({ status: 'bad_path' })

    // Down: outside every folder of the session, and through a link (slice 48: the cluster decides what the account
    // may read).
    expect(await down(path.join(cluster.outside, 'patients.csv'), 'p.csv')).toMatchObject({ status: 'downloaded' })
    expect(await down('shortcut/patients.csv', 'p2.csv')).toMatchObject({ status: 'downloaded' })
    expect(readFileSync(path.join(local.project, 'p2.csv'), 'utf8')).toBe('id,diagnosis\n1,secret\n')

    // A folder the lab denies, inside the session's folders: neither way, whatever the session says.
    denied.push(path.join(h.project, 'private'))
    expect(await down('private/cases.csv', 'cases.csv')).toEqual(refused('denied_path'))
    expect(await up('a.txt', 'private/a.txt')).toEqual(refused('denied_path'))

    // Nothing refused was copied, on either side.
    expect(readdirSync(cluster.outside)).toEqual(['patients.csv'])
    expect(readdirSync(cluster.software)).toEqual(['modules.txt'])
    expect(readdirSync(path.join(h.project, 'private'))).toEqual(['cases.csv'])
    expect(readdirSync(local.project).sort()).toEqual(['a.txt', 'p.csv', 'p2.csv'])

    // Each refusal is told with its rule and the direction, never a path.
    expect(refusals).toEqual([
      { code: 'outside_write_folders', subject: 'upload' },
      { code: 'outside_write_folders', subject: 'upload' },
      { code: 'outside_write_folders', subject: 'upload' },
      { code: 'athena_folder', subject: 'upload' },
      { code: 'denied_path', subject: 'download' },
      { code: 'denied_path', subject: 'upload' }
    ])
    expect(records.map(entry => entry.outcome)).toContain('refused:outside_write_folders')

    for (const message of Object.values(HPC_TRANSFER_REFUSALS)) {
      expect(message).toMatch(/^Athena did not copy this: /)
      expect(message).toContain('will not help')
      expect(message).not.toMatch(/hermes/i)
    }
  })

  test('on this computer a file is read only inside the chat`s working folder, and never from a protected place', async () => {
    const { h, local, refusals, transfer, up } = await start()

    writeFileSync(path.join(local.project, 'a.txt'), 'fine\n')
    writeFileSync(path.join(local.project, '.env'), 'API_KEY=secret\n')
    mkdirSync(path.join(local.project, '.git'))
    writeFileSync(path.join(local.project, '.git', 'config'), '[remote]\n')
    mkdirSync(path.join(local.project, 'sub', '.cache'), { recursive: true })
    writeFileSync(path.join(local.project, 'sub', '.cache', 'x'), 'x')
    // Links inside the folder that lead out of it.
    symlinkSync(path.join(local.home, '.ssh'), path.join(local.project, 'keys'))
    symlinkSync(path.join(local.other, 'notes.txt'), path.join(local.project, 'notes-link.txt'))
    symlinkSync(path.join(h.athenaDir, 'token.json'), path.join(local.project, 'token-link.json'))

    const sent = h.node.commands.length

    // Outside the working folder: by `..`, by a full path, and through a link.
    for (const file of [
      '../other/notes.txt',
      path.join(local.other, 'notes.txt'),
      path.join(local.home, '.ssh', 'id_ed25519'),
      '../../.ssh/id_ed25519',
      path.join(local.home, 'Library', 'App', 'data.db'),
      path.join(h.athenaDir, 'token.json'),
      '/etc/hosts',
      'keys/id_ed25519',
      'notes-link.txt',
      'token-link.json',
      '.'
    ]) {
      expect(await up(file, 'x.txt'), file).toEqual(refused('outside_local_folder'))
    }

    // Inside it, a name that starts with a dot, at any depth.
    for (const file of ['.env', '.git/config', 'sub/.cache/x', path.join(local.project, '.env')]) {
      expect(await up(file, 'x.txt'), file).toEqual(refused('protected_local_path'))
    }

    // What is not there, and what is not a file.
    expect(await up('missing.txt', 'x.txt')).toEqual({ status: 'local_not_found' })
    expect(await up('../missing.txt', 'x.txt')).toEqual(refused('outside_local_folder'))
    expect(await up('sub', 'x.txt')).toEqual({ status: 'local_not_a_file' })
    expect(await up('', 'x.txt')).toEqual({ status: 'bad_local_path' })

    // A working folder main does not take as one, whatever the request says it is.
    for (const folder of [
      '/',
      local.home,
      path.dirname(local.home),
      path.join(local.home, '.ssh'),
      path.join(local.home, 'Library', 'App'),
      path.dirname(h.athenaDir),
      h.athenaDir
    ]) {
      expect(
        await transfer({ cluster_path: 'x.txt', direction: 'upload', local_folder: folder, local_path: 'id_ed25519' }),
        folder
      ).toEqual(refused('local_folder_too_wide'))
    }

    for (const folder of [
      path.join(local.home, 'no-such-folder'),
      'relative/folder',
      path.join(local.project, 'a.txt')
    ]) {
      expect(
        await transfer({ cluster_path: 'x.txt', direction: 'upload', local_folder: folder, local_path: 'a.txt' }),
        folder
      ).toEqual({ status: 'no_local_folder' })
    }

    // None of this reached the login node, and the file that is fine does.
    expect(h.node.commands.length).toBe(sent)
    expect(existsSync(path.join(h.project, 'x.txt'))).toBe(false)
    expect(await up('a.txt', 'x.txt')).toMatchObject({ status: 'uploaded' })
    expect(refusals.every(refusal => refusal.subject === 'upload')).toBe(true)
  })

  test('on this computer a file is written only inside the chat`s working folder, and never to a protected place', async () => {
    const { down, h, local } = await start({ protectedFolders: [] })

    writeFileSync(path.join(h.project, 'out.txt'), 'from the cluster\n')
    symlinkSync(local.other, path.join(local.project, 'elsewhere'))
    mkdirSync(path.join(local.project, 'results'))

    for (const file of [
      '../other/out.txt',
      path.join(local.other, 'out.txt'),
      path.join(local.home, '.ssh', 'authorized_keys'),
      path.join(local.home, 'Library', 'App', 'out.txt'),
      path.join(h.athenaDir, 'client-config.jws'),
      'elsewhere/out.txt',
      '.'
    ]) {
      expect(await down('out.txt', file), file).toEqual(refused('outside_local_folder'))
    }

    expect(await down('out.txt', '.bashrc')).toEqual(refused('protected_local_path'))
    expect(await down('out.txt', 'results/.hidden')).toEqual(refused('protected_local_path'))
    mkdirSync(path.join(local.project, '.git', 'hooks'), { recursive: true })
    expect(await down('out.txt', '.git/hooks/pre-commit')).toEqual(refused('protected_local_path'))
    // A folder that is not there is not made: the user makes the folder a download goes to.
    expect(await down('out.txt', 'new-folder/out.txt')).toEqual({ status: 'no_local_folder' })

    expect(readdirSync(local.other)).toEqual(['notes.txt'])
    expect(readdirSync(path.join(local.home, '.ssh'))).toEqual(['id_ed25519'])
    expect(readdirSync(local.project).sort()).toEqual(['.git', 'elsewhere', 'results'])
    expect(readdirSync(path.join(local.project, '.git', 'hooks'))).toEqual([])
    expect(await down('out.txt', 'results/out.txt')).toMatchObject({ bytes: 17, status: 'downloaded' })
  })

  test('a folder main is told to protect is protected wherever it is', async () => {
    const { h, local } = await start()
    const vault = path.join(local.project, 'vault')

    mkdirSync(vault)
    writeFileSync(path.join(vault, 'key.txt'), 'k')

    const rules = {
      homeDir: local.home,
      platform: process.platform,
      protectedFolders: [...hpcProtectedLocalFolders(h.athenaDir, local.home), vault]
    }

    expect(hpcLocalFile(local.project, 'vault/key.txt', 'upload', rules)).toEqual({ code: 'protected_local_path' })
    expect(hpcLocalFile(local.project, 'vault/new.txt', 'download', rules)).toEqual({ code: 'protected_local_path' })
    expect(hpcLocalFile(vault, 'key.txt', 'upload', rules)).toEqual({ code: 'local_folder_too_wide' })
    expect(hpcProtectedLocalFolders(h.athenaDir, local.home)).toEqual([
      path.dirname(h.athenaDir),
      path.join(local.home, '.ssh'),
      path.join(local.home, 'Library'),
      path.join(local.home, 'Applications'),
      path.join(local.home, 'AppData')
    ])
  })

  test('an existing file is not replaced unless the request says so, on either side', async () => {
    const { down, h, local, up } = await start()

    writeFileSync(path.join(local.project, 'a.txt'), 'new from the laptop\n')
    writeFileSync(path.join(h.project, 'a.txt'), 'old on the cluster\n')

    // Up, onto a file that is there.
    expect(await up('a.txt', 'a.txt')).toEqual({ status: 'exists' })
    expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('old on the cluster\n')
    expect(await up('a.txt', 'a.txt', { overwrite: true })).toMatchObject({ replaced: true, status: 'uploaded' })
    expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('new from the laptop\n')
    // With `overwrite` and nothing there, nothing is replaced.
    expect(await up('a.txt', 'b.txt', { overwrite: true })).toMatchObject({ replaced: false, status: 'uploaded' })
    // A folder is never replaced.
    mkdirSync(path.join(h.project, 'a-folder'))
    expect(await up('a.txt', 'a-folder', { overwrite: true })).toEqual({ status: 'is_folder' })

    // Down, onto a file that is there.
    writeFileSync(path.join(h.project, 'c.txt'), 'new from the cluster\n')
    writeFileSync(path.join(local.project, 'c.txt'), 'old on the laptop\n')
    expect(await down('c.txt', 'c.txt')).toEqual({ status: 'local_exists' })
    expect(readFileSync(path.join(local.project, 'c.txt'), 'utf8')).toBe('old on the laptop\n')
    expect(await down('c.txt', 'c.txt', { overwrite: true })).toMatchObject({ replaced: true, status: 'downloaded' })
    expect(readFileSync(path.join(local.project, 'c.txt'), 'utf8')).toBe('new from the cluster\n')

    // A folder and a link under that name are never replaced, with or without `overwrite`.
    mkdirSync(path.join(local.project, 'folder'))
    symlinkSync(path.join(local.other, 'notes.txt'), path.join(local.project, 'link.txt'))

    for (const file of ['folder', 'link.txt']) {
      expect(await down('c.txt', file, { overwrite: true }), file).toEqual({ status: 'local_exists' })
      expect(await down('c.txt', file), file).toEqual({ status: 'local_exists' })
    }

    expect(readFileSync(path.join(local.other, 'notes.txt'), 'utf8')).toBe('not this chat\n')
    expect(parts(local.project)).toEqual([])
    expect(parts(h.project)).toEqual([])
  })

  test('what is not there, a folder, and a request nobody waits for any more', async () => {
    const { down, h, local, transfer, up } = await start()

    writeFileSync(path.join(local.project, 'a.txt'), 'a\n')
    mkdirSync(path.join(h.project, 'data'))

    expect(await down('missing.txt', 'm.txt')).toEqual({ status: 'not_found' })
    expect(await down('data', 'data.txt')).toEqual({ status: 'is_folder' })
    expect(await up('a.txt', 'data')).toEqual({ status: 'is_folder' })
    expect(readdirSync(local.project)).toEqual(['a.txt'])

    // Whoever asked has left: nothing is copied, and nothing is left half done.
    const left = new AbortController()

    left.abort()
    await expect(
      transfer({ cluster_path: 'left.txt', direction: 'upload', local_path: 'a.txt' }, left.signal)
    ).rejects.toThrow(HpcSocketError)
    expect(existsSync(path.join(h.project, 'left.txt'))).toBe(false)
    expect(parts(h.project)).toEqual([])
  })

  test('a chat with no session copies nothing, and arguments that are not a transfer are not read', async () => {
    const { h, local, state, transfer, up } = await start()

    writeFileSync(path.join(local.project, 'a.txt'), 'a\n')

    for (const args of [
      { direction: 'sideways' },
      { cluster_path: 7 },
      { local_path: null },
      { local_folder: 5 },
      { overwrite: 'yes' },
      { accepted: true },
      { cluster_path: 'a\0b' }
    ]) {
      await expect(
        transfer({ cluster_path: 'a.txt', direction: 'upload', local_path: 'a.txt', ...args }),
        JSON.stringify(args)
      ).rejects.toThrow(HpcSocketError)
    }

    state.session = null
    expect(await up('a.txt', 'a.txt')).toEqual({ status: 'session_required' })
    expect(existsSync(path.join(h.project, 'a.txt'))).toBe(false)
  })
})

// ── Behind the socket, with the sessions a window accepts ────────────────────

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path).
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

/** The socket as main installs it over a harness, with feature row F19 on. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const cluster = clusterFolders(h)
  // Main takes the system's home folder here; the chat's folder is beside the Profile, in the harness's own folder.
  const project = path.join(h.home, 'laptop', 'project')

  mkdirSync(project, { recursive: true })

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on' },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const quit: (() => void)[] = []
  const window = fakeAthenaWindow()

  applyMainPolicies(source.snapshot())

  const server = installAthenaHpcSocket({
    modelAllowed: everyModel,
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig: () => source,
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  const pointer = () => readPointer(h.athenaDir)

  const transfer = async (args: Record<string, unknown>) =>
    (
      (await request(pointer(), 'transfer', { chat: 'chat-1', local_folder: project, ...args })).result as {
        result: Record<string, unknown>
      }
    ).result

  const decisions = (): Record<string, unknown>[] => {
    const file = path.join(h.athenaDir, POLICY_DECISIONS_FILE)

    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
  }

  return { cluster, decisions, h, pointer, project, transfer, window }
}

describe.skipIf(!posix)('`transfer` on the socket in main', () => {
  test('it needs an accepted session, copies inside its folders, and a refusal is a policy decision without a path', async () => {
    const { cluster, decisions, h, pointer, project, transfer, window } = await install()

    writeFileSync(path.join(project, 'a.txt'), 'hello\n')

    const up = { cluster_path: 'a.txt', direction: 'upload', local_path: 'a.txt' }

    expect(await transfer(up)).toEqual({ status: 'session_required' })

    // A plugin from before slice 48 still sends `read_folders`: taken, and left out of the session.
    expect(
      await acceptSession(pointer(), window, { chat: 'chat-1', read_folders: [cluster.software], write_folders: [] })
    ).toMatchObject({ result: { session: { write_folders: [] }, status: 'accepted' } })

    expect(await transfer(up)).toMatchObject({ bytes: 6, status: 'uploaded' })
    expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('hello\n')

    expect(await transfer({ ...up, cluster_path: path.join(cluster.scratch, 'a.txt') })).toMatchObject({
      code: 'outside_write_folders',
      status: 'refused'
    })
    expect(
      await transfer({
        cluster_path: path.join(cluster.outside, 'patients.csv'),
        direction: 'download',
        local_path: 'p.csv'
      })
    ).toMatchObject({ status: 'downloaded' })
    expect(await transfer({ ...up, local_path: path.join(h.athenaDir, 'hpc-socket.json') })).toMatchObject({
      code: 'outside_local_folder',
      status: 'refused'
    })
    expect(
      await transfer({ ...up, local_folder: path.dirname(h.athenaDir), local_path: 'athena/hpc-socket.json' })
    ).toMatchObject({
      code: 'local_folder_too_wide',
      status: 'refused'
    })

    expect(decisions().map(line => [line.id, line.target])).toEqual([
      ['hpc_transfer', 'outside_write_folders:upload'],
      ['hpc_transfer', 'outside_local_folder:upload'],
      ['hpc_transfer', 'local_folder_too_wide:upload']
    ])
    expect(decisions()[0]).toMatchObject({ action: 'refused', kind: 'tool', mode: 'enforce', surface: 'hpc' })
    expect(JSON.stringify(decisions())).not.toMatch(/patients|a\.txt|hpc-socket/)
    expect(readdirSync(project).sort()).toEqual(['a.txt', 'p.csv'])
  })

  describe.skipIf(!realPlugin)('with the real athena_hpc plugin', () => {
    /** Call something of the plugin's `tools` module in its own interpreter. The chat's folder is what hermes would say. */
    const python = (h: ShellHarness, code: string, args: Record<string, unknown>, folder: null | string) =>
      new Promise<unknown>((resolve, reject) => {
        execFile(
          athenaPython,
          [
            '-I',
            '-B',
            '-c',
            [
              'import json, sys',
              'sys.path.insert(0, sys.argv[1])',
              'from athena_hpc import tools',
              ...PLUGIN_MODEL_ALLOWED,
              'args, folder = json.loads(sys.argv[2]), json.loads(sys.argv[3])',
              'tools.chat_folder = lambda task_id=None, session_id=None: folder',
              `print(json.dumps(${code}))`
            ].join('; '),
            pluginSource,
            JSON.stringify(args),
            JSON.stringify(folder)
          ],
          { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
          (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout)))
        )
      })

    const tool = (h: ShellHarness, args: Record<string, unknown>, folder: null | string) =>
      python(h, 'json.loads(tools.hpc_transfer(args, session_id="chat-1", task_id="chat-1"))', args, folder) as Promise<
        Record<string, unknown>
      >

    const hook = (h: ShellHarness, args: Record<string, unknown>) =>
      python(
        h,
        'tools.pre_tool_call(api_request_id="r1", tool_name="hpc_transfer", args=args, session_id="chat-1")',
        args,
        null
      ) as Promise<null | {
        action: string
        message: string
        rule_key: string
      }>

    test('`hpc_transfer` uploads with no card; a download shows a card, and on Run the file is copied unchanged', async () => {
      const { h, pointer, project, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })

      const content = randomBytes(50_000)

      writeFileSync(path.join(project, 'input.bin'), content)

      const up = { cluster_path: 'data/input.bin', direction: 'upload', local_path: 'input.bin' }

      expect(await hook(h, up)).toBeNull()
      expect(await tool(h, up, project)).toEqual({
        bytes: 50_000,
        cluster_path: real(path.join(h.project, 'data', 'input.bin')),
        local_path: real(path.join(project, 'input.bin')),
        message: expect.stringContaining('50000 bytes'),
        replaced: false,
        status: 'uploaded'
      })

      const down = { cluster_path: 'data/input.bin', direction: 'download', local_path: 'back.bin' }
      const card = await hook(h, down)

      expect(card).toEqual({
        action: 'approve',
        message: expect.stringContaining('From the cluster: data/input.bin\nTo this computer: back.bin'),
        rule_key: expect.stringMatching(/^hpc:download:[0-9a-f]{16}$/)
      })
      expect(card!.message).toMatch(/takes data off the cluster/)
      expect((await hook(h, down))!.rule_key).not.toBe(card!.rule_key)
      // Until hermes calls the tool (the user pressed Run) nothing is copied.
      expect(existsSync(path.join(project, 'back.bin'))).toBe(false)

      expect(await tool(h, down, project)).toMatchObject({ bytes: 50_000, replaced: false, status: 'downloaded' })
      expect(readFileSync(path.join(project, 'back.bin')).equals(content)).toBe(true)
    })

    test('an existing file is not replaced without `overwrite`, and `overwrite` shows the user a card first', async () => {
      const { h, pointer, project, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })
      writeFileSync(path.join(project, 'a.txt'), 'new\n')
      writeFileSync(path.join(h.project, 'a.txt'), 'old\n')

      const up = { cluster_path: 'a.txt', direction: 'upload', local_path: 'a.txt' }

      expect(await tool(h, up, project)).toMatchObject({
        message: expect.stringContaining('overwrite true'),
        status: 'exists'
      })
      expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('old\n')

      expect(await hook(h, { ...up, overwrite: true })).toMatchObject({
        action: 'approve',
        message: expect.stringContaining('replacing the one that is there'),
        rule_key: expect.stringMatching(/^hpc:upload-overwrite:[0-9a-f]{16}$/)
      })
      expect(await tool(h, { ...up, overwrite: true }, project)).toMatchObject({ replaced: true, status: 'uploaded' })
      expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('new\n')
    })

    test('the plugin passes on a refusal with its sentence, and copies nothing when hermes names no folder', async () => {
      const { cluster, h, pointer, project, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })
      writeFileSync(path.join(project, 'a.txt'), 'a\n')

      expect(
        await tool(
          h,
          { cluster_path: path.join(cluster.outside, 'a.txt'), direction: 'upload', local_path: 'a.txt' },
          project
        )
      ).toEqual({
        code: 'outside_write_folders',
        message: HPC_TRANSFER_REFUSALS.outside_write_folders,
        status: 'refused'
      })
      expect(
        await tool(
          h,
          { cluster_path: 'x', direction: 'upload', local_path: '../../hermes/athena/hpc-socket.json' },
          project
        )
      ).toMatchObject({ code: 'outside_local_folder', status: 'refused' })

      const sent = h.node.commands.length

      expect(await tool(h, { cluster_path: 'x', direction: 'upload', local_path: 'a.txt' }, null)).toMatchObject({
        status: 'no_local_folder'
      })
      expect(h.node.commands.length).toBe(sent)
    })

    // F23 slice 11: a write the cluster refused names the quota command for that path; a file over the limit, or a
    // folder, is for the user to copy through the data-mover host or the lab's SMB share, not for the agent.
    test('a refused write names `df -h` for the folder, and a large file or a folder names the data-mover host', async () => {
      const { h, pointer, project, window } = await install()

      await acceptSession(pointer(), window, { chat: 'chat-1' })

      // The stand-in cluster refuses the write: a folder of the session that the account may not write in.
      const locked = path.join(h.project, 'locked')

      mkdirSync(locked)
      chmodSync(locked, 0o555)
      closers.push(() => chmodSync(locked, 0o755))
      writeFileSync(path.join(project, 'a.txt'), 'a\n')

      const quota = /df -h <that folder> \(with hpc_run\) shows the quota of that path.*plain df does not/

      expect(
        await tool(h, { cluster_path: 'locked/a.txt', direction: 'upload', local_path: 'a.txt' }, project)
      ).toEqual({ message: expect.stringMatching(quota), status: 'failed' })

      const files = (await python(
        h,
        'json.loads(tools.hpc_files(args, session_id="chat-1", task_id="chat-1"))',
        { action: 'write', content: 'x\n', path: 'locked/b.txt' },
        null
      )) as Record<string, unknown>

      expect(files).toMatchObject({ message: expect.stringMatching(quota), status: 'failed' })
      expect(existsSync(path.join(locked, 'a.txt')) || existsSync(path.join(locked, 'b.txt'))).toBe(false)

      const byHand =
        /data-mover host data\.ccm\.sickkids\.ca \(rsync or scp\) or the lab's SMB share\. Do not try this yourself\.$/

      // Over the limit: a sparse file, so nothing of its size is written to the disk.
      const big = path.join(project, 'big.bin')

      writeFileSync(big, '')
      truncateSync(big, HPC_TRANSFER_MAX_BYTES + 1)

      const sent = h.node.commands.length

      expect(await tool(h, { cluster_path: 'big.bin', direction: 'upload', local_path: 'big.bin' }, project)).toEqual({
        limit_bytes: HPC_TRANSFER_MAX_BYTES,
        message: expect.stringMatching(byHand),
        size: HPC_TRANSFER_MAX_BYTES + 1,
        status: 'too_large'
      })
      expect(existsSync(path.join(h.project, 'big.bin'))).toBe(false)

      // A folder, on either side.
      mkdirSync(path.join(project, 'run1'))
      mkdirSync(path.join(h.project, 'results'))
      expect(await tool(h, { cluster_path: 'run1', direction: 'upload', local_path: 'run1' }, project)).toEqual({
        message: expect.stringMatching(byHand),
        status: 'local_not_a_file'
      })
      expect(
        await tool(h, { cluster_path: 'results', direction: 'download', local_path: 'results.txt' }, project)
      ).toEqual({ message: expect.stringMatching(byHand), status: 'is_folder' })

      // The copy is left to the user: no command the login node ran for these names the data-mover host.
      expect(h.node.commands.slice(sent).join('\n')).not.toContain('data.ccm')
    })
  })
})
