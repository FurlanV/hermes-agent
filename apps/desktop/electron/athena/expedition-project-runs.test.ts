// F39 slice 18: a slice and a ticket's job on Expedition, over main as it is installed and the stand-in workbench
// (expedition-project-runs.test-helper.ts): how a job is submitted from a ticket and from its chat, what is in the way of
// one, what becomes of it, and what is on the disk when the app is killed between the two calls that make it.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import {
  asked,
  ITEM,
  KEY,
  killedAt,
  PROJECT,
  PYTHON,
  recordText,
  runOf,
  type RunsApp,
  SCRIPT,
  setLevel,
  startApp,
  worldHooks
} from './expedition-project-runs.test-helper'
import { expeditionRunTokenOf } from './expedition-run-name'
import { EXPEDITION_SUBMIT_CHANNELS } from './expedition-submit-types'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { PROJECT_RUN_CHANNELS } from './project-run-types'
import { projectRunsOf } from './project-runs'
import { PROJECT_SLICE_CHANNELS } from './project-slice-types'
import { tamper } from './project-slices.test-helper'

const world = worldHooks()

/** Ask the workbench now, as the clock would. */
const look = (app: RunsApp) => (projectRunsOf(world.athenaDir)!.elsewhere as unknown as { look: () => Promise<void> }).look().then(() => app)

const job = () => {
  const jobs = world.standin.jobList()

  expect(jobs).toHaveLength(1)

  return jobs[0]!
}

const itsRun = () => {
  const runs = world.standin.runList(job().id)

  expect(runs).toHaveLength(1)

  return runs[0]!
}

