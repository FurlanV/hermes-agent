// F28 slice 27: the agent's `expedition_transfer` copies one file between the chat's working folder on this computer
// and the session's project (expedition-transfer.ts), with the HPC's rules on this computer, the file tool's in the
// project, the 100 MB limit, and a card first over a file that exists.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), the workbench is the
// stand-in on loopback (expedition-standin.ts), the "laptop" is a throwaway folder, and a session is accepted as the
// user does, in the window. When an athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_LEVEL_REFUSED_TEXT } from './expedition-level'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_TRANSFER_MAX_BYTES, EXPEDITION_TRANSFER_REFUSALS } from './expedition-transfer'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_TRANSFER_MAX_BYTES } from './hpc-transfer'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-27aa'

let home: string
let athenaDir: string
/** The user's home folder on the "laptop", and the chat's working folder inside it. */
let laptop: string
let project: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = realpathSync(mkdtempSync('/tmp/aexr-'))
  athenaDir = path.join(home, 'hermes', 'athena')
  laptop = path.join(home, 'user')
  project = path.join(laptop, 'study')
  mkdirSync(path.join(project, 'results'), { recursive: true })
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
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates })
  standins.push(standin)

  return standin
}

interface Start {
  checkModels?: boolean
  config?: Record<string, unknown>
  level?: 'full' | 'read'
  maxBytes?: number
}

async function startTransferApp(standin: ExpeditionStandin, options: Start = {}) {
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
    sessionTimings: { waitMs: 10_000 },
    transfer: { homeDir: laptop, ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }) }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

type App = Awaited<ReturnType<typeof startTransferApp>>

const shown = (app: App): ExpeditionSessionRequest[] => {
  const pushes = app.sent.filter(([channel]) => channel === EXPEDITION_SESSION_CHANNELS.changed)

  return (pushes.at(-1)?.[1] as ExpeditionSessionRequest[] | undefined) ?? []
}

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

const transfer = (app: App, args: Record<string, unknown>) =>
  app.ask('transfer', { chat: 'chat-1', local_folder: project, ...args })

const uploads = (standin: ExpeditionStandin) =>
  standin.requests.filter(r => r.method === 'POST' && r.path.endsWith('/files'))

const downloads = (standin: ExpeditionStandin) => standin.requests.filter(r => r.path.endsWith(':download'))

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

test('the limit is the HPC`s 100 MB', () => {
  expect(EXPEDITION_TRANSFER_MAX_BYTES).toBe(HPC_TRANSFER_MAX_BYTES)
  expect(EXPEDITION_TRANSFER_MAX_BYTES).toBe(100 * 1024 * 1024)
})

