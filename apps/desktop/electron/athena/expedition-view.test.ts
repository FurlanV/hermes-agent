// F28 slice 35: the Expedition page's channels (expedition-view.ts). The overview across the user's projects (shared
// with the agent, kept a minute), one project's jobs and runs, one run's output (the end of the wrapper's file for a
// run of a job Athena created, with the key taken out; the state and the reason for any other run), and Stop (the
// user's own act: no card, and still never another user's run). They work while the agent is paused; Stop needs level
// `full`; with row F28 off nothing answers. After a stop, from the page or from the agent's `expedition_cancel`, and
// after a job is submitted or changed, the overview kept for a minute is forgotten.
//
// Main is installed as in the app on a throwaway Profile (expedition.test-helper.ts) and the workbench is the stand-in
// on loopback (expedition-standin.ts).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { keepExpeditionJob } from './expedition-kept-jobs'
import { installAthenaExpeditionOverview } from './expedition-overview'
import { EXPEDITION_RUN_WRAPPER, expeditionRunsFolder } from './expedition-runs'
import { expeditionSocketOps } from './expedition-socket'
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
import { installExpeditionForTest } from './expedition.test-helper'
import { type TestCipher, testCipher } from './hpc-cluster.test-helper'
import { hpcTrashStamp } from './hpc-files'
import { HpcScrubber } from './hpc-scrub'
import { POLICY_DECISIONS_FILE } from './policy-decisions'

const posix = process.platform !== 'win32'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-35aa'
const COLLEAGUE = { email: 'colleague@example.invalid', name: 'Col League', username: 'colleague2' }

let home: string
let athenaDir: string
let cipher: TestCipher
let standins: ExpeditionStandin[]
let certificates: StandinCertificates

beforeEach(() => {
  home = mkdtempSync('/tmp/aexv-')
  athenaDir = path.join(home, 'hermes', 'athena')
  cipher = testCipher()
  standins = []
  certificates ??= newCertificates()
})

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  rmSync(home, { force: true, recursive: true })
})

async function standinWith(): Promise<ExpeditionStandin> {
  let clock = Date.parse('2026-12-13T02:00:00Z')
  const standin = await startExpeditionStandin({ key: KEY, now: () => (clock += 1000), tls: certificates })

  standins.push(standin)

  return standin
}

/** Main with Expedition, its overview and the page's channels, as in the app. */
function start(
  standin: ExpeditionStandin,
  options: { features?: Record<string, string>; level?: 'full' | 'read' } = {}
) {
  const app = installExpeditionForTest({
    athenaDir,
    cipher,
    config: { expedition: { level: options.level ?? 'full' } },
    features: options.features ?? { F28: 'on' },
    install: { httpLimits: { timeoutMs: 1500 }, workbench: { baseUrl: standin.url, ca: certificates.ca } }
  })

  const overview = installAthenaExpeditionOverview({ athenaDir, expedition: app.expedition })

  installAthenaExpeditionView({
    allWindows: app.allWindows,
    athenaDir,
    clientConfig: () => app.clientConfig,
    expedition: app.expedition,
    ipcMain: app.ipcMain,
    log: line => app.log.push(line),
    overview
  })

  expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

  return app
}

/** A job in the first project with a running run; `athena`: a job Athena created with its wrapper, its id kept. */
function seed(standin: ExpeditionStandin, options: { athena?: boolean; by?: typeof COLLEAGUE; name?: string } = {}) {
  const projectId = standin.projectList()[0]!.id

  const script = options.athena
    ? `${expeditionRunsFolder(hpcTrashStamp(new Date()))}/${EXPEDITION_RUN_WRAPPER}`
    : 'scripts/report.py'

  const job = standin.addJob(projectId, { name: options.name ?? 'Monthly report', script }, options.by)
  const run = standin.startRun(job.id, {}, options.by)

  standin.advanceRun(run.id, 'ENGINE_RUNNING')

  if (options.athena) {
    keepExpeditionJob(athenaDir, {
      id: job.id,
      keptAt: new Date().toISOString(),
      output: 'wrapper',
      projectId,
      script: 'scripts/report.py'
    })
  }

  return { job, projectId, run, target: { job_id: job.id, project_id: projectId, run_id: run.id } }
}

const overviewReads = (standin: ExpeditionStandin) =>
  standin.requests.filter(request => request.method === 'GET' && request.path.split('?')[0] === '/api/v2/jobs').length

const decisions = (): Record<string, unknown>[] => {
  const file = path.join(athenaDir, POLICY_DECISIONS_FILE)

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Record<string, unknown>)
    : []
}

