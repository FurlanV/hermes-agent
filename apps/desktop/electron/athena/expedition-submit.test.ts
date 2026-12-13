// F28 slice 30: `expedition_submit`, a new job and its first run (expedition-submit.ts). The agent proposes a script in
// the session's project and the job's values; main checks the script and the fields, reads what the dialog offers
// from the workbench, and asks the Athena window; only the window's Submit over IPC creates the job, with the values
// the user approved, from a short list of fields, then starts its run and keeps its id.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts, which installs the sessions
// and the job dialogs over the same `Expedition` and window), and the workbench is the stand-in on loopback
// (expedition-standin.ts). When an athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_CALLS } from './expedition-http'
import { EXPEDITION_JOBS_FILE, readExpeditionKeptJobs } from './expedition-kept-jobs'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_JOB_REQUEST_FIELDS, EXPEDITION_SUBMIT_LATER, expeditionJobRequestBody } from './expedition-submit'
import {
  checkExpeditionJobValues,
  EXPEDITION_SUBMIT_CHANNELS,
  type ExpeditionJobValues,
  expeditionJobWithin,
  type ExpeditionSubmitRequest
} from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-30aa'
const PYTHON = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5'
const R = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-r4.4-standard:2025.09.1-b5'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexs-')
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

interface Start {
  checkModels?: boolean
  config?: Record<string, unknown>
  hasWindow?: boolean
  level?: 'full' | 'read'
  waitMs?: number
}

async function start(standin: ExpeditionStandin, options: Start = {}) {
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
    hasWindow: options.hasWindow,
    sessionTimings: { waitMs: 5000 },
    submitTimings: { waitMs: options.waitMs ?? 5000 }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

type App = Awaited<ReturnType<typeof start>>

const lastPush = <T>(app: App, channel: string): T[] =>
  (app.sent.filter(([sent]) => sent === channel).at(-1)?.[1] as T[] | undefined) ?? []

/** The job requests the window was last told of. */
const shown = (app: App) => lastPush<ExpeditionSubmitRequest>(app, EXPEDITION_SUBMIT_CHANNELS.changed)

/** Accept a session for `chat` in a project, through the session dialog, with the largest job `largest`. */
async function acceptSession(
  app: App,
  projectId: string,
  largest: { cpu: number; gpu?: number; memory: number; runtime?: null | string } = { cpu: 4, memory: 16 },
  chat = 'chat-1'
) {
  const answer = app.ask('session', { chat, project_id: projectId, ...largest })

  await vi.waitFor(() =>
    expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed).length).toBe(1)
  )

  const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

  app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
  expect((await answer)!.result).toMatchObject({ status: 'accepted' })
}

/** Propose a job over the socket, wait for its dialog, and hand back the open request and the pending answer. */
async function propose(app: App, args: Record<string, unknown>) {
  const before = shown(app).length
  const answer = app.ask('submit', { chat: 'chat-1', reason: 'Counts the rows of last month.', ...args })

  await vi.waitFor(() => expect(shown(app).length).toBeGreaterThan(before))

  return { answer, request: shown(app).at(-1)! }
}

const submit = (app: App, request: ExpeditionSubmitRequest, values: object, dontAskAgain = false) =>
  app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'submit', dontAskAgain, id: request.id, values })

const posts = (standin: ExpeditionStandin) => standin.requests.filter(request => request.method !== 'GET')

const created = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => request.method === 'POST' && request.path.endsWith('/jobs'))

/** The project with a script, its id. */
function pipelines(standin: ExpeditionStandin): string {
  return standin.projectList()[0]!.id
}

