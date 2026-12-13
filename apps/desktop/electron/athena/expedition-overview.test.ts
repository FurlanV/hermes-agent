// F28 slice 29: `expedition_jobs` with no project, the overview across the user's projects (expedition-overview.ts).
// One call to `GET /api/v2/jobs`, the latest runs of the jobs shown within a cap, kept a minute so the agent and the
// window share one read; the answer says what was cut and how old it is.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts) and the workbench is the
// stand-in on loopback (expedition-standin.ts). When an athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { keepExpeditionJob } from './expedition-kept-jobs'
import {
  EXPEDITION_OVERVIEW_KEEP_MS,
  EXPEDITION_OVERVIEW_MAX_JOBS,
  EXPEDITION_OVERVIEW_PAGE,
  EXPEDITION_OVERVIEW_RUNS,
  EXPEDITION_OVERVIEW_WITH_RUNS,
  ExpeditionOverview,
  installAthenaExpeditionOverview
} from './expedition-overview'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-29aa'
const SECRET_VALUE = 'hunter2-a-value-that-must-never-leave'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexo-')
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

async function standinWith(pageSize?: number): Promise<ExpeditionStandin> {
  let clock = Date.parse('2026-12-13T02:00:00Z')

  const standin = await startExpeditionStandin({
    key: KEY,
    now: () => (clock += 1000),
    ...(pageSize ? { pageSize } : {}),
    tls: certificates
  })

  standins.push(standin)

  return standin
}

interface Start {
  checkModels?: boolean
  config?: Record<string, unknown>
  /** The overview's clock, for the keep time. */
  now?: () => number
}

async function startApp(standin: ExpeditionStandin, options: Start = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: { ...options.config, expedition: { level: 'read', ...(options.config?.expedition as object | undefined) } },
    // As main holds it (installAthenaExpeditionOverview), or with a test clock.
    overview: expedition =>
      options.now
        ? new ExpeditionOverview(expedition, { athenaDir, now: options.now })
        : installAthenaExpeditionOverview({ athenaDir, expedition })
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

/** Two projects, each with a job and runs: one failed for want of memory, one ran well; a scheduled job. */
function seed(standin: ExpeditionStandin) {
  const [pipelines, shared] = standin.projectList()

  const nightly = standin.addJob(pipelines!.id, {
    environment: { DB_PASSWORD: SECRET_VALUE },
    name: 'Nightly counts',
    schedule: '0 2 * * *',
    script: 'scripts/count.py',
    timezone: 'America/Toronto'
  })

  const oom = standin.startRun(nightly.id)

  standin.finishRun(oom.id, 'ENGINE_FAILED', { failureReason: 'OOMKilled: the container exceeded its memory limit' })

  const summary = standin.addJob(shared!.id, { name: 'Monthly summary', script: 'summary.py' })
  const ok = standin.startRun(summary.id)

  standin.finishRun(ok.id, 'ENGINE_SUCCEEDED')

  return { nightly, ok, oom, pipelines: pipelines!, shared: shared!, summary }
}

type App = Awaited<ReturnType<typeof startApp>>

const overview = async (app: App, args: Record<string, unknown> = {}) =>
  (await app.ask('jobs', { chat: 'chat-1', ...args }))!.result as Record<string, unknown>

const workbenchCalls = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => !request.path.endsWith('validate_key'))

