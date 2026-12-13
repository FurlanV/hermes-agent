// F28 slice 28: the agent's `expedition_jobs` with a project (expedition-jobs.ts). It lists a project's jobs and
// their latest runs, one job, or one run; only the fields it names, environment variables by name only; a failed
// run's reason in a plain sentence for a known one and the workbench's words otherwise; Athena's jobs marked by their
// kept ids; a run of any other job has no output to read. Level `read`, no session.
//
// Main is installed as in the app on a throwaway Profile (expedition-socket.test-helper.ts) and the workbench is the
// stand-in on loopback (expedition-standin.ts), whose jobs and runs a test makes as someone would on the workbench.
// When an athena checkout is present, the real plugin's tool is run too.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  EXPEDITION_FAILURE_SENTENCES,
  EXPEDITION_RUN_OUTPUT_BYTES,
  EXPEDITION_RUN_STATES,
  expeditionEnvironmentNames,
  expeditionFailureOf,
  expeditionJobsOp,
  expeditionOutputTail,
  expeditionRunState
} from './expedition-jobs'
import { EXPEDITION_JOBS_FILE, keepExpeditionJob, readExpeditionKeptJobs } from './expedition-kept-jobs'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  ENGINE_STATUSES,
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_SCRUBBED, HpcScrubber } from './hpc-scrub'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-28aa'
const SECRET_VALUE = 'hunter2-a-value-that-must-never-leave'

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexj-')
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
  let clock = Date.parse('2026-12-13T02:00:00Z')
  const standin = await startExpeditionStandin({ key: KEY, now: () => (clock += 1000), tls: certificates })
  standins.push(standin)

  return standin
}

interface Start {
  checkModels?: boolean
  config?: Record<string, unknown>
  level?: 'full' | 'read'
}

