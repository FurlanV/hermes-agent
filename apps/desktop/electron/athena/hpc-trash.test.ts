// F19 slice 23: the trash of `hpc_files`, on a login node that runs real commands in a throwaway home
// (hpc-shell.test-helper.ts). A deleted file and a deleted folder are in the trash of their write folder and each
// is restored to its place; a delete in an added write folder stays in that folder; a restore never goes over
// something; what the trash says of an item's place is checked like any path; the agent lists and empties the
// trash of its session; and the settings page's "Empty trash" (`athena:hpc:trash`, feature row F19) removes the
// trash of every folder this computer knows of. The folder rules themselves are hpc-files.test.ts.
//
// F20 slice 11: with row F20 on the same channel lists the items of those trash folders for the HPC page, newest
// first with where each was, when it was deleted and its size, and puts one back with the file tool's own checks:
// never over something, never under a denied folder (a link followed), never outside the folder the trash is in,
// never into `.athena`, and only an item of a covered trash, whatever the window names. It works while the agent
// is paused, asks for no sign-in, and with row F20 off both are unknown actions.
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
import {
  HPC_CLUSTER_CHANNELS,
  type HpcTrashListResult,
  type HpcTrashRestoreResult,
  type HpcTrashResult
} from './hpc-cluster-types'
import { HPC_FILES_REFUSALS, hpcFilesOp, type HpcFilesRecord, type HpcFilesResult } from './hpc-files'
import { HPC_TRASH_MAX_ITEMS, HPC_TRASH_ORIGIN_FILE } from './hpc-files-node'
import { saveHpcSession } from './hpc-saved-sessions'
import {
  realHomeTouched,
  SHELL_PASSWORD,
  SHELL_USER,
  type ShellHarness,
  startShellHarness
} from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, PLUGIN_MODEL_ALLOWED, readPointer, request } from './hpc-socket.test-helper'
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

/**
 * The trash channel as main installs it over the harness's sessions, with feature rows F19 and F20 as given and
 * the folders the administrator keeps Athena out of.
 */
function install(h: ShellHarness, feature: 'off' | 'on' = 'on', more: { denied?: string[]; f20?: 'off' | 'on' } = {}) {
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
      features: { ...(bundled.features as object), F19: feature, F20: more.f20 ?? 'on' },
      hpc: { denied_paths: more.denied ?? [], login_host: '127.0.0.1', login_port: h.node.port },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    },
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  applyMainPolicies(source.snapshot())

  // One window of the app: the channel answers its main frame only.
  const mainFrame = { name: 'main frame' }
  const webContents = { isDestroyed: () => false, mainFrame, send: () => {} }
  const event = { sender: webContents, senderFrame: mainFrame }

  const cluster = installAthenaHpcCluster({
    allWindows: () => [{ isDestroyed: () => false, webContents } as never],
    app: { on: () => {} },
    athenaDir: h.athenaDir,
    clientConfig: () => source,
    ipcMain: ipc as never,
    log: () => {},
    sessions: h.sessions
  })

  closers.push(() => cluster.stop())

  const trash = (action: unknown) =>
    handlers.get(HPC_CLUSTER_CHANNELS.trash)!(event, { action }) as Promise<HpcTrashResult>

  // The two actions of the HPC page (F20 slice 11), as the preload sends them.
  const list = () => handlers.get(HPC_CLUSTER_CHANNELS.trash)!(event, { action: 'list' }) as Promise<HpcTrashListResult>

  const restore = (item: unknown) =>
    handlers.get(HPC_CLUSTER_CHANNELS.trash)!(event, { action: 'restore', item }) as Promise<HpcTrashRestoreResult>

  return { cluster, event, handlers, list, restore, trash }
}

