// F28 slice 26: the Trash row of Settings › Expedition (expedition-trash.ts). The window lists the trash of the
// remembered sessions' projects, restores an item where the trash recorded (never where the window says), and empties
// the trash for good after its confirm: the one DELETE Athena sends, only for a path under `.athena/trash/`. Under
// level `read` there is neither Restore nor "Empty trash".
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), the workbench is the
// stand-in on loopback (expedition-standin.ts), sessions are accepted as the user does, in the window, and the agent's
// deletes go through the socket's own `files_delete`.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { Expedition } from './expedition'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { ExpeditionTrash, expeditionTrashEntry, installAthenaExpeditionTrash } from './expedition-trash'
import {
  EXPEDITION_TRASH_CHANNELS,
  EXPEDITION_TRASH_MAX_ITEMS,
  type ExpeditionTrashListResult
} from './expedition-trash-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_SCRUBBED, HpcScrubber } from './hpc-scrub'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-26aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aext-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  standins = []
  closers = []
  certificates ??= newCertificates()
})

afterEach(async () => {
  for (const close of closers.splice(0)) {
    close()
  }

  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

async function standinWith(): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({
    key: KEY,
    projects: [
      {
        files: { 'README.md': 'readme\n', 'scripts/hello.py': 'print("hello")\n', 'scripts/old.py': 'old\n' },
        name: 'Pipelines',
        permissions: { admin: true, read: true, write: true }
      },
      { files: { 'data/raw.csv': 'a,b\n' }, name: 'Cohort study', permissions: { read: true, write: true } },
      { files: { 'results/summary.csv': 'x\n' }, name: 'Shared results', permissions: { read: true, write: false } }
    ],
    tls: certificates
  })

  standins.push(standin)

  return standin
}

/** Main with the key saved, the sessions, the socket and the trash's channels, at the level asked (default `full`). */
async function startTrashApp(standin: ExpeditionStandin, level: 'full' | 'read' = 'full') {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    cipher,
    config: { expedition: { level } },
    sessionTimings: { waitMs: 10_000 }
  })

  closers.push(app.quit)

  const trash = installAthenaExpeditionTrash({
    allWindows: app.allWindows,
    athenaDir,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    ipcMain: app.ipcMain,
    log: line => app.log.push(line),
    sessions: app.sessions
  })

  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return { ...app, trash }
}

type App = Awaited<ReturnType<typeof startTrashApp>>

const shown = (app: App): ExpeditionSessionRequest[] => {
  const pushes = app.sent.filter(([channel]) => channel === EXPEDITION_SESSION_CHANNELS.changed)

  return (pushes.at(-1)?.[1] as ExpeditionSessionRequest[] | undefined) ?? []
}

/** Accept a session for `chat` in `projectId`, as the user does in the window. */
async function accepted(app: App, projectId: string, chat: string): Promise<void> {
  const answer = app.ask('session', { chat, project_id: projectId })

  await vi.waitFor(() => expect(shown(app).length).toBeGreaterThan(0), { timeout: 10_000 })
  const open = shown(app)[0]!

  expect(
    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
  ).toEqual({ ok: true })
  expect(await answer).toMatchObject({ result: { status: 'accepted' } })
}

const list = async (app: App) =>
  (await app.invoke(EXPEDITION_TRASH_CHANNELS.list)) as Extract<ExpeditionTrashListResult, { ok: true }>

const deletes = (standin: ExpeditionStandin): string[] =>
  standin.requests.filter(r => r.method === 'DELETE').map(r => r.path)

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