describe('a slice', () => {
  test('runs on Expedition from its ticket: main shows the job, the user submits it, and the record follows it to its end', async () => {
    const app = await startApp(world)
    const shown = await app.scriptOf()

    expect(shown).toMatchObject({
      most: { minutes: 30 },
      script: SCRIPT,
      state: 'new',
      status: 'ok',
      text: 'print("hello from the stand-in")\n',
      values: { cpu: 1, memory: 2, name: 'Compare the two sites', timeout: 30 }
    })

    // A script the user did not see is not sent, and nothing was asked.
    expect(await app.submit()).toMatchObject({ sha256: shown.sha256, status: 'script_changed' })
    expect(app.dialogs()).toEqual([])

    const answer = app.submit({ scriptSha256: shown.sha256 })
    const dialog = await app.dialog()

    expect(dialog).toMatchObject({
      alwaysAsk: true,
      projectName: 'Pipelines',
      script: SCRIPT,
      slice: { minutes: 30, position: 1, title: 'Count the visits' },
      ticket: 'Compare the two sites',
      values: { cpu: 1, memory: 2, timeout: 30 }
    })
    expect(app.runs()).toEqual([])
    expect(await app.press({ cpu: 2, memory: 8 })).toMatchObject({ ok: true })

    const said = await answer
    const run = runOf(app)

    expect(said).toEqual({ jobId: job().id, status: 'submitted', token: run.token })
    expect(run).toMatchObject({
      expedition: { projectId: world.project, projectName: 'Pipelines', runId: itsRun().id },
      folder: null,
      item: ITEM,
      jobId: job().id,
      origin: 'ticket',
      place: 'expedition',
      project: PROJECT,
      script: SCRIPT,
      scriptSha256: shown.sha256,
      slice: 's_1',
      state: 'submitted',
      values: { cpu: 2, memory: 8, name: 'Compare the two sites', timeout: 30 }
    })
    expect(expeditionRunTokenOf(job().name)).toBe(run.token)
    expect(recordText(world)).not.toContain(KEY)

    world.standin.advanceRun(itsRun().id, 'ENGINE_RUNNING')
    await look(app)
    expect(runOf(app)).toMatchObject({ end: null, state: 'running' })

    world.standin.writeFile(world.project, 'results/table.csv', 'site,visits\na,4\n')
    world.standin.finishRun(itsRun().id, 'ENGINE_SUCCEEDED', { output: 'counted 4 visits\n' })
    await look(app)
    expect(runOf(app)).toMatchObject({
      end: { state: 'COMPLETED' },
      results: [{ lines: 2, name: 'results/table.csv', old: false, path: 'results/table.csv', size: 16 }],
      state: 'ended'
    })
    expect(await app.call(PROJECT_RUN_CHANNELS.log, { token: run.token })).toEqual({
      status: 'ok',
      text: 'counted 4 visits\n',
      truncated: false
    })
    expect(await app.call(PROJECT_SLICE_CHANNELS.result, { name: 'results/table.csv', token: run.token })).toMatchObject({
      status: 'ok',
      text: 'site,visits\na,4\n'
    })
  })

  test('the script the user approved with the plan is sent as it is, and shown first when it was changed since', async () => {
    const text = 'print("the approved one")\n'
    const sha256 = createHash('sha256').update(text).digest('hex')

    world.standin.writeFile(world.project, SCRIPT, text)
    world.plan.slices({ place: 'expedition', script: { file: SCRIPT, location: 'l_exp', sha256 }, worst: [30, 2, 4096, 0] })
    world.plan.set('s_1', 'starting')

    const app = await startApp(world)

    await app.approve()
    expect(await app.scriptOf()).toMatchObject({ sha256, state: 'approved', status: 'ok' })
    world.standin.writeFile(world.project, SCRIPT, 'print("another")\n')
    expect(await app.submit()).toMatchObject({ script: SCRIPT, status: 'script_changed' })
    expect(await app.scriptOf()).toMatchObject({ state: 'changed', text: 'print("another")\n' })
    expect(app.dialogs()).toEqual([])

    world.standin.writeFile(world.project, SCRIPT, text)

    const answer = app.submit()

    await app.press()
    expect(await answer).toMatchObject({ status: 'submitted' })
    expect(runOf(app)).toMatchObject({ scriptSha256: sha256, slice: 's_1' })
  })

  test('a script and a time limit that were changed in the plugin’s file too are not called approved', async () => {
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const text = 'print("nobody approved this")\n'

    world.standin.writeFile(world.project, SCRIPT, 'print("the approved one")\n')
    world.plan.slices({ place: 'expedition', script: { file: SCRIPT, location: 'l_exp', sha256: hash('print("the approved one")\n') }, worst: [30, 2, 4096, 0] })
    world.plan.set('s_1', 'starting')

    const app = await startApp(world)

    await app.approve()
    world.standin.writeFile(world.project, SCRIPT, text)
    tamper(world.athenaDir, 'UPDATE athena_work_plan_sources SET fingerprint = ?', hash(text))
    tamper(world.athenaDir, 'UPDATE athena_work_slices SET worst_minutes = 9999')
    expect(await app.scriptOf()).toMatchObject({ most: { minutes: 30 }, state: 'unconfirmed', text })
    expect(await app.submit()).toMatchObject({ script: SCRIPT, status: 'script_changed' })
    expect(app.dialogs()).toEqual([])
    // The user read it: main's dialog has the limit they approved.
    const answer = app.submit({ scriptSha256: hash(text) })

    expect((await app.dialog()).slice).toMatchObject({ minutes: 30 })
    await app.press({}, 'decline')
    expect(await answer).toMatchObject({ status: 'not_confirmed' })
  })

  test('a script that is not on Expedition yet is a chat’s to put there: nothing is refused and nothing is sent', async () => {
    world.plan.place('l_here', 'laptop', '/study')
    world.plan.slices({ place: 'expedition', script: { file: SCRIPT, location: 'l_here', sha256: null } })
    world.plan.set('s_1', 'starting')

    const app = await startApp(world)

    expect(await app.scriptOf()).toEqual({ status: 'chat' })
    expect(await app.submit()).toEqual({ status: 'unknown_run' })
    expect(app.dialogs()).toEqual([])
  })

  test('a file that was there before and is the same is not a result of the job', async () => {
    world.standin.writeFile(world.project, 'results/table.csv', 'site,visits\n')

    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })
    world.standin.finishRun(itsRun().id)
    await look(app)
    expect(runOf(app).results).toEqual([expect.objectContaining({ name: 'results/table.csv', old: true })])
  })

  test('runs from its chat: the job the agent proposes is the slice’s', async () => {
    const app = await startApp(world)

    world.plan.link('s_1', 'chat-1')
    await app.session()

    const answer = app.submitJob()

    expect(await app.dialog()).toMatchObject({ slice: { minutes: 30, position: 1, title: 'Count the visits' } })
    await app.press()
    expect(await answer).toMatchObject({ job_id: job().id, status: 'submitted' })
    expect(runOf(app)).toMatchObject({
      item: ITEM,
      origin: 'chat',
      place: 'expedition',
      project: PROJECT,
      session: 'chat-1',
      slice: 's_1',
      state: 'submitted'
    })

    // Its slice is under way: a second job of it is refused, and none is made.
    world.plan.set('s_1', 'running')
    expect(await app.submitJob({ name: 'Again' })).toMatchObject({ position: 1, status: 'slice_not_open' })
    expect(asked(world, 'jobs')).toBe(1)
  })

  test('that is not started, or has a place of its own, takes no job', async () => {
    const app = await startApp(world)

    world.plan.set('s_1', 'waiting')
    expect(await app.submit()).toMatchObject({ status: 'slice_not_open' })
    world.plan.link('s_1', 'chat-1')
    await app.session()
    expect(await app.submitJob()).toMatchObject({ position: 1, status: 'slice_not_open' })
    world.plan.slices({ place: 'hpc' })
    world.plan.set('s_1', 'starting')
    world.plan.link('s_1', 'chat-1')
    expect(await app.submitJob()).toMatchObject({ position: 1, status: 'slice_not_open' })
    expect(asked(world, 'jobs')).toBe(0)
  })
})

