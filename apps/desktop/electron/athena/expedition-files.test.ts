// F28 slice 23: the agent's `expedition_files` lists a folder and reads a file in the project of the chat's session
// (expedition-files.ts). Main builds every request from the accepted project; a path that leaves it, or a request
// that names another project, is refused before anything is sent; `.athena` is closed. A read is cut at a cap while
// it arrives and says so, and the key is taken out of what is read.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), the workbench is the
// stand-in on loopback (expedition-standin.ts), and a session is accepted as the user does, in the window. When an
// athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  EXPEDITION_FILES_MAX_LIST_ITEMS,
  EXPEDITION_FILES_MAX_READ_BYTES,
  EXPEDITION_FILES_MAX_WRITE_BYTES,
  EXPEDITION_FILES_READ_BYTES,
  EXPEDITION_FILES_REFUSALS,
  EXPEDITION_TRASH_FOLDER,
  EXPEDITION_TRASH_ORIGIN_FILE,
  expeditionFileItems,
  expeditionFilePath,
  expeditionTrashItemOf,
  expeditionTrashOrigin,
  expeditionTrashRecord
} from './expedition-files'
import { EXPEDITION_LEVEL_REFUSED_TEXT } from './expedition-level'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { expeditionSocketOps } from './expedition-socket'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  type ExpeditionStandinOptions,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_SCRUBBED } from './hpc-scrub'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-23aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexf-')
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

async function standinWith(options: ExpeditionStandinOptions = {}): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates, ...options })
  standins.push(standin)

  return standin
}

interface Start {
  checkModels?: boolean
  config?: Record<string, unknown>
  level?: 'full' | 'read'
}

