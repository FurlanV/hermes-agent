// F28 slice 21: the Expedition session. The agent proposes the chat's project and the largest job (`session` on the
// socket); main reads what the dialog offers from the workbench and asks the Athena window; only the window's answer
// over IPC accepts it. Until then every operation that works in a project answers `session_required`, and in a project
// the user may only read the session refuses the write operations, both before any call to the workbench.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts, which installs the sessions
// over the same `Expedition` and window), and the workbench is the stand-in on loopback (expedition-standin.ts). The
// operations that work in a project come in later slices: stand-in operations that declare `session` show the gates.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { expeditionWireSession } from './expedition-agent-session'
import {
  checkExpeditionSessionValues,
  EXPEDITION_SESSION_CHANNELS,
  expeditionPermissionAllows,
  type ExpeditionSessionRequest
} from './expedition-session-types'
import { type ExpeditionSocketOps } from './expedition-socket'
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
import { request } from './hpc-socket.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-21aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]
/** What the stand-in operations were given, each time they ran. */
let ran: { op: string; projectId?: string }[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexn-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  standins = []
  closers = []
  ran = []
  certificates ??= newCertificates()
})

afterEach(async () => {
  for (const close of closers.splice(0)) {
    close()
  }

  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

/** Two operations that work in the session's project, as later slices' are: one reads, one writes. */
const STAND_IN_OPS: ExpeditionSocketOps = {
  read_standin: {
    deadlineMs: 5000,
    level: 'read',
    run: async (_args, call) => {
      ran.push({ op: 'read', projectId: call.session?.values.projectId })

      return { read: true }
    },
    session: 'read',
    tool: 'expedition_read_standin'
  },
  write_standin: {
    deadlineMs: 5000,
    level: 'full',
    run: async (_args, call) => {
      ran.push({ op: 'write', projectId: call.session?.values.projectId })

      return { written: true }
    },
    session: 'write',
    tool: 'expedition_write_standin'
  }
}

async function standinWith(options: ExpeditionStandinOptions = {}): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates, ...options })
  standins.push(standin)

  return standin
}

interface Start {
  config?: Record<string, unknown>
  hasWindow?: boolean
  waitMs?: number
}

/** Main with the key saved, at level `full` (so the level is not what refuses), with the stand-in operations. */
async function start(standin: ExpeditionStandin, options: Start = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    cipher,
    config: { expedition: { level: 'full' }, ...options.config },
    hasWindow: options.hasWindow,
    sessionTimings: { waitMs: options.waitMs ?? 5000 },
    socketOps: STAND_IN_OPS
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

type App = Awaited<ReturnType<typeof start>>

/** The requests the window was last told of. */
const shown = (app: App): ExpeditionSessionRequest[] => {
  const pushes = app.sent.filter(([channel]) => channel === EXPEDITION_SESSION_CHANNELS.changed)

  return (pushes.at(-1)?.[1] as ExpeditionSessionRequest[] | undefined) ?? []
}

/** Propose a session over the socket, wait for its dialog, and hand back the open request and the pending answer. */
async function propose(app: App, args: Record<string, unknown>) {
  const answer = app.ask('session', args)

  await vi.waitFor(() => expect(shown(app).length).toBeGreaterThan(0))

  return { answer, request: shown(app)[0]! }
}

const accept = (app: App, id: string, values: object) =>
  app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id, values })

