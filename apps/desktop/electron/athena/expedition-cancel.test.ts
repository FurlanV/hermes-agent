// F28 slice 34: `expedition_cancel`, stop one of the user's runs (expedition-cancel.ts). Main confirms on the workbench
// whose the run is, refuses and records another user's, and sends the closed list's `stopJobRun`; `cancel_ask` tells
// the plugin's hook whether the run's job is one Athena created (no card) or not (a card first). Level `full`.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts), and the workbench is the
// stand-in on loopback (expedition-standin.ts). When an athena checkout is present, the real plugin's tool and hook
// are run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { keepExpeditionJob } from './expedition-kept-jobs'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-34aa'
const COLLEAGUE = { email: 'colleague@example.invalid', name: 'Col League', username: 'colleague2' }

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexc-')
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
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates })
  standins.push(standin)

  return standin
}

async function start(
  standin: ExpeditionStandin,
  options: { checkModels?: boolean; config?: Record<string, unknown>; level?: 'full' | 'read' } = {}
) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: {
      ...options.config,
      expedition: { level: options.level ?? 'full', ...(options.config?.expedition as object | undefined) }
    }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

const stops = (standin: ExpeditionStandin) => standin.requests.filter(request => request.path.endsWith(':stop'))

/** A job of the user's in the first project, with a running run; `athena`: its id is kept, as Submit keeps it. */
function seed(standin: ExpeditionStandin, athena: boolean) {
  const projectId = standin.projectList()[0]!.id
  const job = standin.addJob(projectId, { name: athena ? 'Athena job' : 'Mine', script: 'scripts/hello.py' })
  const run = standin.startRun(job.id)

  standin.advanceRun(run.id, 'ENGINE_RUNNING')

  if (athena) {
    keepExpeditionJob(athenaDir, { id: job.id, keptAt: new Date().toISOString(), output: 'none', projectId })
  }

  return { job, projectId, run, target: { job_id: job.id, project_id: projectId, run_id: run.id } }
}