/** Main with the key saved, at the level asked (default `full`). */
async function startFilesApp(standin: ExpeditionStandin, options: Start = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: {
      ...options.config,
      expedition: { level: options.level ?? 'full', ...(options.config?.expedition as object | undefined) }
    },
    sessionTimings: { waitMs: 10_000 }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

type App = Awaited<ReturnType<typeof startFilesApp>>

/** The requests the window was last told of. */
const shown = (app: App): ExpeditionSessionRequest[] => {
  const pushes = app.sent.filter(([channel]) => channel === EXPEDITION_SESSION_CHANNELS.changed)

  return (pushes.at(-1)?.[1] as ExpeditionSessionRequest[] | undefined) ?? []
}

/**
 * Accept a session for `chat` in `projectId`, as the user does in the window. The proposal is the socket's own, or
 * `propose` (the real plugin's `expedition_session`, whose request carries the route the model rule asks for).
 */
async function accepted(
  app: App,
  projectId: string,
  chat = 'chat-1',
  propose: () => Promise<unknown> = async () => (await app.ask('session', { chat, project_id: projectId }))?.result
): Promise<void> {
  const answer = propose()

  await vi.waitFor(() => expect(shown(app).length).toBeGreaterThan(0), { timeout: 10_000 })
  const open = shown(app)[0]!

  expect(
    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
  ).toEqual({ ok: true })
  expect(await answer).toMatchObject({ status: 'accepted' })
}

/** The requests the stand-in saw for files, as `METHOD path`. */
const fileCalls = (standin: ExpeditionStandin): string[] =>
  standin.requests.filter(r => r.path.includes('/files')).map(r => `${r.method} ${r.path}`)

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

describe('a path as the file tool takes it', () => {
  test('relative to the project`s folder, tidied; empty is the project`s folder', () => {
    expect(expeditionFilePath('scripts/run.py')).toEqual({ path: 'scripts/run.py' })
    expect(expeditionFilePath(' ./scripts//run.py/ ')).toEqual({ path: 'scripts/run.py' })
    expect(expeditionFilePath('my file (v2).py')).toEqual({ path: 'my file (v2).py' })
    expect(expeditionFilePath('')).toEqual({ path: '' })
    expect(expeditionFilePath('.')).toEqual({ path: '' })
    expect(expeditionFilePath('.athena/trash')).toEqual({ path: '.athena/trash' })
  })

  test('a path that leaves the project is refused, never worked out', () => {
    for (const given of [
      '/etc/passwd',
      '/home/cdsw/scripts/run.py',
      '\\\\server\\share',
      '..',
      '../other-project/x',
      'scripts/../../x',
      'scripts/..',
      'a/b/../c',
      '~',
      '~/notes.txt',
      'C:/Windows',
      'c:x'
    ]) {
      expect(expeditionFilePath(given), given).toEqual({ refused: 'outside_project' })
    }
  })

  test('what the workbench`s paths cannot carry is a bad path', () => {
    for (const given of ['a\nb', 'a\u0000b', 'a?b', 'a#b', 'a%2Fb', 'a.py:download', 'a\\b', 'x'.repeat(4097)]) {
      expect(expeditionFilePath(given), JSON.stringify(given)).toEqual({ problem: 'bad_path' })
    }
  })

  test('a listing`s items: their path in the project, kind and size, `.athena` closed, nothing else', () => {
    expect(
      expeditionFileItems(
        {
          files: [
            { file_size: '12', is_dir: false, path: 'b.txt', secret: 'x' },
            { is_dir: true, path: '.athena' },
            { is_dir: true, path: '/home/cdsw/data/' },
            { file_size: 'many', is_dir: false, path: 'a.txt' },
            { is_dir: false, path: '\u0007bad' },
            'not an item'
          ]
        },
        ''
      )
    ).toEqual([
      { closed: true, kind: 'folder', name: '.athena', path: '.athena', size: null },
      { kind: 'file', name: 'a.txt', path: 'a.txt', size: null },
      { kind: 'file', name: 'b.txt', path: 'b.txt', size: 12 },
      { kind: 'folder', name: 'data', path: 'data', size: null }
    ])
    // A workbench that writes only names: the items are still in the folder listed.
    expect(expeditionFileItems({ files: [{ file_size: '3', is_dir: false, path: 'run.py' }] }, 'scripts')).toEqual([
      { kind: 'file', name: 'run.py', path: 'scripts/run.py', size: 3 }
    ])
    expect(expeditionFileItems({ files: 'x' }, '')).toBeNull()
    expect(expeditionFileItems([], '')).toBeNull()
    expect(expeditionFileItems({}, '')).toEqual([])
  })
})

describe.skipIf(!posix)('listing and reading over the socket, against the stand-in', () => {
  test('with no session nothing is sent', async () => {
    const standin = await standinWith()
    const app = await startFilesApp(standin)

    expect((await app.ask('files_list', { chat: 'chat-1' }))?.result).toEqual({ status: 'session_required' })
    expect((await app.ask('files_read', { chat: 'chat-1', path: 'README.md' }))?.result).toEqual({
      status: 'session_required'
    })
    expect(fileCalls(standin)).toEqual([])
  })

  test('lists the project`s folder and a folder in it, from the session`s project', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    standin.writeFile(pipelines!.id, '.athena/runs/x.log', 'run output')

    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    expect((await app.ask('files_list', { chat: 'chat-1' }))?.result).toEqual({
      items: [
        { closed: true, kind: 'folder', name: '.athena', path: '.athena', size: null },
        { kind: 'file', name: 'README.md', path: 'README.md', size: 72 },
        { kind: 'folder', name: 'scripts', path: 'scripts', size: null }
      ],
      path: '',
      status: 'listed',
      truncated: false
    })
    expect((await app.ask('files_list', { chat: 'chat-1', path: 'scripts/' }))?.result).toEqual({
      items: [{ kind: 'file', name: 'hello.py', path: 'scripts/hello.py', size: 33 }],
      path: 'scripts',
      status: 'listed',
      truncated: false
    })
    expect(fileCalls(standin)).toEqual([
      `GET /api/v2/projects/${pipelines!.id}/files/`,
      `GET /api/v2/projects/${pipelines!.id}/files/scripts`
    ])
    expect(standin.requests.filter(r => r.path.includes('/files')).every(r => r.keyMatched)).toBe(true)
  })

  test('a path with `..`, an absolute path, another project`s id or `.athena` is refused and nothing is sent', async () => {
    const standin = await standinWith()
    const [pipelines, shared] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    for (const [op, args, code] of [
      ['files_list', { path: '../' }, 'outside_project'],
      ['files_list', { path: 'scripts/../../x' }, 'outside_project'],
      ['files_read', { path: '/etc/passwd' }, 'outside_project'],
      ['files_read', { path: '~/.ssh/id_rsa' }, 'outside_project'],
      ['files_list', { project_id: shared!.id }, 'other_project'],
      ['files_read', { path: 'results/summary.csv', project_id: shared!.id }, 'other_project'],
      ['files_list', { path: '.athena' }, 'athena_folder'],
      ['files_list', { path: '.athena/trash' }, 'athena_folder'],
      ['files_read', { path: '.athena/runs/x.log' }, 'athena_folder']
    ] as const) {
      expect((await app.ask(op, { chat: 'chat-1', ...args }))?.result, `${op} ${JSON.stringify(args)}`).toEqual({
        code,
        message: EXPEDITION_FILES_REFUSALS[code],
        status: 'refused'
      })
    }

    // The session's own id is taken, to make sure.
    expect((await app.ask('files_list', { chat: 'chat-1', project_id: pipelines!.id }))?.result).toMatchObject({
      status: 'listed'
    })
    expect(fileCalls(standin).slice(before)).toEqual([`GET /api/v2/projects/${pipelines!.id}/files/`])

    // Each rule is a policy decision under the tool, with the rule and the action and never the path.
    const recorded = decisions().filter(entry => entry.id === 'expedition_files')

    expect(new Set(recorded.map(entry => entry.target))).toEqual(
      new Set([
        'outside_project:list',
        'outside_project:read',
        'other_project:list',
        'other_project:read',
        'athena_folder:list',
        'athena_folder:read'
      ])
    )
    expect(recorded.every(entry => entry.surface === 'expedition')).toBe(true)
    expect(readFileSync(path.join(athenaDir, POLICY_DECISIONS_FILE), 'utf8')).not.toMatch(/passwd|summary|ssh/)
  })

  test('a path the workbench cannot carry is a bad path; a read needs a path; extra arguments are refused', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    expect((await app.ask('files_read', { chat: 'chat-1', path: 'a?b' }))?.result).toEqual({ status: 'bad_path' })
    expect((await app.ask('files_read', { chat: 'chat-1' }))?.result).toEqual({ status: 'bad_path' })
    expect((await app.ask('files_read', { chat: 'chat-1', path: '.' }))?.result).toEqual({ status: 'bad_path' })

    for (const [op, args] of [
      ['files_list', { url: 'https://elsewhere.example' }],
      ['files_list', { path: 7 }],
      ['files_list', { max_bytes: 10 }],
      ['files_read', { max_bytes: EXPEDITION_FILES_MAX_READ_BYTES + 1, path: 'README.md' }],
      ['files_read', { max_bytes: 2, path: 'README.md' }],
      ['files_read', { content: 'x', path: 'README.md' }],
      ['files_read', { path: 'README.md', project_id: 7 }]
    ] as const) {
      expect(await app.ask(op, { chat: 'chat-1', ...args }), `${op} ${JSON.stringify(args)}`).toMatchObject({
        error: 'bad_request',
        ok: false
      })
    }

    expect(fileCalls(standin).slice(before)).toEqual([])
  })

  test('reads a file whole when it is under the cap, and says its size', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    expect((await app.ask('files_read', { chat: 'chat-1', path: 'scripts/hello.py' }))?.result).toEqual({
      binary: false,
      bytes: 33,
      content: 'print("hello from the stand-in")\n',
      path: 'scripts/hello.py',
      size: 33,
      status: 'read',
      truncated: false
    })
    expect(fileCalls(standin)).toEqual([`POST /api/v2/projects/${pipelines!.id}/files/scripts/hello.py:download`])
  })

  test('a file over the cap is cut at the cap and the answer says so', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const big = `${'é'.repeat(EXPEDITION_FILES_MAX_READ_BYTES)}end`

    standin.writeFile(pipelines!.id, 'data/big.txt', big)

    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    const cut = (await app.ask('files_read', { chat: 'chat-1', path: 'data/big.txt' }))?.result as Record<
      string,
      unknown
    >

    // The default cap; a character cut in two at the end is left out, never half of it.
    expect(cut).toMatchObject({ binary: false, size: Buffer.byteLength(big), status: 'read', truncated: true })
    expect(cut.bytes).toBe(EXPEDITION_FILES_READ_BYTES)
    expect(cut.content).toBe('é'.repeat(EXPEDITION_FILES_READ_BYTES / 2))

    const most = (
      await app.ask('files_read', {
        chat: 'chat-1',
        max_bytes: EXPEDITION_FILES_MAX_READ_BYTES,
        path: 'data/big.txt'
      })
    )?.result as Record<string, unknown>

    expect(most).toMatchObject({ bytes: EXPEDITION_FILES_MAX_READ_BYTES, truncated: true })

    const odd = (await app.ask('files_read', { chat: 'chat-1', max_bytes: 5, path: 'data/big.txt' }))?.result as Record<
      string,
      unknown
    >

    expect(odd).toMatchObject({ bytes: 4, content: 'éé', truncated: true })
  })

  test('a file that holds the key comes back with the key taken out, also where the cap cuts it', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    standin.writeFile(pipelines!.id, 'notes/setup.sh', `export CDSW_APIV2_KEY=${KEY}\necho ready ${KEY}\n`)
    // The key cut in two by a cap of 40 bytes: its start must not come back either.
    standin.writeFile(pipelines!.id, 'notes/cut.txt', `${'x'.repeat(20)}${KEY}`)

    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    const read = (await app.ask('files_read', { chat: 'chat-1', path: 'notes/setup.sh' }))?.result as Record<
      string,
      unknown
    >

    expect(read.content).toBe(`export CDSW_APIV2_KEY=${HPC_SCRUBBED}\necho ready ${HPC_SCRUBBED}\n`)

    const cut = (await app.ask('files_read', { chat: 'chat-1', max_bytes: 40, path: 'notes/cut.txt' }))
      ?.result as Record<string, unknown>

    expect(cut).toMatchObject({ content: 'x'.repeat(20), truncated: true })
    expect(JSON.stringify([read, cut, app.log, app.sent])).not.toContain(KEY)
    expect(JSON.stringify(cut)).not.toContain(KEY.slice(0, 12))
  })

  test('a file that is not text is said to be binary, and nothing of it comes back', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    standin.writeFile(pipelines!.id, 'data/image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    standin.writeFile(pipelines!.id, 'data/latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x21]))

    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    for (const file of ['data/image.png', 'data/latin1.txt']) {
      expect((await app.ask('files_read', { chat: 'chat-1', path: file }))?.result, file).toEqual({
        binary: true,
        bytes: 0,
        content: '',
        path: file,
        size: 6,
        status: 'read',
        truncated: false
      })
    }
  })

  test('a missing file or folder is not_found; another failure has its word with nothing the workbench said', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    expect((await app.ask('files_read', { chat: 'chat-1', path: 'missing.txt' }))?.result).toEqual({
      path: 'missing.txt',
      status: 'not_found'
    })
    expect((await app.ask('files_list', { chat: 'chat-1', path: 'missing' }))?.result).toEqual({
      path: 'missing',
      status: 'not_found'
    })

    standin.failWith(500, 'internal detail that must not reach the agent')
    const failed = await app.ask('files_list', { chat: 'chat-1' })

    expect(failed?.result).toEqual({ path: '', status: 'workbench_error' })
    expect(JSON.stringify(failed)).not.toContain('internal detail')
  })

  test('a long folder is cut at the cap and says so', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    for (let at = 0; at < EXPEDITION_FILES_MAX_LIST_ITEMS + 3; at += 1) {
      standin.writeFile(pipelines!.id, `many/f${String(at).padStart(4, '0')}.txt`, 'x')
    }

    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    const listed = (await app.ask('files_list', { chat: 'chat-1', path: 'many' }))?.result as {
      items: unknown[]
      truncated: boolean
    }

    expect(listed.truncated).toBe(true)
    expect(listed.items).toHaveLength(EXPEDITION_FILES_MAX_LIST_ITEMS)
  })

  test('at level `read`, in a project the user may only read, listing and reading work', async () => {
    const standin = await standinWith()
    const [, shared] = standin.projectList()
    const app = await startFilesApp(standin, { level: 'read' })

    await accepted(app, shared!.id)

    expect((await app.ask('files_list', { chat: 'chat-1', path: 'results' }))?.result).toMatchObject({
      items: [{ name: 'summary.csv' }],
      status: 'listed'
    })
    expect((await app.ask('files_read', { chat: 'chat-1', path: 'results/summary.csv' }))?.result).toMatchObject({
      content: 'month,runs\n2026-11,12\n',
      status: 'read'
    })
  })

  test('a session is per chat: another chat`s session does not open the project', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id, 'chat-1')

    expect((await app.ask('files_list', { chat: 'chat-2' }))?.result).toEqual({ status: 'session_required' })
  })
})

