// F19 slice 23: the trash of `hpc_files`, on a login node that runs real commands in a throwaway home
// (hpc-shell.test-helper.ts). A deleted file and a deleted folder are in the trash of their write folder and each
// is restored to its place; a delete in an added write folder stays in that folder; a restore never goes over
// something; what the trash says of an item's place is checked like any path; the agent lists and empties the
// trash of its session; and the settings page's "Empty trash" (`athena:hpc:trash`, feature row F19) removes the
// trash of every folder this computer knows of. The folder rules themselves are hpc-files.test.ts.
import { execFile } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionFolders } from './hpc-agent-session'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { installAthenaHpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHANNELS, type HpcTrashResult } from './hpc-cluster-types'
import { HPC_FILES_REFUSALS, hpcFilesOp, type HpcFilesRecord, type HpcFilesResult } from './hpc-files'
import { HPC_TRASH_ORIGIN_FILE } from './hpc-files-node'
import { saveHpcSession } from './hpc-saved-sessions'
import {
  realHomeTouched,
  SHELL_PASSWORD,
  SHELL_USER,
  type ShellHarness,
  startShellHarness
} from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { readPointer, request } from './hpc-socket.test-helper'
import { hpcTrash, hpcTrashFolders } from './hpc-trash'
import { applyMainPolicies } from './main-policy'
import { installIpcPolicyGuard, setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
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

type Deleted = Extract<HpcFilesResult, { status: 'deleted' | 'restored' }>

const STAMP = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/

/** One launch on a node that runs real commands, signed in, with the `files` operation over a session given here. */
async function start() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const scratch = path.join(h.home, 'cluster', 'scratch', SHELL_USER)
  const outside = path.join(h.home, 'cluster', 'other-lab')

  mkdirSync(scratch, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(path.join(outside, 'theirs.txt'), 'not yours\n')

  const refusals: { code: string; subject: string }[] = []
  const records: HpcFilesRecord[] = []
  let clock = Date.UTC(2026, 11, 5, 21, 15, 2)

  const session: HpcSessionFolders = {
    read: [h.project, scratch],
    workingDirectory: h.project,
    write: [h.project, scratch]
  }

  const op = hpcFilesOp(h.cluster, {
    athenaDir: h.athenaDir,
    // Each delete a second after the last, so the trash folders sort in the order of the deletes.
    now: () => new Date((clock += 1000)),
    onRefused: refusal => refusals.push(refusal),
    record: entry => records.push(entry),
    sessions: { folders: () => session }
  })

  const files = (args: Record<string, unknown>) =>
    op.run({ chat: 'chat-1', ...args }, { signal: new AbortController().signal }) as Promise<HpcFilesResult>

  // Where the node says a path is: the made-up computer is under `/tmp`, which macOS keeps as a link.
  const real = (file: string) => file.replace(/^\/tmp\//, process.platform === 'darwin' ? '/private/tmp/' : '/tmp/')
  const trashOf = (folder: string) => path.join(folder, '.athena', 'trash')

  return { files, h, outside, real, records, refusals, scratch, trashOf }
}

const refused = (code: keyof typeof HPC_FILES_REFUSALS) => ({
  code,
  message: HPC_FILES_REFUSALS[code],
  status: 'refused'
})

describe.skipIf(!posix)('`files`: delete goes to the trash, and restore puts it back', () => {
  test('a deleted file and a deleted folder are in the trash, and each is restored to its place', async () => {
    const { files, h, real, records, trashOf } = await start()

    mkdirSync(path.join(h.project, 'results', 'run1'), { recursive: true })
    writeFileSync(path.join(h.project, 'results', 'run1', 'counts.tsv'), 'gene\tn\nA\t1\n')
    writeFileSync(path.join(h.project, 'results', 'summary.txt'), 'all good\n')

    const file = (await files({ action: 'delete', path: 'results/summary.txt' })) as Deleted
    const folder = (await files({ action: 'delete', path: 'results/run1' })) as Deleted

    expect(file).toEqual({
      path: real(path.join(h.project, 'results', 'summary.txt')),
      status: 'deleted',
      trash_path: expect.stringMatching(/\/\.athena\/trash\/20261205T211503Z-[0-9a-f]{6}\/summary\.txt$/)
    })
    expect(folder).toMatchObject({
      status: 'deleted',
      trash_path: expect.stringMatching(/\/\.athena\/trash\/20261205T211504Z-[0-9a-f]{6}\/run1$/)
    })
    // Gone from their place, whole in the trash of the working directory, each in a dated folder of its own.
    expect(readdirSync(path.join(h.project, 'results'))).toEqual([])
    expect(file.trash_path.startsWith(`${real(trashOf(h.project))}/`)).toBe(true)
    expect(readFileSync(file.trash_path, 'utf8')).toBe('all good\n')
    expect(readFileSync(path.join(folder.trash_path, 'counts.tsv'), 'utf8')).toBe('gene\tn\nA\t1\n')
    expect(readdirSync(trashOf(h.project)).every(name => STAMP.test(name))).toBe(true)
    expect(readFileSync(path.join(path.dirname(file.trash_path), HPC_TRASH_ORIGIN_FILE), 'utf8')).toBe(`${file.path}\n`)

    // The trash lists both, oldest first, with where each came from.
    expect(await files({ action: 'trash' })).toEqual({
      items: [
        { original_path: file.path, trash_path: file.trash_path },
        { original_path: folder.path, trash_path: folder.trash_path }
      ],
      kilobytes: expect.any(Number),
      more: false,
      status: 'trash'
    })

    // Restored, each to its place, and the trash is left with nothing of them.
    expect(await files({ action: 'restore', path: folder.trash_path })).toEqual({
      path: folder.path,
      status: 'restored',
      trash_path: folder.trash_path
    })
    expect(await files({ action: 'restore', path: file.trash_path })).toMatchObject({
      path: file.path,
      status: 'restored'
    })
    expect(readFileSync(path.join(h.project, 'results', 'run1', 'counts.tsv'), 'utf8')).toBe('gene\tn\nA\t1\n')
    expect(readFileSync(path.join(h.project, 'results', 'summary.txt'), 'utf8')).toBe('all good\n')
    expect(readdirSync(trashOf(h.project))).toEqual([])
    expect(await files({ action: 'trash' })).toMatchObject({ items: [], status: 'trash' })
    // Restoring it twice: it is no longer there.
    expect(await files({ action: 'restore', path: file.trash_path })).toMatchObject({ status: 'not_found' })

    // The record of each delete and restore carries the trash path, and no content.
    expect(
      records.filter(entry => entry.trashPath !== null).map(entry => [entry.action, entry.outcome, entry.trashPath])
    ).toEqual([
      ['delete', 'deleted', file.trash_path],
      ['delete', 'deleted', folder.trash_path],
      ['restore', 'restored', folder.trash_path],
      ['restore', 'restored', file.trash_path]
    ])
  })

  test('a delete in another write folder stays in that folder`s own trash, and is restored from there', async () => {
    const { files, h, real, scratch, trashOf } = await start()

    mkdirSync(path.join(scratch, 'tmp'))
    writeFileSync(path.join(scratch, 'tmp', 'big.bam'), 'reads')

    const deleted = (await files({ action: 'delete', path: path.join(scratch, 'tmp', 'big.bam') })) as Deleted

    // In the trash of the write folder it was in: the move never leaves that folder, so never its file system.
    expect(deleted.status).toBe('deleted')
    expect(deleted.trash_path.startsWith(`${real(trashOf(scratch))}/`)).toBe(true)
    expect(existsSync(trashOf(h.project))).toBe(false)
    expect(existsSync(path.join(scratch, 'tmp', 'big.bam'))).toBe(false)

    // A missing folder on the way back is made again.
    expect(await files({ action: 'delete', path: path.join(scratch, 'tmp') })).toMatchObject({ status: 'deleted' })
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({
      path: real(path.join(scratch, 'tmp', 'big.bam')),
      status: 'restored'
    })
    expect(readFileSync(path.join(scratch, 'tmp', 'big.bam'), 'utf8')).toBe('reads')
  })

  test('restoring over something that is there does not overwrite it: the item stays in the trash', async () => {
    const { files, h } = await start()

    writeFileSync(path.join(h.project, 'plan.md'), 'old plan\n')

    const deleted = (await files({ action: 'delete', path: 'plan.md' })) as Deleted

    // The agent, or the user, made a new one in the meantime.
    writeFileSync(path.join(h.project, 'plan.md'), 'new plan\n')
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({ status: 'exists' })
    expect(readFileSync(path.join(h.project, 'plan.md'), 'utf8')).toBe('new plan\n')
    expect(readFileSync(deleted.trash_path, 'utf8')).toBe('old plan\n')

    // The same for a folder that came to be there, and for a link.
    mkdirSync(path.join(h.project, 'data'))
    writeFileSync(path.join(h.project, 'data', 'a'), 'old')

    const folder = (await files({ action: 'delete', path: 'data' })) as Deleted

    mkdirSync(path.join(h.project, 'data'))
    writeFileSync(path.join(h.project, 'data', 'b'), 'new')
    expect(await files({ action: 'restore', path: folder.trash_path })).toMatchObject({ status: 'exists' })
    expect(readdirSync(path.join(h.project, 'data'))).toEqual(['b'])
    expect(readdirSync(folder.trash_path)).toEqual(['a'])

    // Once the place is free, it goes back.
    expect(await files({ action: 'delete', path: 'plan.md' })).toMatchObject({ status: 'deleted' })
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({ status: 'restored' })
    expect(readFileSync(path.join(h.project, 'plan.md'), 'utf8')).toBe('old plan\n')
  })

  test('two deletes of the same name are two items; a link is deleted as a link', async () => {
    const { files, h, outside } = await start()

    writeFileSync(path.join(h.project, 'draft.txt'), 'one')

    const first = (await files({ action: 'delete', path: 'draft.txt' })) as Deleted

    writeFileSync(path.join(h.project, 'draft.txt'), 'two')

    const second = (await files({ action: 'delete', path: 'draft.txt' })) as Deleted

    expect(first.trash_path).not.toBe(second.trash_path)
    expect([readFileSync(first.trash_path, 'utf8'), readFileSync(second.trash_path, 'utf8')]).toEqual(['one', 'two'])

    // A link to a file outside the folders: the link goes to the trash, what it points at is not touched.
    symlinkSync(path.join(outside, 'theirs.txt'), path.join(h.project, 'shortcut'))

    const link = (await files({ action: 'delete', path: 'shortcut' })) as Deleted

    expect(link.status).toBe('deleted')
    expect(lstatSync(link.trash_path).isSymbolicLink()).toBe(true)
    expect(readFileSync(path.join(outside, 'theirs.txt'), 'utf8')).toBe('not yours\n')
    expect(await files({ action: 'restore', path: link.trash_path })).toMatchObject({ status: 'restored' })
    expect(readlinkSync(path.join(h.project, 'shortcut'))).toBe(path.join(outside, 'theirs.txt'))
  })

  test('what is not deleted: outside the write folders, through a link, a folder of the session, the Athena folder', async () => {
    const { files, h, outside, refusals, scratch } = await start()

    symlinkSync(outside, path.join(h.project, 'data'))

    expect(await files({ action: 'delete', path: path.join(outside, 'theirs.txt') })).toEqual(
      refused('outside_write_folders')
    )
    expect(await files({ action: 'delete', path: 'data/theirs.txt' })).toEqual(refused('outside_write_folders'))
    expect(await files({ action: 'delete', path: h.project })).toEqual(refused('session_folder'))
    expect(await files({ action: 'delete', path: scratch })).toEqual(refused('session_folder'))
    expect(await files({ action: 'delete', path: path.dirname(h.project) })).toEqual(refused('outside_write_folders'))
    expect(readFileSync(path.join(outside, 'theirs.txt'), 'utf8')).toBe('not yours\n')
    expect(existsSync(scratch)).toBe(true)

    // Nothing in the trash is deleted again, and nothing else in the Athena folder.
    writeFileSync(path.join(h.project, 'a.txt'), 'a')

    const deleted = (await files({ action: 'delete', path: 'a.txt' })) as Deleted

    expect(await files({ action: 'delete', path: deleted.trash_path })).toEqual(refused('athena_folder'))
    expect(await files({ action: 'delete', path: '.athena' })).toEqual(refused('athena_folder'))
    expect(existsSync(deleted.trash_path)).toBe(true)
    expect(await files({ action: 'delete', path: 'no-such-file' })).toMatchObject({ status: 'not_found' })
    expect(refusals.map(refusal => `${refusal.code}:${refusal.subject}`)).toEqual([
      'outside_write_folders:delete',
      'outside_write_folders:delete',
      'session_folder:delete',
      'session_folder:delete',
      'outside_write_folders:delete',
      'athena_folder:delete',
      'athena_folder:delete'
    ])
  })

  test('a restore takes only an item of the trash, and puts it back only inside its write folder', async () => {
    const { files, h, outside, refusals, trashOf } = await start()

    writeFileSync(path.join(h.project, 'a.txt'), 'a')

    const deleted = (await files({ action: 'delete', path: 'a.txt' })) as Deleted
    const dated = path.dirname(deleted.trash_path)

    // Not an item: a file of the project, the trash itself, a delete's folder, something deeper in an item.
    writeFileSync(path.join(h.project, 'b.txt'), 'b')

    for (const notOne of ['b.txt', '.athena/trash', dated, path.join(dated, HPC_TRASH_ORIGIN_FILE, 'x')]) {
      expect(await files({ action: 'restore', path: notOne }), notOne).toMatchObject({ status: 'not_in_trash' })
    }

    expect(await files({ action: 'restore', path: path.join(outside, 'theirs.txt') })).toEqual(
      refused('outside_write_folders')
    )

    // What the trash says of where an item came from is a file on the cluster, which anything there can write.
    // It is checked like any path: out of the write folder, into the Athena folder and `..` are not followed.
    const origin = path.join(dated, HPC_TRASH_ORIGIN_FILE)

    writeFileSync(origin, `${path.join(outside, 'planted.txt')}\n`)
    expect(await files({ action: 'restore', path: deleted.trash_path })).toEqual(refused('outside_write_folders'))
    symlinkSync(outside, path.join(h.project, 'data'))
    writeFileSync(origin, `${path.join(h.project, 'data', 'planted.txt')}\n`)
    expect(await files({ action: 'restore', path: deleted.trash_path })).toEqual(refused('outside_write_folders'))
    writeFileSync(origin, `${path.join(h.project, '.athena', 'audit', 'planted')}\n`)
    expect(await files({ action: 'restore', path: deleted.trash_path })).toEqual(refused('athena_folder'))
    writeFileSync(origin, `${h.project}/../other-lab/planted.txt\n`)
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({ status: 'not_in_trash' })
    writeFileSync(origin, 'relative/path\n')
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({ status: 'not_in_trash' })

    expect(existsSync(path.join(outside, 'planted.txt'))).toBe(false)
    expect(readFileSync(deleted.trash_path, 'utf8')).toBe('a')
    expect(refusals.filter(refusal => refusal.subject === 'restore')).toHaveLength(4)

    // With the place it says inside the write folder, it goes there: the user moved things around.
    writeFileSync(origin, `${path.join(h.project, 'kept', 'a.txt')}\n`)
    expect(await files({ action: 'restore', path: deleted.trash_path })).toMatchObject({ status: 'restored' })
    expect(readFileSync(path.join(h.project, 'kept', 'a.txt'), 'utf8')).toBe('a')
    expect(readdirSync(trashOf(h.project))).toEqual([])
  })

  test('a link in place of the Athena folder is not a trash: nothing is moved or emptied through it', async () => {
    const { files, h, outside } = await start()

    // Something on the cluster (a command of the agent's own shell) put a link where the Athena folder goes, to a
    // folder outside the session that has a trash of its own.
    mkdirSync(path.join(outside, '.athena', 'trash', '20261101T000000Z-aaaaaa'), { recursive: true })
    writeFileSync(path.join(outside, '.athena', 'trash', '20261101T000000Z-aaaaaa', 'theirs.bam'), 'kept')
    symlinkSync(path.join(outside, '.athena'), path.join(h.project, '.athena'))
    writeFileSync(path.join(h.project, 'a.txt'), 'a')

    expect(await files({ action: 'delete', path: 'a.txt' })).toMatchObject({ status: 'failed' })
    expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('a')
    expect(readdirSync(path.join(outside, '.athena', 'trash'))).toEqual(['20261101T000000Z-aaaaaa'])
    // Their trash is not this session's: it is not listed, and not emptied.
    expect(await files({ action: 'trash' })).toEqual({ items: [], kilobytes: 0, more: false, status: 'trash' })
    expect(await files({ action: 'empty_trash' })).toEqual({ folders: 0, kilobytes: 0, status: 'emptied' })
    expect(readFileSync(path.join(outside, '.athena', 'trash', '20261101T000000Z-aaaaaa', 'theirs.bam'), 'utf8')).toBe(
      'kept'
    )
  })

  test('the agent empties the trash of its session`s write folders, and nothing else', async () => {
    const { files, h, scratch, trashOf } = await start()

    writeFileSync(path.join(h.project, 'a.txt'), 'a'.repeat(300_000))
    writeFileSync(path.join(scratch, 'b.txt'), 'b')
    mkdirSync(path.join(h.project, '.athena', 'audit'), { recursive: true })
    writeFileSync(path.join(h.project, '.athena', 'audit', 'log.jsonl'), '{}\n')
    await files({ action: 'delete', path: 'a.txt' })
    await files({ action: 'delete', path: path.join(scratch, 'b.txt') })

    const before = (await files({ action: 'trash' })) as Extract<HpcFilesResult, { status: 'trash' }>

    expect(before.items).toHaveLength(2)
    expect(before.kilobytes).toBeGreaterThanOrEqual(290)

    expect(await files({ action: 'empty_trash' })).toEqual({ folders: 2, kilobytes: 0, status: 'emptied' })
    expect(existsSync(trashOf(h.project))).toBe(false)
    expect(existsSync(trashOf(scratch))).toBe(false)
    // The rest of the Athena folder, and the files that were not deleted, are as they were.
    expect(readFileSync(path.join(h.project, '.athena', 'audit', 'log.jsonl'), 'utf8')).toBe('{}\n')
    expect(await files({ action: 'trash' })).toEqual({ items: [], kilobytes: 0, more: false, status: 'trash' })
    // With no trash there is nothing to empty.
    expect(await files({ action: 'empty_trash' })).toEqual({ folders: 0, kilobytes: 0, status: 'emptied' })
    // A delete after it makes the trash again.
    writeFileSync(path.join(h.project, 'c.txt'), 'c')
    expect(await files({ action: 'delete', path: 'c.txt' })).toMatchObject({ status: 'deleted' })
  })
})

describe.skipIf(!posix)('the trash in the settings page', () => {
  /** The trash channel as main installs it over the harness's sessions, with feature row F19 as given. */
  function install(h: ShellHarness, feature: 'off' | 'on' = 'on') {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()

    const ipc = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener),
      on: () => ipc,
      removeHandler: (channel: string) => void handlers.delete(channel),
      removeListener: () => ipc
    }

    installIpcPolicyGuard(ipc as never, isPolicyIpcChannel)

    const source = new AthenaClientConfig({
      athenaDir: h.athenaDir,
      bundledDefault: {
        ...bundled,
        features: { ...(bundled.features as object), F19: feature },
        hpc: { login_host: '127.0.0.1', login_port: h.node.port },
        managed: { ...(bundled.managed as object), features: 'enforce' }
      },
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    applyMainPolicies(source.snapshot())

    const cluster = installAthenaHpcCluster({
      allWindows: () => [],
      app: { on: () => {} },
      athenaDir: h.athenaDir,
      clientConfig: () => source,
      ipcMain: ipc as never,
      log: () => {},
      sessions: h.sessions
    })

    closers.push(() => cluster.stop())

    const trash = (action: unknown) =>
      handlers.get(HPC_CLUSTER_CHANNELS.trash)!({}, { action }) as Promise<HpcTrashResult>

    return { cluster, handlers, trash }
  }

  /** Something in the trash of a folder, as a delete of the file tool leaves it. */
  function fillTrash(folder: string, name: string, bytes: number) {
    const dated = path.join(folder, '.athena', 'trash', '20261205T211503Z-0a1b2c')

    mkdirSync(dated, { recursive: true })
    writeFileSync(path.join(dated, name), 'x'.repeat(bytes))
    writeFileSync(path.join(dated, HPC_TRASH_ORIGIN_FILE), `${path.join(folder, name)}\n`)
  }

  test('"Empty trash" removes the trash of every folder the settings and the remembered sessions name', async () => {
    const h = await startShellHarness()

    open.push(h)

    const extra = path.join(h.home, 'cluster', 'shared-results')
    const elsewhere = path.join(h.home, 'cluster', 'projects', 'side-project')
    const sideScratch = path.join(h.home, 'cluster', 'side-scratch')
    const unknown = path.join(h.home, 'cluster', 'never-named')

    for (const folder of [extra, elsewhere, sideScratch, unknown]) {
      mkdirSync(folder, { recursive: true })
    }

    const app = install(h)

    expect(HPC_CLUSTER_CHANNELS.trash).toBe('athena:hpc:trash')
    expect(isPolicyIpcChannel(HPC_CLUSTER_CHANNELS.trash)).toBe(true)
    // Nothing saved, nothing to look at.
    expect(await app.trash('size')).toEqual({ failure: 'not_configured', ok: false })

    expect(
      app.cluster.save({ projectFolder: h.project, username: SHELL_USER, writeFolders: `${extra}\n` })
    ).toMatchObject({
      ok: true,
      state: { settings: { writeFolders: extra } }
    })
    // Saved, and main holds nothing to sign in with: the page says to test the connection.
    expect(await app.trash('size')).toEqual({ failure: 'not_signed_in', ok: false })
    h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)

    // A session remembered in another working directory, with a write folder of its own.
    saveHpcSession(h.athenaDir, {
      account: null,
      environmentSetup: '',
      partition: null,
      readFolders: [],
      workingDirectory: elsewhere,
      writeFolders: [sideScratch]
    })
    expect(hpcTrashFolders(h.athenaDir, app.cluster.state().settings)).toEqual([
      h.project,
      `/scratch/${SHELL_USER}`,
      extra,
      elsewhere,
      sideScratch
    ])

    expect(await app.trash('size')).toEqual({ emptied: false, folders: 0, kilobytes: 0, ok: true })

    fillTrash(h.project, 'a.bam', 400_000)
    fillTrash(extra, 'b.bam', 200_000)
    fillTrash(elsewhere, 'c.bam', 10)
    fillTrash(sideScratch, 'd.bam', 10)
    fillTrash(unknown, 'e.bam', 10)
    mkdirSync(path.join(h.project, '.athena', 'audit'))
    writeFileSync(path.join(h.project, 'kept.txt'), 'kept')

    const size = (await app.trash('size')) as Extract<HpcTrashResult, { ok: true }>

    expect(size).toMatchObject({ emptied: false, folders: 4, ok: true })
    expect(size.kilobytes).toBeGreaterThanOrEqual(580)
    // Looking changes nothing.
    expect(existsSync(path.join(h.project, '.athena', 'trash'))).toBe(true)

    expect(await app.trash('empty')).toEqual({ emptied: true, folders: 4, kilobytes: 0, ok: true })

    for (const folder of [h.project, extra, elsewhere, sideScratch]) {
      expect(existsSync(path.join(folder, '.athena', 'trash')), folder).toBe(false)
    }

    // Only the trash went: the rest of the Athena folder and the user's files are there, and so is the trash of a
    // folder this computer never named.
    expect(existsSync(path.join(h.project, '.athena', 'audit'))).toBe(true)
    expect(readFileSync(path.join(h.project, 'kept.txt'), 'utf8')).toBe('kept')
    expect(existsSync(path.join(unknown, '.athena', 'trash'))).toBe(true)
    expect(await app.trash('size')).toEqual({ emptied: false, folders: 0, kilobytes: 0, ok: true })

    // An action it does not know does nothing.
    expect(await hpcTrash(app.cluster, { action: 'purge' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'failed',
      ok: false
    })
  })

  test('it is the user`s own act: it works while the agent`s cluster access is paused', async () => {
    const h = await startShellHarness()

    open.push(h)

    const app = install(h)

    app.cluster.save({ projectFolder: h.project, username: SHELL_USER })
    h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)
    fillTrash(h.project, 'a.bam', 10)
    app.cluster.setPaused({ paused: true })

    expect(await app.trash('empty')).toMatchObject({ emptied: true, folders: 1, ok: true })
    expect(existsSync(path.join(h.project, '.athena', 'trash'))).toBe(false)
  })

  test('the channel is feature row F19`s: with the row off it is not there', async () => {
    const h = await startShellHarness()

    open.push(h)

    expect(install(h, 'off').handlers.has(HPC_CLUSTER_CHANNELS.trash)).toBe(false)
  })
})

// ── Behind the socket, with the real plugin ──────────────────────────────────

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path).
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

