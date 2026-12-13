// F28 slice 44: a chat whose Expedition request reached the workbench is marked (expedition-chats.ts), in a file of its
// own that holds a hash of the chat's id, never the id; the window asks which of its chats are marked; deleting the
// chat removes the mark; a request refused for its model is told to the window. When an athena checkout is present,
// the real plugin's hooks keep a marked chat on the models allowed for Expedition.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { EXPEDITION_CHATS_FILE, expeditionChatKey, ExpeditionChats } from './expedition-chats'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { EXPEDITION_VIEW_CHANNELS } from './expedition-view-types'
import { HPC_CLUSTER_CHATS_FILE, hpcClusterChatKey } from './hpc-cluster-chats'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-44aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexm-')
  athenaDir = path.join(home, 'hermes', 'athena')
  mkdirSync(athenaDir, { recursive: true })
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

describe('ExpeditionChats', () => {
  test('marks a chat once in its own file, keeps a hash of its id and not the id, and forgets it when deleted', () => {
    const chats = new ExpeditionChats(athenaDir)

    expect(chats.mark('chat-1')).toBe(true)
    expect(chats.mark('chat-1')).toBe(false)
    expect(new ExpeditionChats(athenaDir).which(['chat-1', 'chat-2'])).toEqual(['chat-1'])

    const file = path.join(athenaDir, EXPEDITION_CHATS_FILE)

    // athena's `cluster_chat_key("chat-1", EXPEDITION)` pins the same value (test_expedition_chat.py).
    expect(expeditionChatKey('chat-1')).toBe('bcbb2508b31df81b61234b52de6f46a8')
    expect(expeditionChatKey('chat-1')).not.toBe(hpcClusterChatKey('chat-1'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chats: [expeditionChatKey('chat-1')], version: 1 })
    expect(readFileSync(file, 'utf8')).not.toContain('chat-1')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    // The cluster's file is not touched.
    expect(existsSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE))).toBe(false)

    expect(chats.forget('chat-1')).toBe(true)
    expect(new ExpeditionChats(athenaDir).list()).toEqual([])
  })

  test.each([
    ['projects', false, true, true],
    ['files_list', false, false, true],
    ['jobs', false, true, true],
    ['session', false, true, true],
    ['status', false, true, true],
    ['status', false, false, false],
    ['files_ask', true, true, false],
    ['cancel_ask', true, true, false],
    ['model_refused', false, true, false],
    ['forget_chat', false, true, false]
  ])('%s (a hook`s question: %s; connected: %s) reaches the workbench: %s', (op, ask, connected, expected) => {
    expect(ExpeditionChats.reachesWorkbench(op, { ask, connected })).toBe(expected)
  })
})

async function standinWith(): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates })
  standins.push(standin)

  return standin
}

const allowed = {
  expedition: { allowed_models: ['gpt-6-luna'], level: 'full' },
  models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
}

async function start(standin: ExpeditionStandin, options: { checkModels?: boolean; level?: 'full' | 'read' } = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: { ...allowed, expedition: { ...allowed.expedition, level: options.level ?? 'full' } }
  })

  closers.push(app.quit)

  return app
}

const pushed = (sent: unknown[][], channel: string) => sent.filter(([name]) => name === channel).map(([, body]) => body)