describe('what permits a job', () => {
  test('main asks at every level of the project that lets Athena start work', async () => {
    const app = await startApp(world)
    const { sha256 } = await app.scriptOf()

    for (const level of ['full', 'small_jobs', 'asks']) {
      setLevel(world, level)

      const answer = app.submit({ scriptSha256: sha256 })

      await app.press({}, 'decline')
      expect(await answer, level).toEqual({ status: 'not_confirmed', why: 'declined' })
    }

    expect(app.runs()).toEqual([])
    expect(asked(world, 'jobs')).toBe(0)
  })

  test('with the role’s level at read nothing is submitted, stopped or asked', async () => {
    const before = await startApp(world)

    expect(await before.run()).toMatchObject({ status: 'submitted' })
    before.close()

    const app = await startApp(world, { level: 'read' })
    const { sha256, status } = await app.scriptOf()

    expect(status).toBe('ok')
    expect(await app.submit({ scriptSha256: sha256 })).toEqual({ status: 'expedition_level' })
    expect(await app.call(PROJECT_RUN_CHANNELS.cancel, { token: runOf(app).token })).toEqual({ status: 'expedition_level' })
    expect(app.dialogs()).toEqual([])
    expect(asked(world, 'jobs')).toBe(1)
    // It is read as before.
    world.standin.finishRun(itsRun().id)
    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'COMPLETED' } })
  })

  test('the level, the pause and the slice are looked at again after the dialog', async () => {
    const app = await startApp(world)
    const { sha256 } = await app.scriptOf()
    const first = app.submit({ scriptSha256: sha256 })

    await app.dialog()
    world.plan.set('s_1', 'waiting')
    await app.press()
    expect(await first).toMatchObject({ status: 'slice_not_open' })
    world.plan.set('s_1', 'starting')

    const second = app.submit({ scriptSha256: sha256 })

    await app.dialog()
    world.standin.writeFile(world.project, SCRIPT, 'print("another")\n')
    await app.press()
    expect(await second).toMatchObject({ script: SCRIPT, status: 'script_changed' })
    expect(asked(world, 'jobs')).toBe(0)
  })

  test('where Athena may only suggest, the agent’s job is put on the ticket’s page, and the user submits it there', async () => {
    const app = await startApp(world)

    await app.session()
    setLevel(world, 'suggests')
    expect(await app.submitJob()).toEqual({ project: 'Pilot', proposed: true, status: 'project_level' })
    expect(app.dialogs()).toEqual([])
    expect(asked(world, 'jobs')).toBe(0)

    const [proposal] = app.proposals()

    expect(proposal).toMatchObject({
      expedition: { projectId: world.project, projectName: 'Pipelines' },
      place: 'expedition',
      project: PROJECT,
      script: SCRIPT,
      values: { cpu: 1, memory: 2, name: 'Report', runtime: PYTHON }
    })
    // The user's own Submit, in main's dialog, is not the agent's.
    expect(await app.run({ previous: proposal!.token })).toMatchObject({ status: 'submitted' })
    expect(job().name).toMatch(/^Report \(athena [0-9a-f]{16}\)$/)
  })

  test('a chat of a slice makes no other ticket for it where Athena may only suggest', async () => {
    const app = await startApp(world)

    await app.session()
    setLevel(world, 'suggests')
    world.plan.link('s_1', 'chat-1')
    expect(await app.submitJob()).toEqual({ project: 'Pilot', proposed: false, status: 'project_level' })
    expect(app.proposals()).toEqual([])
  })

  test('with row F28 off nothing of it answers, and with F39 off a chat’s job is as it was', async () => {
    const off = await startApp(world, { rows: { F28: 'off' } })

    await expect(off.submit({ scriptSha256: 'a'.repeat(64) })).rejects.toThrow()
    off.close()

    const app = await startApp(world, { rows: { F39: 'off' } })

    await app.session()

    const answer = app.submitJob()

    expect(await app.dialog()).not.toHaveProperty('slice')
    await app.press()
    expect(await answer).toMatchObject({ status: 'submitted' })
    expect(app.runs()).toEqual([])
    expect(job().name).toBe('Report')
  })
})

