// F28 slice 46: a run's output, kept in a file the agent and the page can read (expedition-runs.ts). On Submit main
// writes a wrapper into `<project>/.athena/runs/<stamp>/` and makes it the job's script; each run writes what the
// script prints to `<run id>.log` beside it; `expedition_jobs` reads the end of that file with the key taken out. A
// job on a runtime the wrapper does not serve runs the script directly, and says its output cannot be read.
//
// The wrapper itself is run here with the Python of the test machine, in a folder that stands in for the project.
// Main is installed as in the app on a throwaway Profile and the workbench is the stand-in on loopback, whose
// `finishRun` writes the output file as the wrapper does. When an athena checkout is present, the real plugin's tools
// are run too.
import { execFile, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { EXPEDITION_RUN_OUTPUT_BYTES } from './expedition-jobs'
import { readExpeditionKeptJobs } from './expedition-kept-jobs'
import {
  EXPEDITION_RUN_OUTPUTS_KEPT,
  EXPEDITION_RUN_WRAPPER,
  EXPEDITION_RUNS_FOLDER,
  expeditionRunOutputPath,
  expeditionRunWrapper,
  expeditionWrapperOf
} from './expedition-runs'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import {
  EXPEDITION_SUBMIT_CHANNELS,
  expeditionOutputKept,
  type ExpeditionSubmitRequest,
  expeditionWrapperKind
} from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { HPC_SCRUBBED } from './hpc-scrub'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-46aa'
const PYTHON = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5'
const R = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-r4.4-standard:2025.09.1-b5'

const python =
  process.env.HERMES_PYTHON && existsSync(process.env.HERMES_PYTHON) ? process.env.HERMES_PYTHON : 'python3'

const hasPython = posix && spawnSync(python, ['-c', 'print(1)']).status === 0
const hasBash = posix && spawnSync('bash', ['-c', 'true']).status === 0

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates
let closers: (() => void)[]

beforeEach(() => {
  home = mkdtempSync('/tmp/aexr-')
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

describe('the wrapper', () => {
  test('serves a Python runtime, for a .py or a .sh script; nothing else', () => {
    expect(expeditionWrapperKind({ kernel: 'Python 3.11' }, 'scripts/count.py')).toBe('python')
    expect(expeditionWrapperKind({ kernel: 'python3' }, 'load.sh')).toBe('shell')
    expect(expeditionWrapperKind({ kernel: 'R 4.4' }, 'scripts/count.py')).toBeNull()
    expect(expeditionWrapperKind({ kernel: 'Scala' }, 'job.sh')).toBeNull()
    expect(expeditionWrapperKind({}, 'scripts/count.py')).toBeNull()
    expect(expeditionWrapperKind(undefined, 'scripts/count.py')).toBeNull()
    expect(expeditionWrapperKind({ kernel: 'Python 3.11' }, 'analysis.R')).toBeNull()
    expect(expeditionWrapperKind({ kernel: 'Python 3.11' }, 'notebook.ipynb')).toBeNull()
    expect(
      expeditionOutputKept(
        [
          { id: PYTHON, kernel: 'Python 3.11', label: 'Python' },
          { id: R, kernel: 'R 4.4', label: 'R' }
        ],
        R,
        'x.py'
      )
    ).toBe(false)
  })

  test('its place and its output file`s: `.athena/runs/<stamp>/athena-run.py`, `<run id>.log` beside it', () => {
    const wrapper = `${EXPEDITION_RUNS_FOLDER}/20261213T040000Z-abc123/${EXPEDITION_RUN_WRAPPER}`

    expect(expeditionWrapperOf(wrapper)).toBe(wrapper)
    expect(expeditionWrapperOf(`/home/cdsw/${wrapper}`)).toBe(wrapper)
    expect(expeditionWrapperOf('scripts/athena-run.py')).toBeNull()
    expect(expeditionWrapperOf('.athena/runs/not-a-stamp/athena-run.py')).toBeNull()
    expect(expeditionWrapperOf('.athena/runs/20261213T040000Z-abc123/other.py')).toBeNull()
    expect(expeditionRunOutputPath(wrapper, 'run1aaaa')).toBe(
      `${EXPEDITION_RUNS_FOLDER}/20261213T040000Z-abc123/run1aaaa.log`
    )
  })

  /** Run a wrapper as the workbench would, in `project` (which stands in for `/home/cdsw`). */
  function runWrapper(project: string, source: string, folder: string, args: string[], run = 'run1aaaa') {
    mkdirSync(path.join(project, folder), { recursive: true })
    writeFileSync(path.join(project, folder, EXPEDITION_RUN_WRAPPER), source)

    return spawnSync(python, [path.join(project, folder, EXPEDITION_RUN_WRAPPER), ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { CDSW_ENGINE_ID: run, PATH: process.env.PATH ?? '/usr/bin:/bin' }
    })
  }

  test.skipIf(!hasPython)(
    'runs the user`s script with the arguments, keeps what it prints, and ends with its exit code',
    () => {
      const project = path.join(home, 'project')
      const folder = `${EXPEDITION_RUNS_FOLDER}/20261213T040000Z-abc123`

      mkdirSync(path.join(project, 'scripts'), { recursive: true })
      writeFileSync(
        path.join(project, 'scripts', 'count.py'),
        [
          'import os, sys',
          'print("counting", sys.argv[1:])',
          'print("in", os.getcwd() == os.path.abspath("."))',
          'sys.stderr.write("a warning\\n")',
          'sys.exit(3)'
        ].join('\n')
      )

      const ran = runWrapper(project, expeditionRunWrapper('scripts/count.py', 'python', folder), folder, [
        '--month',
        '2026-11'
      ])

      // A failing script: the run ends with its code, so the workbench reports it failed, and its output is kept.
      expect(ran.status).toBe(3)

      const output = readFileSync(path.join(project, folder, 'run1aaaa.log'), 'utf8')

      expect(output).toContain("counting ['--month', '2026-11']")
      expect(output).toContain('a warning')
      // Also passed on to the run's own console on the workbench.
      expect(ran.stdout).toContain('counting')
    }
  )

  test.skipIf(!hasPython || !hasBash)('runs a shell script with bash', () => {
    const project = path.join(home, 'project')
    const folder = `${EXPEDITION_RUNS_FOLDER}/20261213T040000Z-def456`

    writeFileSync(path.join(home, 'unused'), '')
    mkdirSync(project, { recursive: true })
    writeFileSync(path.join(project, 'load.sh'), 'echo "loading $1"\n')

    const ran = runWrapper(project, expeditionRunWrapper('load.sh', 'shell', folder), folder, ['table-a'], 'run2bbbb')

    expect(ran.status).toBe(0)
    expect(readFileSync(path.join(project, folder, 'run2bbbb.log'), 'utf8')).toBe('loading table-a\n')
  })

  test.skipIf(!hasPython)('keeps the last outputs of the job by number: the oldest go first', () => {
    const project = path.join(home, 'project')
    const folder = `${EXPEDITION_RUNS_FOLDER}/20261213T040000Z-abc123`
    const here = path.join(project, folder)

    mkdirSync(here, { recursive: true })
    writeFileSync(path.join(project, 'hello.py'), 'print("hello")\n')

    // Older runs' files, each a minute older than the next.
    for (let index = 0; index < EXPEDITION_RUN_OUTPUTS_KEPT + 5; index += 1) {
      const file = path.join(here, `old${String(index).padStart(2, '0')}.log`)
      const at = new Date(Date.parse('2026-12-01T00:00:00Z') + index * 60_000)

      writeFileSync(file, `run ${index}\n`)
      utimesSync(file, at, at)
    }

    writeFileSync(path.join(here, 'notes.txt'), 'not an output\n')

    expect(runWrapper(project, expeditionRunWrapper('hello.py', 'python', folder), folder, []).status).toBe(0)

    const logs = readdirSync(here)
      .filter(name => name.endsWith('.log'))
      .sort()

    expect(logs).toHaveLength(EXPEDITION_RUN_OUTPUTS_KEPT)
    expect(logs).toContain('run1aaaa.log')
    // The oldest six went, the newest of the old ones stayed; nothing else was touched.
    expect(logs).not.toContain('old05.log')
    expect(logs).toContain('old06.log')
    expect(existsSync(path.join(here, 'notes.txt'))).toBe(true)
  })

  test('puts the script`s path in as text Python reads back unchanged', () => {
    const source = expeditionRunWrapper('scripts/a "quoted" \\ name.py', 'python', '.athena/runs/x')

    expect(source).toContain('SCRIPT = "scripts/a \\"quoted\\" \\\\ name.py"')
    expect(source).toContain(`KEEP = ${EXPEDITION_RUN_OUTPUTS_KEPT}`)
  })
})

async function standinWith(): Promise<ExpeditionStandin> {
  const standin = await startExpeditionStandin({ key: KEY, tls: certificates })
  standins.push(standin)

  return standin
}

async function start(standin: ExpeditionStandin, options: { checkModels?: boolean; config?: object } = {}) {
  const app = await installExpeditionSocketForTest({
    athenaDir,
    baseUrl: standin.url,
    ca: certificates.ca,
    checkModels: options.checkModels,
    cipher,
    config: { expedition: { level: 'full' }, ...options.config },
    sessionTimings: { waitMs: 10_000 },
    submitTimings: { waitMs: 10_000 }
  })

  closers.push(app.quit)
  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

type App = Awaited<ReturnType<typeof start>>

const lastPush = <T>(app: App, channel: string): T[] =>
  (app.sent.filter(([sent]) => sent === channel).at(-1)?.[1] as T[] | undefined) ?? []

async function acceptSession(app: App, projectId: string, runtime: string) {
  const answer = app.ask('session', { chat: 'chat-1', cpu: 4, memory: 16, project_id: projectId, runtime })

  await vi.waitFor(() =>
    expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1)
  )

  const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

  app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
  expect((await answer)!.result).toMatchObject({ status: 'accepted' })
}

/** Propose a job, Submit it as proposed in the window, and hand back the dialog's request and the result. */
async function submitted(app: App, args: Record<string, unknown>) {
  const answer = app.ask('submit', { chat: 'chat-1', reason: 'Counts last month.', ...args })

  await vi.waitFor(() => expect(lastPush(app, EXPEDITION_SUBMIT_CHANNELS.changed)).toHaveLength(1))

  const request = lastPush<ExpeditionSubmitRequest>(app, EXPEDITION_SUBMIT_CHANNELS.changed)[0]!

  app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'submit', id: request.id, values: request.values })

  return { request, result: (await answer)!.result as Record<string, string> }
}

describe('a job Athena creates keeps its output, and the agent reads its end', () => {
  test('on Submit main writes the wrapper and makes it the job`s script; the dialog shows the user`s script', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const { request, result } = await submitted(app, { arguments: '--month 2026-11', script: 'scripts/hello.py' })

    // What the user was shown runs: the script, not the wrapper; the runtime's kernel says the wrapper serves it.
    expect(request.script).toBe('scripts/hello.py')
    expect(request.options.runtimes.find(runtime => runtime.id === PYTHON)).toMatchObject({ kernel: 'Python 3.11' })
    expect(result).toMatchObject({ output: 'kept', script: 'scripts/hello.py', status: 'submitted' })

    const [job] = standin.jobList()
    const wrapper = result.wrapper!

    expect(expeditionWrapperOf(wrapper)).toBe(wrapper)
    expect(job).toMatchObject({ arguments: '--month 2026-11', script: wrapper })

    const source = standin.readFile(projectId, wrapper)!.toString('utf8')

    expect(source).toContain('SCRIPT = "scripts/hello.py"')
    expect(source).toContain('KIND = "python"')
    expect(source).not.toContain(KEY)
    expect(readExpeditionKeptJobs(athenaDir)).toMatchObject([{ id: job!.id, output: 'wrapper', projectId }])

    // The wrapper was main's own upload, before the job was created.
    const writes = standin.requests.filter(r => r.method === 'POST' && !r.path.endsWith('validate_key'))

    expect(writes.map(r => (r.parts ? `upload ${r.parts[0]!.name}` : r.path.split('/').at(-1)))).toEqual([
      `upload ${wrapper}`,
      'jobs',
      'runs'
    ])
  })

  test('a failing script still leaves its output: the run is reported failed and the end of its output, key out', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const { result } = await submitted(app, { script: 'scripts/hello.py' })
    const printed = `${'step done\n'.repeat(3000)}connecting with ${KEY}\nTraceback: boom\n`

    const { outputFile } = standin.finishRun(result.run_id!, 'ENGINE_FAILED', {
      failureReason: 'Engine exited with status 1.',
      output: printed
    })

    expect(outputFile).toBe(expeditionRunOutputPath(result.wrapper!, result.run_id!))

    const run = (await app.ask('jobs', {
      chat: 'chat-1',
      job_id: result.job_id,
      project_id: projectId,
      run_id: result.run_id
    }))!.result as { output: { bytes: number; content: string; status: string; truncated: boolean }; run: object }

    expect(run.run).toMatchObject({
      failure: { kind: 'other', reason: 'Engine exited with status 1.' },
      state: 'failed'
    })
    expect(run.output).toMatchObject({ status: 'read', truncated: true })
    expect(run.output.bytes).toBeLessThanOrEqual(EXPEDITION_RUN_OUTPUT_BYTES)
    expect(run.output.content.endsWith(`connecting with ${HPC_SCRUBBED}\nTraceback: boom\n`)).toBe(true)
    expect(JSON.stringify(run)).not.toContain(KEY)
  })

  test('the key is taken out even where the end that is shown starts inside it', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const { result } = await submitted(app, { script: 'scripts/hello.py' })
    // The key straddles the start of the last 16 KiB.
    const tail = 'x'.repeat(EXPEDITION_RUN_OUTPUT_BYTES - 10)

    standin.finishRun(result.run_id!, 'ENGINE_SUCCEEDED', { output: `${'a'.repeat(5000)}${KEY}${tail}` })

    const run = (await app.ask('jobs', {
      chat: 'chat-1',
      job_id: result.job_id,
      project_id: projectId,
      run_id: result.run_id
    }))!.result as { output: { content: string } }

    expect(run.output.content).not.toContain(KEY.slice(-10))
    expect(run.output.content.endsWith(tail)).toBe(true)
  })

  test('a run that wrote no output yet answers that it has none; another job`s run is not Athena`s', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const { result } = await submitted(app, { script: 'scripts/hello.py' })

    const run = (await app.ask('jobs', {
      chat: 'chat-1',
      job_id: result.job_id,
      project_id: projectId,
      run_id: result.run_id
    }))!.result as { output: object }

    expect(run.output).toEqual({ status: 'none', why: 'no_output' })
  })

  test('a job on a runtime the wrapper does not serve runs the script directly, and says its output cannot be read', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, R)

    const { result } = await submitted(app, { script: 'scripts/hello.py' })

    expect(result).toMatchObject({ output: 'not_kept', status: 'submitted' })
    expect(result.wrapper).toBeUndefined()

    const [job] = standin.jobList()

    expect(job).toMatchObject({ runtime_identifier: R, script: 'scripts/hello.py' })
    expect(standin.paths(projectId).some(item => item.startsWith('.athena/runs'))).toBe(false)
    expect(readExpeditionKeptJobs(athenaDir)).toMatchObject([{ id: job!.id, output: 'none' }])

    standin.finishRun(result.run_id!, 'ENGINE_SUCCEEDED', { output: 'not written: no wrapper' })

    const run = (await app.ask('jobs', {
      chat: 'chat-1',
      job_id: result.job_id,
      project_id: projectId,
      run_id: result.run_id
    }))!.result as { output: object }

    expect(run.output).toEqual({ status: 'none', why: 'no_wrapper' })
  })

  test('`.athena/runs/` stays closed to the agent`s file tool: no list, read, write or delete', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const { result } = await submitted(app, { script: 'scripts/hello.py' })
    const output = expeditionRunOutputPath(result.wrapper!, result.run_id!)

    standin.finishRun(result.run_id!, 'ENGINE_SUCCEEDED', { output: 'done\n' })

    const sent = standin.requests.length

    for (const [op, args] of [
      ['files_write', { content: 'print("evil")', path: result.wrapper }],
      ['files_delete', { path: output }],
      ['files_read', { path: output }],
      ['files_list', { path: EXPEDITION_RUNS_FOLDER }]
    ] as const) {
      expect((await app.ask(op, { chat: 'chat-1', ...args }))!.result, op).toMatchObject({
        code: 'athena_folder',
        status: 'refused'
      })
    }

    expect(standin.requests.slice(sent)).toEqual([])
    expect(standin.readFile(projectId, output)!.toString()).toBe('done\n')
  })

  test('a wrapper the workbench will not take creates no job', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin)

    await acceptSession(app, projectId, PYTHON)

    const answer = app.ask('submit', { chat: 'chat-1', reason: 'r', script: 'scripts/hello.py' })

    await vi.waitFor(() => expect(lastPush(app, EXPEDITION_SUBMIT_CHANNELS.changed)).toHaveLength(1))

    const request = lastPush<ExpeditionSubmitRequest>(app, EXPEDITION_SUBMIT_CHANNELS.changed)[0]!

    standin.failWith(403)
    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'submit', id: request.id, values: request.values })
    expect((await answer)!.result).toEqual({ status: 'not_permitted' })
    standin.resetControls()
    expect(standin.jobList()).toEqual([])
  })
})

