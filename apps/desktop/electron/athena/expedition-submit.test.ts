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
import { expeditionJobUser, expeditionRunUser } from './expedition-owner'
import { EXPEDITION_SESSION_CHANNELS, type ExpeditionSessionRequest } from './expedition-session-types'
import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import {
  type ExpeditionStandin,
  newCertificates,
  type StandinCertificates,
  startExpeditionStandin
} from './expedition-standin'
import { EXPEDITION_JOB_REQUEST_FIELDS, expeditionJobChangeBody, expeditionJobRequestBody } from './expedition-submit'
import {
  checkExpeditionCron,
  checkExpeditionJobValues,
  checkExpeditionTimezone,
  EXPEDITION_SUBMIT_CHANNELS,
  type ExpeditionJobValues,
  expeditionJobWithin,
  expeditionRepeatText,
  expeditionScheduleWords,
  type ExpeditionSubmitRequest
} from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-30aa'
const PYTHON = 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5'
/** Slice 31: what a job that does not run again by itself has. */
const ONCE = { runs_after: null, schedule: null, timezone: 'America/Toronto' } as const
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

/** The policy decisions recorded on the throwaway Profile. */
const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

/** Another user of the workbench, who shares the user's project. */
const COLLEAGUE = { email: 'colleague@example.invalid', name: 'Col League', username: 'colleague2' }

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
      timeout: 30,
      ...ONCE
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
      timeout: 60,
      ...ONCE
    }

    expect(expeditionJobWithin({ ...allowed, cpu: 1, name: 'other', timeout: 30 }, allowed)).toBe(true)
    expect(expeditionJobWithin({ ...allowed, memory: 16 }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, gpu: 1 }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, timeout: null }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, runtime: R }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, timeout: null }, { ...allowed, timeout: null })).toBe(true)
    // Slice 31: a job that runs again by itself is never within, however small.
    expect(expeditionJobWithin({ ...allowed, cpu: 1, schedule: '0 2 * * *' }, allowed)).toBe(false)
    expect(expeditionJobWithin({ ...allowed, cpu: 1, runs_after: 'load-job' }, allowed)).toBe(false)
  })

  test('a schedule is a cron line with a time zone, said in words; never with a job to run after', () => {
    expect(checkExpeditionCron('0 2 * * *')).toBe('0 2 * * *')
    expect(checkExpeditionCron('  30  6 * *  1,4 ')).toBe('30 6 * * 1,4')
    expect(checkExpeditionCron('*/15 * * * *')).toBe('*/15 * * * *')

    for (const bad of ['', '0 2 * *', '0 2 * * * *', '60 2 * * *', '0 24 * * *', '0 2 0 * *', '0 2 * 13 *', '@daily']) {
      expect(checkExpeditionCron(bad), bad).toBeNull()
    }

    expect(checkExpeditionCron('0 2 * * MON')).toBeNull()
    expect(checkExpeditionCron('0 2 * * *; rm -rf /')).toBeNull()

    expect(expeditionScheduleWords('0 2 * * *')).toBe('every day at 02:00')
    expect(expeditionScheduleWords('30 6 * * 1,4')).toBe('every Monday and Thursday at 06:30')
    expect(expeditionScheduleWords('0 7 * * 1-5')).toBe('every weekday (Monday to Friday) at 07:00')
    expect(expeditionScheduleWords('0 9 * * 0,6')).toBe('every Saturday and Sunday at 09:00')
    expect(expeditionScheduleWords('0 4 1 * *')).toBe('on day 1 of every month at 04:00')
    expect(expeditionScheduleWords('*/15 * * * *')).toBe('every 15 minutes')
    expect(expeditionScheduleWords('5 * * * *')).toBe('every hour at 5 minutes past')
    expect(expeditionScheduleWords('0 */6 * * *')).toBe('every 6 hours, at 0 minutes past the hour')
    expect(expeditionScheduleWords('0 2 1-7 3 *')).toBe('on the cron schedule "0 2 1-7 3 *"')

    expect(expeditionRepeatText({ ...ONCE, schedule: '0 2 * * *' })).toBe('every day at 02:00, America/Toronto time')
    expect(expeditionRepeatText({ ...ONCE, runs_after: 'j1ab' }, 'Load')).toBe('after the job Load ends')
    expect(expeditionRepeatText(ONCE)).toBeNull()

    expect(checkExpeditionTimezone('America/Toronto')).toBe(true)
    expect(checkExpeditionTimezone('UTC')).toBe(true)

    for (const bad of ['', 'Mars/Olympus_Mons', '../etc', 'America/Toronto; x', 'a'.repeat(80)]) {
      expect(checkExpeditionTimezone(bad), bad).toBe(false)
    }

    const base = { cpu: 1, memory: 2, name: 'Nightly', runtime: null }
    const jobs = [{ id: 'load-job', name: 'Load' }]

    expect(checkExpeditionJobValues({ ...base, schedule: '0 2 * * *' })).toMatchObject({
      values: { runs_after: null, schedule: '0 2 * * *', timezone: 'America/Toronto' }
    })
    expect(checkExpeditionJobValues({ ...base, runs_after: 'load-job', schedule: '0 2 * * *' })).toEqual({
      problems: { runs_after: 'both' }
    })
    expect(
      checkExpeditionJobValues(
        { ...base, runs_after: 'other', timezone: 'Nowhere/Land' },
        {
          gpuProfiles: [],
          jobs,
          runtimes: []
        }
      )
    ).toEqual({ problems: { runs_after: 'not_listed', timezone: 'invalid' } })
    expect(checkExpeditionJobValues({ ...base, schedule: 'every night' })).toEqual({
      problems: { schedule: 'invalid' }
    })
  })

  test('the request is built from the short list of fields, the same list the closed list holds', () => {
    expect([...EXPEDITION_JOB_REQUEST_FIELDS]).toEqual([...EXPEDITION_CALLS.createJob.fields])

    const values = {
      arguments: '--month 2026-11',
      cpu: 2,
      gpu: 0,
      memory: 8,
      name: 'Counts',
      runtime: PYTHON,
      timeout: 30,
      ...ONCE
    }

    const body = expeditionJobRequestBody('scripts/count.py', values)

    // The time zone is always sent (slice 31): the workbench's own default is Los Angeles.
    expect(body).toEqual({
      arguments: '--month 2026-11',
      cpu: 2,
      memory: 8,
      name: 'Counts',
      nvidia_gpu: 0,
      runtime_identifier: PYTHON,
      script: 'scripts/count.py',
      timeout: 1800,
      timezone: 'America/Toronto'
    })
    expect(expeditionJobRequestBody('scripts/count.py', { ...values, schedule: '0 2 * * *', timezone: 'UTC' })).toEqual(
      expect.objectContaining({ schedule: '0 2 * * *', timezone: 'UTC' })
    )
    expect(expeditionJobRequestBody('scripts/count.py', { ...values, runs_after: 'load-job' })).toEqual(
      expect.objectContaining({ parent_id: 'load-job', timezone: 'America/Toronto' })
    )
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
      ['arguments', 'cpu', 'memory', 'name', 'nvidia_gpu', 'runtime_identifier', 'script', 'timezone'].sort()
    )
    expect(standin.requests.find(r => r.method === 'POST' && r.path.endsWith('/runs'))!.body).toBe('{}')

    // The id is kept, readable by the user only; `expedition_jobs` marks the job as Athena's.
    expect(readExpeditionKeptJobs(athenaDir)).toMatchObject([{ chat: 'chat-1', id: job!.id, projectId }])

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

    // Slice 33: changes go with a job's id only, and a script never with them.
    expect(
      (await app.ask('submit', { changes: { cpu: 2 }, chat: 'chat-1', reason: 'r', script: 'scripts/hello.py' }))!
        .result
    ).toEqual({ fields: ['script'], status: 'wrong_fields' })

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

describe('a schedule or a job to run after (slice 31)', () => {
  test('a scheduled job is created with the schedule and the time zone the user approved, said in words', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, { schedule: '0 2 * * *', script: 'scripts/hello.py' })

    // The dialog: the schedule with the time zone main will send, America/Toronto by default.
    expect(request.values).toMatchObject({ runs_after: null, schedule: '0 2 * * *', timezone: 'America/Toronto' })
    expect(standin.jobList()).toEqual([])

    // The user moves it to 03:30, in UTC.
    expect(submit(app, request, { ...request.values, schedule: '30 3 * * *', timezone: 'UTC' })).toEqual({ ok: true })

    const result = (await answer)!.result as Record<string, unknown>

    expect(result).toMatchObject({
      changed: ['schedule', 'timezone'],
      repeats: 'every day at 03:30, UTC time',
      status: 'submitted',
      values: { schedule: '30 3 * * *', timezone: 'UTC' }
    })
    expect(standin.jobList()[0]).toMatchObject({ schedule: '30 3 * * *', timezone: 'UTC', type: 'cron' })
    expect(JSON.parse(created(standin)[0]!.body!)).toMatchObject({ schedule: '30 3 * * *', timezone: 'UTC' })
  })

  test('the time zone shown is the one sent, also when the user leaves it as it is', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, { schedule: '0 6 * * 1-5', script: 'scripts/hello.py' })

    submit(app, request, request.values)
    expect((await answer)!.result).toMatchObject({
      repeats: 'every weekday (Monday to Friday) at 06:00, America/Toronto time',
      status: 'submitted'
    })
    // Not the workbench's own Los Angeles.
    expect(standin.jobList()[0]).toMatchObject({ schedule: '0 6 * * 1-5', timezone: 'America/Toronto' })
  })

  test('a job that runs after another of the project is created with its parent, named in the dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const load = standin.addJob(projectId, { name: 'Load', script: 'scripts/hello.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, { runs_after: load.id, script: 'scripts/hello.py' })

    expect(request.values).toMatchObject({ runs_after: load.id, schedule: null })
    expect(request.options.jobs).toContainEqual({ id: load.id, name: 'Load' })
    submit(app, request, request.values)

    const result = (await answer)!.result as { job_id: string }

    expect(result).toMatchObject({ repeats: 'after the job Load ends', status: 'submitted' })
    expect(standin.job(result.job_id)).toMatchObject({ parent_id: load.id, type: 'dependent' })
    expect(JSON.parse(created(standin)[0]!.body!)).toMatchObject({ parent_id: load.id })
  })

  test('a schedule with a job to run after, or a job of another project to run after, is refused before any dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const elsewhere = standin.addProject({ name: 'Elsewhere' })
    const theirs = standin.addJob(elsewhere.id, { name: 'Their load', script: 'load.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const sentBefore = standin.requests.length

    expect(
      (await app.ask('submit', {
        chat: 'chat-1',
        reason: 'r',
        runs_after: theirs.id,
        schedule: '0 2 * * *',
        script: 'scripts/hello.py'
      }))!.result
    ).toEqual({ problems: { runs_after: 'both' }, status: 'invalid' })
    // Both together: nothing was asked of the workbench.
    expect(standin.requests.slice(sentBefore)).toEqual([])

    for (const parent of [theirs.id, 'no-such-job']) {
      expect(
        (await app.ask('submit', { chat: 'chat-1', reason: 'r', runs_after: parent, script: 'scripts/hello.py' }))!
          .result,
        parent
      ).toEqual({ problem: 'not_in_project', runs_after: parent, status: 'parent_refused' })
    }

    expect(
      (await app.ask('submit', { chat: 'chat-1', reason: 'r', schedule: 'nightly', script: 'scripts/hello.py' }))!
        .result
    ).toEqual({ problems: { schedule: 'invalid' }, status: 'invalid' })
    expect(shown(app)).toEqual([])
    expect(created(standin)).toEqual([])
  })

  test('"Do not ask again" never covers a scheduled or dependent job: the dialog opens every time', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const load = standin.addJob(projectId, { name: 'Load', script: 'scripts/hello.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const first = await propose(app, { cpu: 2, memory: 8, script: 'scripts/hello.py' })

    submit(app, first.request, first.request.values, true)
    expect((await first.answer)!.result).toMatchObject({ asked: true, status: 'submitted' })

    // Smaller, but it runs again by itself: asked.
    for (const extra of [{ schedule: '0 2 * * *' }, { runs_after: load.id }]) {
      const repeat = await propose(app, { cpu: 1, memory: 2, script: 'scripts/hello.py', ...extra })

      expect(repeat.request.values).toMatchObject(extra)
      submit(app, repeat.request, repeat.request.values, true)
      expect((await repeat.answer)!.result).toMatchObject({ asked: true, status: 'submitted' })
    }

    // The box ticked on a scheduled job allowed nothing more: a plain small job still goes quietly (the first box),
    // and a scheduled one still asks.
    expect(
      (await app.ask('submit', { chat: 'chat-1', cpu: 1, memory: 2, reason: 'r', script: 'scripts/hello.py' }))!.result
    ).toMatchObject({ asked: false, status: 'submitted' })

    const again = await propose(app, { cpu: 1, memory: 2, schedule: '0 3 * * *', script: 'scripts/hello.py' })

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: again.request.id })
    expect((await again.answer)!.result).toEqual({ status: 'declined' })
  })
})