describe.skipIf(!posix)('the Expedition page`s channels', () => {
  test('the overview and a project`s jobs show the stand-in`s runs; the overview is kept a minute, Refresh reads anew', async () => {
    const standin = await standinWith()
    const { job, projectId, run } = seed(standin)
    const app = start(standin)

    const overview = (await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})) as Record<string, unknown>

    expect(overview).toMatchObject({ status: 'overview', summary: { running: 1 } })
    expect(overview.jobs).toEqual([
      expect.objectContaining({
        id: job.id,
        name: 'Monthly report',
        project_id: projectId,
        runs: [expect.objectContaining({ id: run.id, state: 'running' })]
      })
    ])

    // A second read within the minute sends nothing; Refresh reads anew.
    await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})
    expect(overviewReads(standin)).toBe(1)
    await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, { refresh: true })
    expect(overviewReads(standin)).toBe(2)

    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.jobs, { project_id: projectId })).toMatchObject({
      jobs: [{ athena: false, id: job.id, runs: [{ id: run.id, state: 'running' }] }],
      project_id: projectId,
      status: 'listed'
    })
    // A project must be named: with none, `jobs` would be the overview.
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.jobs, {})).toEqual({ status: 'bad_request' })
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.jobs, { project_id: '../x' })).toEqual({ status: 'bad_request' })
  })

  test('the window is told the chat each job was submitted from, when it is known', async () => {
    const standin = await standinWith()
    const { job, projectId } = seed(standin)

    seed(standin, { name: 'Pipeline' })
    keepExpeditionJob(athenaDir, { chat: 'chat-1', id: job.id, keptAt: new Date().toISOString(), projectId })

    const app = start(standin)
    const { jobs } = (await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})) as { jobs: { chat: unknown; id: string }[] }

    expect(jobs.map(entry => [entry.id === job.id, entry.chat]).sort()).toEqual([
      [false, null],
      [true, 'chat-1']
    ])
  })

  test('Output shows the end of the log of a run Athena started, with the key removed; another run its state only', async () => {
    const standin = await standinWith()
    const athenas = seed(standin, { athena: true })
    const other = seed(standin, { name: 'Pipeline' })

    standin.finishRun(athenas.run.id, 'ENGINE_FAILED', {
      failureReason: 'Engine exited with status 1.',
      output: `${'step done\n'.repeat(5)}connecting with ${KEY}\nTraceback: boom\n`
    })
    standin.finishRun(other.run.id, 'ENGINE_FAILED', { failureReason: 'Engine exited with status 2.' })

    const app = start(standin)
    const read = (await app.invoke(EXPEDITION_VIEW_CHANNELS.output, athenas.target)) as Record<string, never>

    expect(read).toMatchObject({
      output: { status: 'read' },
      run: { failure: { kind: 'other', reason: 'Engine exited with status 1.' }, id: athenas.run.id, state: 'failed' },
      status: 'run'
    })
    expect(read.output!['content']).toContain('Traceback: boom')
    expect(JSON.stringify(read)).not.toContain(KEY)

    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.output, other.target)).toMatchObject({
      output: { status: 'none', why: 'not_athena' },
      run: { failure: { kind: 'other', reason: 'Engine exited with status 2.' }, state: 'failed' },
      status: 'run'
    })
    // A run is named by its three ids.
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.output, { ...other.target, run_id: undefined })).toEqual({
      status: 'bad_request'
    })
    expect(app.log.join('\n')).not.toMatch(/Traceback|Monthly report|Pipeline/)
  })

  test('Stop stops the user`s own run with no card and forgets the overview; another user`s is refused and recorded', async () => {
    const standin = await standinWith()
    const mine = seed(standin)
    const theirs = seed(standin, { by: COLLEAGUE, name: 'Their job' })
    const app = start(standin)

    await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})
    expect(overviewReads(standin)).toBe(1)

    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.stop, mine.target)).toMatchObject({
      ...mine.target,
      athena: false,
      status: 'stopped'
    })
    expect(standin.run(mine.run.id)!.status).toBe('ENGINE_STOPPED')

    // The overview kept before the stop is gone: the next read asks the workbench, and shows the run stopped.
    const after = (await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})) as {
      jobs: { id: string; runs: { state: string }[] }[]
    }

    expect(overviewReads(standin)).toBe(2)
    expect(after.jobs.find(job => job.id === mine.job.id)!.runs[0]!.state).toBe('stopped')

    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.stop, theirs.target)).toMatchObject({
      code: 'other_user',
      status: 'refused'
    })
    expect(standin.run(theirs.run.id)!.status).toBe('ENGINE_RUNNING')
    expect(decisions().map(entry => [entry.id, entry.target])).toEqual([
      [EXPEDITION_VIEW_CHANNELS.stop, 'other_user:run']
    ])
    // Nothing was ever deleted.
    expect(standin.requests.filter(request => request.method === 'DELETE')).toEqual([])
  })

  test('under level `read` Stop is refused in main and recorded; reading still works', async () => {
    const standin = await standinWith()
    const { projectId, run, target } = seed(standin)
    const app = start(standin, { level: 'read' })

    expect(() => app.invoke(EXPEDITION_VIEW_CHANNELS.stop, target)).toThrow(/administrator sets/)
    expect(standin.run(run.id)!.status).toBe('ENGINE_RUNNING')
    expect(decisions().map(entry => [entry.id, entry.target])).toEqual([
      [EXPEDITION_VIEW_CHANNELS.stop, 'level_not_allowed:ipc']
    ])
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.jobs, { project_id: projectId })).toMatchObject({
      status: 'listed'
    })
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})).toMatchObject({ status: 'overview' })
  })

  test('they work while the agent`s access is paused; with row F28 off nothing answers', async () => {
    const standin = await standinWith()
    const { target } = seed(standin)
    const app = start(standin)

    app.invoke(EXPEDITION_CHANNELS.pause, { paused: true })
    expect(app.expedition.paused).toBe(true)
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.overview, {})).toMatchObject({ status: 'overview' })
    expect(await app.invoke(EXPEDITION_VIEW_CHANNELS.stop, target)).toMatchObject({ status: 'stopped' })

    app.configure({ features: { F28: 'off' } })

    for (const channel of [
      EXPEDITION_VIEW_CHANNELS.overview,
      EXPEDITION_VIEW_CHANNELS.jobs,
      EXPEDITION_VIEW_CHANNELS.output,
      EXPEDITION_VIEW_CHANNELS.stop
    ]) {
      expect(() => app.invoke(channel, target)).toThrow()
    }
  })
})