describe('the rules of a job', () => {
  test('the values: a name, positive sizes, whole GPUs, a runtime the workbench offers, minutes of timeout', () => {
    const options = { gpuProfiles: [{ label: 'A10', maxGpu: 1 }], runtimes: [{ id: PYTHON, label: 'Python' }] }

    const good = {
      arguments: '--month 2026-11',
      cpu: 2,
      gpu: 1,
      memory: 8,
      name: 'Counts',
      runtime: PYTHON,
      timeout: 30
    }

    expect(checkExpeditionJobValues(good, options)).toEqual({ values: good })
    expect(checkExpeditionJobValues({ ...good, timeout: '' }, options)).toEqual({ values: { ...good, timeout: null } })
    expect(checkExpeditionJobValues({ ...good, gpu: 2, name: '', runtime: R, timeout: 1.5 }, options)).toEqual({
      problems: { gpu: 'too_large', name: 'required', runtime: 'not_listed', timeout: 'invalid' }
    })
    expect(checkExpeditionJobValues({ ...good, runtime: null }, options)).toEqual({ problems: { runtime: 'required' } })
    // Where the workbench offers no runtime, none is needed.
    expect(checkExpeditionJobValues({ ...good, gpu: 0, runtime: null }, { gpuProfiles: [], runtimes: [] })).toEqual({
      values: { ...good, gpu: 0, runtime: null }
    })
    expect(checkExpeditionJobValues({ ...good, arguments: 'a\nb', cpu: 0, memory: -1 }, options)).toEqual({
      problems: { arguments: 'invalid', cpu: 'invalid', memory: 'invalid' }
    })
  })

  test('"Do not ask again" covers a job no larger, with no longer a timeout and the same runtime', () => {
    const allowed: ExpeditionJobValues = {
      arguments: '',
      cpu: 2,
      gpu: 0,
      memory: 8,
      name: 'a',
      runtime: PYTHON,
      timeout: 60
    }

    expect(expeditionJobWithin({ ...allowed, cpu: 1, name: 'other', timeout: 30 }, allowed)).toBe(true)
    expect(expeditionJobWithin({ ...allowed, memory: 16 }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, gpu: 1 }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, timeout: null }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, runtime: R }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, timeout: null }, { ...allowed, timeout: null })).toBe(true)
  })

  test('the request is built from the short list of fields, the same list the closed list holds', () => {
    expect([...EXPEDITION_JOB_REQUEST_FIELDS]).toEqual([...EXPEDITION_CALLS.createJob.fields])

    const body = expeditionJobRequestBody('scripts/count.py', {
      arguments: '--month 2026-11',
      cpu: 2,
      gpu: 0,
      memory: 8,
      name: 'Counts',
      runtime: PYTHON,
      timeout: 30
    })

    expect(body).toEqual({
      arguments: '--month 2026-11',
      cpu: 2,
      memory: 8,
      name: 'Counts',
      nvidia_gpu: 0,
      runtime_identifier: PYTHON,
      script: 'scripts/count.py',
      timeout: 1800
    })
    expect(Object.keys(body).every(field => (EXPEDITION_JOB_REQUEST_FIELDS as readonly string[]).includes(field))).toBe(
      true
    )
  })
})