describe('what the empty may delete', () => {
  test('only an entry right below `.athena/trash/`', () => {
    expect(expeditionTrashEntry('.athena/trash/20261213T040000Z-abcdef')).toBe('.athena/trash/20261213T040000Z-abcdef')
    expect(expeditionTrashEntry('.athena/trash/odd-name')).toBe('.athena/trash/odd-name')

    for (const other of [
      '.athena/trash',
      '.athena/trash/',
      '.athena/trash/a/b',
      '.athena/trash/..',
      '.athena/trash/a:b',
      '.athena/runs/x',
      'scripts/hello.py',
      '../.athena/trash/a',
      'x/.athena/trash/a'
    ]) {
      expect(expeditionTrashEntry(other), other).toBeNull()
    }
  })

  test('whatever the workbench lists, the DELETE goes only to entries right below the trash', async () => {
    const sent: { call: string; params: unknown }[] = []

    // A listing that names things outside the trash, deeper in it, or with a way out.
    const expedition = {
      call: async (call: string, options: { params?: Record<string, string> } = {}) => {
        sent.push({ call, params: options.params })

        if (call === 'listFiles') {
          return {
            body: {
              files: [
                { is_dir: true, path: '.athena/trash/20261213T040000Z-abcdef' },
                { is_dir: true, path: '/home/cdsw/.athena/trash/20261213T050000Z-123456/' },
                { is_dir: false, path: '.athena/trash/..' },
                { is_dir: false, path: 'scripts/hello.py' },
                { is_dir: true, path: '/home/cdsw/scripts' },
                { is_dir: false, path: '.athena/trash/a/b' }
              ]
            },
            status: 200
          }
        }

        return { body: null, status: 200 }
      },
      download: async () => ({ failure: 'not_found' as const }),
      scrubber: () => new HpcScrubber(() => null)
    } as unknown as Pick<Expedition, 'call' | 'download' | 'scrubber'>

    const trash = new ExpeditionTrash({
      expedition,
      level: () => 'full',
      projects: () => [{ id: 'p1', name: 'Pipelines' }]
    })

    expect(await trash.empty()).toMatchObject({ ok: true })

    const deleted = sent.filter(entry => entry.call === 'deleteTrashItem').map(entry => entry.params)

    // A name the workbench gives outside the folder is made an item of the folder listed (expedition-files.ts), so
    // `hello.py` and `scripts` are entries of the trash; `..` and an item deeper in the trash are never sent.
    expect(deleted).toEqual([
      { project_id: 'p1', trash_path: '.athena/trash/20261213T040000Z-abcdef' },
      { project_id: 'p1', trash_path: '.athena/trash/20261213T050000Z-123456' },
      { project_id: 'p1', trash_path: '.athena/trash/hello.py' },
      { project_id: 'p1', trash_path: '.athena/trash/scripts' }
    ])

    for (const params of deleted as { trash_path: string }[]) {
      expect(params.trash_path.startsWith('.athena/trash/')).toBe(true)
      expect(params.trash_path.slice('.athena/trash/'.length)).not.toMatch(/\/|^\.\.?$/)
    }
  })
})