describe('the overview across projects: one call for the jobs', () => {
  test('with no project the agent gets runs of more than one project from one tool call', async () => {
    const standin = await standinWith()
    const { nightly, oom, ok, pipelines, shared, summary } = seed(standin)
    const app = await startApp(standin)
    const before = workbenchCalls(standin).length

    const answer = await overview(app)

    expect(answer).toMatchObject({
      age_seconds: 0,
      left_out: [],
      more_jobs: false,
      runs_not_read: [],
      status: 'overview',
      summary: { failed: 1, running: 0, scheduled: 1, succeeded: 1 },
      truncated: false
    })
    expect(typeof answer.read_at).toBe('string')
    expect(answer.projects).toEqual([
      { id: shared.id, jobs: 1, name: 'Shared results' },
      { id: pipelines.id, jobs: 1, name: 'Pipelines' }
    ])

    const jobs = answer.jobs as Record<string, unknown>[]

    expect(jobs.map(job => [job.project_id, job.id])).toEqual([
      [shared.id, summary.id],
      [pipelines.id, nightly.id]
    ])
    expect(jobs[1]).toMatchObject({
      athena: false,
      environment: ['DB_PASSWORD'],
      project_name: 'Pipelines',
      runs: [{ failure: { kind: 'out_of_memory' }, id: oom.id, state: 'failed' }],
      schedule: { cron: '0 2 * * *', timezone: 'America/Toronto' }
    })
    expect(jobs[0]).toMatchObject({ runs: [{ id: ok.id, state: 'succeeded' }] })
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE)

    // The one call for the jobs, then the runs of each job shown, then the failure reasons: no walk of the projects.
    const calls = workbenchCalls(standin).slice(before)

    expect(calls.filter(call => call.path === '/api/v2/jobs')).toHaveLength(1)
    expect(calls.find(call => call.path === '/api/v2/jobs')!.query).toEqual({
      page_size: String(EXPEDITION_OVERVIEW_PAGE)
    })
    expect(calls.filter(call => call.path === '/api/v2/projects')).toEqual([])
    expect(calls.filter(call => /\/projects\/[^/]+\/jobs$/.test(call.path))).toEqual([])
    expect(calls.every(call => call.method === 'GET')).toBe(true)
  })

  test('a second call within the kept time sends nothing to the workbench and says how old the answer is', async () => {
    const standin = await standinWith()
    let clock = Date.parse('2026-12-13T03:00:00Z')

    seed(standin)

    const app = await startApp(standin, { now: () => clock })
    const first = await overview(app)
    const after = workbenchCalls(standin).length

    clock += 25_000

    const second = await overview(app)

    expect(workbenchCalls(standin)).toHaveLength(after)
    expect(second).toEqual({ ...first, age_seconds: 25 })

    // Past the kept time it reads again, once.
    clock += EXPEDITION_OVERVIEW_KEEP_MS

    const third = await overview(app)

    expect(workbenchCalls(standin).length).toBeGreaterThan(after)
    expect(
      workbenchCalls(standin)
        .slice(after)
        .filter(call => call.path === '/api/v2/jobs')
    ).toHaveLength(1)
    expect(third).toMatchObject({ age_seconds: 0, status: 'overview' })
  })

  test('reads that come together share one read; a job kept meanwhile is marked Athena`s in the kept answer', async () => {
    const standin = await standinWith()
    const { nightly, pipelines } = seed(standin)
    const app = await startApp(standin)

    const [one, two] = await Promise.all([overview(app), overview(app)])

    expect(one).toEqual(two)
    expect(workbenchCalls(standin).filter(call => call.path === '/api/v2/jobs')).toHaveLength(1)

    keepExpeditionJob(athenaDir, { id: nightly.id, keptAt: '2026-12-13T03:00:00Z', projectId: pipelines.id })

    const kept = (await overview(app)).jobs as Record<string, unknown>[]

    expect(kept.find(job => job.id === nightly.id)).toMatchObject({ athena: true })
    expect(workbenchCalls(standin).filter(call => call.path === '/api/v2/jobs')).toHaveLength(1)
  })

  test('a failure is the answer and is not kept; removing the key forgets what was kept', async () => {
    const standin = await standinWith()

    seed(standin)

    const app = await startApp(standin)

    standin.failWith(500)
    expect(await overview(app)).toEqual({ status: 'workbench_error' })
    standin.resetControls()
    expect(await overview(app)).toMatchObject({ status: 'overview' })

    const kept = workbenchCalls(standin).filter(call => call.path === '/api/v2/jobs').length

    app.invoke(EXPEDITION_CHANNELS.remove)
    expect(await overview(app)).toEqual({ status: 'no_key' })
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await overview(app)).toMatchObject({ status: 'overview' })
    expect(workbenchCalls(standin).filter(call => call.path === '/api/v2/jobs')).toHaveLength(kept + 1)
  })

  test('saving or replacing the key forgets what was kept: an answer read with the old key is not served', async () => {
    const standin = await standinWith()

    seed(standin)

    const app = await startApp(standin)
    const reads = () => workbenchCalls(standin).filter(call => call.path === '/api/v2/jobs').length

    expect(await overview(app)).toMatchObject({ age_seconds: 0, status: 'overview' })
    expect(await overview(app)).toMatchObject({ status: 'overview' })
    expect(reads()).toBe(1)

    // A key saved over the one there (Settings › Expedition's field): the next read asks the workbench again.
    expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })
    expect(await overview(app)).toMatchObject({ age_seconds: 0, status: 'overview' })
    expect(reads()).toBe(2)

    // A key typed into Test connection is saved once the workbench takes it: the same.
    expect(await app.invoke(EXPEDITION_CHANNELS.test, { key: KEY })).toMatchObject({ ok: true })
    expect(await overview(app)).toMatchObject({ age_seconds: 0, status: 'overview' })
    expect(reads()).toBe(3)
  })
})

