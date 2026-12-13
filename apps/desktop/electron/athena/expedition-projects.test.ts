// F28 slice 20: the `projects` operation of the Expedition socket, which the agent's `expedition_projects` lists. One
// read, level `read`, with no session: `GET /api/v2/projects` from the closed list, cut at a cap, each project passed
// on with its id, name, owner, last change and what the key's user may do in it, and nothing else.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), and the workbench is the
// stand-in on loopback (expedition-standin.ts). When an athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { EXPEDITION_CALLS } from './expedition-http'
import {
  EXPEDITION_PROJECTS_CAP,
  EXPEDITION_PROJECTS_MAX_SEARCH,
  expeditionPermissionOf,
  expeditionProjectOf
} from './expedition-projects'
import { EXPEDITION_SOCKET_ERRORS } from './expedition-socket'
import { freePort, installExpeditionSocketForTest } from './expedition-socket.test-helper'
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
const KEY = 'fake-expedition-key-for-tests-0000-not-real-20aa'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  // Short on purpose: a socket path has a hard limit (hpc-socket.test.ts).
  home = mkdtempSync('/tmp/aexp-')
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

async function start(baseUrl: string, options: { checkModels?: boolean; config?: Record<string, unknown> } = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: options.config
  })

  closers.push(app.quit)

  return app
}