describe.skipIf(!posix)('the agent`s acts forget the overview too', () => {
  test('after `expedition_cancel` the agent`s next overview reads the workbench again', async () => {
    const standin = await standinWith()
    const { target } = seed(standin)

    const app = await installExpeditionSocketForTest({
      athenaDir,
      baseUrl: standin.url,
      ca: certificates.ca,
      cipher,
      config: { expedition: { level: 'full' } }
    })

    try {
      expect(app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })).toMatchObject({ ok: true })

      await app.ask('jobs', { chat: 'chat-1' })
      await app.ask('jobs', { chat: 'chat-1' })
      expect(overviewReads(standin)).toBe(1)

      expect((await app.ask('cancel', { chat: 'chat-1', ...target }))!.result).toMatchObject({ status: 'stopped' })

      const again = (await app.ask('jobs', { chat: 'chat-1' }))!.result as { jobs: { runs: { state: string }[] }[] }

      expect(overviewReads(standin)).toBe(2)
      expect(again.jobs[0]!.runs[0]!.state).toBe('stopped')
    } finally {
      app.quit()
    }
  })
})

test('a job submitted, run again or changed by the agent forgets the overview, whatever the answer', async () => {
  const overview = { forget: vi.fn(), read: vi.fn() }
  const answers = [{ status: 'changed' }, { status: 'declined' }]

  const ops = expeditionSocketOps(
    {
      call: async () => ({ failure: 'no_key' }),
      download: async () => ({ failure: 'no_key' }),
      downloadTo: async () => ({ failure: 'no_key' }),
      onPause: () => () => {},
      paused: false,
      readConnection: async () => {},
      scrubber: () => new HpcScrubber(() => null),
      state: () => ({ baseUrl: null, key: { canSave: true, saved: false } })
    },
    null,
    {
      athenaDir: '/nonexistent/athena',
      overview: overview as never,
      submits: { op: () => ({ deadlineMs: 1000, run: async () => answers.shift()! }) }
    }
  )

  const call = { signal: new AbortController().signal }

  expect(await ops.submit!.run({}, call)).toEqual({ status: 'changed' })
  expect(overview.forget).toHaveBeenCalledTimes(1)
  expect(await ops.submit!.run({}, call)).toEqual({ status: 'declined' })
  expect(overview.forget).toHaveBeenCalledTimes(2)
  // Reading the overview forgets nothing.
  await ops.jobs!.run({}, call)
  expect(overview.forget).toHaveBeenCalledTimes(2)
})