/** Something in the trash of a folder, as a delete of the file tool leaves it. */
function fillTrash(
  folder: string,
  name: string,
  bytes: number,
  stamp = '20261205T211503Z-0a1b2c',
  origin = path.join(folder, name)
) {
  const dated = path.join(folder, '.athena', 'trash', stamp)

  mkdirSync(dated, { recursive: true })
  writeFileSync(path.join(dated, name), 'x'.repeat(bytes))
  writeFileSync(path.join(dated, HPC_TRASH_ORIGIN_FILE), `${origin}\n`)

  return path.join(dated, name)
}

describe.skipIf(!posix)('the trash in the settings page', () => {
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
      workingDirectory: elsewhere,
      writeFolders: [sideScratch]
    })
    expect(hpcTrashFolders(h.athenaDir, app.cluster.state().settings)).toEqual([
      h.project,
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

// ── The HPC page (F20 slice 11) ──────────────────────────────────────────────

describe.skipIf(!posix)('the trash on the HPC page: its items, and one put back', () => {
  type Listed = Extract<HpcTrashListResult, { ok: true }>

  // Where the node says a path is: the made-up computer is under `/tmp`, which macOS keeps as a link.
  const real = (file: string) => file.replace(/^\/tmp\//, process.platform === 'darwin' ? '/private/tmp/' : '/tmp/')
  const trashOf = (folder: string) => path.join(folder, '.athena', 'trash')

  /** The channel, signed in, with a remembered session elsewhere, and the agent's file tool over the project. */
  async function page(more: { denied?: (h: ShellHarness) => string[] } = {}) {
    const h = await startShellHarness()

    open.push(h)

    const elsewhere = path.join(h.home, 'cluster', 'projects', 'side-project')
    const outside = path.join(h.home, 'cluster', 'other-lab')

    mkdirSync(elsewhere, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(path.join(outside, 'theirs.txt'), 'not yours\n')

    const app = install(h, 'on', { denied: more.denied?.(h) })

    app.cluster.save({ projectFolder: h.project, username: SHELL_USER })
    h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)
    saveHpcSession(h.athenaDir, {
      account: null,
      environmentSetup: '',
      partition: null,
      workingDirectory: elsewhere,
      writeFolders: []
    })

    let clock = Date.UTC(2026, 11, 5, 21, 15, 2)

    // The agent's deletes are the real ones: the `delete` step of `hpc_files`, each a second after the last.
    const op = hpcFilesOp(app.cluster, {
      athenaDir: h.athenaDir,
      now: () => new Date((clock += 1000)),
      sessions: { folders: () => ({ workingDirectory: h.project, write: [h.project, elsewhere] }) }
    })

    const files = (args: Record<string, unknown>) =>
      op.run({ chat: 'chat-1', ...args }, { signal: new AbortController().signal }) as Promise<HpcFilesResult>

    const items = async () => ((await app.list()) as Listed).items

    return { ...app, elsewhere, files, h, items, outside }
  }

  test('a file the agent deleted is listed with where it was, when and its size, newest first; restore puts it back', async () => {
    const { elsewhere, files, h, list, restore } = await page()

    mkdirSync(path.join(h.project, 'results', 'run1'), { recursive: true })
    writeFileSync(path.join(h.project, 'results', 'run1', 'counts.tsv'), 'x'.repeat(300_000))
    writeFileSync(path.join(h.project, 'results', 'summary.txt'), 'all good\n')
    writeFileSync(path.join(elsewhere, 'notes.md'), 'side\n')

    const file = (await files({ action: 'delete', path: 'results/summary.txt' })) as Deleted
    const folder = (await files({ action: 'delete', path: 'results/run1' })) as Deleted
    const side = (await files({ action: 'delete', path: path.join(elsewhere, 'notes.md') })) as Deleted

    const listed = (await list()) as Listed

    // Every covered trash folder (the project folder's and the remembered session's), the last delete first.
    expect(listed).toEqual({
      items: [
        {
          deletedAt: Date.UTC(2026, 11, 5, 21, 15, 5),
          item: side.trash_path,
          kilobytes: expect.any(Number),
          kind: 'file',
          originalPath: real(path.join(elsewhere, 'notes.md'))
        },
        {
          deletedAt: Date.UTC(2026, 11, 5, 21, 15, 4),
          item: folder.trash_path,
          kilobytes: expect.any(Number),
          kind: 'folder',
          originalPath: real(path.join(h.project, 'results', 'run1'))
        },
        {
          deletedAt: Date.UTC(2026, 11, 5, 21, 15, 3),
          item: file.trash_path,
          kilobytes: expect.any(Number),
          kind: 'file',
          originalPath: real(path.join(h.project, 'results', 'summary.txt'))
        }
      ],
      kilobytes: expect.any(Number),
      more: false,
      ok: true
    })
    expect(listed.items[1]!.kilobytes).toBeGreaterThanOrEqual(290)
    expect(listed.items[2]!.kilobytes).toBeLessThan(64)
    expect(listed.kilobytes).toBeGreaterThanOrEqual(listed.items[1]!.kilobytes!)
    // Looking changes nothing.
    expect(existsSync(file.trash_path)).toBe(true)

    // Put back where each was, with the reference the list gave and nothing else.
    expect(await restore(listed.items[2]!.item)).toEqual({ ok: true, path: file.path })
    expect(await restore(listed.items[0]!.item)).toEqual({ ok: true, path: side.path })
    expect(readFileSync(path.join(h.project, 'results', 'summary.txt'), 'utf8')).toBe('all good\n')
    expect(readFileSync(path.join(elsewhere, 'notes.md'), 'utf8')).toBe('side\n')
    expect(readdirSync(trashOf(elsewhere))).toEqual([])
    expect(((await list()) as Listed).items.map(item => item.item)).toEqual([folder.trash_path])

    // Twice: it is no longer in the trash.
    expect(await restore(file.trash_path)).toEqual({ failure: 'not_in_trash', ok: false })

    // The agent's own list of its session's trash is as before: where each item is and was, and no more.
    expect(await files({ action: 'trash' })).toMatchObject({
      items: [{ original_path: folder.path, trash_path: folder.trash_path }],
      status: 'trash'
    })
  })

  test('with a file now at that path nothing is overwritten, the answer says so and the item stays', async () => {
    const { files, h, items, restore } = await page()
    const place = path.join(h.project, 'summary.txt')

    writeFileSync(place, 'the old one\n')

    const deleted = (await files({ action: 'delete', path: 'summary.txt' })) as Deleted

    writeFileSync(place, 'written since\n')

    expect(await restore(deleted.trash_path)).toEqual({ failure: 'exists', ok: false })
    expect(readFileSync(place, 'utf8')).toBe('written since\n')
    expect(readFileSync(deleted.trash_path, 'utf8')).toBe('the old one\n')
    expect((await items()).map(item => item.item)).toEqual([deleted.trash_path])
  })

  test('an item whose place is under a denied folder, also through a link, is not restored', async () => {
    const { h, items, restore } = await page({ denied: h => [path.join(h.project, 'patients')] })
    const denied = path.join(h.project, 'patients')

    mkdirSync(denied)
    symlinkSync(denied, path.join(h.project, 'shortcut'))

    // The trash says each was deleted from the denied folder: one by its name, one through a link that leads there.
    const direct = fillTrash(h.project, 'a.txt', 10, '20261205T211503Z-0a1b2c', path.join(denied, 'a.txt'))

    const linked = fillTrash(
      h.project,
      'b.txt',
      10,
      '20261205T211504Z-0a1b2c',
      path.join(h.project, 'shortcut', 'b.txt')
    )

    expect(await restore(real(direct))).toEqual({ failure: 'denied_path', ok: false })
    expect(await restore(real(linked))).toEqual({ failure: 'denied_path', ok: false })
    expect(readdirSync(denied)).toEqual([])
    expect(existsSync(direct) && existsSync(linked)).toBe(true)
    expect(await items()).toHaveLength(2)
  })

  test('an item whose place is outside the folder its trash is in, or inside `.athena`, is not restored', async () => {
    const { elsewhere, h, items, outside, restore } = await page()

    symlinkSync(outside, path.join(h.project, 'way-out'))

    const cases: [string, string, string][] = [
      // Somewhere the settings never named.
      ['a.txt', path.join(outside, 'a.txt'), 'outside_write_folders'],
      // The same, through a link inside the project folder.
      ['b.txt', path.join(h.project, 'way-out', 'b.txt'), 'outside_write_folders'],
      // A folder the page covers, but not the one this trash belongs to.
      ['c.txt', path.join(elsewhere, 'c.txt'), 'outside_write_folders'],
      // The folder itself.
      ['d.txt', h.project, 'outside_write_folders'],
      // Athena's own folder.
      ['e.txt', path.join(h.project, '.athena', 'audit', 'e.txt'), 'athena_folder']
    ]

    for (const [index, [name, origin, failure]] of cases.entries()) {
      const item = fillTrash(h.project, name, 10, `2026120${index + 1}T000000Z-0a1b2c`, origin)

      expect(await restore(real(item)), origin).toEqual({ failure, ok: false })
      expect(existsSync(item), origin).toBe(true)
    }

    // A place the trash does not say, or says with `..`: there is nowhere to put it.
    const lost = fillTrash(h.project, 'f.txt', 10, '20261207T000000Z-0a1b2c', 'nowhere')
    const dots = fillTrash(h.project, 'g.txt', 10, '20261208T000000Z-0a1b2c', `${h.project}/x/../g.txt`)

    expect(await restore(real(lost))).toEqual({ failure: 'not_in_trash', ok: false })
    expect(await restore(real(dots))).toEqual({ failure: 'not_in_trash', ok: false })

    expect(readdirSync(outside)).toEqual(['theirs.txt'])
    expect(readdirSync(elsewhere)).toEqual([])
    expect(existsSync(path.join(h.project, 'g.txt'))).toBe(false)
    expect(await items()).toHaveLength(7)
    expect((await items()).filter(item => item.originalPath === null).map(item => item.item)).toEqual([
      real(dots),
      real(lost)
    ])
  })

  test('the window cannot name a path: only an item of a covered trash is put back', async () => {
    const { h, items, outside, restore } = await page()
    const trash = trashOf(h.project)
    const item = fillTrash(h.project, 'a.txt', 10)

    writeFileSync(path.join(h.project, 'kept.txt'), 'kept')

    // A trash the settings never named, whole and well formed, and two links that lead to it.
    const theirs = fillTrash(outside, 'b.txt', 10, '20261205T211503Z-0a1b2c', path.join(h.project, 'b.txt'))

    symlinkSync(outside, path.join(h.project, 'way-out'))
    symlinkSync(path.dirname(theirs), path.join(trash, '20261206T000000Z-0a1b2c'))

    const forged: [unknown, string][] = [
      // A file outside every covered folder, and that other trash by its own name.
      [real(path.join(outside, 'theirs.txt')), 'outside_write_folders'],
      [real(theirs), 'outside_write_folders'],
      // The same trash through a link in the project folder, and through a link in place of a delete's folder.
      [
        path.join(real(h.project), 'way-out', '.athena', 'trash', '20261205T211503Z-0a1b2c', 'b.txt'),
        'outside_write_folders'
      ],
      [path.join(real(trash), '20261206T000000Z-0a1b2c', 'b.txt'), 'outside_write_folders'],
      // `..` is refused, not worked out.
      [`${real(trash)}/20261205T211503Z-0a1b2c/../../../kept.txt`, 'not_in_trash'],
      [`${real(item)}/../a.txt`, 'not_in_trash'],
      // Inside a covered folder, and no item: a file, the trash, a delete's folder, the record of the place, deeper.
      [real(path.join(h.project, 'kept.txt')), 'not_in_trash'],
      [real(trash), 'not_in_trash'],
      [real(path.dirname(item)), 'not_in_trash'],
      [`${real(item)}/deeper`, 'not_in_trash'],
      // Not a full path, or no path at all.
      ['.athena/trash/20261205T211503Z-0a1b2c/a.txt', 'not_in_trash'],
      ['', 'not_in_trash'],
      [undefined, 'not_in_trash'],
      [{ path: real(item) }, 'not_in_trash'],
      [[real(item)], 'not_in_trash']
    ]

    for (const [reference, failure] of forged) {
      expect(await restore(reference), String(reference)).toEqual({ failure, ok: false })
    }

    // Nothing moved: not the item, not the other lab's things, not the file beside the trash.
    expect(existsSync(item)).toBe(true)
    expect(existsSync(theirs)).toBe(true)
    expect(existsSync(path.join(h.project, 'b.txt'))).toBe(false)
    expect(readFileSync(path.join(outside, 'theirs.txt'), 'utf8')).toBe('not yours\n')
    expect(readFileSync(path.join(h.project, 'kept.txt'), 'utf8')).toBe('kept')
    // The list names the one real item, and nothing reached through the link.
    expect((await items()).map(listed => listed.item)).toEqual([real(item)])
  })

  test('a place sent with the request is ignored: the item goes where the trash recorded', async () => {
    const { event, h, handlers, outside } = await page()
    const item = fillTrash(h.project, 'a.txt', 10)

    const answer = await (handlers.get(HPC_CLUSTER_CHANNELS.trash)!(event, {
      action: 'restore',
      destination: path.join(outside, 'a.txt'),
      item: real(item),
      original_path: path.join(outside, 'a.txt'),
      originalPath: path.join(outside, 'a.txt'),
      path: path.join(outside, 'a.txt')
    }) as Promise<HpcTrashRestoreResult>)

    expect(answer).toEqual({ ok: true, path: real(path.join(h.project, 'a.txt')) })
    expect(readdirSync(outside)).toEqual(['theirs.txt'])
  })

  test('a link in place of the Athena folder is no trash: nothing is listed or restored through it', async () => {
    const { h, list, outside, restore } = await page()
    const theirs = fillTrash(outside, 'b.txt', 10, '20261205T211503Z-0a1b2c', path.join(h.project, 'b.txt'))

    symlinkSync(path.join(outside, '.athena'), path.join(h.project, '.athena'))

    expect(await list()).toEqual({ items: [], kilobytes: 0, more: false, ok: true })
    expect(await restore(path.join(real(h.project), '.athena', 'trash', '20261205T211503Z-0a1b2c', 'b.txt'))).toEqual({
      failure: 'outside_write_folders',
      ok: false
    })
    expect(existsSync(theirs)).toBe(true)
  })

  test('a list names at most a maximum of items, and says there are more', async () => {
    const { h, list } = await page()

    for (let index = 0; index <= HPC_TRASH_MAX_ITEMS; index += 1) {
      fillTrash(
        h.project,
        `f${index}`,
        1,
        `20261205T2115${String(index % 60).padStart(2, '0')}Z-${index.toString(16).padStart(6, '0')}`
      )
    }

    const listed = (await list()) as Listed

    expect(listed.items).toHaveLength(HPC_TRASH_MAX_ITEMS)
    expect(listed.more).toBe(true)
    expect(listed.kilobytes).toBeGreaterThan(0)

    const times = listed.items.map(item => item.deletedAt!)

    expect(times).toEqual([...times].sort((a, b) => b - a))
  }, 60_000)

  test('both are the user`s own act: they work while the agent`s cluster access is paused', async () => {
    const { cluster, files, h, items, restore } = await page()

    writeFileSync(path.join(h.project, 'summary.txt'), 'all good\n')

    const deleted = (await files({ action: 'delete', path: 'summary.txt' })) as Deleted

    cluster.setPaused({ paused: true })
    expect(cluster.state().paused).toBe(true)

    expect((await items()).map(item => item.originalPath)).toEqual([deleted.path])
    expect(await restore(deleted.trash_path)).toEqual({ ok: true, path: deleted.path })
    expect(readFileSync(path.join(h.project, 'summary.txt'), 'utf8')).toBe('all good\n')
    expect(cluster.state().paused).toBe(true)
  })

  test('not signed in, both say so and ask for nothing; with nothing saved there is nothing to look at', async () => {
    const h = await startShellHarness()

    open.push(h)

    const app = install(h)
    const item = fillTrash(h.project, 'a.txt', 10)

    expect(await app.list()).toEqual({ failure: 'not_configured', ok: false })
    expect(await app.restore(real(item))).toEqual({ failure: 'not_configured', ok: false })

    app.cluster.save({ projectFolder: h.project, username: SHELL_USER })

    // Main holds nothing to sign in with, and does not ask: no connection is opened to the node.
    const before = [h.node.connections, h.node.passwords.length]

    expect(await app.list()).toEqual({ failure: 'not_signed_in', ok: false })
    expect(await app.restore(real(item))).toEqual({ failure: 'not_signed_in', ok: false })
    expect([h.node.connections, h.node.passwords.length]).toEqual(before)
    expect(app.cluster.state().signedIn).toBe(false)
    expect(existsSync(item)).toBe(true)
  })

  test('with row F20 off the channel is as before: `list` and `restore` are unknown actions', async () => {
    const h = await startShellHarness()

    open.push(h)

    const app = install(h, 'on', { f20: 'off' })

    app.cluster.save({ projectFolder: h.project, username: SHELL_USER })
    h.sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)

    const item = fillTrash(h.project, 'a.txt', 10)

    expect(await app.list()).toEqual({ failure: 'failed', ok: false })
    expect(await app.restore(real(item))).toEqual({ failure: 'failed', ok: false })
    expect(existsSync(item)).toBe(true)
    expect(existsSync(path.join(h.project, 'a.txt'))).toBe(false)

    // The size and "Empty trash" are row F19's, and work as they did.
    expect(await app.trash('size')).toMatchObject({ emptied: false, folders: 1, ok: true })
    expect(await app.trash('empty')).toEqual({ emptied: true, folders: 1, kilobytes: 0, ok: true })

    // Called without the row's say (as before this slice), it does not know them either.
    expect(await hpcTrash(app.cluster, { action: 'list' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'failed',
      ok: false
    })
  })

  test('with row F19 off there is no channel to ask', async () => {
    const h = await startShellHarness()

    open.push(h)

    expect(install(h, 'off', { f20: 'on' }).handlers.has(HPC_CLUSTER_CHANNELS.trash)).toBe(false)
  })

  test('the password is in no answer', async () => {
    const { files, h, list, outside, restore } = await page()

    writeFileSync(path.join(h.project, 'login.txt'), `user ${SHELL_USER}\npass ${SHELL_PASSWORD}\n`)
    writeFileSync(path.join(h.project, 'other.txt'), 'x')

    const deleted = (await files({ action: 'delete', path: 'login.txt' })) as Deleted
    const other = (await files({ action: 'delete', path: 'other.txt' })) as Deleted

    writeFileSync(path.join(h.project, 'other.txt'), 'there again')

    const answers = [
      await list(),
      await restore(other.trash_path),
      await restore(real(path.join(outside, 'theirs.txt'))),
      await restore('nothing'),
      await restore(deleted.trash_path),
      await list()
    ]

    expect(answers.map(answer => answer.ok)).toEqual([true, false, false, false, true, true])
    expect(JSON.stringify(answers)).not.toContain(SHELL_PASSWORD)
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
          `import json, sys; sys.path.insert(0, sys.argv[1]); from athena_hpc import tools; ${PLUGIN_MODEL_ALLOWED.join('; ')}; ${code}`,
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
      modelAllowed: everyModel,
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
        'print(json.dumps({"answer": tools.pre_tool_call(api_request_id="r1", tool_name=sys.argv[2], args=json.loads(sys.argv[3]), session_id="chat-1")}))',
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