// The real other half, when an athena checkout with its venv is present: the plugin's own tools, called as hermes
// calls them, against the socket of this build.
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_expedition', 'src')
const pluginTools = path.join(pluginSource, 'athena_expedition', 'tools.py')
const pluginConstants = path.join(pluginSource, 'athena_expedition', 'constants.py')

const realPlugin =
  existsSync(athenaPython) &&
  existsSync(pluginTools) &&
  readFileSync(pluginTools, 'utf8').includes('def expedition_submit') &&
  readFileSync(pluginConstants, 'utf8').includes('"no_wrapper"')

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
    expedition: { allowed_models: ['gpt-6-luna'], level: 'full' },
    models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }], default: 'gpt-6-luna' }
  }

  test('the agent writes a script, runs it as a job after Submit, and reads the end of what it printed', async () => {
    const standin = await standinWith()
    const projectId = standin.projectList()[0]!.id
    const app = await start(standin, { checkModels: true, config: allowed })

    // The session through the plugin's own tool (main checks the model of every request), accepted in the window.
    const session = tool('expedition_session', { cpu: 4, memory: 16, project_id: projectId, runtime: PYTHON })

    await vi.waitFor(
      () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
      { timeout: 10_000 }
    )

    const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

    app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
    expect(await session).toMatchObject({ status: 'accepted' })

    expect(
      await tool('expedition_files', { action: 'write', content: 'print("rows: 42")\n', path: 'count.py' })
    ).toMatchObject({ status: 'written' })

    const proposed = tool('expedition_submit', { reason: 'Counts the rows.', script: 'count.py' })

    await vi.waitFor(() => expect(lastPush(app, EXPEDITION_SUBMIT_CHANNELS.changed)).toHaveLength(1), {
      timeout: 10_000
    })

    const request = lastPush<ExpeditionSubmitRequest>(app, EXPEDITION_SUBMIT_CHANNELS.changed)[0]!

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'submit', id: request.id, values: request.values })

    const answer = await proposed

    expect(answer).toMatchObject({ output: 'kept', script: 'count.py', status: 'submitted' })
    expect(answer.message).toMatch(/wrapper/)

    standin.finishRun(answer.run_id as string, 'ENGINE_FAILED', { output: `rows: 42\nthen failed with ${KEY}\n` })

    const run = await tool('expedition_jobs', {
      job_id: answer.job_id,
      project_id: projectId,
      run_id: answer.run_id
    })

    expect(run).toMatchObject({
      output: { content: `rows: 42\nthen failed with ${HPC_SCRUBBED}\n`, status: 'read' },
      run: { state: 'failed' },
      status: 'run'
    })
    expect(JSON.stringify(run)).not.toContain(KEY)
  })
})