describe('over the cap the answer says what was left out', () => {
  test('projects past the jobs shown are named, and so are shown projects whose runs were not read', async () => {
    const standin = await standinWith(500)

    const projects = Array.from({ length: EXPEDITION_OVERVIEW_MAX_JOBS + 2 }, (_unused, index) =>
      standin.addProject({ name: `Study ${String(index).padStart(2, '0')}` })
    )

    // One job each, the later projects' changed last; and a busy project with many jobs, changed first.
    const busy = standin.addProject({ name: 'Busy' })

    for (let index = 0; index < 10; index += 1) {
      standin.addJob(busy.id, { name: `Busy ${index}`, script: 'busy.py' })
    }

    for (const project of projects) {
      standin.startRun(standin.addJob(project.id, { name: `${project.name} job`, script: 'run.py' }).id)
    }

    const app = await startApp(standin)
    const answer = await overview(app)
    const jobs = answer.jobs as Record<string, unknown>[]

    expect(jobs).toHaveLength(EXPEDITION_OVERVIEW_MAX_JOBS)
    expect(answer.truncated).toBe(true)
    expect(answer.more_jobs).toBe(false)

    // Taken in turn across the projects: the busy project gets one job, as every other; the three projects whose
    // jobs changed first are left out, the busy one among them.
    const leftOut = (answer.left_out as { id: string; jobs: number; name: string }[]).map(project => project.name)

    expect(leftOut).toEqual(['Study 01', 'Study 00', 'Busy'])
    expect(new Set(jobs.map(job => job.project_id)).size).toBe(EXPEDITION_OVERVIEW_MAX_JOBS)

    // Runs were read for the first jobs only; the other projects shown say so.
    expect(jobs.filter(job => job.runs !== undefined)).toHaveLength(EXPEDITION_OVERVIEW_WITH_RUNS)
    expect(answer.runs_not_read as unknown[]).toHaveLength(EXPEDITION_OVERVIEW_MAX_JOBS - EXPEDITION_OVERVIEW_WITH_RUNS)

    for (const job of jobs) {
      expect((job.runs as unknown[] | undefined)?.length ?? 0).toBeLessThanOrEqual(EXPEDITION_OVERVIEW_RUNS)
    }

    // One call for the jobs, one for each job's runs: within the cap.
    const calls = workbenchCalls(standin)

    expect(calls.filter(call => call.path === '/api/v2/jobs')).toHaveLength(1)
    expect(calls.filter(call => call.path.endsWith('/runs'))).toHaveLength(EXPEDITION_OVERVIEW_WITH_RUNS)
  })

  test('more jobs than one page: the answer says the workbench has more', async () => {
    const standin = await standinWith()
    const [pipelines] = standin.projectList()

    for (let index = 0; index < EXPEDITION_OVERVIEW_PAGE + 1; index += 1) {
      standin.addJob(pipelines!.id, { name: `Job ${index}`, script: 'run.py' })
    }

    const app = await startApp(standin)
    const answer = await overview(app)

    expect(answer).toMatchObject({ more_jobs: true, truncated: true })
    expect(answer.jobs as unknown[]).toHaveLength(EXPEDITION_OVERVIEW_MAX_JOBS)
  })

  test('a job or a run with no project is not the overview: refused before anything is sent', async () => {
    const standin = await standinWith()
    const { nightly, oom } = seed(standin)
    const app = await startApp(standin)
    const before = workbenchCalls(standin).length

    for (const args of [{ job_id: nightly.id }, { job_id: nightly.id, run_id: oom.id }, { run_id: oom.id }]) {
      expect(await app.ask('jobs', { chat: 'chat-1', ...args }), JSON.stringify(args)).toMatchObject({
        error: 'bad_request'
      })
    }

    expect(workbenchCalls(standin)).toHaveLength(before)
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own `expedition_jobs`, called
// as hermes calls it (the route, the model rule's hook, then the tool), against the socket of this build.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def overview_answer')

const GATEWAY_URL = 'https://athena-app-01.internal.example/v1'

const HERMES_CALL = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from athena_expedition import tools',
  'tools.llm_request(api_request_id="r1", base_url=sys.argv[2], model="gpt-6-luna", session_id="chat-1")',
  'tool, args = sys.argv[3], json.loads(sys.argv[4])',
  'hook = tools.pre_tool_call(tool_name=tool, args=args, session_id="chat-1", api_request_id="r1")',
  'answer = None if hook else json.loads(getattr(tools, tool)(args, session_id="chat-1"))',
  'print(json.dumps({"answer": answer, "hook": hook}))'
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

  const tool = (name: string, args: Record<string, unknown>): Promise<{ answer: Record<string, unknown> | null }> =>
    new Promise((resolve, reject) => {
      execFile(
        athenaPython,
        ['-I', '-B', '-c', HERMES_CALL, pluginSource, GATEWAY_URL, name, JSON.stringify(args)],
        { env: { HERMES_HOME: path.join(home, 'hermes'), HOME: home, PATH: '/usr/bin:/bin' }, timeout: 20_000 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as { answer: Record<string, unknown> }))
      )
    })

  const allowed = {
    expedition: { allowed_models: ['gpt-6-luna'] },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('`expedition_jobs` with no project answers across projects in one call; a second sends nothing', async () => {
    const standin = await standinWith()
    const { pipelines, shared } = seed(standin)

    await startApp(standin, { checkModels: true, config: allowed })

    const answer = (await tool('expedition_jobs', {})).answer!

    expect(answer).toMatchObject({ status: 'overview', truncated: false })
    expect(new Set((answer.jobs as { project_id: string }[]).map(job => job.project_id))).toEqual(
      new Set([pipelines.id, shared.id])
    )
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE)
    expect(answer.message).toMatch(/2 project/)

    const sent = workbenchCalls(standin).length
    const again = (await tool('expedition_jobs', {})).answer!

    expect(again).toMatchObject({ status: 'overview' })
    expect(workbenchCalls(standin)).toHaveLength(sent)
  })
})