describe.skipIf(!posix)('writing over the socket (slice 24), against the stand-in', () => {
  test('a new file is written, after a look at its folder, and can be read back', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    const content = 'import sys\nprint("ünïcode", sys.argv)\n'

    expect(
      (await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'scripts/new/run.py' }))?.result
    ).toEqual({ status: 'go' })
    expect((await app.ask('files_write', { chat: 'chat-1', content, path: 'scripts/new/run.py' }))?.result).toEqual({
      bytes: Buffer.byteLength(content),
      created: true,
      path: 'scripts/new/run.py',
      status: 'written'
    })
    expect(standin.readFile(pipelines!.id, 'scripts/new/run.py')?.toString('utf8')).toBe(content)
    expect((await app.ask('files_read', { chat: 'chat-1', path: 'scripts/new/run.py' }))?.result).toMatchObject({
      content,
      status: 'read'
    })

    // The hook's look, the write's look, the upload (its one part named by the path), the read.
    const id = pipelines!.id

    expect(fileCalls(standin)).toEqual([
      `GET /api/v2/projects/${id}/files/scripts/new`,
      `GET /api/v2/projects/${id}/files/scripts/new`,
      `POST /api/v2/projects/${id}/files`,
      `POST /api/v2/projects/${id}/files/scripts/new/run.py:download`
    ])
    expect(standin.requests.find(r => r.method === 'POST' && r.path.endsWith('/files'))).toMatchObject({
      keyMatched: true,
      parts: [{ name: 'scripts/new/run.py', size: Buffer.byteLength(content) }]
    })
  })

  test('over a file that exists the hook is told to ask, naming the project; the write then replaces it', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'scripts/hello.py' }))?.result).toEqual(
      {
        project_name: 'Pipelines',
        status: 'ask'
      }
    )
    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'README.md' }))?.result).toEqual({
      project_name: 'Pipelines',
      status: 'ask'
    })
    expect(
      (await app.ask('files_write', { chat: 'chat-1', content: 'print(2)\n', path: 'scripts/hello.py' }))?.result
    ).toEqual({ bytes: 9, created: false, path: 'scripts/hello.py', status: 'written' })
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print(2)\n')
  })

  test('the hook is told to ask, to be safe, when the workbench does not say; not when nothing can be written', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    standin.failWith(500, 'internal detail')
    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'README.md' }))?.result).toEqual({
      status: 'unchecked'
    })
    standin.resetControls()
    standin.answerSlowly(10_000, { only: `/api/v2/projects/${pipelines!.id}/files` })

    const slow = Date.now()

    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'README.md' }))?.result).toEqual({
      status: 'unchecked'
    })
    expect(Date.now() - slow).toBeLessThan(5000)
    standin.resetControls()

    // A path the write will refuse, or a folder: no card, and the question records nothing.
    for (const path of ['../x', '.athena/runs/x.log', 'scripts', 'a?b']) {
      expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path }))?.result, path).toEqual({
        status: 'go'
      })
    }

    expect(decisions()).toEqual([])

    // With the key removed nothing is written: no card either.
    app.invoke(EXPEDITION_CHANNELS.remove)
    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'README.md' }))?.result).toEqual({
      status: 'session_required'
    })
  })

  test('a write under `.athena`, outside the project or in another project is refused and nothing is sent', async () => {
    const standin = await standinWith()
    const [pipelines, shared] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    for (const [args, code] of [
      [{ path: '.athena/trash/x' }, 'athena_folder'],
      [{ path: '.athena' }, 'athena_folder'],
      [{ path: '../escape.py' }, 'outside_project'],
      [{ path: '/home/cdsw/x.py' }, 'outside_project'],
      [{ path: 'x.py', project_id: shared!.id }, 'other_project']
    ] as const) {
      expect(
        (await app.ask('files_write', { chat: 'chat-1', content: 'x', ...args }))?.result,
        JSON.stringify(args)
      ).toEqual({ code, message: EXPEDITION_FILES_REFUSALS[code], status: 'refused' })
    }

    expect(fileCalls(standin).slice(before)).toEqual([])
    expect(new Set(decisions().map(entry => entry.target))).toEqual(
      new Set(['athena_folder:write', 'outside_project:write', 'other_project:write'])
    )
    expect(standin.paths(pipelines!.id).some(file => file.startsWith('.athena'))).toBe(false)
  })

  test('a folder at the path, content over the limit, a `"` in the path or no content does nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)

    expect((await app.ask('files_write', { chat: 'chat-1', content: 'x', path: 'scripts' }))?.result).toEqual({
      path: 'scripts',
      status: 'is_folder'
    })

    const before = fileCalls(standin).length

    expect(
      (
        await app.ask('files_write', {
          chat: 'chat-1',
          content: 'x'.repeat(EXPEDITION_FILES_MAX_WRITE_BYTES + 1),
          path: 'big.txt'
        })
      )?.result
    ).toEqual({ path: 'big.txt', status: 'too_large' })
    expect((await app.ask('files_write', { chat: 'chat-1', content: 'x', path: 'a"b.txt' }))?.result).toEqual({
      path: 'a"b.txt',
      status: 'bad_path'
    })
    expect(await app.ask('files_write', { chat: 'chat-1', path: 'x.txt' })).toMatchObject({
      error: 'bad_request',
      ok: false
    })
    expect(await app.ask('files_write', { chat: 'chat-1', content: 3, path: 'x.txt' })).toMatchObject({
      error: 'bad_request'
    })
    expect(await app.ask('files_ask', { action: 'delete_everything', chat: 'chat-1', path: 'x' })).toMatchObject({
      error: 'bad_request'
    })
    expect(fileCalls(standin).slice(before)).toEqual([])
  })

  test('under level `read` the write and the hook`s question are refused in main, and only the write is recorded', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin, { level: 'read' })

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    for (const [op, args] of [
      ['files_ask', { action: 'write', path: 'new.py' }],
      ['files_write', { content: 'x', path: 'new.py' }]
    ] as const) {
      expect(await app.ask(op, { chat: 'chat-1', ...args }), op).toMatchObject({
        error: 'level_not_allowed',
        message: EXPEDITION_LEVEL_REFUSED_TEXT,
        ok: false
      })
    }

    expect(fileCalls(standin).slice(before)).toEqual([])
    expect(standin.readFile(pipelines!.id, 'new.py')).toBeUndefined()
    expect(decisions().map(entry => [entry.id, entry.target])).toEqual([
      ['expedition_files', 'level_not_allowed:files_write']
    ])
  })

  test('in a project the user may only read, the write is refused before any call', async () => {
    const standin = await standinWith()
    const [, shared] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, shared!.id)
    const before = fileCalls(standin).length

    expect((await app.ask('files_write', { chat: 'chat-1', content: 'x', path: 'x.txt' }))?.result).toEqual({
      permission: 'read',
      status: 'session_read_only'
    })
    expect((await app.ask('files_ask', { action: 'write', chat: 'chat-1', path: 'x.txt' }))?.result).toEqual({
      permission: 'read',
      status: 'session_read_only'
    })
    expect(fileCalls(standin).slice(before)).toEqual([])
  })
})