describe('`cancel` over the socket, against the stand-in', () => {
  test('a run of a job Athena created stops; `cancel_ask` says it is Athena`s, so no card', async () => {
    const standin = await standinWith()
    const { run, target } = seed(standin, true)
    const app = await start(standin)

    expect((await app.ask('cancel_ask', { chat: 'chat-1', ...target }))!.result).toEqual({ athena: true })
    // The hook's question asks nothing of the workbench.
    expect(standin.requests.filter(request => !request.path.endsWith('validate_key'))).toEqual([])

    expect((await app.ask('cancel', { chat: 'chat-1', ...target }))!.result).toEqual({
      ...target,
      athena: true,
      state: 'stopped',
      status: 'stopped'
    })
    expect(standin.run(run.id)!.status).toBe('ENGINE_STOPPED')
    expect(stops(standin).map(request => [request.method, request.body])).toEqual([['POST', '{}']])
    // Athena never deletes a job or a run.
    expect(standin.requests.filter(request => request.method === 'DELETE')).toEqual([])
    expect(standin.job(target.job_id)).toBeDefined()
  })

  test('another run of the user`s: `cancel_ask` says it is not Athena`s (a card first); main stops it', async () => {
    const standin = await standinWith()
    const { run, target } = seed(standin, false)
    const app = await start(standin)

    expect(
      (await app.ask('cancel_ask', { chat: 'chat-1', job_id: target.job_id, project_id: target.project_id }))!.result
    ).toEqual({ athena: false })
    expect((await app.ask('cancel', { chat: 'chat-1', ...target }))!.result).toMatchObject({
      athena: false,
      status: 'stopped'
    })
    expect(standin.run(run.id)!.status).toBe('ENGINE_STOPPED')
  })

  test('another user`s run is refused and recorded; nothing is stopped', async () => {
    const standin = await standinWith()
    const { job, projectId } = seed(standin, true)
    const theirs = standin.startRun(job.id, {}, COLLEAGUE)
    const theirJob = standin.addJob(projectId, { name: 'Their job', script: 'x.py' }, COLLEAGUE)
    const theirOwn = standin.startRun(theirJob.id, {}, COLLEAGUE)
    const app = await start(standin)

    for (const [jobId, runId] of [
      [job.id, theirs.id],
      [theirJob.id, theirOwn.id]
    ] as const) {
      expect(
        (await app.ask('cancel', { chat: 'chat-1', job_id: jobId, project_id: projectId, run_id: runId }))!.result
      ).toEqual({ code: 'other_user', job_id: jobId, project_id: projectId, run_id: runId, status: 'refused' })
    }

    expect(stops(standin)).toEqual([])
    expect(standin.run(theirs.id)!.status).toBe('ENGINE_SCHEDULING')

    const recorded = decisions().filter(entry => entry.id === 'expedition_cancel')

    expect(recorded.map(entry => [entry.surface, entry.target])).toEqual([['expedition', 'other_user:run']])
    expect(JSON.stringify(recorded)).not.toMatch(/colleague|Their job/)
  })

  test('a run that ended is not stopped; a run or a job the workbench does not have is not found', async () => {
    const standin = await standinWith()
    const { run, target } = seed(standin, false)
    const app = await start(standin)

    standin.finishRun(run.id, 'ENGINE_FAILED')
    expect((await app.ask('cancel', { chat: 'chat-1', ...target }))!.result).toEqual({
      ...target,
      state: 'failed',
      status: 'already_ended'
    })
    expect((await app.ask('cancel', { chat: 'chat-1', ...target, run_id: 'nosuchrun0000' }))!.result).toEqual({
      status: 'not_found'
    })
    expect(stops(standin)).toEqual([])
  })

  test('arguments that do not name a run are refused before anything is sent', async () => {
    const standin = await standinWith()
    const { target } = seed(standin, false)
    const app = await start(standin)
    const before = standin.requests.length

    for (const args of [
      { ...target, run_id: '../x' },
      { ...target, job_id: undefined },
      { ...target, project_id: 'a/b' },
      { ...target, extra: 1 },
      { job_id: target.job_id, project_id: target.project_id }
    ]) {
      expect(await app.ask('cancel', args), JSON.stringify(args)).toMatchObject({ error: 'bad_request' })
    }

    expect(standin.requests.slice(before)).toEqual([])
  })

  test('at level `read` the tool is refused in main, and recorded; its hook`s question too, not recorded', async () => {
    const standin = await standinWith()
    const { run, target } = seed(standin, true)
    const app = await start(standin, { level: 'read' })

    expect(await app.ask('cancel', { chat: 'chat-1', ...target })).toMatchObject({ error: 'level_not_allowed' })
    expect(await app.ask('cancel_ask', { chat: 'chat-1', ...target })).toMatchObject({ error: 'level_not_allowed' })
    expect(standin.run(run.id)!.status).toBe('ENGINE_RUNNING')
    expect(stops(standin)).toEqual([])
    expect(decisions().map(entry => [entry.id, entry.target])).toEqual([
      ['expedition_cancel', 'level_not_allowed:cancel']
    ])
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_cancel` and its
// `pre_tool_call` hook, called as hermes calls them, against the socket of this build. The hook's card is what hermes
// would show; the test reads it in place of the user.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def expedition_cancel')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

// Prints the hook's answer (a card, a block, or null), then the tool's answer when the hook let the call through, or
// when the hook asked for a card and the test approves it as the user would (`argv[5]` is `approve`), as hermes runs it.
const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args, approve = sys.argv[3], json.loads(sys.argv[4]), sys.argv[5] == "approve"',
  'hook = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", api_request_id="r1")',
  'go = hook is None or (approve and hook.get("action") == "approve")',
  'ran = json.loads(getattr(tools, tool)(args, session_id="chat-1")) if go else None',
  'print(json.dumps({"hook": hook, "ran": ran}))'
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

  const tool = (
    name: string,
    args: Record<string, unknown>,
    approve = false
  ): Promise<{ hook: null | Record<string, unknown>; ran: null | Record<string, unknown> }> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        [
          '-I',
          '-B',
          '-c',
          HERMES_CALL,
          pluginSource,
          GATEWAY_URL,
          name,
          JSON.stringify(args),
          approve ? 'approve' : 'reject'
        ],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as never))
      )
    })

  const allowed = {
    expedition: { allowed_models: ['gpt-6-luna'] },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('`expedition_cancel`: Athena`s run stops with no card; another of the user`s shows the card; another user`s is refused', async () => {
    const standin = await standinWith()
    const athenas = seed(standin, true)
    const mine = seed(standin, false)
    const theirs = standin.startRun(mine.job.id, {}, COLLEAGUE)

    await start(standin, { checkModels: true, config: allowed })

    // Athena's: no card, stopped.
    const quiet = await tool('expedition_cancel', athenas.target)

    expect(quiet.hook).toBeNull()
    expect(quiet.ran).toMatchObject({ athena: true, run_id: athenas.run.id, status: 'stopped' })
    expect(standin.run(athenas.run.id)!.status).toBe('ENGINE_STOPPED')

    // The user's own other run: the card first, which names the run; nothing stopped until it is approved.
    const carded = await tool('expedition_cancel', mine.target)

    expect(carded.hook).toMatchObject({ action: 'approve', rule_key: `expedition:cancel:${mine.run.id}` })
    expect(String(carded.hook!.message)).toContain(mine.run.id)
    expect(carded.ran).toBeNull()
    expect(standin.run(mine.run.id)!.status).toBe('ENGINE_RUNNING')

    // The card approved, as the user would: then it stops.
    const approved = await tool('expedition_cancel', mine.target, true)

    expect(approved.ran).toMatchObject({ athena: false, status: 'stopped' })
    expect(standin.run(mine.run.id)!.status).toBe('ENGINE_STOPPED')

    // Another user's run of the user's job: the hook shows the card; approved as a user would, main still refuses.
    const refused = await tool('expedition_cancel', { ...mine.target, run_id: theirs.id }, true)

    expect(refused.hook).toMatchObject({ action: 'approve' })
    expect(refused.ran).toMatchObject({ code: 'other_user', status: 'refused' })
    expect(standin.run(theirs.id)!.status).toBe('ENGINE_SCHEDULING')
    expect(JSON.stringify([quiet, carded, refused])).not.toContain(KEY)
  })
})