describe('`submit` over the socket, against the stand-in', () => {
  test('no job exists until Submit; the job has the values the user approved, its run starts and its id is kept', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, {
      arguments: '--month 2026-10',
      cpu: 1,
      memory: 2,
      name: 'Agent name',
      script: 'scripts/hello.py'
    })

    // The dialog: the script, the reason, the agent's values, the session's largest job, the workbench's own choices.
    expect(request).toMatchObject({
      projectId,
      projectName: 'Pipelines',
      reason: 'Counts the rows of last month.',
      script: 'scripts/hello.py',
      session: { cpu: 4, gpu: 0, memory: 16 },
      values: { arguments: '--month 2026-10', cpu: 1, gpu: 0, memory: 2, name: 'Agent name', runtime: PYTHON }
    })
    expect(request.options.cpuProfiles).toEqual(standin.cpuProfiles.map(({ cpu, memory }) => ({ cpu, memory })))
    expect(request.options.runtimes.map(runtime => runtime.id)).toEqual(standin.runtimes.map(r => r.image_identifier))
    expect(request.options.gpuProfiles).toEqual([{ label: 'NVIDIA-A10', maxGpu: 1 }])

    // Nothing is created while the dialog waits.
    expect(standin.jobList()).toEqual([])
    expect(posts(standin).filter(r => !r.path.endsWith('validate_key'))).toEqual([])

    const approved = { ...request.values, arguments: '--month 2026-11', cpu: 2, memory: 8, name: 'Monthly counts' }

    expect(submit(app, request, approved)).toEqual({ ok: true })

    const result = (await answer)!.result as Record<string, unknown>

    expect(result).toMatchObject({
      asked: true,
      changed: ['name', 'cpu', 'memory', 'arguments'],
      project_id: projectId,
      script: 'scripts/hello.py',
      status: 'submitted',
      values: { arguments: '--month 2026-11', cpu: 2, memory: 8, name: 'Monthly counts' }
    })

    const [job] = standin.jobList()

    expect(job).toMatchObject({
      arguments: '--month 2026-11',
      cpu: 2,
      memory: 8,
      name: 'Monthly counts',
      runtime_identifier: PYTHON,
      // Slice 46: on a Python runtime the job runs Athena's wrapper, which runs the user's script.
      script: expect.stringMatching(/^\.athena\/runs\/[^/]+\/athena-run\.py$/)
    })
    expect(result).toMatchObject({ output: 'kept', wrapper: job!.script })
    expect(result.job_id).toBe(job!.id)
    expect(standin.runList(job!.id).map(run => run.id)).toEqual([result.run_id])

    // The request held the listed fields and nothing else; the run's body was empty.
    const [create] = created(standin)

    expect(Object.keys(JSON.parse(create!.body!) as object).sort()).toEqual(
      ['arguments', 'cpu', 'memory', 'name', 'nvidia_gpu', 'runtime_identifier', 'script'].sort()
    )
    expect(standin.requests.find(r => r.method === 'POST' && r.path.endsWith('/runs'))!.body).toBe('{}')

    // The id is kept, readable by the user only; `expedition_jobs` marks the job as Athena's.
    expect(readExpeditionKeptJobs(athenaDir)).toMatchObject([{ id: job!.id, projectId }])

    if (posix) {
      expect(statSync(path.join(athenaDir, EXPEDITION_JOBS_FILE)).mode & 0o777).toBe(0o600)
    }

    const listed = (await app.ask('jobs', { chat: 'chat-1', project_id: projectId }))!.result as {
      jobs: { athena: boolean; id: string }[]
    }

    expect(listed.jobs.find(entry => entry.id === job!.id)).toMatchObject({ athena: true })
    expect(JSON.stringify([app.sent, app.log, result])).not.toContain(KEY)
  })

  test('a script outside the project, in `.athena`, or that is not a file is refused before any dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    standin.writeFile(projectId, '.athena/runs/x/athena-run.py', 'print(1)\n')
    await acceptSession(app, projectId)

    for (const [script, problem] of [
      ['../other/run.py', 'outside_project'],
      ['/etc/passwd', 'outside_project'],
      ['~/run.py', 'outside_project'],
      ['.athena/runs/x/athena-run.py', 'athena_folder'],
      ['scripts/missing.py', 'not_a_file'],
      ['scripts', 'not_a_file']
    ]) {
      expect((await app.ask('submit', { chat: 'chat-1', reason: 'r', script }))!.result, script).toMatchObject({
        problem,
        status: 'script_refused'
      })
    }

    expect(shown(app)).toEqual([])
    expect(created(standin)).toEqual([])
  })

  test('a proposal that names run_as, a recipient, an attachment or environment variables is refused; no dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId)

    const sentBefore = standin.requests.length

    for (const extra of [
      { run_as: 7 },
      { recipients: ['boss@example.invalid'] },
      { attachments: ['report.csv'] },
      { environment: { DB_PASSWORD: 'x' } },
      { kernel: 'python3', run_as: 1 },
      // Not even the window's own words: the socket has no way to approve a job.
      { action: 'submit', id: 'abc' },
      { dontAskAgain: true }
    ]) {
      const result = (await app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'scripts/hello.py', ...extra }))!
        .result as { fields: string[]; status: string }

      expect(result.status, JSON.stringify(extra)).toBe('fields_refused')
      expect(result.fields.sort()).toEqual(Object.keys(extra).sort())
    }

    // The names later slices take are told so, and nothing is done.
    for (const name of EXPEDITION_SUBMIT_LATER) {
      expect(
        (await app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'scripts/hello.py', [name]: 'x' }))!.result
      ).toEqual({ fields: [name], status: 'not_offered' })
    }

    expect(shown(app)).toEqual([])
    expect(standin.requests.slice(sentBefore)).toEqual([])
  })

  test('a proposal larger than the session`s largest job, or with values that are not, is refused; no dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 2, memory: 8, runtime: PYTHON })

    expect(
      (await app.ask('submit', { chat: 'chat-1', cpu: 4, memory: 16, reason: 'r', script: 'scripts/hello.py' }))!.result
    ).toEqual({ problems: { cpu: 'over_session', memory: 'over_session' }, status: 'invalid' })
    expect(
      (await app.ask('submit', { chat: 'chat-1', reason: '', runtime: 'nope', script: 'scripts/hello.py' }))!.result
    ).toEqual({ problems: { reason: 'required', runtime: 'not_listed' }, status: 'invalid' })
    expect(
      (await app.ask('submit', { chat: 'chat-1', name: `has ${KEY}`, reason: 'r', script: 'scripts/hello.py' }))!.result
    ).toEqual({ problems: { name: 'invalid' }, status: 'invalid' })
    expect(
      await app.ask('submit', { chat: 'chat-1', cpu: [2], reason: 'r', script: 'scripts/hello.py' })
    ).toMatchObject({ error: 'bad_request' })
    expect(shown(app)).toEqual([])
    expect(created(standin)).toEqual([])
  })

  test('Decline, a closed dialog, the pause and no answer in time create nothing', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin, { waitMs: 400 })

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const declined = await propose(app, { script: 'scripts/hello.py' })

    expect(app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: declined.request.id })).toEqual({
      ok: true
    })
    expect((await declined.answer)!.result).toEqual({ status: 'declined' })

    // No answer in time: closed, and nothing is created.
    const late = app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'scripts/hello.py' })

    expect((await late)!.result).toEqual({ status: 'timed_out' })
    expect(shown(app)).toEqual([])
    expect(created(standin)).toEqual([])
  })

  test('pausing Expedition access closes the dialog; a Submit after it is gone', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, { script: 'scripts/hello.py' })

    // The socket answers the request under way `paused` at once (slice 16), and the dialog closes.
    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })
    expect(await answer).toMatchObject({ error: 'paused' })
    expect(shown(app)).toEqual([])
    expect(submit(app, request, request.values)).toEqual({ ok: false, reason: 'gone' })
    expect(created(standin)).toEqual([])
  })

  test('"Do not ask again": a smaller job goes with no dialog; a larger one, or another runtime, still asks', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const first = await propose(app, { cpu: 2, memory: 8, script: 'scripts/hello.py' })

    submit(app, first.request, first.request.values, true)
    expect((await first.answer)!.result).toMatchObject({ asked: true, status: 'submitted' })

    const quiet = (await app.ask('submit', {
      chat: 'chat-1',
      cpu: 1,
      memory: 2,
      reason: 'Again, smaller.',
      script: 'scripts/hello.py'
    }))!.result

    expect(quiet).toMatchObject({ asked: false, status: 'submitted', values: { cpu: 1, memory: 2 } })
    expect(standin.jobList()).toHaveLength(2)

    const larger = await propose(app, { cpu: 4, memory: 16, script: 'scripts/hello.py' })

    expect(larger.request.values).toMatchObject({ cpu: 4, memory: 16 })
    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: larger.request.id })
    await larger.answer

    const otherRuntime = await propose(app, { cpu: 1, memory: 2, runtime: R, script: 'scripts/hello.py' })

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: otherRuntime.request.id })
    await otherRuntime.answer

    // Removing the key forgets it: the next job asks again.
    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const again = await propose(app, { cpu: 1, memory: 2, script: 'scripts/hello.py' })

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: again.request.id })
    expect((await again.answer)!.result).toEqual({ status: 'declined' })
    expect(standin.jobList()).toHaveLength(2)
  })

  test('a Submit with values main refuses keeps the dialog open; another window`s answer finds it gone', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, { script: 'scripts/hello.py' })

    expect(submit(app, request, { ...request.values, name: '', runtime: 'not-offered' })).toEqual({
      ok: false,
      problems: { name: 'required', runtime: 'not_listed' }
    })
    expect(submit(app, request, { ...request.values, arguments: `--key ${KEY}` })).toEqual({
      ok: false,
      problems: { arguments: 'invalid' }
    })
    expect(shown(app)).toHaveLength(1)
    expect(submit(app, request, request.values)).toEqual({ ok: true })
    expect(submit(app, request, request.values)).toEqual({ ok: false, reason: 'gone' })
    expect((await answer)!.result).toMatchObject({ status: 'submitted' })
    expect(standin.jobList()).toHaveLength(1)
  })

  test('with no session, in a read-only project, or at level `read`, nothing is shown or created', async () => {
    const standin = await standinWith()
    const [, shared] = standin.projectList()
    const app = await start(standin)

    expect((await app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'x.py' }))!.result).toEqual({
      status: 'session_required'
    })

    await acceptSession(app, shared!.id)
    expect((await app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'results/summary.csv' }))!.result).toEqual({
      permission: 'read',
      status: 'session_read_only'
    })
    app.quit()

    const reader = await start(standin, { level: 'read' })

    expect(await reader.ask('submit', { chat: 'chat-1', reason: 'r', script: 'scripts/hello.py' })).toMatchObject({
      error: 'level_not_allowed'
    })
    expect(() => reader.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: 'x' })).toThrow()
    expect(reader.invoke(EXPEDITION_SUBMIT_CHANNELS.pending)).toEqual([])
    expect(created(standin)).toEqual([])
  })

  test('no socket message approves a job: the window`s channel is not an operation', async () => {
    const standin = await standinWith()
    const app = await start(standin)

    for (const op of ['answer', 'submit_answer', 'approve', EXPEDITION_SUBMIT_CHANNELS.answer]) {
      expect(await app.ask(op, { action: 'submit', id: 'x' }), op).toMatchObject({ error: 'unknown_op' })
    }
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_submit`, called
// as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build. The tool
// waits in Python while the window answers.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def expedition_submit')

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

  const allowed = {
    expedition: { allowed_models: ['gpt-6-luna'] },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('`expedition_submit` creates nothing until the window`s Submit, then states the job and its run', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin, { checkModels: true, config: allowed, waitMs: 10_000 })

    // The session through the plugin's own tool, accepted in the window.
    const session = tool('expedition_session', { cpu: 4, memory: 16, project_id: projectId, runtime: PYTHON })

    await vi.waitFor(
      () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
      { timeout: 10_000 }
    )

    const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
    expect(await session).toMatchObject({ status: 'accepted' })

    const proposed = tool('expedition_submit', {
      cpu: 1,
      memory: 2,
      name: 'Hello',
      reason: 'Says hello, to try the workbench.',
      script: 'scripts/hello.py'
    })

    await vi.waitFor(() => expect(shown(app)).toHaveLength(1), { timeout: 10_000 })
    expect(standin.jobList()).toEqual([])

    const request = shown(app)[0]!

    submit(app, request, { ...request.values, cpu: 2, memory: 8 })

    const answer = await proposed

    expect(answer).toMatchObject({ status: 'submitted', values: { cpu: 2, memory: 8, name: 'Hello' } })
    expect(answer.message).toMatch(/changed cpu, memory/)
    expect(standin.jobList()).toHaveLength(1)

    // Fields off the list are refused by the plugin's schema check before the Desktop is asked, and by the Desktop.
    const refused = await tool('expedition_submit', { reason: 'r', run_as: 3, script: 'scripts/hello.py' })

    expect(refused).toMatchObject({ status: 'fields_refused' })
    expect(standin.jobList()).toHaveLength(1)
    expect(JSON.stringify(answer)).not.toContain(KEY)
  })
})