describe.skipIf(!posix)('the Trash row of Settings › Expedition', () => {
  test('lists the trash of each remembered session`s project, newest first, and skips a folder that holds only its record', async () => {
    let clock = Date.parse('2026-12-13T04:00:00Z')
    const standin = await standinWith()
    const [pipelines, cohort] = standin.projectList()
    const app = await startTrashApp(standin)

    // No session yet: nothing is covered, and nothing is asked of the workbench.
    const before = standin.requests.length

    expect(await list(app)).toEqual({ canChange: true, items: [], more: false, ok: true, projects: 0, unread: [] })
    expect(standin.requests.length).toBe(before)

    await accepted(app, pipelines!.id, 'chat-1')
    await accepted(app, cohort!.id, 'chat-2')

    const ops = (await import('./expedition-files')).expeditionFilesOps(app.expedition, {
      now: () => new Date((clock += 60_000))
    })

    const session = (chat: string) => ({ session: app.sessions.session(chat)!, signal: new AbortController().signal })

    expect(await ops.delete.run({ chat: 'chat-1', path: 'scripts/old.py' }, session('chat-1'))).toMatchObject({
      status: 'deleted'
    })
    expect(await ops.delete.run({ chat: 'chat-2', path: 'data/raw.csv' }, session('chat-2'))).toMatchObject({
      status: 'deleted'
    })
    expect(await ops.delete.run({ chat: 'chat-1', path: 'scripts' }, session('chat-1'))).toMatchObject({
      status: 'deleted'
    })

    // A delete whose move failed after its record was written: the folder holds only the record.
    standin.writeFile(pipelines!.id, '.athena/trash/20261213T030000Z-aaaaaa/.athena-origin', 'README.md\n')

    const listed = await list(app)

    expect(listed).toMatchObject({ canChange: true, more: false, ok: true, projects: 2, unread: [] })
    expect(listed.items.map(item => [item.projectName, item.originalPath, item.kind])).toEqual([
      ['Pipelines', 'scripts', 'folder'],
      ['Cohort study', 'data/raw.csv', 'file'],
      ['Pipelines', 'scripts/old.py', 'file']
    ])
    expect(listed.items[1]).toMatchObject({ projectId: cohort!.id, size: 4 })
    expect(listed.items[1]!.trashPath).toMatch(/^\.athena\/trash\/\d{8}T\d{6}Z-[0-9a-f]{6}\/raw\.csv$/)
    expect(listed.items[1]!.deletedAt).toBe(Date.parse('2026-12-13T04:02:00Z'))
    expect(new Set(listed.items.map(item => item.id)).size).toBe(3)

    // The same item keeps its id from one list to the next.
    expect((await list(app)).items.map(item => item.id)).toEqual(listed.items.map(item => item.id))
  })

  test('lists at most 200 items, says there are more, and takes the key out of what it shows', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTrashApp(standin)

    await accepted(app, pipelines!.id, 'chat-1')

    for (let index = 0; index < 205; index += 1) {
      const stamp = `20261213T${String(100000 + index).slice(-6)}Z-${index.toString(16).padStart(6, '0')}`

      standin.writeFile(pipelines!.id, `.athena/trash/${stamp}/f${index}.txt`, 'x')
      standin.writeFile(pipelines!.id, `.athena/trash/${stamp}/.athena-origin`, `notes/f${index}.txt\n`)
    }

    standin.writeFile(pipelines!.id, `.athena/trash/20261213T235959Z-ffffff/${KEY}.txt`, 'x')
    standin.writeFile(pipelines!.id, '.athena/trash/20261213T235959Z-ffffff/.athena-origin', `notes/${KEY}.txt\n`)

    const listed = await list(app)

    expect(listed.items).toHaveLength(EXPEDITION_TRASH_MAX_ITEMS)
    expect(listed.more).toBe(true)
    expect(listed.items[0]!.originalPath).toBe(`notes/${HPC_SCRUBBED}.txt`)
    expect(JSON.stringify(listed)).not.toContain(KEY)
  })

  test('Restore puts an item back where the trash recorded, by the id the list gave; never over something, never by a path', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTrashApp(standin)

    await accepted(app, pipelines!.id, 'chat-1')

    const ops = (await import('./expedition-files')).expeditionFilesOps(app.expedition)
    const call = { session: app.sessions.session('chat-1')!, signal: new AbortController().signal }

    const deleted = (await ops.delete.run({ chat: 'chat-1', path: 'scripts/hello.py' }, call)) as {
      trash_path: string
    }

    const [item] = (await list(app)).items
    const moves = () => standin.requests.filter(r => r.method === 'PATCH').length
    const movesBefore = moves()

    // A place, a trash path or anything else the window might send names no item.
    for (const forged of [deleted.trash_path, 'scripts/hello.py', '../x', '', null, 7, { id: item!.id }]) {
      expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: forged })).toEqual({
        failure: 'not_in_trash',
        ok: false
      })
    }

    expect(moves()).toBe(movesBefore)

    // Something at the place again: nothing is moved over it.
    standin.writeFile(pipelines!.id, 'scripts/hello.py', 'again\n')
    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: item!.id })).toEqual({
      failure: 'exists',
      ok: false
    })
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('again\n')

    // The record's place, and not one the window could choose.
    await ops.delete.run({ chat: 'chat-1', path: 'scripts/hello.py' }, call)
    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: item!.id })).toEqual({
      ok: true,
      path: 'scripts/hello.py',
      projectName: 'Pipelines'
    })
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print("hello")\n')
    expect(standin.readFile(pipelines!.id, deleted.trash_path)).toBeUndefined()

    // A restored item's id names nothing any more.
    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: item!.id })).toMatchObject({
      failure: 'not_in_trash'
    })
  })

  test('"Empty trash" removes the items for good with a DELETE under `.athena/trash/` only, and works while paused', async () => {
    const standin = await standinWith()
    const [pipelines, cohort] = standin.projectList()
    const app = await startTrashApp(standin)

    await accepted(app, pipelines!.id, 'chat-1')
    await accepted(app, cohort!.id, 'chat-2')

    const ops = (await import('./expedition-files')).expeditionFilesOps(app.expedition)
    const call = (chat: string) => ({ session: app.sessions.session(chat)!, signal: new AbortController().signal })

    await ops.delete.run({ chat: 'chat-1', path: 'scripts/old.py' }, call('chat-1'))
    await ops.delete.run({ chat: 'chat-1', path: 'README.md' }, call('chat-1'))
    await ops.delete.run({ chat: 'chat-2', path: 'data/raw.csv' }, call('chat-2'))

    const [restorable] = (await list(app)).items

    // The agent's deletes sent no DELETE.
    expect(deletes(standin)).toEqual([])

    // The user's own act: it works while the agent's access is paused.
    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })

    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.empty)).toEqual({ emptied: 3, failed: 0, ok: true })

    expect(deletes(standin)).toHaveLength(3)

    for (const sent of deletes(standin)) {
      expect(sent).toMatch(/^\/api\/v2\/projects\/[^/]+\/files\/\.athena\/trash\/\d{8}T\d{6}Z-[0-9a-f]{6}$/)
    }

    // The trash folder itself stays, empty.
    expect(standin.paths(pipelines!.id).filter(item => item.startsWith('.athena/trash/'))).toEqual(['.athena/trash/'])
    expect(standin.paths(cohort!.id).filter(item => item.startsWith('.athena/trash/'))).toEqual(['.athena/trash/'])
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')).toBeDefined()
    expect((await list(app)).items).toEqual([])
    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: restorable!.id })).toMatchObject({
      failure: 'not_in_trash'
    })
    expect(app.log.join('\n')).not.toMatch(/old\.py|raw\.csv|README/)
  })

  test('under level `read` the list says so, and Restore and "Empty trash" are refused in main and recorded', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    standin.writeFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/old.py', 'old\n')
    standin.writeFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/.athena-origin', 'scripts/old.py\n')

    const app = await startTrashApp(standin, 'read')

    await accepted(app, pipelines!.id, 'chat-1')

    const listed = await list(app)

    expect(listed).toMatchObject({ canChange: false, ok: true })
    expect(listed.items).toHaveLength(1)

    expect(() => app.invoke(EXPEDITION_TRASH_CHANNELS.restore, { item: listed.items[0]!.id })).toThrow(/administrator/)
    expect(() => app.invoke(EXPEDITION_TRASH_CHANNELS.empty)).toThrow(/administrator/)
    expect(deletes(standin)).toEqual([])
    expect(standin.requests.some(r => r.method === 'PATCH')).toBe(false)
    expect(standin.readFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/old.py')).toBeDefined()
    expect(decisions().map(line => [line.id, line.surface, line.target])).toEqual([
      [EXPEDITION_TRASH_CHANNELS.restore, 'expedition', 'level_not_allowed:ipc'],
      [EXPEDITION_TRASH_CHANNELS.empty, 'expedition', 'level_not_allowed:ipc']
    ])
  })

  test('with the key refused nothing is sent, and the list says why', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTrashApp(standin)

    await accepted(app, pipelines!.id, 'chat-1')
    app.expedition.markKeyRefused()

    const before = standin.requests.length

    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.list)).toEqual({ failure: 'key_refused', ok: false })
    expect(await app.invoke(EXPEDITION_TRASH_CHANNELS.empty)).toEqual({ failure: 'key_refused', ok: false })
    expect(standin.requests.length).toBe(before)
  })
})