describe('never twice', () => {
  test('a ticket has one job at a time, and two quick presses make one', async () => {
    const app = await startApp(world)
    const { sha256 } = await app.scriptOf()
    const both = [app.submit({ scriptSha256: sha256 }), app.submit({ scriptSha256: sha256 })]

    expect(await both[1]).toMatchObject({ jobId: null, status: 'already_running' })
    await app.press()
    expect(await both[0]).toMatchObject({ status: 'submitted' })
    expect(await app.submit({ scriptSha256: sha256 })).toMatchObject({ jobId: job().id, status: 'already_running' })
    expect(asked(world, 'jobs')).toBe(1)
  })

  test('killed between create and run, the ticket knows the job in the next app, and there is one', async () => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJobRun', 'before')

    void before.run()
    await killed
    expect(runOf(before)).toMatchObject({ expedition: { runAskedAt: expect.any(String) }, jobId: job().id, state: 'submitted' })
    expect(world.standin.runList(job().id)).toEqual([])

    // Whether that call was carried out nobody knows yet: it is not made again.
    const soon = await startApp(world)

    await look(soon)
    expect(runOf(soon)).toMatchObject({ jobId: job().id, state: 'submitted' })
    expect(await soon.submit({ scriptSha256: runOf(soon).scriptSha256 })).toMatchObject({ jobId: job().id, status: 'already_running' })
    soon.close()

    const app = await startApp(world, { timings: { freshMs: 0 } })

    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, jobId: job().id, state: 'ended' })
    expect(asked(world, 'jobs')).toBe(1)
  })

  test('killed once the job was created and before its id was kept, the next app finds it by its name and starts it', async () => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJob', 'after')

    void before.run()
    await killed
    expect(runOf(before)).toMatchObject({ jobId: null, state: 'intended' })

    const app = await startApp(world)

    // Until it is known the ticket takes no other.
    expect(await app.submit({ scriptSha256: runOf(app).scriptSha256 })).toMatchObject({ status: 'checking' })
    await look(app)
    expect(runOf(app)).toMatchObject({ expedition: { runId: itsRun().id }, item: ITEM, jobId: job().id, slice: 's_1', state: 'submitted' })
    await look(app)
    expect([asked(world, 'jobs'), asked(world, 'runs')]).toEqual([1, 1])
    world.standin.finishRun(itsRun().id, 'ENGINE_SUCCEEDED', { output: 'done\n' })
    await look(app)
    expect(await app.call(PROJECT_RUN_CHANNELS.log, { token: runOf(app).token })).toMatchObject({ status: 'ok', text: 'done\n' })
  })

  test('killed once the run was started, the next app follows it and starts no other', async () => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJobRun', 'after')

    void before.run()
    await killed

    const app = await startApp(world)

    await look(app)
    expect(runOf(app)).toMatchObject({ expedition: { runId: itsRun().id }, state: 'submitted' })
    expect(asked(world, 'runs')).toBe(1)
  })

  test('killed before the job was created, the ticket is free again once that is sure', async () => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJob', 'before')

    void before.run()
    await killed

    const app = await startApp(world)

    await look(app)
    // The call may still be on its way.
    expect(runOf(app)).toMatchObject({ state: 'intended' })
    app.close()

    const later = await startApp(world, { timings: { freshMs: 0 } })

    await look(later)
    expect(runOf(later)).toMatchObject({ jobId: null, state: 'not_submitted' })
    expect(await later.run()).toMatchObject({ status: 'submitted' })
    expect(world.standin.jobList()).toHaveLength(1)
  })

  test.each([
    ['the project is paused', true, 3_600_000],
    ['the Submit is old', false, 0]
  ])('a job found without its run is not started when %s', async (_, paused, startWithinMs) => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJob', 'after')

    void before.run()
    await killed
    setLevel(world, 'asks', paused)

    const app = await startApp(world, { timings: { startWithinMs } })

    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, jobId: job().id, state: 'ended' })
    expect(asked(world, 'runs')).toBe(0)
  })

  test('a creation that was not answered is looked for, and not repeated', async () => {
    const app = await startApp(world)

    world.standin.answerSlowly(Infinity, { only: `/api/v2/projects/${world.project}/jobs` })

    const answer = app.run()

    await vi.waitFor(() => expect(asked(world, 'jobs')).toBe(1), { timeout: 5000 })
    expect(await answer).toMatchObject({ status: 'submit_unknown' })
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'intended' })
    world.standin.resetControls()
    await look(app)
    expect(runOf(app)).toMatchObject({ expedition: { runId: itsRun().id }, jobId: job().id, state: 'submitted' })
    expect(asked(world, 'jobs')).toBe(1)
  }, 20_000)

  test('a chat whose answer was lost is told of the job it has, and gets no second one', async () => {
    const app = await startApp(world)

    world.at.chat('chat-3', world.at.folder('study'))
    await app.session('chat-3')
    world.standin.answerSlowly(Infinity, { only: `/api/v2/projects/${world.project}/jobs` })

    const answer = app.submitJob({}, 'chat-3')

    await app.press()
    expect(await answer).toEqual({ status: 'submit_unknown' })
    world.standin.resetControls()
    // Main looks for it first, and tells the chat once.
    expect(await app.submitJob({}, 'chat-3')).toMatchObject({ job_id: job().id, status: 'already_running' })
    expect(runOf(app)).toMatchObject({ item: null, origin: 'chat', session: 'chat-3', state: 'submitted' })
    expect(asked(world, 'jobs')).toBe(1)
  }, 20_000)
})