describe('the trash (slice 25): where a delete goes and what it records', () => {
  test('an item of the trash is `.athena/trash/<a delete`s folder>/<name>`, and nothing else is', () => {
    expect(expeditionTrashItemOf('.athena/trash/20261213T040000Z-abc123/hello.py')).toEqual({
      folder: '.athena/trash/20261213T040000Z-abc123',
      record: '.athena/trash/20261213T040000Z-abc123/.athena-origin',
      stamp: '20261213T040000Z-abc123'
    })

    for (const path of [
      'scripts/hello.py',
      '.athena/trash',
      '.athena/trash/20261213T040000Z-abc123',
      '.athena/trash/20261213T040000Z-abc123/.athena-origin',
      '.athena/trash/20261213T040000Z-abc123/a/b',
      '.athena/trash/yesterday/hello.py',
      '.athena/runs/20261213T040000Z-abc123/x.log',
      'x/.athena/trash/20261213T040000Z-abc123/hello.py'
    ]) {
      expect(expeditionTrashItemOf(path), path).toBeNull()
    }

    expect(EXPEDITION_TRASH_FOLDER).toBe('.athena/trash')
    expect(EXPEDITION_TRASH_ORIGIN_FILE).toBe('.athena-origin')
  })

  test('the record is the path in the project, one line; one that leaves the project or names `.athena` names nothing', () => {
    expect(expeditionTrashRecord('scripts/my run.py').toString()).toBe('scripts/my run.py\n')
    expect(expeditionTrashOrigin(expeditionTrashRecord('scripts/my run.py'))).toBe('scripts/my run.py')
    expect(expeditionTrashOrigin(Buffer.from('data/x.csv'))).toBe('data/x.csv')

    for (const text of ['', '\n', '../x\n', '/etc/passwd\n', '.athena/runs/x\n', 'a\nb\n', 'a?b\n', '\u0000']) {
      expect(expeditionTrashOrigin(Buffer.from(text)), JSON.stringify(text)).toBeNull()
    }
  })

  test('no operation empties the trash or sends a delete: the socket has none', () => {
    const ops = expeditionSocketOps(
      {
        call: async () => ({ failure: 'no_key' }),
        download: async () => ({ failure: 'no_key' }),
        downloadTo: async () => ({ failure: 'no_key' }),
        onPause: () => () => {},
        paused: false,
        readConnection: async () => {},
        scrubber: () => {
          throw new Error('not used')
        },
        state: () => ({ baseUrl: null, key: { canSave: true, saved: false } })
      },
      null,
      { athenaDir }
    )

    expect(Object.keys(ops).filter(name => /empty|purge|remove|trash/.test(name))).toEqual([])
  })
})

