// F28 slice 36: End of a chat's session from the Expedition page (`athena:expedition:view:end`, expedition-view.ts).
// Main ends the session (`ExpeditionAgentSessions.end`), tells the windows the chats that still have one, and the
// chat's next request that needs a session is answered `session_required` with `ended_by: 'user'`, once; nothing on the
// workbench changes. End is the user's own act at level `read`. When an athena checkout is present, the real plugin's
// tool says it in its own words.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { installAthenaExpeditionView } from './expedition-view'
import { EXPEDITION_VIEW_CHANNELS } from './expedition-view-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-36aa'
const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexe-')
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

async function start(options: { checkModels?: boolean; level?: 'full' | 'read' } = {}) {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates })

  standins.push(standin)

  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: {
      expedition: { allowed_models: ['gpt-6-luna'], level: options.level ?? 'full' },
      models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
    },
    sessionTimings: { waitMs: 10_000 }
  })

  closers.push(app.quit)

  installAthenaExpeditionView({
    allWindows: app.allWindows,
    athenaDir,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    ipcMain: app.ipcMain,
    log: line => app.log.push(line),
    overview: { forget: () => {}, read: async () => ({ status: 'no_key' }) },
    sessions: app.sessions
  })

  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return { app, standin }
}

type App = Awaited<ReturnType<typeof start>>['app']

const lastPush = <T>(app: App, channel: string): T[] =>
  (app.sent.filter(([sent]) => sent === channel).at(-1)?.[1] as T[] | undefined) ?? []

/** Accept a session for `chat` in the window, as the user would. `propose`: how the proposal is sent. */
async function acceptSession(app: App, projectId: string, chat: string, propose?: () => Promise<unknown>) {
  const answer = propose ? propose() : app.ask('session', { chat, cpu: 2, memory: 8, project_id: projectId })

  await vi.waitFor(
    () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
    { timeout: 10_000 }
  )

  const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

  app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })

  return answer
}

describe.skipIf(!posix)('End from the page', () => {
  test('ends the session, tells the windows, and the chat`s next request is told the user ended it, once', async () => {
    const { app, standin } = await start()
    const project = standin.projectList()[0]!

    expect(await acceptSession(app, project.id, 'chat-1')).toMatchObject({ result: { status: 'accepted' } })
    expect(app.sessions.chats()).toEqual([{ chat: 'chat-1', projectName: project.name }])

    const before = standin.requests.length

    expect(app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })).toEqual({ ok: true })
    // The windows are told the chats that still have one (the page's list and the label by the chat input).
    expect(lastPush(app, EXPEDITION_SESSION_CHANNELS.sessionsChanged)).toEqual([])
    expect(app.sessions.session('chat-1')).toBeNull()
    // Nothing was sent to the workbench for it.
    expect(standin.requests.slice(before)).toEqual([])

    // The next request that needs a session: told once that the user ended it; then as any chat with none.
    expect(await app.ask('files_list', { chat: 'chat-1', path: '' })).toMatchObject({
      result: { ended_by: 'user', status: 'session_required' }
    })
    expect((await app.ask('files_list', { chat: 'chat-1', path: '' }))!.result).toEqual({ status: 'session_required' })

    // Ended again, or a chat with none: said so.
    expect(app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })).toEqual({ failure: 'no_session', ok: false })
    expect(app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 7 })).toEqual({ failure: 'bad_request', ok: false })
  })

  test('a session accepted again clears it; another chat is not told', async () => {
    const { app, standin } = await start()
    const project = standin.projectList()[0]!

    await acceptSession(app, project.id, 'chat-1')
    app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })
    expect((await app.ask('files_list', { chat: 'chat-2', path: '' }))!.result).toEqual({ status: 'session_required' })

    await acceptSession(app, project.id, 'chat-1')
    app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })
    await acceptSession(app, project.id, 'chat-1')
    expect((await app.ask('files_list', { chat: 'chat-1', path: '' }))!.result).not.toMatchObject({ ended_by: 'user' })
  })

  test('End is the user`s own act at level `read`, and works while the agent is paused', async () => {
    const { app, standin } = await start({ level: 'read' })

    await acceptSession(app, standin.projectList()[0]!.id, 'chat-1')
    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })
    expect(app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })).toEqual({ ok: true })
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own tools, as hermes calls them.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginConstants = path.join(pluginSource, 'athena_expedition', 'constants.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginConstants) &&
  readFileSync(pluginConstants, 'utf8').includes('SESSION_ENDED_BY_USER_TEXT')

const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args = sys.argv[3], json.loads(sys.argv[4])',
  'hook = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", api_request_id="r1")',
  'print(json.dumps(hook) if hook else getattr(tools, tool)(args, session_id="chat-1"))'
].join('\n')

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

  const tool = (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, GATEWAY_URL, name, JSON.stringify(args)],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('after End the agent`s next tool says the user ended the session and not to propose one again', async () => {
    const { app, standin } = await start({ checkModels: true })
    const project = standin.projectList()[0]!

    expect(
      await acceptSession(app, project.id, 'chat-1', () =>
        tool('expedition_session', { cpu: 2, memory: 8, project_id: project.id })
      )
    ).toMatchObject({ status: 'accepted' })
    expect(await tool('expedition_files', { action: 'list' })).toMatchObject({ status: 'listed' })

    expect(app.invoke(EXPEDITION_VIEW_CHANNELS.end, { chat: 'chat-1' })).toEqual({ ok: true })

    const ended = await tool('expedition_files', { action: 'list' })

    expect(ended).toMatchObject({ ended_by: 'user', status: 'session_required' })
    expect(String(ended.message)).toMatch(/do not propose a session again unless they ask/)
    // Once: then as any chat with no session.
    expect(await tool('expedition_files', { action: 'list' })).not.toHaveProperty('ended_by')
    expect(JSON.stringify(ended)).not.toContain(KEY)
  })
})