/** A started app with the key saved. */
async function saved(standin: ExpeditionStandin) {
  const app = await start(standin.url)

  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

const projectReads = (standin: ExpeditionStandin) => standin.requests.filter(r => r.path === '/api/v2/projects')

const many = (count: number, prefix = 'Project') =>
  Array.from({ length: count }, (_unused, at) => ({ name: `${prefix} ${String(at + 1).padStart(3, '0')}` }))

describe('what a project is passed on as', () => {
  test('the user`s permission, in the tools` words', () => {
    expect(expeditionPermissionOf({ admin: true, read: true, write: true })).toBe('write')
    expect(expeditionPermissionOf({ admin: true })).toBe('write')
    expect(expeditionPermissionOf({ read: true, write: true })).toBe('write')
    expect(expeditionPermissionOf({ operator: true, read: true })).toBe('operator')
    expect(expeditionPermissionOf({ read: true })).toBe('read')
    expect(expeditionPermissionOf({ business_user: true })).toBe('none')
    expect(expeditionPermissionOf({ inherit: true })).toBe('none')
    expect(expeditionPermissionOf(undefined)).toBe('none')
    expect(expeditionPermissionOf({ read: 'yes', write: 1 })).toBe('none')
  })

  test('only the id, the name, the owner, the last change and the permission', () => {
    const project = expeditionProjectOf({
      creator: { email: 'someone@example.invalid', username: 'someone' },
      description: 'secret plans',
      environment: '{"DB_PASSWORD":"not-a-real-one"}',
      id: 'abcd-efgh-ijkl-mnop',
      name: 'Pipelines\u0007',
      owner: { email: 'owner@example.invalid', name: 'Owner One', username: 'owner1' },
      permissions: { read: true },
      updated_at: '2026-12-01T10:00:00.000Z'
    })

    expect(project).toEqual({
      id: 'abcd-efgh-ijkl-mnop',
      name: 'Pipelines',
      owner: 'owner1',
      permission: 'read',
      updated_at: '2026-12-01T10:00:00.000Z'
    })
  })

  test('a project with no id Athena can use is left out; one with no name is named by its id', () => {
    expect(expeditionProjectOf({ id: '../x', name: 'x' })).toBeNull()
    expect(expeditionProjectOf({ name: 'x' })).toBeNull()
    expect(expeditionProjectOf('x')).toBeNull()
    expect(expeditionProjectOf({ id: 'abcd' })).toEqual({
      id: 'abcd',
      name: 'abcd',
      owner: null,
      permission: 'none',
      updated_at: null
    })
  })

  test('the call is on the closed list with only its paging and the name filter', () => {
    expect(EXPEDITION_CALLS.listProjects).toEqual({
      method: 'GET',
      path: '/api/v2/projects',
      query: ['page_size', 'page_token', 'search_filter']
    })
  })
})

describe.skipIf(!posix)('`projects` over the socket, against the stand-in', () => {
  test('lists the projects of the key`s user, with only the named fields and what the user may do in each', async () => {
    const standin = await standinWith()
    const app = await saved(standin)
    const answer = await app.ask('projects', { chat: 'chat-1' })
    const [pipelines, shared] = standin.projectList()

    expect(answer).toMatchObject({ ok: true })
    expect(answer?.result).toEqual({
      cap: EXPEDITION_PROJECTS_CAP,
      projects: [
        {
          id: pipelines!.id,
          name: 'Pipelines',
          owner: 'researcher1',
          permission: 'write',
          updated_at: pipelines!.updated_at
        },
        {
          id: shared!.id,
          name: 'Shared results',
          owner: 'researcher1',
          permission: 'read',
          updated_at: shared!.updated_at
        }
      ],
      status: 'listed',
      truncated: false
    })

    // One request, from the fixed path, with the key; nothing of a project's description or environment came back.
    expect(projectReads(standin)).toHaveLength(1)
    expect(projectReads(standin)[0]).toMatchObject({ keyMatched: true, method: 'GET' })
    expect(JSON.stringify(answer)).not.toMatch(/made-up project|environment|description|creator|email/)
    expect(JSON.stringify([answer, app.log, app.sent])).not.toContain(KEY)
  })

  test('each permission the workbench gives is passed on as what the user may do', async () => {
    const standin = await standinWith({
      projects: [
        { name: 'Owned', permissions: { admin: true, read: true, write: true } },
        { name: 'Contributor', permissions: { read: true, write: true } },
        { name: 'Operator', permissions: { operator: true, read: true, write: false } },
        { name: 'Viewer', permissions: { read: true, write: false } },
        { name: 'Apps only', permissions: { business_user: true, read: false, write: false } }
      ]
    })

    const app = await saved(standin)
    const answer = (await app.ask('projects')) as { result: { projects: { name: string; permission: string }[] } }

    expect(answer.result.projects.map(project => [project.name, project.permission])).toEqual([
      ['Owned', 'write'],
      ['Contributor', 'write'],
      ['Operator', 'operator'],
      ['Viewer', 'read'],
      ['Apps only', 'none']
    ])
  })

  test('a list over the cap is cut at the cap and says so; one at the cap is not cut', async () => {
    const over = await standinWith({ projects: many(EXPEDITION_PROJECTS_CAP + 12) })
    const app = await saved(over)
    const cut = (await app.ask('projects')) as { result: { projects: { name: string }[]; truncated: boolean } }

    expect(cut.result.truncated).toBe(true)
    expect(cut.result.projects).toHaveLength(EXPEDITION_PROJECTS_CAP)
    expect(cut.result.projects[0]!.name).toBe('Project 001')
    expect(cut.result.projects.at(-1)!.name).toBe(`Project ${String(EXPEDITION_PROJECTS_CAP).padStart(3, '0')}`)
    // Pages of the cap's size, until there was one more than the cap.
    expect(projectReads(over).map(r => r.query)).toEqual([
      { page_size: String(EXPEDITION_PROJECTS_CAP) },
      { page_size: String(EXPEDITION_PROJECTS_CAP), page_token: String(EXPEDITION_PROJECTS_CAP) }
    ])
    app.quit()

    const exact = await standinWith({ projects: many(EXPEDITION_PROJECTS_CAP) })
    const app2 = await saved(exact)
    const whole = (await app2.ask('projects')) as { result: { projects: unknown[]; truncated: boolean } }

    expect(whole.result).toMatchObject({ truncated: false })
    expect(whole.result.projects).toHaveLength(EXPEDITION_PROJECTS_CAP)
  })

  test('a name text goes as the workbench`s name filter, and only the matching projects come back', async () => {
    const standin = await standinWith({
      projects: [{ name: 'Monthly pipeline' }, { name: 'Imaging' }, { name: 'Pipes' }]
    })

    const app = await saved(standin)
    const answer = (await app.ask('projects', { search: ' pipe ' })) as { result: { projects: { name: string }[] } }

    expect(answer.result.projects.map(project => project.name)).toEqual(['Monthly pipeline', 'Pipes'])
    expect(projectReads(standin)[0]!.query).toEqual({
      page_size: String(EXPEDITION_PROJECTS_CAP),
      search_filter: JSON.stringify({ name: 'pipe' })
    })
  })

  test('arguments that are not a name text are refused before anything is sent', async () => {
    const standin = await standinWith()
    const app = await saved(standin)

    for (const args of [
      { search: 3 },
      { search: 'x'.repeat(EXPEDITION_PROJECTS_MAX_SEARCH + 1) },
      { search: 'a\nb' },
      { page_token: '5' },
      { url: 'https://elsewhere.example' },
      { chat: 7 }
    ]) {
      expect(await app.ask('projects', args), JSON.stringify(args)).toMatchObject({
        error: 'bad_request',
        message: EXPEDITION_SOCKET_ERRORS.bad_request,
        ok: false
      })
    }

    expect(projectReads(standin)).toEqual([])
  })

  test('with no key nothing is sent; a key the workbench refuses is marked refused and not sent again', async () => {
    const standin = await standinWith()
    const app = await start(standin.url)

    expect((await app.ask('projects'))?.result).toEqual({ status: 'no_key' })
    expect(standin.requests).toEqual([])

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    standin.refuseKey()
    expect((await app.ask('projects'))?.result).toEqual({ status: 'key_refused' })
    expect(app.expedition.state().key).toMatchObject({ refused: true, saved: true })
    expect(app.sent.at(-1)).toEqual([
      EXPEDITION_CHANNELS.changed,
      expect.objectContaining({ key: expect.objectContaining({ refused: true }) })
    ])

    const sent = standin.requests.length

    expect((await app.ask('projects'))?.result).toEqual({ status: 'key_refused' })
    expect(standin.requests).toHaveLength(sent)
  })

  test('a 403, a 404 and another error of the workbench each have their word, with nothing it said', async () => {
    const standin = await standinWith()
    const app = await saved(standin)

    for (const [status, word] of [
      [403, 'not_permitted'],
      [404, 'not_found'],
      [500, 'workbench_error']
    ] as const) {
      standin.failWith(status, 'internal detail that must not reach the agent')
      const answer = await app.ask('projects')

      expect(answer?.result).toEqual({ status: word })
      expect(JSON.stringify(answer)).not.toContain('internal detail')
    }

    standin.resetControls()
    standin.answerNotAWorkbench()
    expect((await app.ask('projects'))?.result).toEqual({ status: 'unreachable' })
  })

  test('off the VPN it answers unreachable', async () => {
    const port = await freePort()
    const app = await start(`https://127.0.0.1:${port}`)

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect((await app.ask('projects'))?.result).toEqual({ status: 'unreachable' })
  })

  test('with row F28 off it is refused like every request, and the workbench sees nothing', async () => {
    const standin = await standinWith()
    const app = await saved(standin)

    app.configure({ features: { F28: 'off' } })
    expect(await request(app.pointer(), 'projects', {})).toMatchObject({ result: { error: 'unavailable', ok: false } })
    expect(projectReads(standin)).toEqual([])
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_projects`,
// called as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')

const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  // A checkout from before this slice has no such tool.
  readFileSync(pluginTools, 'utf8').includes('def expedition_projects')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

const allowedModelConfig = {
  expedition: { allowed_models: ['gpt-6-luna'] },
  models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
}

const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'args = json.loads(sys.argv[3])',
  'blocked = tools.pre_tool_call(tool_name="expedition_projects", args=args, session_id="chat-1", api_request_id="r1")',
  'print(json.dumps(blocked) if blocked else tools.expedition_projects(args, session_id="chat-1"))'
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

  const expeditionProjects = (args: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, GATEWAY_URL, JSON.stringify(args)],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
      )
    })

  test('`expedition_projects` lists the user`s projects with what the user may do in each, and says when it is cut', async () => {
    const standin = await standinWith({
      projects: [...many(EXPEDITION_PROJECTS_CAP), { name: 'Shared', permissions: { read: true, write: false } }]
    })

    const app = await start(standin.url, { checkModels: true, config: allowedModelConfig })

    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

    const answer = await expeditionProjects()

    expect(answer).toMatchObject({ status: 'listed', truncated: true })
    expect(answer.message).toMatch(/first 50/)
    const projects = answer.projects as Record<string, unknown>[]

    expect(projects).toHaveLength(EXPEDITION_PROJECTS_CAP)
    expect(Object.keys(projects[0]!).sort()).toEqual(['id', 'name', 'owner', 'permission', 'updated_at'])
    expect(projects[0]).toMatchObject({ name: 'Project 001', owner: 'researcher1', permission: 'write' })

    const found = await expeditionProjects({ search: 'Shared' })

    expect(found).toMatchObject({ status: 'listed', truncated: false })
    expect(found.projects).toEqual([expect.objectContaining({ name: 'Shared', permission: 'read' })])
    expect(JSON.stringify([answer, found])).not.toContain(KEY)
  })
})