describe('the rules of a session', () => {
  test('what each permission allows: write all, operator no write, read only reading, none nothing', () => {
    const table = (['write', 'operator', 'read', 'none'] as const).map(permission =>
      (['read', 'operate', 'write'] as const).map(need => expeditionPermissionAllows(permission, need))
    )

    expect(table).toEqual([
      [true, true, true],
      [true, true, false],
      [true, false, false],
      [false, false, false]
    ])
  })

  test('the values: a project, positive sizes, whole GPUs, and with options only what was offered', () => {
    const options = {
      gpuProfiles: [{ label: 'NVIDIA-A10', maxGpu: 2 }],
      projects: [
        { id: 'p1', name: 'Pipelines', permission: 'write' as const },
        { id: 'p2', name: 'Apps', permission: 'none' as const }
      ],
      runtimes: [{ id: 'img:1', label: 'Python' }]
    }

    expect(
      checkExpeditionSessionValues({ cpu: '2', gpu: '', memory: 8, projectId: 'p1', runtime: '' }, options)
    ).toEqual({
      values: { cpu: 2, gpu: 0, memory: 8, projectId: 'p1', runtime: null }
    })
    expect(
      checkExpeditionSessionValues({ cpu: 0, gpu: 1.5, memory: -1, projectId: '', runtime: 'img:2' }, options)
    ).toEqual({
      problems: { cpu: 'invalid', gpu: 'invalid', memory: 'invalid', projectId: 'required', runtime: 'not_listed' }
    })
    expect(checkExpeditionSessionValues({ cpu: 1, gpu: 3, memory: 1, projectId: 'p2' }, options)).toEqual({
      problems: { gpu: 'too_large', projectId: 'no_access' }
    })
    expect(checkExpeditionSessionValues({ cpu: 999, memory: 99_999, projectId: 'p9' }, options)).toEqual({
      problems: { cpu: 'too_large', memory: 'too_large', projectId: 'not_listed' }
    })
    expect(checkExpeditionSessionValues({ cpu: 1, memory: 1, projectId: '../x' })).toEqual({
      problems: { projectId: 'invalid' }
    })
    // With no GPU profile offered, a job may take none.
    expect(
      checkExpeditionSessionValues({ cpu: 1, gpu: 1, memory: 1, projectId: 'p1' }, { ...options, gpuProfiles: [] })
    ).toEqual({
      problems: { gpu: 'too_large' }
    })
  })
})