describe.skipIf(!posix)('a transfer over the socket, against the stand-in', () => {
  test('a file goes up and comes back with the same bytes, streamed', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTransferApp(standin)
    const bytes = randomBytes(3 * 1024 * 1024 + 17)

    writeFileSync(path.join(project, 'samples.bin'), bytes)
    await accepted(app, pipelines!.id)

    expect(
      await transfer(app, { direction: 'upload', local_path: 'samples.bin', path: 'data/samples.bin' })
    ).toMatchObject({
      result: {
        bytes: bytes.length,
        local_path: path.join(project, 'samples.bin'),
        path: 'data/samples.bin',
        replaced: false,
        status: 'uploaded'
      }
    })
    expect(standin.readFile(pipelines!.id, 'data/samples.bin')?.equals(bytes)).toBe(true)
    expect(uploads(standin).at(-1)?.parts).toEqual([{ name: 'data/samples.bin', size: bytes.length }])

    expect(
      await transfer(app, { direction: 'download', local_path: 'results/back.bin', path: 'data/samples.bin' })
    ).toMatchObject({
      result: {
        bytes: bytes.length,
        local_path: path.join(project, 'results', 'back.bin'),
        path: 'data/samples.bin',
        replaced: false,
        status: 'downloaded'
      }
    })
    expect(readFileSync(path.join(project, 'results', 'back.bin')).equals(bytes)).toBe(true)
    // No part is left beside it, and it is the user's alone.
    expect(readdirSync(path.join(project, 'results'))).toEqual(['back.bin'])

    // An empty file too.
    writeFileSync(path.join(project, 'empty.txt'), '')
    expect(await transfer(app, { direction: 'upload', local_path: 'empty.txt', path: 'empty.txt' })).toMatchObject({
      result: { bytes: 0, status: 'uploaded' }
    })
    expect(standin.readFile(pipelines!.id, 'empty.txt')?.length).toBe(0)
  })

  test('over a file that exists the hook is told to ask first; a new place needs no card', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTransferApp(standin)

    writeFileSync(path.join(project, 'hello.py'), 'print(2)\n')
    await accepted(app, pipelines!.id)

    const ask = (args: Record<string, unknown>) =>
      app.ask('transfer_ask', { chat: 'chat-1', local_folder: project, ...args })

    expect(await ask({ direction: 'upload', local_path: 'hello.py', path: 'scripts/hello.py' })).toMatchObject({
      result: { local_path: path.join(project, 'hello.py'), project_name: 'Pipelines', status: 'ask' }
    })
    expect(await ask({ direction: 'upload', local_path: 'hello.py', path: 'scripts/new.py' })).toMatchObject({
      result: { status: 'go' }
    })
    expect(await ask({ direction: 'download', local_path: 'hello.py', path: 'scripts/hello.py' })).toMatchObject({
      result: { status: 'ask' }
    })
    expect(await ask({ direction: 'download', local_path: 'other.py', path: 'scripts/hello.py' })).toMatchObject({
      result: { status: 'go' }
    })
    // A call that will be refused does nothing: no card.
    expect(await ask({ direction: 'upload', local_path: '../x', path: 'scripts/hello.py' })).toMatchObject({
      result: { status: 'go' }
    })
    expect(await ask({ direction: 'upload', local_path: 'hello.py', path: '.athena/x' })).toMatchObject({
      result: { status: 'go' }
    })

    // With the card accepted, the upload replaces the file, and the download a plain file on this computer.
    expect(
      await transfer(app, { direction: 'upload', local_path: 'hello.py', path: 'scripts/hello.py' })
    ).toMatchObject({ result: { replaced: true, status: 'uploaded' } })
    expect(standin.readFile(pipelines!.id, 'scripts/hello.py')?.toString()).toBe('print(2)\n')

    standin.writeFile(pipelines!.id, 'scripts/hello.py', 'print(3)\n')
    expect(
      await transfer(app, { direction: 'download', local_path: 'hello.py', path: 'scripts/hello.py' })
    ).toMatchObject({ result: { replaced: true, status: 'downloaded' } })
    expect(readFileSync(path.join(project, 'hello.py'), 'utf8')).toBe('print(3)\n')

    // A folder at the place on this computer is never replaced.
    mkdirSync(path.join(project, 'adir'))
    expect(await transfer(app, { direction: 'download', local_path: 'adir', path: 'scripts/hello.py' })).toMatchObject({
      result: { status: 'local_exists' }
    })
  })

  test('a laptop path outside the chat`s working folder, or a protected one, is refused and recorded; nothing is sent', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTransferApp(standin)

    writeFileSync(path.join(laptop, 'secret.txt'), 'x')
    mkdirSync(path.join(project, '.ssh'))
    writeFileSync(path.join(project, '.ssh', 'id'), 'x')
    symlinkSync(path.join(laptop, 'secret.txt'), path.join(project, 'link.txt'))
    await accepted(app, pipelines!.id)

    const before = standin.requests.length

    for (const [local, code] of [
      ['../secret.txt', 'outside_local_folder'],
      [path.join(laptop, 'secret.txt'), 'outside_local_folder'],
      ['link.txt', 'outside_local_folder'],
      ['.ssh/id', 'protected_local_path']
    ] as const) {
      expect(await transfer(app, { direction: 'upload', local_path: local, path: 'x.txt' }), local).toMatchObject({
        result: { code, message: EXPEDITION_TRANSFER_REFUSALS[code], status: 'refused' }
      })
    }

    expect(await transfer(app, { direction: 'download', local_path: '../x.txt', path: 'README.md' })).toMatchObject({
      result: { code: 'outside_local_folder', status: 'refused' }
    })

    // The home folder as the working folder is too wide.
    expect(
      await app.ask('transfer', {
        chat: 'chat-1',
        direction: 'upload',
        local_folder: laptop,
        local_path: 'secret.txt',
        path: 'x.txt'
      })
    ).toMatchObject({ result: { code: 'local_folder_too_wide', status: 'refused' } })

    expect(standin.requests.length).toBe(before)
    expect(existsSync(path.join(project, 'x.txt'))).toBe(false)
    expect(decisions().map(line => [line.id, line.target])).toEqual(
      expect.arrayContaining([
        ['expedition_transfer', 'outside_local_folder:upload'],
        ['expedition_transfer', 'protected_local_path:upload'],
        ['expedition_transfer', 'outside_local_folder:download'],
        ['expedition_transfer', 'local_folder_too_wide:upload']
      ])
    )
    expect(JSON.stringify(decisions())).not.toContain('secret')
  })

  test('the project path stays in the accepted project, out of `.athena`', async () => {
    const standin = await standinWith()
    const [pipelines, shared] = standin.projectList()
    const app = await startTransferApp(standin)

    writeFileSync(path.join(project, 'a.txt'), 'a')
    await accepted(app, pipelines!.id)

    const before = standin.requests.length

    for (const [given, code] of [
      ['../a.txt', 'outside_project'],
      ['/home/cdsw/a.txt', 'outside_project'],
      ['.athena/trash/x/a.txt', 'athena_folder'],
      ['.athena', 'athena_folder']
    ] as const) {
      expect(await transfer(app, { direction: 'upload', local_path: 'a.txt', path: given }), given).toMatchObject({
        result: { code, status: 'refused' }
      })
      expect(await transfer(app, { direction: 'download', local_path: 'b.txt', path: given }), given).toMatchObject({
        result: { code, status: 'refused' }
      })
    }

    expect(
      await transfer(app, { direction: 'upload', local_path: 'a.txt', path: 'a.txt', project_id: shared!.id })
    ).toMatchObject({ result: { code: 'other_project', status: 'refused' } })
    expect(await transfer(app, { direction: 'upload', local_path: 'a.txt', path: 'a"b.txt' })).toMatchObject({
      result: { status: 'bad_path' }
    })
    expect(standin.requests.length).toBe(before)
  })

  test('a file over the limit is refused before any byte is sent, both ways', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTransferApp(standin, { maxBytes: 1024 })

    writeFileSync(path.join(project, 'big.bin'), randomBytes(2048))
    standin.writeFile(pipelines!.id, 'data/big.bin', randomBytes(4096))
    await accepted(app, pipelines!.id)

    expect(await transfer(app, { direction: 'upload', local_path: 'big.bin', path: 'big.bin' })).toMatchObject({
      result: { limit_bytes: 1024, size: 2048, status: 'too_large' }
    })
    expect(uploads(standin)).toEqual([])

    expect(await transfer(app, { direction: 'download', local_path: 'big2.bin', path: 'data/big.bin' })).toMatchObject({
      result: { limit_bytes: 1024, size: 4096, status: 'too_large' }
    })
    expect(downloads(standin)).toEqual([])
    expect(readdirSync(project).filter(name => name.startsWith('big2'))).toEqual([])
  })

  test('a download of nothing, or of a folder, keeps nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const app = await startTransferApp(standin)

    await accepted(app, pipelines!.id)

    expect(await transfer(app, { direction: 'download', local_path: 'x.txt', path: 'nothing.txt' })).toMatchObject({
      result: { status: 'not_found' }
    })
    expect(await transfer(app, { direction: 'download', local_path: 'x.txt', path: 'scripts' })).toMatchObject({
      result: { status: 'is_folder' }
    })
    writeFileSync(path.join(project, 'a.txt'), 'a')
    expect(await transfer(app, { direction: 'upload', local_path: 'a.txt', path: 'scripts' })).toMatchObject({
      result: { status: 'is_folder' }
    })
    expect(readdirSync(project).sort()).toEqual(['a.txt', 'results'])
  })

  test('with no session it answers session_required, and nothing is sent', async () => {
    const standin = await standinWith()
    const app = await startTransferApp(standin)

    writeFileSync(path.join(project, 'a.txt'), 'a')

    expect(await transfer(app, { direction: 'upload', local_path: 'a.txt', path: 'a.txt' })).toMatchObject({
      result: { status: 'session_required' }
    })
    expect(standin.requests.filter(r => r.path.includes('/files'))).toEqual([])
  })
})