async function startJobsApp(standin: ExpeditionStandin, options: Start = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: {
      ...options.config,
      expedition: { level: options.level ?? 'read', ...(options.config?.expedition as object | undefined) }
    }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

/** A project with a scheduled job, a job that runs after it, and some runs; ids by role. */
function seed(standin: ExpeditionStandin) {
  const [pipelines] = standin.projectList()
  const projectId = pipelines!.id

  const nightly = standin.addJob(projectId, {
    environment: { DB_PASSWORD: SECRET_VALUE, REGION: 'ca-central' },
    name: 'Nightly counts',
    recipients: [{ email: 'boss@example.invalid' }],
    schedule: '0 2 * * *',
    script: 'scripts/count.py',
    timezone: 'America/Toronto'
  })

  const report = standin.addJob(projectId, { name: 'Report', parent_job_id: nightly.id, script: 'scripts/report.py' })

  const ok = standin.startRun(nightly.id)

  standin.advanceRun(ok.id, 'ENGINE_RUNNING')
  standin.finishRun(ok.id, 'ENGINE_SUCCEEDED')

  const oom = standin.startRun(nightly.id)

  standin.advanceRun(oom.id, 'ENGINE_RUNNING')
  standin.finishRun(oom.id, 'ENGINE_FAILED', { failureReason: 'OOMKilled: the container exceeded its memory limit' })

  const running = standin.startRun(report.id)

  standin.advanceRun(running.id, 'ENGINE_RUNNING')

  return { nightly, oom, ok, projectId, report, running }
}

const jobs = (app: Awaited<ReturnType<typeof startJobsApp>>, args: Record<string, unknown>) =>
  app.ask('jobs', { chat: 'chat-1', ...args })

describe('the words of a run and of a failure', () => {
  test('each `EngineStatus` of the specification has its word; anything else is unknown', () => {
    expect(Object.keys(EXPEDITION_RUN_STATES).sort()).toEqual([...ENGINE_STATUSES].sort())
    expect(expeditionRunState('ENGINE_TIMEDOUT')).toBe('timed_out')
    expect(expeditionRunState('ENGINE_SUCCEEDED')).toBe('succeeded')
    expect(expeditionRunState('succeeded')).toBe('unknown')
    expect(expeditionRunState(undefined)).toBe('unknown')
    expect(expeditionRunState('__proto__')).toBe('unknown')
  })

  test('a known reason is a plain sentence, any other the workbench`s own words on one line', () => {
    for (const [reason, kind] of [
      ['OOMKilled', 'out_of_memory'],
      ['Container ran out of memory', 'out_of_memory'],
      ['pods "x" is forbidden: exceeded quota: user-quota, requested: cpu=4', 'quota'],
      ['Insufficient nvidia.com/gpu', 'quota'],
      ['runtime image docker.example/x:1 not found', 'runtime_not_found'],
      ['Back-off pulling image: ImagePullBackOff', 'runtime_not_found']
    ] as const) {
      expect(expeditionFailureOf(reason), reason).toEqual({ kind, sentence: EXPEDITION_FAILURE_SENTENCES[kind] })
    }

    expect(expeditionFailureOf('Engine exited\nwith status 3')).toEqual({
      kind: 'other',
      reason: 'Engine exited with status 3'
    })
    expect(expeditionFailureOf('x'.repeat(2000))).toMatchObject({ kind: 'other' })
    expect((expeditionFailureOf('x'.repeat(2000)) as { reason: string }).reason.length).toBeLessThanOrEqual(501)
    expect(expeditionFailureOf('')).toEqual({ kind: 'none' })
    expect(expeditionFailureOf(null)).toEqual({ kind: 'none' })
  })

  test('environment variables by name only, from the workbench`s JSON text', () => {
    expect(expeditionEnvironmentNames(JSON.stringify({ B: '1', A_KEY: SECRET_VALUE }))).toEqual(['A_KEY', 'B'])
    expect(expeditionEnvironmentNames('{}')).toEqual([])
    expect(expeditionEnvironmentNames('not json')).toEqual([])
    expect(expeditionEnvironmentNames('["A"]')).toEqual([])
    expect(expeditionEnvironmentNames(JSON.stringify({ 'bad name': 'x', 'a\nb': 'y', OK: 'z' }))).toEqual(['OK'])
  })

  test('the end of a run`s output is its last 16 KiB, on a whole character, with the key taken out first', () => {
    const scrubber = new HpcScrubber(() => KEY)
    const text = `${KEY} at the start\n${'é'.repeat(20_000)}\nKEY=${KEY}\nthe end\n`
    const tail = expeditionOutputTail(Buffer.from(text), scrubber)

    expect(tail.status).toBe('read')
    expect(tail.truncated).toBe(true)
    expect(tail.bytes).toBeLessThanOrEqual(EXPEDITION_RUN_OUTPUT_BYTES)
    expect(tail.content.endsWith(`KEY=${HPC_SCRUBBED}\nthe end\n`)).toBe(true)
    expect(tail.content).not.toContain(KEY)
    expect(tail.content.startsWith('é')).toBe(true)

    expect(expeditionOutputTail(Buffer.from('short\n'), scrubber)).toEqual({
      bytes: 6,
      content: 'short\n',
      status: 'read',
      truncated: false
    })
  })
})

describe('the ids of Athena`s jobs', () => {
  test('are kept in expedition-jobs.json, for the user only, newest first, an id per project', () => {
    expect(readExpeditionKeptJobs(athenaDir)).toEqual([])
    keepExpeditionJob(athenaDir, { id: 'job-1', keptAt: '2026-12-13T00:00:00Z', projectId: 'p1' })
    keepExpeditionJob(athenaDir, { id: 'job-2', keptAt: '2026-12-13T00:01:00Z', projectId: 'p1' })
    keepExpeditionJob(athenaDir, { id: 'job-1', keptAt: '2026-12-13T00:02:00Z', projectId: 'p1' })

    expect(readExpeditionKeptJobs(athenaDir).map(job => job.id)).toEqual(['job-1', 'job-2'])

    if (posix) {
      expect(statSync(path.join(athenaDir, EXPEDITION_JOBS_FILE)).mode & 0o777).toBe(0o600)
    }

    writeFileSync(path.join(athenaDir, EXPEDITION_JOBS_FILE), '{"v": 2, "jobs": [{"id": "x", "projectId": "p"}]}')
    expect(readExpeditionKeptJobs(athenaDir)).toEqual([])
  })
})

describe.skipIf(!posix)('`jobs` over the socket, against the stand-in', () => {
  test('lists the jobs and runs of a project with only the named fields, with no session, at level `read`', async () => {
    const standin = await standinWith()
    const { nightly, ok, oom, projectId, report, running } = seed(standin)
    const app = await startJobsApp(standin)

    const answer = (await jobs(app, { project_id: projectId }))!.result as Record<string, unknown>

    expect(answer).toMatchObject({ project_id: projectId, status: 'listed', truncated: false })

    const listed = answer.jobs as Record<string, unknown>[]
    const byId = Object.fromEntries(listed.map(job => [job.id, job]))

    expect(Object.keys(byId).sort()).toEqual([nightly.id, report.id].sort())
    expect(byId[nightly.id]).toEqual({
      athena: false,
      environment: ['DB_PASSWORD', 'REGION'],
      id: nightly.id,
      name: 'Nightly counts',
      runs: [
        {
          ended_at: expect.any(String),
          failure: { kind: 'out_of_memory', sentence: EXPEDITION_FAILURE_SENTENCES.out_of_memory },
          id: oom.id,
          started_at: expect.any(String),
          state: 'failed'
        },
        { ended_at: expect.any(String), id: ok.id, started_at: expect.any(String), state: 'succeeded' }
      ],
      runs_after: null,
      schedule: { cron: '0 2 * * *', timezone: 'America/Toronto' },
      script: 'scripts/count.py'
    })
    expect(byId[report.id]).toMatchObject({
      runs: [{ ended_at: null, id: running.id, state: 'running' }],
      runs_after: nightly.id,
      schedule: null
    })

    // No value of an environment variable, nobody mailed, and only reads were sent, none of them a session's.
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE)
    expect(JSON.stringify(answer)).not.toContain('ca-central')
    expect(JSON.stringify(answer)).not.toContain('boss@')
    expect(standin.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('validate_key'))).toEqual([])

    for (const sent of standin.requests.filter(r => !r.path.endsWith('validate_key'))) {
      expect(sent.path).toMatch(/^\/api\/v2\/(projects\/[^/]+\/jobs(\/[^/]+\/runs)?|workloads\/executions)$/)
    }
  })

  test('a job Athena created is marked, by its kept id in its project', async () => {
    const standin = await standinWith()
    const { nightly, projectId, report } = seed(standin)
    const app = await startJobsApp(standin)

    keepExpeditionJob(athenaDir, { id: nightly.id, keptAt: '2026-12-13T00:00:00Z', projectId })
    // The same id kept for another project marks nothing here.
    keepExpeditionJob(athenaDir, { id: report.id, keptAt: '2026-12-13T00:00:00Z', projectId: 'other-project' })

    const listed = ((await jobs(app, { project_id: projectId }))!.result as { jobs: { athena: boolean; id: string }[] })
      .jobs

    expect(Object.fromEntries(listed.map(job => [job.id, job.athena]))).toEqual({
      [nightly.id]: true,
      [report.id]: false
    })
  })

  test('a failed run says why: a known reason in a plain sentence, any other in the workbench`s words, the key out', async () => {
    const standin = await standinWith()
    const { nightly, projectId } = seed(standin)
    const app = await startJobsApp(standin)

    const ended = (status: 'ENGINE_FAILED' | 'ENGINE_TIMEDOUT', failureReason?: string) => {
      const run = standin.startRun(nightly.id)

      standin.finishRun(run.id, status, { failureReason })

      return run.id
    }

    const quota = ended('ENGINE_FAILED', 'exceeded quota: cpu')
    const runtime = ended('ENGINE_FAILED', 'runtime image not found')
    const other = ended('ENGINE_FAILED', `Script exited with code 3 (token ${KEY})`)
    const none = ended('ENGINE_FAILED')
    const late = ended('ENGINE_TIMEDOUT')

    const one = async (runId: string) =>
      (
        (await jobs(app, { job_id: nightly.id, project_id: projectId, run_id: runId }))!.result as {
          run: { failure: unknown }
        }
      ).run.failure

    expect(await one(quota)).toEqual({ kind: 'quota', sentence: EXPEDITION_FAILURE_SENTENCES.quota })
    expect(await one(runtime)).toEqual({
      kind: 'runtime_not_found',
      sentence: EXPEDITION_FAILURE_SENTENCES.runtime_not_found
    })
    expect(await one(other)).toEqual({ kind: 'other', reason: `Script exited with code 3 (token ${HPC_SCRUBBED})` })
    expect(await one(none)).toEqual({ kind: 'none' })
    expect(await one(late)).toEqual({ kind: 'timed_out', sentence: EXPEDITION_FAILURE_SENTENCES.timed_out })

    // One job with its runs: the failures are read in one go.
    const before = standin.requests.filter(r => r.path === '/api/v2/workloads/executions').length

    const job = (await jobs(app, { job_id: nightly.id, project_id: projectId }))!.result as {
      job: { runs: { failure?: unknown; id: string }[] }
      status: string
    }

    expect(job.status).toBe('job')
    expect(job.job.runs.map(run => run.id)).toContain(other)
    expect(standin.requests.filter(r => r.path === '/api/v2/workloads/executions').length - before).toBe(1)
    expect(JSON.stringify(job)).not.toContain(KEY)
  })

  test('a run Athena did not start has no output to read; one of Athena`s job has its output through the hook', async () => {
    const standin = await standinWith()
    const { nightly, ok, projectId } = seed(standin)
    const app = await startJobsApp(standin)

    expect((await jobs(app, { job_id: nightly.id, project_id: projectId, run_id: ok.id }))!.result).toMatchObject({
      job: { athena: false, id: nightly.id },
      output: { status: 'none', why: 'not_athena' },
      run: { id: ok.id, state: 'succeeded' },
      status: 'run'
    })

    keepExpeditionJob(athenaDir, { id: nightly.id, keptAt: '2026-12-13T00:00:00Z', projectId })

    // Slice 46's reader: a job of Athena's whose script is not its wrapper keeps no output Athena can read.
    expect((await jobs(app, { job_id: nightly.id, project_id: projectId, run_id: ok.id }))!.result).toMatchObject({
      job: { athena: true },
      output: { status: 'none', why: 'no_wrapper' }
    })

    // Slice 46's hook is asked only for a run of Athena's job, and what it reads is passed on.
    const asked: unknown[] = []

    const op = expeditionJobsOp(app.expedition, {
      athenaDir,
      output: async request => {
        asked.push(request)

        return expeditionOutputTail(Buffer.from(`done\nKEY=${KEY}\n`), app.expedition.scrubber())
      }
    })

    const call = { signal: new AbortController().signal }

    expect(await op.run({ job_id: nightly.id, project_id: projectId, run_id: ok.id }, call)).toMatchObject({
      output: { content: `done\nKEY=${HPC_SCRUBBED}\n`, status: 'read', truncated: false }
    })
    expect(asked).toEqual([
      {
        job: { id: nightly.id, script: 'scripts/count.py' },
        kept: { id: nightly.id, keptAt: '2026-12-13T00:00:00Z', projectId },
        projectId,
        run: { id: ok.id, state: 'succeeded' }
      }
    ])
  })

  test('a job or a run that is not there, or arguments that do not say, send nothing that changes anything', async () => {
    const standin = await standinWith()
    const { nightly, projectId } = seed(standin)
    const app = await startJobsApp(standin)

    expect((await jobs(app, { job_id: 'no-such-job', project_id: projectId }))!.result).toEqual({
      status: 'not_found'
    })
    expect((await jobs(app, { job_id: nightly.id, project_id: projectId, run_id: 'nosuchrun' }))!.result).toEqual({
      status: 'not_found'
    })

    // No project at all is the overview (slice 29, expedition-overview.test.ts), not a refusal.
    for (const args of [
      { project_id: '' },
      { project_id: '../x' },
      { project_id: projectId, run_id: 'abc' },
      { project_id: projectId, job_id: 'a/b' },
      { project_id: projectId, environment: true }
    ]) {
      expect(await jobs(app, args), JSON.stringify(args)).toMatchObject({ error: 'bad_request' })
    }

    expect(standin.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('validate_key'))).toEqual([])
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
  readFileSync(pluginTools, 'utf8').includes('def expedition_jobs')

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

  test('`expedition_jobs` lists a project`s jobs and runs with no session, names only, Athena`s marked', async () => {
    const standin = await standinWith()
    const { nightly, oom, ok, projectId } = seed(standin)

    await startJobsApp(standin, { checkModels: true, config: allowed })
    keepExpeditionJob(athenaDir, { id: nightly.id, keptAt: '2026-12-13T00:00:00Z', projectId })

    const listed = (await tool('expedition_jobs', { project_id: projectId })).answer!

    expect(listed).toMatchObject({ project_id: projectId, status: 'listed' })

    const job = (listed.jobs as Record<string, unknown>[]).find(entry => entry.id === nightly.id)!

    expect(job).toMatchObject({ athena: true, environment: ['DB_PASSWORD', 'REGION'], name: 'Nightly counts' })
    expect((job.runs as Record<string, unknown>[])[0]).toMatchObject({
      failure: { kind: 'out_of_memory' },
      id: oom.id,
      state: 'failed'
    })
    expect(JSON.stringify(listed)).not.toContain(SECRET_VALUE)
    expect(listed.message).toMatch(/by name only/)

    const run = (await tool('expedition_jobs', { job_id: nightly.id, project_id: projectId, run_id: ok.id })).answer!

    // Kept, but its script is not Athena's wrapper (slice 46): no output Athena can read.
    expect(run).toMatchObject({ output: { status: 'none', why: 'no_wrapper' }, run: { state: 'succeeded' } })

    const report = (listed.jobs as Record<string, unknown>[]).find(entry => entry.id !== nightly.id)!
    const [reportRun] = report.runs as { id: string }[]

    const other = (await tool('expedition_jobs', { job_id: report.id, project_id: projectId, run_id: reportRun!.id }))
      .answer!

    expect(other).toMatchObject({ output: { status: 'none', why: 'not_athena' }, run: { state: 'running' } })
    expect(other.message).toMatch(/no output to read/)
  })
})