describe.skipIf(!posix)('a session is proposed by the agent and accepted only in the Athena window', () => {
  test('the dialog offers the workbench`s projects, profiles, runtimes and quota; Accept in the window accepts it', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines, shared] = standin.projectList()
    const { answer, request: open } = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    expect(open.sameAsLast).toBe(false)
    expect(open.values).toEqual({ cpu: 1, gpu: 0, memory: 2, projectId: pipelines!.id, runtime: null })
    expect(open.options).toEqual({
      cpuProfiles: [
        { cpu: 1, memory: 2 },
        { cpu: 2, memory: 8 },
        { cpu: 4, memory: 16 }
      ],
      gpuProfiles: [{ label: 'NVIDIA-A10', maxGpu: 1 }],
      projects: [
        { id: pipelines!.id, name: 'Pipelines', permission: 'write' },
        { id: shared!.id, name: 'Shared results', permission: 'read' }
      ],
      projectsTruncated: false,
      quota: { configured: { cpu: '8', gpu: '1', memory: '32' }, usage: { cpu: '0', gpu: '0', memory: '0' } },
      runtimes: [
        expect.objectContaining({ label: 'PBJ Workbench · Python 3.11 · Standard · 2025.09.1-b5' }),
        expect.objectContaining({ label: 'PBJ Workbench · R 4.4 · Standard · 2025.09.1-b5' })
      ]
    })

    // Only calls of the closed list were made, all reads.
    expect(new Set(standin.requests.map(r => `${r.method} ${r.path}`))).toEqual(
      new Set(
        [
          'POST /api/v2/auth/validate_key',
          'GET /api/v2/projects',
          'GET /api/v2/cpuprofiles',
          'GET /api/v2/nodelabels',
          'GET /api/v2/runtimes',
          'GET /api/v2/usersquota'
        ].filter(call => standin.requests.some(r => `${r.method} ${r.path}` === call))
      )
    )
    expect(standin.requests.every(r => r.method === 'GET' || r.path === '/api/v2/auth/validate_key')).toBe(true)

    const runtime = open.options.runtimes[0]!.id

    expect(accept(app, open.id, { cpu: 2, gpu: 1, memory: 8, projectId: pipelines!.id, runtime })).toEqual({ ok: true })
    expect(await answer).toMatchObject({
      ok: true,
      result: {
        changed: ['cpu', 'memory', 'gpu', 'runtime'],
        session: {
          cpu: 2,
          gpu: 1,
          memory: 8,
          permission: 'write',
          project_id: pipelines!.id,
          project_name: 'Pipelines',
          read_only: false,
          runtime
        },
        status: 'accepted'
      }
    })
    expect(shown(app)).toEqual([])
    expect(app.sessions.session('chat-1')).toMatchObject({ permission: 'write', projectName: 'Pipelines' })
    // The status reports it, for this chat only.
    expect((await app.ask('status', { chat: 'chat-1' }))?.result).toMatchObject({
      session: { project_id: pipelines!.id, read_only: false }
    })
    expect((await app.ask('status', { chat: 'chat-2' }))?.result).not.toHaveProperty('session')
    expect(JSON.stringify([app.sent, app.log])).not.toContain(KEY)
  })

  test('no socket message can accept a session: not an argument, not an operation, not the request`s id', async () => {
    const standin = await standinWith()
    const app = await start(standin, { waitMs: 300 })
    const [pipelines] = standin.projectList()
    const { answer, request: open } = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    for (const args of [
      { accepted: true, chat: 'chat-1', project_id: pipelines!.id },
      { action: 'accept', chat: 'chat-1', id: open.id },
      { chat: 'chat-1', id: open.id, project_id: pipelines!.id },
      { chat: 'chat-1', project_id: pipelines!.id, values: open.values }
    ]) {
      expect(await app.ask('session', args), JSON.stringify(args)).toMatchObject({ error: 'bad_request', ok: false })
    }

    for (const op of ['answer', 'accept', 'session_answer', 'session:answer', EXPEDITION_SESSION_CHANNELS.answer]) {
      expect(await request(app.pointer(), op, { action: 'accept', id: open.id }), op).toMatchObject({
        result: { error: 'unknown_op', ok: false }
      })
    }

    expect(await answer).toMatchObject({ result: { status: 'waiting' } })
    expect(app.sessions.session('chat-1')).toBeNull()
    expect((await app.ask('read_standin', { chat: 'chat-1' }))?.result).toEqual({ status: 'session_required' })
    expect(ran).toEqual([])
    // The dialog is still open: only the user's answer settles it.
    expect(shown(app).map(r => r.id)).toEqual([open.id])
    expect((await app.ask('status', { chat: 'chat-1' }))?.result).toMatchObject({ session_dialog_open: true })
  })

  test('a tool that needs a session answers `session_required` before one is accepted, and nothing is sent', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines] = standin.projectList()
    const before = standin.requests.length

    expect((await app.ask('read_standin', { chat: 'chat-1' }))?.result).toEqual({ status: 'session_required' })
    expect((await app.ask('write_standin', { chat: 'chat-1' }))?.result).toEqual({ status: 'session_required' })
    expect((await app.ask('read_standin', {}))?.result).toEqual({ status: 'session_required' })
    expect(ran).toEqual([])
    expect(standin.requests).toHaveLength(before)

    const { answer, request: open } = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    accept(app, open.id, open.values)
    await answer

    expect((await app.ask('read_standin', { chat: 'chat-1' }))?.result).toEqual({ read: true })
    expect((await app.ask('write_standin', { chat: 'chat-1' }))?.result).toEqual({ written: true })
    expect(ran).toEqual([
      { op: 'read', projectId: pipelines!.id },
      { op: 'write', projectId: pipelines!.id }
    ])
    // Another chat has none.
    expect((await app.ask('read_standin', { chat: 'chat-2' }))?.result).toEqual({ status: 'session_required' })
  })

  test('in a project the user may only read, the session is read-only: a write is refused before any call', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [, shared] = standin.projectList()
    const { answer, request: open } = await propose(app, { chat: 'chat-1', project_id: shared!.id })

    accept(app, open.id, open.values)
    expect(await answer).toMatchObject({
      result: { session: { permission: 'read', read_only: true }, status: 'accepted' }
    })

    const before = standin.requests.length

    expect((await app.ask('write_standin', { chat: 'chat-1' }))?.result).toEqual({
      permission: 'read',
      status: 'session_read_only'
    })
    expect(ran).toEqual([])
    expect(standin.requests).toHaveLength(before)
    // Reading still works there, whatever Athena's level (here `full`).
    expect((await app.ask('read_standin', { chat: 'chat-1' }))?.result).toEqual({ read: true })
  })

  test('Athena`s level stays the upper limit: at `read` a write is refused by the level before the session is asked', async () => {
    const standin = await standinWith()
    const app = await start(standin, { config: { expedition: { level: 'read' } } })

    expect(await app.ask('write_standin', { chat: 'chat-1' })).toMatchObject({ error: 'level_not_allowed', ok: false })
  })

  test('a second chat in the same project is offered the last accepted values, as "Same as last time"', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines] = standin.projectList()
    const first = await propose(app, { chat: 'chat-1', cpu: 2, memory: 8, project_id: pipelines!.id })

    accept(app, first.request.id, first.request.values)
    await first.answer

    // A new chat that proposes nothing different: the last values, in the short dialog.
    const second = await propose(app, { chat: 'chat-2', project_id: pipelines!.id })

    expect(second.request).toMatchObject({
      sameAsLast: true,
      values: { cpu: 2, gpu: 0, memory: 8, projectId: pipelines!.id, runtime: null }
    })
    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'cancel', id: second.request.id })
    expect(await second.answer).toMatchObject({ result: { status: 'cancelled' } })

    // A different proposal, or a chat that has a session, gets the full dialog.
    const third = await propose(app, { chat: 'chat-3', cpu: 4, memory: 16, project_id: pipelines!.id })

    expect(third.request).toMatchObject({ sameAsLast: false, values: { cpu: 4, memory: 16 } })
    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'cancel', id: third.request.id })
    await third.answer

    const again = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    expect(again.request.sameAsLast).toBe(false)
  })

  test('the window may choose another project it was offered; one it was not offered is refused and the dialog stays', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines, shared] = standin.projectList()
    const { answer, request: open } = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    expect(accept(app, open.id, { ...open.values, gpu: 5, projectId: 'not-offered' })).toEqual({
      ok: false,
      problems: { gpu: 'too_large', projectId: 'not_listed' }
    })
    expect(shown(app).map(r => r.id)).toEqual([open.id])
    expect(accept(app, open.id, { ...open.values, projectId: shared!.id })).toEqual({ ok: true })
    expect(await answer).toMatchObject({
      result: { changed: ['project_id'], session: { project_name: 'Shared results' } }
    })
  })

  test('a proposal that is not one is answered `invalid`, with what is wrong, and no dialog opens', async () => {
    const standin = await standinWith({
      projects: [
        { name: 'Pipelines' },
        { name: 'Apps only', permissions: { business_user: true, read: false, write: false } }
      ]
    })

    const app = await start(standin)
    const [pipelines, apps] = standin.projectList()

    for (const [args, problems] of [
      [{ chat: 'c' }, { project_id: 'required' }],
      [{ chat: 'c', project_id: '../etc' }, { project_id: 'invalid' }],
      [{ chat: 'c', project_id: 'no-such-project' }, { project_id: 'not_listed' }],
      [{ chat: 'c', project_id: apps!.id }, { project_id: 'no_access' }],
      [{ chat: 'c', gpu: 2, project_id: pipelines!.id }, { gpu: 'too_large' }],
      [{ chat: 'c', project_id: pipelines!.id, runtime: 'elsewhere/image:1' }, { runtime: 'not_listed' }],
      [{ chat: 'c', cpu: -1, project_id: pipelines!.id }, { cpu: 'invalid' }]
    ] as const) {
      expect((await app.ask('session', args))?.result, JSON.stringify(args)).toEqual({ problems, status: 'invalid' })
    }

    expect(shown(app)).toEqual([])
  })

  test('a project the cut list does not hold is read on its own', async () => {
    const standin = await standinWith({
      projects: Array.from({ length: 55 }, (_unused, at) => ({ name: `Project ${String(at + 1).padStart(3, '0')}` }))
    })

    const app = await start(standin)
    const last = standin.projectList().at(-1)!
    const { request: open } = await propose(app, { chat: 'chat-1', project_id: last.id })

    expect(open.options.projectsTruncated).toBe(true)
    expect(open.options.projects.at(-1)).toEqual({ id: last.id, name: last.name, permission: 'write' })
    expect(standin.requests.some(r => r.path === `/api/v2/projects/${last.id}`)).toBe(true)
  })

  test('pause closes the open dialog and takes no answer; the accepted sessions stay', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines] = standin.projectList()
    const first = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    accept(app, first.request.id, first.request.values)
    await first.answer

    const second = await propose(app, { chat: 'chat-2', project_id: pipelines!.id })

    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })
    // The request under way is answered at once (the socket's pause), and its dialog is closed.
    expect(await second.answer).toMatchObject({ error: 'paused', ok: false })
    expect(shown(app)).toEqual([])
    expect(accept(app, second.request.id, second.request.values)).toEqual({ ok: false, reason: 'gone' })
    expect(app.sessions.session('chat-1')).not.toBeNull()
    expect(app.sessions.session('chat-2')).toBeNull()
  })

  test('removing the key ends every session, and row F28 going off does too', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines] = standin.projectList()
    const first = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    accept(app, first.request.id, first.request.values)
    await first.answer
    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(app.sessions.session('chat-1')).toBeNull()

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    const second = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    accept(app, second.request.id, second.request.values)
    await second.answer
    app.configure({ features: { F28: 'off' } })
    app.policiesChanged()
    expect(app.sessions.session('chat-1')).toBeNull()
  })

  test('with no window to show it, nothing is kept; after the wait the dialog stays and a second proposal joins it', async () => {
    const standin = await standinWith()
    const none = await start(standin, { hasWindow: false })
    const [pipelines] = standin.projectList()

    expect((await none.ask('session', { chat: 'chat-1', project_id: pipelines!.id }))?.result).toEqual({
      status: 'no_window'
    })
    none.quit()

    const app = await start(standin, { waitMs: 200 })
    const first = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    expect(await first.answer).toMatchObject({ result: { status: 'waiting' } })

    const joined = app.ask('session', { chat: 'chat-1', project_id: pipelines!.id })

    await vi.waitFor(() => expect(app.log.some(line => line.includes('joining the dialog'))).toBe(true))
    expect(shown(app).map(r => r.id)).toEqual([first.request.id])
    accept(app, first.request.id, first.request.values)
    expect(await joined).toMatchObject({ result: { status: 'accepted' } })
  })

  test('with no key nothing is sent and no dialog opens', async () => {
    const standin = await standinWith()
    const app = await start(standin)

    app.invoke(EXPEDITION_CHANNELS.remove)

    const before = standin.requests.length

    expect((await app.ask('session', { chat: 'chat-1', project_id: 'abcd' }))?.result).toEqual({ status: 'no_key' })
    expect(standin.requests).toHaveLength(before)
    expect(shown(app)).toEqual([])
  })

  test('the window`s channels are row F28`s and declared `read`', async () => {
    const standin = await standinWith()
    const app = await start(standin, { config: { expedition: { level: 'read' } } })

    // At `read` the window still answers the dialog: accepting changes nothing on the workbench.
    expect(app.invoke(EXPEDITION_SESSION_CHANNELS.pending)).toEqual([])
    app.configure({ features: { F28: 'off' } })
    expect(() => app.invoke(EXPEDITION_SESSION_CHANNELS.pending)).toThrow()
  })

  test('the windows are told which chats have a session, with the project`s name, and when one ends (slice 22)', async () => {
    const standin = await standinWith()
    const app = await start(standin)
    const [pipelines] = standin.projectList()

    const told = () =>
      app.sent.filter(([channel]) => channel === EXPEDITION_SESSION_CHANNELS.sessionsChanged).map(([, list]) => list)

    expect(app.invoke(EXPEDITION_SESSION_CHANNELS.sessions)).toEqual([])

    const first = await propose(app, { chat: 'chat-1', project_id: pipelines!.id })

    // A dialog that waits is no session yet.
    expect(told()).toEqual([])
    accept(app, first.request.id, first.request.values)
    await first.answer

    expect(app.invoke(EXPEDITION_SESSION_CHANNELS.sessions)).toEqual([{ chat: 'chat-1', projectName: 'Pipelines' }])
    expect(told().at(-1)).toEqual([{ chat: 'chat-1', projectName: 'Pipelines' }])

    // Names only: nothing of the sizes, the permission or the key.
    expect(JSON.stringify(told())).not.toMatch(/cpu|memory|permission|runtime/)

    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(told().at(-1)).toEqual([])
    expect(app.invoke(EXPEDITION_SESSION_CHANNELS.sessions)).toEqual([])
  })

  test('the session the agent is told holds only the named values', () => {
    expect(
      expeditionWireSession({
        chat: 'c',
        permission: 'operator',
        projectName: 'Pipelines',
        values: { cpu: 2, gpu: 0, memory: 8, projectId: 'p1', runtime: null }
      })
    ).toEqual({
      cpu: 2,
      gpu: 0,
      memory: 8,
      permission: 'operator',
      project_id: 'p1',
      project_name: 'Pipelines',
      read_only: true,
      runtime: null
    })
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_session`, called
// as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build. The tool
// waits in Python while the window answers.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def expedition_session')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args = sys.argv[3], json.loads(sys.argv[4])',
  'blocked = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", api_request_id="r1")',
  'print(json.dumps(blocked) if blocked else getattr(tools, tool)(args, session_id="chat-1"))'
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

  test('`expedition_session` waits for the window`s Accept, then states the session; the status reports it', async () => {
    const standin = await standinWith()

    const app = await installExpeditionSocketForTest({
      athenaDir,
      baseUrl: standin.url,
      ca: certificates.ca,
      checkModels: true,
      cipher,
      config: {
        expedition: { allowed_models: ['gpt-6-luna'], level: 'full' },
        models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
      },
      sessionTimings: { waitMs: 10_000 }
    })

    closers.push(app.quit)
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    const [, shared] = standin.projectList()
    const proposed = tool('expedition_session', { cpu: 2, memory: 8, project_id: shared!.id })

    await vi.waitFor(() => expect(shown(app as App).length).toBe(1), { timeout: 10_000 })

    const open = shown(app as App)[0]!

    accept(app as App, open.id, open.values)

    const answer = await proposed

    expect(answer).toMatchObject({
      session: { cpu: 2, memory: 8, permission: 'read', project_name: 'Shared results', read_only: true },
      status: 'accepted'
    })
    expect(answer.message).toMatch(/the session is read-only/)
    expect(await tool('expedition_status')).toMatchObject({
      session: { project_id: shared!.id, read_only: true },
      status: 'connected'
    })
    expect(JSON.stringify(answer)).not.toContain(KEY)
  })
})