describe('run a job again (slice 32)', () => {
  test('whose a job or a run is: its creator, else its owner; a run`s own creator, else its job`s', () => {
    const me = { username: 'researcher1' }

    expect(expeditionJobUser({ creator: me, owner: COLLEAGUE })).toBe('researcher1')
    expect(expeditionJobUser({ creator: { username: '' }, owner: COLLEAGUE })).toBe('colleague2')
    expect(expeditionJobUser({})).toBeNull()
    expect(expeditionRunUser({ creator: COLLEAGUE }, { creator: me })).toBe('colleague2')
    expect(expeditionRunUser({}, { creator: me })).toBe('researcher1')
    expect(expeditionRunUser({})).toBeNull()
  })

  test('a new run starts only after Submit, with the sizes the user approved, saved to the job first', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    // Athena's job, whose first run ran out of memory.
    const first = await propose(app, { cpu: 1, memory: 2, script: 'scripts/hello.py' })

    submit(app, first.request, first.request.values)

    const made = (await first.answer)!.result as { job_id: string; run_id: string }

    standin.finishRun(made.run_id, 'ENGINE_FAILED', { failureReason: 'OOMKilled' })

    const { answer, request } = await propose(app, {
      job_id: made.job_id,
      memory: 8,
      reason: 'Again, with more memory.'
    })

    // The dialog: the job, its last run's state, the new run's values.
    expect(request).toMatchObject({
      job: { athena: true, id: made.job_id, lastRun: { id: made.run_id, state: 'failed' }, name: 'hello.py' },
      kind: 'run',
      projectId,
      reason: 'Again, with more memory.',
      values: { cpu: 1, memory: 8, name: 'hello.py', runtime: PYTHON }
    })
    expect(request.job!.current).toMatchObject({ cpu: 1, memory: 2 })

    // Nothing runs, and the job is unchanged, while the dialog waits.
    expect(standin.runList(made.job_id)).toHaveLength(1)
    expect(standin.requests.filter(r => r.method === 'PATCH')).toEqual([])

    // The user gives it 2 vCPU too; another name the dialog sent is not taken: a run is of the job as it is.
    expect(submit(app, request, { ...request.values, cpu: 2, name: 'Renamed' })).toEqual({ ok: true })

    const result = (await answer)!.result as Record<string, unknown>

    expect(result).toMatchObject({
      asked: true,
      athena: true,
      changed: ['cpu'],
      job_id: made.job_id,
      kind: 'run',
      output: 'kept',
      resized: ['cpu', 'memory'],
      status: 'run_started',
      values: { cpu: 2, memory: 8, name: 'hello.py' }
    })

    const [patch] = standin.requests.filter(r => r.method === 'PATCH')

    expect(JSON.parse(patch!.body!)).toEqual({ cpu: 2, memory: 8 })
    expect(standin.job(made.job_id)).toMatchObject({ cpu: 2, memory: 8, name: 'hello.py' })
    expect(standin.runList(made.job_id).map(run => run.id)).toEqual([made.run_id, result.run_id])
    expect(standin.run(result.run_id as string)).toMatchObject({ cpu: 2, memory: 8 })
    expect(standin.requests.filter(r => r.method === 'POST' && r.path.endsWith('/runs')).at(-1)!.body).toBe('{}')
  })

  test('the same sizes send no change; Decline runs nothing', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const mine = standin.addJob(projectId, { cpu: 2, memory: 8, name: 'Load', script: 'scripts/hello.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const declined = await propose(app, { job_id: mine.id })

    expect(declined.request.job!.lastRun).toBeNull()
    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: declined.request.id })
    expect((await declined.answer)!.result).toEqual({ status: 'declined' })
    expect(standin.runList(mine.id)).toEqual([])

    const again = await propose(app, { job_id: mine.id })

    submit(app, again.request, again.request.values)
    expect((await again.answer)!.result).toMatchObject({
      athena: false,
      output: 'not_kept',
      resized: [],
      status: 'run_started'
    })
    expect(standin.requests.filter(r => r.method === 'PATCH')).toEqual([])
    expect(standin.runList(mine.id)).toHaveLength(1)
  })

  test('a job of another user is refused and recorded; nothing is shown or sent', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const theirs = standin.addJob(projectId, { name: 'Their pipeline', script: 'scripts/hello.py' }, COLLEAGUE)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    expect((await app.ask('submit', { chat: 'chat-1', job_id: theirs.id, reason: 'r' }))!.result).toEqual({
      job_id: theirs.id,
      status: 'other_user'
    })
    expect(shown(app)).toEqual([])
    expect(standin.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('validate_key'))).toEqual([])
    expect(standin.runList(theirs.id)).toEqual([])

    const recorded = decisions().filter(entry => entry.id === 'expedition_submit')

    expect(recorded).toEqual([expect.objectContaining({ surface: 'expedition', target: 'other_user:job' })])
    expect(JSON.stringify(recorded)).not.toMatch(/Their pipeline|colleague/)
  })

  test('a job Athena did not create always opens the dialog, whatever "Do not ask again" allowed', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)

    const mine = standin.addJob(projectId, {
      cpu: 1,
      memory: 2,
      name: 'Load',
      runtime_identifier: PYTHON,
      script: 'scripts/hello.py'
    })

    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    // "Do not ask again" for jobs up to 4 vCPU and 16 GiB.
    const big = await propose(app, { cpu: 4, memory: 16, script: 'scripts/hello.py' })

    submit(app, big.request, big.request.values, true)

    const athenas = (await big.answer)!.result as { job_id: string }

    // Athena's own job runs again with no dialog, within it.
    expect(
      (await app.ask('submit', { chat: 'chat-1', job_id: athenas.job_id, reason: 'Again.' }))!.result
    ).toMatchObject({
      asked: false,
      athena: true,
      status: 'run_started'
    })

    // The user's other job, smaller, still asks; ticking the box on it allows nothing more.
    const again = await propose(app, { job_id: mine.id })

    expect(again.request).toMatchObject({ job: { athena: false }, kind: 'run' })
    submit(app, again.request, again.request.values, true)
    expect((await again.answer)!.result).toMatchObject({ asked: true, athena: false, status: 'run_started' })

    const once = await propose(app, { job_id: mine.id })

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: once.request.id })
    expect((await once.answer)!.result).toEqual({ status: 'declined' })
  })

  test('another project`s job, a script or a name with a job, and sizes over the session are refused; no dialog', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const elsewhere = standin.addProject({ name: 'Elsewhere' })
    const there = standin.addJob(elsewhere.id, { name: 'There', script: 'x.py' })
    const mine = standin.addJob(projectId, { cpu: 1, memory: 2, name: 'Load', script: 'scripts/hello.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 2, memory: 8, runtime: PYTHON })

    const ask = (args: Record<string, unknown>) =>
      app.ask('submit', { chat: 'chat-1', reason: 'r', ...args }).then(reply => reply!.result)

    expect(await ask({ job_id: there.id })).toEqual({ status: 'not_found' })
    expect(await ask({ job_id: mine.id, name: 'x', script: 'scripts/hello.py' })).toEqual({
      fields: ['name', 'script'],
      status: 'wrong_fields'
    })
    expect(await ask({ job_id: mine.id, schedule: '0 2 * * *' })).toEqual({
      fields: ['schedule'],
      status: 'wrong_fields'
    })
    expect(await ask({ job_id: mine.id, memory: 16 })).toEqual({
      problems: { memory: 'over_session' },
      status: 'invalid'
    })
    expect(await ask({ job_id: '../x' })).toBeUndefined()
    expect(shown(app)).toEqual([])
    expect(standin.runList(mine.id)).toEqual([])
  })
})