describe.skipIf(!posix)('the socket marks the chats that reached the workbench', () => {
  test('a request that reaches the workbench marks its chat; the window asks and is told; forget_chat removes it', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const marked = () => new ExpeditionChats(athenaDir).which(['c-status', 'c-ask', 'c-projects', 'c-other'])

    // No key: a status says nothing of the workbench, so the chat is not marked.
    await app.ask('status', { chat: 'c-status' })
    expect(marked()).toEqual([])

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    // A hook's question is not marked, whatever it reads.
    await app.ask('cancel_ask', { chat: 'c-ask', job_id: 'j1', project_id: 'p1' })
    expect(marked()).toEqual([])
    // The projects reach the workbench: marked, whatever they answered.
    await app.ask('projects', { chat: 'c-projects' })
    expect(marked()).toEqual(['c-projects'])
    expect(readFileSync(path.join(athenaDir, EXPEDITION_CHATS_FILE), 'utf8')).not.toContain('c-projects')
    // Connected now: a status names the workbench's user, so it marks too.
    await app.expedition.readConnection()
    await app.ask('status', { chat: 'c-status' })
    expect(marked()).toEqual(['c-status', 'c-projects'])

    // The window asks which of its chats are marked (names only), and was told the list changed.
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.chats, { chats: ['c-projects', 'c-other'] })).toEqual([
      'c-projects'
    ])
    expect(pushed(app.sent, EXPEDITION_VIEW_CHANNELS.chatsChanged)).toEqual([null, null])

    // The chat was deleted: the plugin's forget_chat removes the mark, and the window is told.
    expect(await app.ask('forget_chat', { chat: 'c-projects' })).toMatchObject({
      ok: true,
      result: { forgotten: true }
    })
    expect(marked()).toEqual(['c-status'])
    expect(await app.ask('forget_chat', { chat: 'c-projects' })).toMatchObject({
      ok: true,
      result: { forgotten: false }
    })
    expect(pushed(app.sent, EXPEDITION_VIEW_CHANNELS.chatsChanged)).toHaveLength(3)
  })

  test('forget_chat needs no route and no level; a request refused for its model is told to the window', async () => {
    const standin = await standinWith()
    const app = await start(standin, { checkModels: true, level: 'read' })

    new ExpeditionChats(athenaDir).mark('c-1')
    // The plugin sends it with no route (the chat may be on any model by then): admitted.
    expect(await app.ask('forget_chat', { chat: 'c-1' })).toMatchObject({ ok: true, result: { forgotten: true } })

    // A request with no allowed route is refused, records nothing of the chat, and the window is told which chat.
    expect(await app.ask('projects', { chat: 'c-2' })).toMatchObject({ error: 'model_not_allowed', ok: false })
    expect(pushed(app.sent, EXPEDITION_VIEW_CHANNELS.modelRefused)).toEqual([{ chat: 'c-2' }])
    expect(new ExpeditionChats(athenaDir).list()).toEqual([])
  })

  test('the window`s question is row F28`s', async () => {
    const standin = await standinWith()
    const app = await start(standin)

    app.configure({ features: { F28: 'off' } })
    expect(() => app.invoke(EXPEDITION_VIEW_CHANNELS.chats, { chats: ['c-1'] })).toThrow()
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's hooks, called as hermes calls
// them, against the socket of this build. A tool call on the allowed model marks the chat; from then on a turn, a
// request (a fallback) and a side task on another model are refused, and so are memory writes; deleting the chat
// removes the mark.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) && existsSync(pluginTools) && readFileSync(pluginTools, 'utf8').includes('def pre_llm_call')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

const HERMES_CHAT = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'gw, out = sys.argv[2], {}',
  'def turn(model):',
  '    return tools.pre_llm_call(session_id="chat-1", model=model)',
  'def request(rid, model):',
  '    return tools.llm_request(request={"messages": [{"role": "user", "content": "the data"}]}, api_request_id=rid,',
  '                             base_url=gw, model=model, session_id="chat-1")',
  'out["before"] = {"turn": turn("gpt-6-sol"), "request": request("r0", "gpt-6-sol")}',
  'out["call"] = request("r1", "gpt-6-luna")',
  'out["hook"] = tools.pre_tool_call(tool_name="expedition_projects", args={}, session_id="chat-1", api_request_id="r1")',
  'out["ran"] = json.loads(tools.expedition_projects({}, session_id="chat-1"))',
  'out["after"] = {"turn": turn("gpt-6-sol"), "allowed": turn("gpt-6-luna"), "request": request("r2", "gpt-6-sol"),',
  '                "side": tools.pre_auxiliary_call(session_id="chat-1", base_url=gw, model="gpt-6-sol"),',
  '                "memory": tools.pre_tool_call(tool_name="memory", args={"action": "add"}, session_id="chat-1")}',
  'tools.on_session_delete(session_id="chat-1")',
  'out["deleted"] = {"turn": turn("gpt-6-sol")}',
  'print(json.dumps(out))'
].join('\n')

describe.skipIf(!posix || !realPlugin)('with the real athena_expedition plugin', () => {
  beforeEach(() => {
    const profile = path.join(home, 'hermes')
    writeFileSync(path.join(profile, 'config.yaml'), `providers:\n  athena-gateway:\n    base_url: ${GATEWAY_URL}\n`)
    writeFileSync(
      path.join(profile, 'athena', 'expedition-models.json'),
      JSON.stringify({
        config_version: 1,
        delegation_allowed: false,
        models: [{ base_url: GATEWAY_URL, id: 'gpt-6-luna', kind: 'gateway', model: 'gpt-6-luna' }],
        version: 1
      })
    )
  })

  const chat = (): Promise<Record<string, Record<string, unknown> | null>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CHAT, pluginSource, GATEWAY_URL],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as never))
      )
    })

  test('after an Expedition tool ran, the chat takes no other model; deleting it removes the mark', async () => {
    const standin = await standinWith()
    const app = await start(standin, { checkModels: true })

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    const out = await chat()
    const block = (answer: unknown) => (answer as null | { action?: string })?.action === 'block'

    // Before the tool ran the chat is not marked: nothing is refused.
    expect(out.before).toEqual({ request: null, turn: null })
    // The tool on the allowed model ran and reached the workbench.
    expect(out.call).toBeNull()
    expect(out.hook).toBeNull()
    expect(out.ran).toMatchObject({ status: 'listed' })
    // From then on, another model: no turn, no request (a fallback), no side task, no memory write.
    const after = out.after as Record<string, unknown>

    expect(block(after.turn)).toBe(true)
    expect(after.allowed).toBeNull()
    expect(block(after.request)).toBe(true)
    expect(JSON.stringify((after.request as { request: unknown }).request)).not.toContain('the data')
    expect(block(after.side)).toBe(true)
    expect(block(after.memory)).toBe(true)
    // Deleted: the plugin told main, which removed the mark.
    expect(out.deleted).toEqual({ turn: null })
    expect(new ExpeditionChats(athenaDir).list()).toEqual([])
    expect(JSON.stringify(out)).not.toContain(KEY)
  })
})