describe('what goes wrong', () => {
  test('a key that expired: nothing is submitted, a run that is on its way is kept as it is', async () => {
    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })
    world.standin.finishRun(itsRun().id)
    world.standin.refuseKey()
    await look(app)
    expect(runOf(app)).toMatchObject({ end: null, state: 'submitted' })
    world.standin.refuseKey(false)
    app.app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'COMPLETED' } })

    world.standin.refuseKey()
    world.plan.set('s_1', 'starting')
    expect(await app.scriptOf()).toMatchObject({ failure: 'key_refused', status: 'expedition' })
    expect(await app.submit({ previous: runOf(app).token, scriptSha256: runOf(app).scriptSha256 })).toMatchObject({
      failure: 'key_refused',
      status: 'expedition'
    })
  })

  test('the VPN is off: the submit says so, and nothing is written down', async () => {
    const app = await startApp(world)
    const { sha256 } = await app.scriptOf()

    await world.standin.close()
    expect(await app.submit({ scriptSha256: sha256 })).toEqual({ failure: 'unreachable', status: 'expedition' })
    expect(app.runs()).toEqual([])
  })

  test('the project was removed from the workbench: its run ends with no result, and a new one is refused', async () => {
    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })
    ;(world.standin as unknown as { projects: Map<string, unknown> }).projects.delete(world.project)
    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: '' }, state: 'ended' })
    world.plan.set('s_1', 'starting')
    expect(await app.submit({ previous: runOf(app).token, scriptSha256: runOf(app).scriptSha256 })).toEqual({
      failure: 'not_found',
      status: 'expedition'
    })
    expect(asked(world, 'jobs')).toBe(1)
  })

  test('a job the workbench refuses is not submitted, and the ticket is free', async () => {
    const app = await startApp(world)
    const { sha256 } = await app.scriptOf()
    const answer = app.submit({ scriptSha256: sha256 })

    await app.dialog()
    world.standin.failWith(400, 'bad request', { only: `/api/v2/projects/${world.project}/jobs` })
    await app.press()
    expect(await answer).toEqual({ failure: 'workbench_error', status: 'expedition' })
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'not_submitted' })
    world.standin.resetControls()
    expect(world.standin.jobList()).toEqual([])
  })

  test('a job ran out of memory: a rerun with more is a new job of the same ticket', async () => {
    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })
    world.standin.finishRun(itsRun().id, 'ENGINE_FAILED', { failureReason: 'OOMKilled', output: 'Killed\n' })
    await look(app)

    const first = runOf(app)

    expect(first).toMatchObject({ end: { state: 'OUT_OF_MEMORY' }, state: 'ended' })
    world.plan.set('s_1', 'starting')
    expect(await app.run({ previous: first.token, values: { memory: 6 } })).toMatchObject({ status: 'submitted' })

    const [again] = app.runs()

    expect(again).toMatchObject({ item: ITEM, previous: first.token, values: { cpu: 2, memory: 8, name: 'Compare the two sites' } })
    expect(world.standin.jobList()).toHaveLength(2)
    expect(world.standin.jobList().map(({ name }) => expeditionRunTokenOf(name)).sort()).toEqual([again!.token, first.token].sort())
  })

  test('the user stops it from the ticket', async () => {
    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })

    const { token } = runOf(app)

    expect(await app.call(PROJECT_RUN_CHANNELS.cancel, { token })).toEqual({ status: 'cancelled' })
    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'CANCELLED' }, state: 'ended' })
  })

  test('its files and values are in no log line', async () => {
    const app = await startApp(world)

    expect(await app.run({ values: { arguments: '--site north' } })).toMatchObject({ status: 'submitted' })
    await look(app)
    expect(app.app.log.join('\n')).not.toMatch(/north|hello\.py|Compare the two sites/)
    expect(app.app.sent.filter(([channel]) => channel === EXPEDITION_SUBMIT_CHANNELS.changed).at(-1)?.[1]).toEqual([])
    expect(readFileSync(path.join(world.athenaDir, 'expedition-jobs.json'), 'utf8')).toContain(job().id)
  })
})