describe('change a job behind the dialog (slice 33)', () => {
  const SECRET_VALUE = 'not-a-real-db-password-33'

  test('the request holds the changed fields and no other, from the same short list as a new job', () => {
    expect([...EXPEDITION_CALLS.updateJob.fields]).toEqual([...EXPEDITION_JOB_REQUEST_FIELDS])

    const after: ExpeditionJobValues = {
      arguments: '',
      cpu: 2,
      gpu: 0,
      memory: 16,
      name: 'Nightly',
      runtime: PYTHON,
      timeout: null,
      ...ONCE,
      schedule: '0 3 * * *'
    }

    expect(expeditionJobChangeBody(after, ['memory'], null)).toEqual({ memory: 16 })
    // A changed schedule carries its time zone; a script is sent when it changes.
    expect(expeditionJobChangeBody(after, ['script', 'schedule'], 'scripts/new.py')).toEqual({
      schedule: '0 3 * * *',
      script: 'scripts/new.py',
      timezone: 'America/Toronto'
    })
    // What is taken away is sent empty, or 0 for the timeout.
    expect(
      expeditionJobChangeBody({ ...after, schedule: null }, ['schedule', 'timeout', 'arguments', 'runs_after'], null)
    ).toEqual({ arguments: '', parent_id: '', schedule: '', timeout: 0 })
    expect(expeditionJobChangeBody({ ...after, timeout: 30 }, ['timeout', 'gpu', 'runtime'], null)).toEqual({
      nvidia_gpu: 0,
      runtime_identifier: PYTHON,
      timeout: 1800
    })
  })

  test('nothing changes until Submit; the dialog shows each changed field`s old and new value', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)

    standin.writeFile(projectId, 'scripts/count_v2.py', 'print(2)\n')

    const mine = standin.addJob(projectId, {
      cpu: 1,
      environment: { DB_PASSWORD: SECRET_VALUE, REGION: 'ca' },
      memory: 2,
      name: 'Nightly counts',
      runtime_identifier: PYTHON,
      schedule: '0 2 * * *',
      script: 'scripts/hello.py',
      timezone: 'America/Toronto'
    })

    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const { answer, request } = await propose(app, {
      changes: { memory: 8, schedule: '0 3 * * *', script: 'scripts/count_v2.py' },
      job_id: mine.id,
      reason: 'Use the new script, an hour later, with more memory.'
    })

    // Old and new, side by side: the job's values now, and the values after the change.
    expect(request).toMatchObject({
      job: { athena: false, current: { memory: 2, schedule: '0 2 * * *' }, id: mine.id, script: 'scripts/hello.py' },
      kind: 'change',
      script: 'scripts/count_v2.py',
      values: { memory: 8, schedule: '0 3 * * *', timezone: 'America/Toronto' }
    })
    // Environment variables by name only.
    expect(request.job!.environment).toEqual(['DB_PASSWORD', 'REGION'])
    expect(JSON.stringify(app.sent)).not.toContain(SECRET_VALUE)

    // Nothing changed on the workbench while the dialog waits.
    expect(standin.requests.filter(r => r.method === 'PATCH')).toEqual([])
    expect(standin.job(mine.id)).toMatchObject({ memory: 2, schedule: '0 2 * * *', script: 'scripts/hello.py' })

    expect(submit(app, request, request.values)).toEqual({ ok: true })

    const result = (await answer)!.result as Record<string, unknown>

    expect(result).toMatchObject({
      athena: false,
      fields: ['script', 'memory', 'schedule'],
      job_id: mine.id,
      repeats: 'every day at 03:00, America/Toronto time',
      status: 'changed'
    })

    const patches = standin.requests.filter(r => r.method === 'PATCH')

    expect(patches).toHaveLength(1)
    expect(JSON.parse(patches[0]!.body!)).toEqual({
      memory: 8,
      schedule: '0 3 * * *',
      script: 'scripts/count_v2.py',
      timezone: 'America/Toronto'
    })
    expect(standin.job(mine.id)).toMatchObject({ memory: 8, schedule: '0 3 * * *', script: 'scripts/count_v2.py' })
    // The environment was not touched, and its values went nowhere.
    expect(JSON.parse(standin.job(mine.id)!.environment)).toEqual({ DB_PASSWORD: SECRET_VALUE, REGION: 'ca' })
    expect(JSON.stringify([app.sent, app.log, result])).not.toContain(SECRET_VALUE)
    expect(standin.runList(mine.id)).toEqual([])
  })

  test('a change to a job Athena did not create opens the dialog every time; Decline changes nothing', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const mine = standin.addJob(projectId, { cpu: 1, memory: 2, name: 'Load', script: 'scripts/hello.py' })
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    // "Do not ask again" ticked on a small new job.
    const small = await propose(app, { cpu: 4, memory: 16, script: 'scripts/hello.py' })

    submit(app, small.request, small.request.values, true)
    await small.answer

    for (const memory of [8, 4]) {
      const change = await propose(app, { changes: { memory }, job_id: mine.id })

      expect(change.request).toMatchObject({ job: { athena: false }, kind: 'change', values: { memory } })
      submit(app, change.request, change.request.values, true)
      expect((await change.answer)!.result).toMatchObject({ fields: ['memory'], status: 'changed' })
    }

    const declined = await propose(app, { changes: { cpu: 2 }, job_id: mine.id })

    app.invoke(EXPEDITION_SUBMIT_CHANNELS.answer, { action: 'decline', id: declined.request.id })
    expect((await declined.answer)!.result).toEqual({ status: 'declined' })
    expect(standin.job(mine.id)).toMatchObject({ cpu: 1, memory: 4 })
  })

  test('a change to Athena`s own job asks too, and a new script gets a new wrapper', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)

    standin.writeFile(projectId, 'scripts/count_v2.py', 'print(2)\n')

    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const first = await propose(app, { script: 'scripts/hello.py' })

    submit(app, first.request, first.request.values, true)

    const made = (await first.answer)!.result as { job_id: string; wrapper: string }

    const change = await propose(app, { changes: { script: 'scripts/count_v2.py' }, job_id: made.job_id })

    // The dialog names the user's script, not the wrapper the workbench lists.
    expect(change.request).toMatchObject({
      job: { athena: true, script: 'scripts/hello.py' },
      script: 'scripts/count_v2.py'
    })
    submit(app, change.request, change.request.values)
    expect((await change.answer)!.result).toMatchObject({ fields: ['script'], script: 'scripts/count_v2.py' })

    const job = standin.job(made.job_id)!

    expect(job.script).toMatch(/^\.athena\/runs\/[^/]+\/athena-run\.py$/)
    expect(job.script).not.toBe(made.wrapper)
    expect(standin.readFile(projectId, job.script)!.toString()).toContain('scripts/count_v2.py')
    expect(readExpeditionKeptJobs(athenaDir)).toMatchObject([
      { id: made.job_id, output: 'wrapper', script: 'scripts/count_v2.py' }
    ])
  })

  test('the environment, who it runs as, another user`s job, both a schedule and a parent, or no change: refused', async () => {
    const standin = await standinWith()
    const projectId = pipelines(standin)
    const load = standin.addJob(projectId, { name: 'Load', script: 'scripts/hello.py' })
    const after = standin.addJob(projectId, { name: 'After', parent_id: load.id, script: 'scripts/hello.py' })
    const theirs = standin.addJob(projectId, { name: 'Theirs', script: 'scripts/hello.py' }, COLLEAGUE)
    const app = await start(standin)

    await acceptSession(app, projectId, { cpu: 4, memory: 16, runtime: PYTHON })

    const ask = (args: Record<string, unknown>) =>
      app.ask('submit', { chat: 'chat-1', reason: 'r', ...args }).then(reply => reply!.result)

    for (const changes of [
      { environment: { DB_PASSWORD: 'x' } },
      { run_as: 3 },
      { recipients: ['boss@example.invalid'] },
      { attachments: ['a.csv'], memory: 4 }
    ]) {
      expect(await ask({ changes, job_id: load.id }), JSON.stringify(changes)).toMatchObject({
        status: 'fields_refused'
      })
    }

    expect(await ask({ changes: { memory: 4 }, job_id: theirs.id })).toEqual({
      job_id: theirs.id,
      status: 'other_user'
    })
    expect(await ask({ changes: { schedule: '0 2 * * *' }, job_id: after.id })).toEqual({
      problems: { runs_after: 'both' },
      status: 'invalid'
    })
    expect(await ask({ changes: { runs_after: after.id }, job_id: after.id })).toEqual({
      problems: { runs_after: 'invalid' },
      status: 'invalid'
    })
    expect(await ask({ changes: { name: 'Load' }, job_id: load.id })).toEqual({ job_id: load.id, status: 'no_changes' })
    expect(await ask({ changes: {}, job_id: load.id })).toEqual({ job_id: load.id, status: 'no_changes' })
    expect(await ask({ changes: { memory: 4 }, cpu: 2, job_id: load.id })).toEqual({
      fields: ['cpu'],
      status: 'wrong_fields'
    })
    expect(shown(app)).toEqual([])
    expect(standin.requests.filter(r => r.method === 'PATCH')).toEqual([])

    // Moving a dependent job to a schedule: the parent taken away in the same change.
    const move = await propose(app, { changes: { runs_after: null, schedule: '0 2 * * *' }, job_id: after.id })

    submit(app, move.request, move.request.values)
    expect((await move.answer)!.result).toMatchObject({ fields: ['schedule', 'runs_after'], status: 'changed' })
    expect(JSON.parse(standin.requests.find(r => r.method === 'PATCH')!.body!)).toEqual({
      parent_id: '',
      schedule: '0 2 * * *',
      timezone: 'America/Toronto'
    })
    expect(standin.job(after.id)).toMatchObject({ parent_id: '', schedule: '0 2 * * *', type: 'cron' })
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

/** Slice 31 on: the plugin passes on a schedule and says that the job runs again by itself. */
const pluginSchedules = realPlugin && readFileSync(pluginTools, 'utf8').includes('SUBMIT_REPEATS_TEXT')

/** Slice 32 on: the plugin runs a job again. */
const pluginRunsAgain = realPlugin && readFileSync(pluginTools, 'utf8').includes('def run_again_answer')

/** Slice 33 on: the plugin changes a job. */
const pluginChanges = realPlugin && readFileSync(pluginTools, 'utf8').includes('def changes_request')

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

  test.skipIf(!pluginSchedules)(
    'slice 31: a scheduled job through the plugin has the time zone the dialog showed, and the answer says it repeats',
    async () => {
      const standin = await standinWith()
      const projectId = pipelines(standin)
      const app = await start(standin, { checkModels: true, config: allowed, waitMs: 10_000 })
      const session = tool('expedition_session', { cpu: 4, memory: 16, project_id: projectId, runtime: PYTHON })

      await vi.waitFor(
        () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
        { timeout: 10_000 }
      )

      const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

      app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
      await session

      // Both a schedule and a job to run after: refused before any dialog.
      expect(
        await tool('expedition_submit', {
          reason: 'r',
          runs_after: 'load-job',
          schedule: '0 2 * * *',
          script: 'scripts/hello.py'
        })
      ).toMatchObject({ problems: { runs_after: 'both' }, status: 'invalid' })

      const proposed = tool('expedition_submit', {
        reason: 'Counts every night.',
        schedule: '0 2 * * *',
        script: 'scripts/hello.py'
      })

      await vi.waitFor(() => expect(shown(app)).toHaveLength(1), { timeout: 10_000 })

      const request = shown(app)[0]!

      expect(request.values).toMatchObject({ schedule: '0 2 * * *', timezone: 'America/Toronto' })
      submit(app, request, request.values)

      const answer = await proposed

      expect(answer).toMatchObject({
        repeats: 'every day at 02:00, America/Toronto time',
        status: 'submitted',
        values: { schedule: '0 2 * * *', timezone: 'America/Toronto' }
      })
      expect(answer.message).toContain('runs again by itself, without being asked: every day at 02:00')
      expect(standin.jobList()[0]).toMatchObject({ schedule: '0 2 * * *', timezone: 'America/Toronto' })
    }
  )

  test.skipIf(!pluginRunsAgain)(
    'slice 32: a job runs again through the plugin only after Submit; another user`s is refused',
    async () => {
      const standin = await standinWith()
      const projectId = pipelines(standin)
      const mine = standin.addJob(projectId, { cpu: 1, memory: 2, name: 'Load', script: 'scripts/hello.py' })
      const theirs = standin.addJob(projectId, { name: 'Theirs', script: 'scripts/hello.py' }, COLLEAGUE)
      const app = await start(standin, { checkModels: true, config: allowed, waitMs: 10_000 })
      const session = tool('expedition_session', { cpu: 4, memory: 16, project_id: projectId, runtime: PYTHON })

      await vi.waitFor(
        () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
        { timeout: 10_000 }
      )

      const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

      app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
      await session

      expect(await tool('expedition_submit', { job_id: theirs.id, reason: 'r' })).toMatchObject({
        job_id: theirs.id,
        status: 'other_user'
      })

      const proposed = tool('expedition_submit', { job_id: mine.id, memory: 8, reason: 'Again, with more memory.' })

      await vi.waitFor(() => expect(shown(app)).toHaveLength(1), { timeout: 10_000 })
      expect(standin.runList(mine.id)).toEqual([])

      const request = shown(app)[0]!

      expect(request).toMatchObject({ job: { athena: false, id: mine.id }, kind: 'run', values: { memory: 8 } })
      submit(app, request, request.values)

      const answer = await proposed

      expect(answer).toMatchObject({ job_id: mine.id, kind: 'run', resized: ['memory'], status: 'run_started' })
      expect(answer.message).toContain('Athena saved the new memory to the job first')
      expect(standin.runList(mine.id)).toHaveLength(1)
      expect(standin.job(mine.id)).toMatchObject({ memory: 8 })
    }
  )

  test.skipIf(!pluginChanges)(
    'slice 33: a change through the plugin shows old and new, changes nothing until Submit, then only those fields',
    async () => {
      const standin = await standinWith()
      const projectId = pipelines(standin)

      const mine = standin.addJob(projectId, {
        cpu: 1,
        environment: { DB_PASSWORD: 'not-a-real-db-password-33r' },
        memory: 2,
        name: 'Load',
        script: 'scripts/hello.py'
      })

      const app = await start(standin, { checkModels: true, config: allowed, waitMs: 10_000 })
      const session = tool('expedition_session', { cpu: 4, memory: 16, project_id: projectId, runtime: PYTHON })

      await vi.waitFor(
        () => expect(lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)).toHaveLength(1),
        { timeout: 10_000 }
      )

      const open = lastPush<ExpeditionSessionRequest>(app, EXPEDITION_SESSION_CHANNELS.changed)[0]!

      app.invoke(EXPEDITION_SESSION_CHANNELS.answer, { action: 'accept', id: open.id, values: open.values })
      await session

      expect(
        await tool('expedition_submit', { changes: { environment: { A: 'b' } }, job_id: mine.id, reason: 'r' })
      ).toMatchObject({ status: 'fields_refused' })

      const proposed = tool('expedition_submit', {
        changes: { memory: 8, schedule: '0 2 * * *' },
        job_id: mine.id,
        reason: 'Every night, with more memory.'
      })

      await vi.waitFor(() => expect(shown(app)).toHaveLength(1), { timeout: 10_000 })
      expect(standin.requests.filter(r => r.method === 'PATCH')).toEqual([])

      const request = shown(app)[0]!

      expect(request).toMatchObject({ job: { current: { memory: 2, schedule: null } }, kind: 'change' })
      submit(app, request, request.values)

      const answer = await proposed

      expect(answer).toMatchObject({ fields: ['memory', 'schedule'], job_id: mine.id, status: 'changed' })
      expect(JSON.parse(standin.requests.find(r => r.method === 'PATCH')!.body!)).toEqual({
        memory: 8,
        schedule: '0 2 * * *',
        timezone: 'America/Toronto'
      })
      expect(JSON.stringify(answer)).not.toContain('not-a-real-db-password-33r')
    }
  )
})