describe.skipIf(!posix || !realPlugin)('the trash with the real athena_hpc plugin', () => {
  /** One line of Python in athena's interpreter, which sees this test's Profile only. Answers what it printed. */
  const python = (h: ShellHarness, code: string, ...args: string[]) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(
        athenaPython,
        [
          '-I',
          '-B',
          '-c',
          `import json, sys; sys.path.insert(0, sys.argv[1]); from athena_hpc import tools; ${code}`,
          pluginSource,
          ...args
        ],
        { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  const plugin = (h: ShellHarness, args: Record<string, unknown>) =>
    python(
      h,
      'print(tools.hpc_files(json.loads(sys.argv[2]), session_id="chat-1", task_id="t1"))',
      JSON.stringify(args)
    )

  test('`hpc_files` deletes to the trash, lists it and restores; emptying it asks the user first, each time', async () => {
    const h = await startShellHarness()

    open.push(h)
    h.setUp()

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
      allWindows: window.allWindows,
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir: h.athenaDir,
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
      cluster: h.cluster,
      ipcMain: window.ipcMain,
      log: () => {},
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    closers.push(() => quit.forEach(listener => listener()))
    await vi.waitFor(() => expect(server.listening).toBe(true))
    await acceptSession(readPointer(h.athenaDir), window, { chat: 'chat-1' })

    writeFileSync(path.join(h.project, 'old-results.tsv'), 'x\n')

    const deleted = await plugin(h, { action: 'delete', path: 'old-results.tsv' })

    expect(deleted).toMatchObject({
      message: expect.stringContaining('restore it with action "restore" and that path'),
      status: 'deleted',
      trash_path: expect.stringMatching(/\/\.athena\/trash\/\d{8}T\d{6}Z-[0-9a-f]{6}\/old-results\.tsv$/)
    })
    expect(existsSync(path.join(h.project, 'old-results.tsv'))).toBe(false)
    expect(await plugin(h, { action: 'trash' })).toMatchObject({
      items: [{ original_path: deleted.path, trash_path: deleted.trash_path }],
      message: expect.stringMatching(/holds 1 items, \d+ KB in all\.$/),
      status: 'trash'
    })
    expect(await plugin(h, { action: 'restore', path: deleted.trash_path })).toMatchObject({
      message: expect.stringMatching(/^Restored .*old-results\.tsv from the trash\.$/),
      status: 'restored'
    })
    expect(readFileSync(path.join(h.project, 'old-results.tsv'), 'utf8')).toBe('x\n')

    // The plugin's hook, as hermes calls it before a tool call: emptying the trash asks for a card, with a key
    // of its own each time, and nothing else of the plugin's does.
    const hook = (tool: string, args: Record<string, unknown>) =>
      python(
        h,
        'print(json.dumps({"answer": tools.pre_tool_call(tool_name=sys.argv[2], args=json.loads(sys.argv[3]), session_id="chat-1")}))',
        tool,
        JSON.stringify(args)
      )

    const first = (await hook('hpc_files', { action: 'empty_trash' })).answer as Record<string, string>
    const second = (await hook('hpc_files', { action: 'empty_trash' })).answer as Record<string, string>

    expect(first).toEqual({
      action: 'approve',
      message: expect.stringContaining('cannot be restored'),
      rule_key: expect.stringMatching(/^hpc:empty-trash:[0-9a-f]{16}$/)
    })
    expect(first.message).not.toMatch(/hermes/i)
    expect(second.rule_key).not.toBe(first.rule_key)

    for (const [tool, args] of [
      ['hpc_files', { action: 'delete', path: 'x' }],
      ['hpc_files', { action: 'trash' }],
      ['hpc_run', { command: 'ls .athena/trash' }],
      ['terminal', { action: 'empty_trash' }]
    ] as const) {
      expect((await hook(tool, args)).answer, tool).toBeNull()
    }

    // Emptying it from the shell asks too, since slice 24: a recursive `rm` is a command that asks first.
    expect((await hook('hpc_run', { command: 'rm -rf .athena/trash' })).answer).toMatchObject({
      action: 'approve',
      rule_key: 'hpc:rm-recursive'
    })

    // Once hermes lets the call run (the user pressed Run), the trash is emptied.
    await plugin(h, { action: 'delete', path: 'old-results.tsv' })
    expect(await plugin(h, { action: 'empty_trash' })).toEqual({
      kilobytes: 0,
      message: expect.stringContaining('gone for good'),
      status: 'emptied'
    })
    expect(existsSync(path.join(h.project, '.athena', 'trash'))).toBe(false)

    // A request written straight to the socket is served the same: the card is the plugin's, not main's.
    expect(
      (await request(readPointer(h.athenaDir), 'files', { action: 'empty_trash', chat: 'chat-1' })).result
    ).toMatchObject({
      result: { status: 'emptied' }
    })
  })
})