describe.skipIf(!posix)('delete to the trash and restore over the socket (slice 25), against the stand-in', () => {
  const TRASHED = /^\.athena\/trash\/\d{8}T\d{6}Z-[0-9a-f]{6}\/hello\.py$/

  test('a delete moves the file to the trash with its record, and it is nowhere else; no delete is sent', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)
    const id = pipelines!.id

    await accepted(app, id)

    expect(
      (await app.ask('files_ask', { action: 'delete', chat: 'chat-1', path: 'scripts/hello.py' }))?.result
    ).toEqual({
      kind: 'file',
      project_name: 'Pipelines',
      status: 'ask'
    })

    const before = fileCalls(standin).length

    const deleted = (await app.ask('files_delete', { chat: 'chat-1', path: 'scripts/hello.py' }))?.result as {
      trash_path: string
    }

    expect(deleted).toEqual({ path: 'scripts/hello.py', status: 'deleted', trash_path: expect.stringMatching(TRASHED) })

    const folder = deleted.trash_path.slice(0, deleted.trash_path.lastIndexOf('/'))

    expect(standin.paths(id)).toEqual(
      [
        '.athena/',
        '.athena/trash/',
        `${folder}/`,
        `${folder}/.athena-origin`,
        `${folder}/hello.py`,
        'README.md',
        'scripts/'
      ].sort()
    )
    expect(standin.readFile(id, `${folder}/.athena-origin`)?.toString()).toBe('scripts/hello.py\n')
    expect(standin.readFile(id, `${folder}/hello.py`)?.toString()).toBe('print("hello from the stand-in")\n')
    // A look, the record, the move: a rename, never a delete.
    expect(fileCalls(standin).slice(before)).toEqual([
      `GET /api/v2/projects/${id}/files/scripts`,
      `POST /api/v2/projects/${id}/files`,
      `PATCH /api/v2/projects/${id}/files/scripts/hello.py`
    ])
    expect(standin.requests.find(r => r.method === 'PATCH')?.body).toBe(JSON.stringify({ path: deleted.trash_path }))
    expect(standin.requests.some(r => r.method === 'DELETE')).toBe(false)
  })

  test('a folder goes to the trash with everything in it, and comes back whole', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)
    const id = pipelines!.id

    await accepted(app, id)

    expect((await app.ask('files_ask', { action: 'delete', chat: 'chat-1', path: 'scripts' }))?.result).toEqual({
      kind: 'folder',
      project_name: 'Pipelines',
      status: 'ask'
    })

    const deleted = (await app.ask('files_delete', { chat: 'chat-1', path: 'scripts' }))?.result as {
      trash_path: string
    }

    expect(deleted.trash_path).toMatch(/^\.athena\/trash\/[^/]+\/scripts$/)
    expect(standin.readFile(id, `${deleted.trash_path}/hello.py`)).toBeDefined()
    expect(standin.paths(id).filter(file => file.startsWith('scripts'))).toEqual([])

    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: deleted.trash_path }))?.result).toEqual({
      path: 'scripts',
      status: 'restored',
      trash_path: deleted.trash_path
    })
    expect(standin.readFile(id, 'scripts/hello.py')?.toString()).toBe('print("hello from the stand-in")\n')
  })

  test('restore puts the item back where the record says; once back it is no longer in the trash', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)
    const id = pipelines!.id

    await accepted(app, id)

    const { trash_path: trashPath } = (await app.ask('files_delete', { chat: 'chat-1', path: 'scripts/hello.py' }))
      ?.result as { trash_path: string }

    const before = fileCalls(standin).length

    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: trashPath }))?.result).toEqual({
      path: 'scripts/hello.py',
      status: 'restored',
      trash_path: trashPath
    })
    expect(standin.readFile(id, 'scripts/hello.py')?.toString()).toBe('print("hello from the stand-in")\n')
    expect(standin.readFile(id, trashPath)).toBeUndefined()
    // The record, a look in the trash, a look at the place, the move back.
    expect(fileCalls(standin).slice(before)).toEqual([
      `POST /api/v2/projects/${id}/files/${trashPath.slice(0, trashPath.lastIndexOf('/'))}/.athena-origin:download`,
      `GET /api/v2/projects/${id}/files/${trashPath.slice(0, trashPath.lastIndexOf('/'))}`,
      `GET /api/v2/projects/${id}/files/scripts`,
      `PATCH /api/v2/projects/${id}/files/${trashPath}`
    ])
    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: trashPath }))?.result).toEqual({
      path: trashPath,
      status: 'not_in_trash'
    })
    expect(standin.requests.some(r => r.method === 'DELETE')).toBe(false)
  })

  test('restore onto a path that exists again is refused, and the item stays in the trash', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)
    const id = pipelines!.id

    await accepted(app, id)

    const { trash_path: trashPath } = (await app.ask('files_delete', { chat: 'chat-1', path: 'scripts/hello.py' }))
      ?.result as { trash_path: string }

    expect(
      (await app.ask('files_write', { chat: 'chat-1', content: 'new\n', path: 'scripts/hello.py' }))?.result
    ).toMatchObject({ created: true, status: 'written' })

    const patches = standin.requests.filter(r => r.method === 'PATCH').length

    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: trashPath }))?.result).toEqual({
      path: 'scripts/hello.py',
      status: 'exists'
    })
    expect(standin.readFile(id, 'scripts/hello.py')?.toString()).toBe('new\n')
    expect(standin.readFile(id, trashPath)?.toString()).toBe('print("hello from the stand-in")\n')
    expect(standin.requests.filter(r => r.method === 'PATCH')).toHaveLength(patches)
  })

  test('restore follows the record, never the request; a record that leaves the project restores nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin)
    const id = pipelines!.id
    const folder = '.athena/trash/20261201T120000Z-abcdef'

    standin.writeFile(id, `${folder}/moved.txt`, 'kept')
    standin.writeFile(id, `${folder}/.athena-origin`, 'notes/moved.txt\n')
    standin.writeFile(id, '.athena/trash/20261201T120000Z-bad000/x.txt', 'x')
    standin.writeFile(id, '.athena/trash/20261201T120000Z-bad000/.athena-origin', '../../escape.txt\n')
    standin.writeFile(id, '.athena/trash/20261201T120000Z-bad111/x.txt', 'x')
    standin.writeFile(id, '.athena/trash/20261201T120000Z-bad111/.athena-origin', '.athena/runs/x.txt\n')
    standin.writeFile(id, '.athena/trash/20261201T120000Z-bad222/x.txt', 'x')

    await accepted(app, id)

    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: `${folder}/moved.txt` }))?.result).toEqual({
      path: 'notes/moved.txt',
      status: 'restored',
      trash_path: `${folder}/moved.txt`
    })
    expect(standin.readFile(id, 'notes/moved.txt')?.toString()).toBe('kept')

    for (const stamp of ['bad000', 'bad111', 'bad222']) {
      const trashPath = `.athena/trash/20261201T120000Z-${stamp}/x.txt`

      expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: trashPath }))?.result, stamp).toEqual({
        path: trashPath,
        status: 'not_in_trash'
      })
    }

    expect(standin.paths(id).some(file => file.includes('escape'))).toBe(false)
  })

  test('a path that is no item of the trash is not_in_trash; one outside the project, or another project, is refused', async () => {
    const standin = await standinWith()
    const [pipelines, shared] = standin.projectList()
    const app = await startFilesApp(standin)

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    for (const trashPath of [
      'scripts/hello.py',
      '.athena/trash',
      '.athena/trash/20261201T120000Z-abcdef/.athena-origin',
      '.athena/trash/not-a-stamp/hello.py'
    ]) {
      expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: trashPath }))?.result, trashPath).toEqual({
        path: trashPath,
        status: 'not_in_trash'
      })
    }

    expect((await app.ask('files_restore', { chat: 'chat-1', trash_path: '../x' }))?.result).toMatchObject({
      code: 'outside_project',
      status: 'refused'
    })
    expect(
      (await app.ask('files_restore', { chat: 'chat-1', project_id: shared!.id, trash_path: '.athena/trash/x/y' }))
        ?.result
    ).toMatchObject({ code: 'other_project', status: 'refused' })
    expect(await app.ask('files_restore', { chat: 'chat-1', path: 'scripts/hello.py' })).toMatchObject({
      error: 'bad_request'
    })
    expect(fileCalls(standin).slice(before)).toEqual([])
  })

  test('a delete of `.athena`, of the project`s folder, outside the project or of nothing does nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id

    standin.writeFile(id, '.athena/trash/20261201T120000Z-abcdef/x.txt', 'x')

    const app = await startFilesApp(standin)

    await accepted(app, id)
    const before = fileCalls(standin).length

    for (const [path, result] of [
      ['.athena', { code: 'athena_folder', status: 'refused' }],
      ['.athena/trash', { code: 'athena_folder', status: 'refused' }],
      ['.athena/trash/20261201T120000Z-abcdef/x.txt', { code: 'athena_folder', status: 'refused' }],
      ['../other', { code: 'outside_project', status: 'refused' }],
      ['', { status: 'bad_path' }],
      ['.', { status: 'bad_path' }]
    ] as const) {
      expect((await app.ask('files_delete', { chat: 'chat-1', path }))?.result, path).toMatchObject(result)
    }

    expect(fileCalls(standin).slice(before)).toEqual([])
    expect((await app.ask('files_delete', { chat: 'chat-1', path: 'missing.txt' }))?.result).toEqual({
      path: 'missing.txt',
      status: 'not_found'
    })
    expect(standin.requests.some(r => r.method === 'POST' && r.path.endsWith('/files'))).toBe(false)
    expect(standin.readFile(id, '.athena/trash/20261201T120000Z-abcdef/x.txt')).toBeDefined()
  })

  test('no socket message empties the trash: there is no such operation, and nothing is deleted', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id
    const item = '.athena/trash/20261201T120000Z-abcdef/x.txt'

    standin.writeFile(id, item, 'x')

    const app = await startFilesApp(standin)

    await accepted(app, id)

    for (const op of ['empty_trash', 'files_empty_trash', 'trash_empty', 'files_empty', 'files_purge']) {
      expect(await app.ask(op, { chat: 'chat-1' }), op).toMatchObject({ error: 'unknown_op', ok: false })
    }

    for (const args of [{ action: 'empty_trash' }, { empty: true }, { path: item, permanent: true }]) {
      expect(await app.ask('files_delete', { chat: 'chat-1', ...args }), JSON.stringify(args)).toMatchObject({
        error: 'bad_request'
      })
    }

    expect(standin.readFile(id, item)?.toString()).toBe('x')
    expect(standin.requests.some(r => r.method === 'DELETE')).toBe(false)
  })

  test('under level `read` a delete and a restore are refused in main, and nothing is sent', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin, { level: 'read' })

    await accepted(app, pipelines!.id)
    const before = fileCalls(standin).length

    for (const [op, args] of [
      ['files_ask', { action: 'delete', path: 'scripts/hello.py' }],
      ['files_delete', { path: 'scripts/hello.py' }],
      ['files_restore', { trash_path: '.athena/trash/20261201T120000Z-abcdef/x.txt' }]
    ] as const) {
      expect(await app.ask(op, { chat: 'chat-1', ...args }), op).toMatchObject({ error: 'level_not_allowed' })
    }

    expect(fileCalls(standin).slice(before)).toEqual([])
    expect(decisions().map(entry => entry.target)).toEqual([
      'level_not_allowed:files_delete',
      'level_not_allowed:files_restore'
    ])
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_files`, called
// as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  // A checkout from before this slice has no such tool.
  readFileSync(pluginTools, 'utf8').includes('def expedition_files')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

/**
 * As hermes calls a tool: the route, the hook, then the tool. When the hook answers a card, it is printed with the
 * user's answer (`approve` runs the tool, anything else does not), as hermes shows it and waits.
 */
const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args, user = sys.argv[3], json.loads(sys.argv[4]), sys.argv[5]',
  'hook = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", api_request_id="r1")',
  'card = hook if hook and hook.get("action") == "approve" else None',
  'if hook and not card:',
  '    print(json.dumps({"blocked": hook}))',
  'elif card and user != "approve":',
  '    print(json.dumps({"card": card, "ran": False}))',
  'else:',
  '    answer = json.loads(getattr(tools, tool)(args, session_id="chat-1"))',
  '    print(json.dumps({"answer": answer, "card": card, "ran": True}))'
].join('\n')

interface RealPluginCall {
  answer?: Record<string, unknown>
  blocked?: Record<string, unknown>
  card?: null | { action: string; message: string; rule_key: string }
  ran?: boolean
}

describe.skipIf(!posix || !realPlugin)('with the real athena_expedition plugin', () => {
  beforeEach(() => {
    const profile = path.join(home, 'hermes')
    mkdirSync(path.join(profile, 'athena'), { recursive: true })
    writeFileSync(path.join(profile, 'config.yaml'), `providers:\n  athena-gateway:\n    base_url: ${GATEWAY_URL}\n`)
    writeFileSync(
      path.join(profile, 'athena', 'expedition-models.json'),
      JSON.stringify({
        config_version: 1,
        delegation_allowed: true,
        models: [{ base_url: GATEWAY_URL, id: 'gpt-6-luna', kind: 'gateway', model: 'gpt-6-luna' }],
        version: 1
      })
    )
  })

  const tool = (name: string, args: Record<string, unknown>, user = 'approve'): Promise<RealPluginCall> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, GATEWAY_URL, name, JSON.stringify(args), user],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as RealPluginCall))
      )
    })

  const allowed = {
    expedition: { allowed_models: ['gpt-6-luna'] },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('`expedition_files` lists and reads in the session`s project, cut and with the key taken out', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    standin.writeFile(pipelines!.id, 'notes/setup.sh', `KEY=${KEY}\n${'y'.repeat(70_000)}`)

    const app = await startFilesApp(standin, { checkModels: true, config: allowed })

    expect((await tool('expedition_files', { action: 'list' })).answer).toMatchObject({ status: 'session_required' })

    await accepted(
      app,
      pipelines!.id,
      'chat-1',
      async () => (await tool('expedition_session', { project_id: pipelines!.id })).answer
    )

    const listed = await tool('expedition_files', { action: 'list' })

    expect(listed).toMatchObject({ card: null, ran: true })
    expect(listed.answer).toMatchObject({
      items: [
        { kind: 'file', name: 'README.md', path: 'README.md' },
        { kind: 'folder', name: 'notes', path: 'notes' },
        { kind: 'folder', name: 'scripts', path: 'scripts' }
      ],
      path: '',
      status: 'listed'
    })

    const read = (await tool('expedition_files', { action: 'read', path: 'notes/setup.sh' })).answer!

    expect(read).toMatchObject({ status: 'read', truncated: true })
    expect(read.content).toMatch(new RegExp(`^KEY=${HPC_SCRUBBED.replace(/[[\]]/g, '\\$&')}\\n`))
    expect(read.message).toMatch(/cut/)

    expect((await tool('expedition_files', { action: 'read', path: '../x' })).answer).toMatchObject({
      code: 'outside_project',
      status: 'refused'
    })
    expect((await tool('expedition_files', { action: 'list', path: '.athena' })).answer).toMatchObject({
      code: 'athena_folder',
      status: 'refused'
    })
    expect(JSON.stringify([listed, read])).not.toContain(KEY)
  })

  test('`expedition_files` writes a new file with no card; over one that exists it asks first, and a refusal writes nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin, { checkModels: true, config: allowed })

    await accepted(
      app,
      pipelines!.id,
      'chat-1',
      async () => (await tool('expedition_session', { project_id: pipelines!.id })).answer
    )

    const created = await tool('expedition_files', { action: 'write', content: 'print(1)\n', path: 'scripts/new.py' })

    expect(created).toMatchObject({ card: null, ran: true })
    expect(created.answer).toMatchObject({ created: true, path: 'scripts/new.py', status: 'written' })
    expect(standin.readFile(pipelines!.id, 'scripts/new.py')?.toString()).toBe('print(1)\n')

    const before = standin.requests.filter(r => r.method === 'POST' && r.path.endsWith('/files')).length

    const refused = await tool(
      'expedition_files',
      { action: 'write', content: 'lost\n', path: 'scripts/hello.py' },
      'reject'
    )

    expect(refused).toMatchObject({ card: { action: 'approve' }, ran: false })
    expect(refused.card!.message).toMatch(/scripts\/hello\.py/)
    expect(refused.card!.message).toMatch(/Pipelines/)
    expect(refused.card!.message).not.toMatch(/hermes/i)
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print("hello from the stand-in")\n')
    expect(standin.requests.filter(r => r.method === 'POST' && r.path.endsWith('/files'))).toHaveLength(before)

    const replaced = await tool('expedition_files', {
      action: 'write',
      content: 'print(3)\n',
      path: 'scripts/hello.py'
    })

    expect(replaced).toMatchObject({ card: { action: 'approve' }, ran: true })
    expect(replaced.answer).toMatchObject({ created: false, status: 'written' })
    expect(replaced.card!.rule_key).not.toBe(refused.card!.rule_key)
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print(3)\n')
  })

  test('under level `read`, the plugin`s write gets no card and main refuses it', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startFilesApp(standin, { checkModels: true, config: allowed, level: 'read' })

    await accepted(
      app,
      pipelines!.id,
      'chat-1',
      async () => (await tool('expedition_session', { project_id: pipelines!.id })).answer
    )

    const write = await tool('expedition_files', { action: 'write', content: 'x', path: 'scripts/hello.py' })

    expect(write).toMatchObject({ card: null, ran: true })
    expect(write.answer).toMatchObject({ status: 'level_not_allowed' })
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print("hello from the stand-in")\n')
  })

  test('`expedition_files` deletes only after the card, to the trash, and restores with no card, never over a file', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id
    const app = await startFilesApp(standin, { checkModels: true, config: allowed })

    await accepted(app, id, 'chat-1', async () => (await tool('expedition_session', { project_id: id })).answer)

    const refused = await tool('expedition_files', { action: 'delete', path: 'scripts/hello.py' }, 'reject')

    expect(refused).toMatchObject({ card: { action: 'approve' }, ran: false })
    expect(refused.card!.message).toMatch(/scripts\/hello\.py/)
    expect(refused.card!.message).toMatch(/Pipelines/)
    expect(refused.card!.message).toMatch(/trash/)
    expect(standin.readFile(id, 'scripts/hello.py')).toBeDefined()
    expect(standin.requests.some(r => r.method === 'PATCH' || r.method === 'DELETE')).toBe(false)

    const deleted = await tool('expedition_files', { action: 'delete', path: 'scripts/hello.py' })

    expect(deleted).toMatchObject({ card: { action: 'approve' }, ran: true })
    expect(deleted.answer).toMatchObject({ path: 'scripts/hello.py', status: 'deleted' })
    expect(deleted.card!.rule_key).not.toBe(refused.card!.rule_key)

    const trashPath = deleted.answer!.trash_path as string

    expect(standin.readFile(id, 'scripts/hello.py')).toBeUndefined()
    expect(standin.readFile(id, trashPath)).toBeDefined()

    // Something is at the place again: the restore is refused and the item stays in the trash.
    await tool('expedition_files', { action: 'write', content: 'again\n', path: 'scripts/hello.py' })

    const blocked = await tool('expedition_files', { action: 'restore', path: trashPath })

    expect(blocked).toMatchObject({ card: null, ran: true })
    expect(blocked.answer).toMatchObject({ status: 'exists' })
    expect(standin.readFile(id, trashPath)).toBeDefined()

    // Gone again (a card, accepted), the item goes back where it was.
    await tool('expedition_files', { action: 'delete', path: 'scripts/hello.py' })

    const restored = await tool('expedition_files', { action: 'restore', path: trashPath })

    expect(restored).toMatchObject({ card: null, ran: true })
    expect(restored.answer).toMatchObject({ path: 'scripts/hello.py', status: 'restored', trash_path: trashPath })
    expect(standin.readFile(id, 'scripts/hello.py')?.toString()).toBe('print("hello from the stand-in")\n')

    // The plugin has no way to empty the trash, and nothing was ever deleted.
    expect((await tool('expedition_files', { action: 'empty_trash' })).answer).toMatchObject({
      status: 'bad_arguments'
    })
    expect(standin.requests.some(r => r.method === 'DELETE')).toBe(false)
  })
})