describe.skipIf(!posix)('the level, at the socket', () => {
  test('under level `read` the transfer is refused with the fixed text, before any call', async () => {
    const standin = await standinWith()
    const app = await startTransferApp(standin, { level: 'read' })

    writeFileSync(path.join(project, 'a.txt'), 'a')

    const reply = await transfer(app, { direction: 'upload', local_path: 'a.txt', path: 'a.txt' })

    expect(reply).toMatchObject({ error: 'level_not_allowed', message: EXPEDITION_LEVEL_REFUSED_TEXT })
    expect(standin.requests.filter(r => r.path.includes('/files'))).toEqual([])
    expect(decisions().map(line => [line.id, line.target])).toEqual([
      ['expedition_transfer', 'level_not_allowed:transfer']
    ])
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_transfer`,
// called as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build. The
// chat's working folder is hermes's to say; here the test says it.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def expedition_transfer')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'folder = sys.argv[6] or None',
  'tools.chat_folder = lambda task_id=None, session_id=None: folder',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args, user = sys.argv[3], json.loads(sys.argv[4]), sys.argv[5]',
  'hook = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", task_id="chat-1", api_request_id="r1")',
  'card = hook if hook and hook.get("action") == "approve" else None',
  'if hook and not card:',
  '    print(json.dumps({"blocked": hook}))',
  'elif card and user != "approve":',
  '    print(json.dumps({"card": card, "ran": False}))',
  'else:',
  '    answer = json.loads(getattr(tools, tool)(args, session_id="chat-1", task_id="chat-1"))',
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

  const tool = (
    name: string,
    args: Record<string, unknown>,
    user = 'approve',
    folder: null | string = project
  ): Promise<RealPluginCall> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, GATEWAY_URL, name, JSON.stringify(args), user, folder ?? ''],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as RealPluginCall))
      )
    })

  const allowed = {
    expedition: { allowed_models: ['gpt-6-luna'] },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('`expedition_transfer` copies up and back with the same bytes; over a file that exists it asks first', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id
    const app = await startTransferApp(standin, { checkModels: true, config: allowed })
    const bytes = randomBytes(256 * 1024)

    writeFileSync(path.join(project, 'input.bin'), bytes)

    await accepted(app, id, 'chat-1', async () => (await tool('expedition_session', { project_id: id })).answer)

    const up = await tool('expedition_transfer', {
      direction: 'upload',
      local_path: 'input.bin',
      path: 'data/input.bin'
    })

    expect(up).toMatchObject({ card: null, ran: true })
    expect(up.answer).toMatchObject({
      bytes: bytes.length,
      path: 'data/input.bin',
      replaced: false,
      status: 'uploaded'
    })
    expect(standin.readFile(id, 'data/input.bin')?.equals(bytes)).toBe(true)

    const down = await tool('expedition_transfer', {
      direction: 'download',
      local_path: 'results/input.bin',
      path: 'data/input.bin'
    })

    expect(down).toMatchObject({ card: null, ran: true })
    expect(down.answer).toMatchObject({ status: 'downloaded' })
    expect(readFileSync(path.join(project, 'results', 'input.bin')).equals(bytes)).toBe(true)

    // Over a file that exists: a card, and a refusal sends nothing.
    const before = uploads(standin).length

    const rejected = await tool(
      'expedition_transfer',
      { direction: 'upload', local_path: 'input.bin', path: 'scripts/hello.py' },
      'reject'
    )

    expect(rejected).toMatchObject({ card: { action: 'approve' }, ran: false })
    expect(rejected.card!.message).toMatch(/scripts\/hello\.py/)
    expect(rejected.card!.message).toMatch(/Pipelines/)
    expect(rejected.card!.message).not.toMatch(/hermes/i)
    expect(uploads(standin)).toHaveLength(before)

    const replaced = await tool('expedition_transfer', {
      direction: 'download',
      local_path: 'input.bin',
      path: 'scripts/hello.py'
    })

    expect(replaced).toMatchObject({ card: { action: 'approve' }, ran: true })
    expect(replaced.answer).toMatchObject({ replaced: true, status: 'downloaded' })
    expect(replaced.card!.rule_key).not.toBe(rejected.card!.rule_key)
    expect(readFileSync(path.join(project, 'input.bin'), 'utf8')).toBe('print("hello from the stand-in")\n')
  })

  test('outside the working folder, with none, or over the limit, it says so and copies nothing', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id
    const app = await startTransferApp(standin, { checkModels: true, config: allowed, maxBytes: 1024 })

    writeFileSync(path.join(laptop, 'outside.txt'), 'x')
    writeFileSync(path.join(project, 'big.bin'), randomBytes(4096))

    await accepted(app, id, 'chat-1', async () => (await tool('expedition_session', { project_id: id })).answer)

    expect(
      (await tool('expedition_transfer', { direction: 'upload', local_path: '../outside.txt', path: 'x.txt' })).answer
    ).toMatchObject({ code: 'outside_local_folder', status: 'refused' })

    const big = (await tool('expedition_transfer', { direction: 'upload', local_path: 'big.bin', path: 'big.bin' }))
      .answer!

    expect(big).toMatchObject({ limit_bytes: 1024, size: 4096, status: 'too_large' })
    expect(big.message).toMatch(/workbench/)
    expect(big.message).toMatch(/yourself|themselves/)

    expect(
      (
        await tool(
          'expedition_transfer',
          { direction: 'upload', local_path: 'big.bin', path: 'big.bin' },
          'approve',
          null
        )
      ).answer
    ).toMatchObject({ status: 'no_local_folder' })
    expect(uploads(standin)).toEqual([])
  })

  test('under level `read`, the plugin`s transfer gets no card and main refuses it', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()
    const id = pipelines!.id
    const app = await startTransferApp(standin, { checkModels: true, config: allowed, level: 'read' })

    writeFileSync(path.join(project, 'a.txt'), 'a')
    await accepted(app, id, 'chat-1', async () => (await tool('expedition_session', { project_id: id })).answer)

    const refused = await tool('expedition_transfer', {
      direction: 'upload',
      local_path: 'a.txt',
      path: 'scripts/hello.py'
    })

    expect(refused).toMatchObject({ card: null, ran: true })
    expect(refused.answer).toMatchObject({ status: 'level_not_allowed' })
    expect(uploads(standin)).toEqual([])
  })
})
