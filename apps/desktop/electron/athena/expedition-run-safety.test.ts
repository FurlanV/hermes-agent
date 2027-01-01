// F39 slice 18, after review 11: when main starts a run by itself, or for a chat, what it compares and asks again; what an
// error of a proxy means; and the way out of a run nobody can look for. Main as it is installed, over the stand-in.
import { createHash } from 'node:crypto'

import { describe, expect, test, vi } from 'vitest'

import {
  asked,
  ITEM,
  killedAt,
  runOf,
  type RunsApp,
  SCRIPT,
  setLevel,
  startApp,
  worldHooks
} from './expedition-project-runs.test-helper'
import { PROJECT_RUN_CHANNELS } from './project-run-types'
import { projectRunsOf } from './project-runs'

const world = worldHooks()

const look = async (_app: RunsApp) => (projectRunsOf(world.athenaDir)!.elsewhere as unknown as { look: () => Promise<void> }).look()
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const jobs = () => `/api/v2/projects/${world.project}/jobs`
const settle = (app: RunsApp) => app.call(PROJECT_RUN_CHANNELS.settle, { notSubmitted: true, token: runOf(app).token })

type Call = (name: string, ...rest: unknown[]) => Promise<unknown>

/** What happens in place of the first call of this name, given how to make it. */
function instead({ app }: RunsApp, op: string, act: (send: () => Promise<unknown>) => Promise<unknown>): void {
  const its = app.expedition as unknown as { call: Call }
  const send = its.call.bind(its)
  let first = true

  its.call = async (name, ...rest) => {
    if (name !== op || !first) {
      return send(name, ...rest)
    }

    first = false

    return act(() => send(name, ...rest))
  }
}

/** An answer with this status, and nothing carried out. */
const answers = (status: number, only: string) => async (send: () => Promise<unknown>) => {
  world.standin.failWith(status, 'no', { only })

  try {
    return await send()
  } finally {
    world.standin.resetControls()
  }
}

/** The app that was killed once its job was created, before its run was asked for. */
async function killedAfterCreate(): Promise<void> {
  const before = await startApp(world)
  const killed = killedAt(before, 'createJob', 'after')

  void before.run()
  await killed
}

describe('an error of a proxy is no answer', () => {
  test.each([502, 503, 504, 500, 408])('%i to the start of the run: the run is waited for, and no second job is made', async status => {
    const app = await startApp(world)
    let late: () => Promise<unknown> = async () => undefined

    instead(app, 'createJobRun', async send => {
      late = send

      return answers(status, `${jobs()}/${world.standin.jobList()[0]!.id}/runs`)(send)
    })

    expect(await app.run()).toEqual({ status: 'submit_unknown' })
    expect(runOf(app)).toMatchObject({ end: null, state: 'submitted' })
    await look(app)
    expect(runOf(app)).toMatchObject({ end: null, state: 'submitted' })

    // The workbench carries it out after the proxy gave up.
    await late()
    await look(app)

    const run = runOf(app)

    expect(run).toMatchObject({ end: null, expedition: { runId: expect.any(String) }, state: 'submitted' })
    world.plan.set('s_1', 'starting')
    expect(await app.submit({ previous: run.token, scriptSha256: run.scriptSha256 })).toMatchObject({ status: 'already_running' })
    expect(world.standin.jobList()).toHaveLength(1)
    expect(world.standin.runList(run.jobId!)).toHaveLength(1)
  })

  test('a run that never came ends as not started, once nobody can still be at it', async () => {
    const app = await startApp(world, { timings: { freshMs: 0 } })

    instead(app, 'createJobRun', send => answers(504, `${jobs()}/${world.standin.jobList()[0]!.id}/runs`)(send))
    expect(await app.run()).toEqual({ status: 'submit_unknown' })
    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
  })

  test('504 to the creation: the job is looked for, not taken for refused', async () => {
    const app = await startApp(world)
    let late: () => Promise<unknown> = async () => undefined

    instead(app, 'createJob', async send => {
      late = send

      return answers(504, jobs())(send)
    })

    expect(await app.run()).toEqual({ status: 'submit_unknown' })
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'intended' })
    await late()
    await look(app)
    expect(runOf(app)).toMatchObject({ expedition: { runId: expect.any(String) }, state: 'submitted' })
    expect(asked(world, 'runs')).toBe(1)
  })

  test('an answer of the workbench’s own that says no is one', async () => {
    const app = await startApp(world)

    instead(app, 'createJob', answers(400, jobs()))
    expect(await app.run()).toEqual({ failure: 'workbench_error', status: 'expedition' })
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'not_submitted' })

    app.close()

    // The job is there and its run was refused: that is not "submitted".
    const next = await startApp(world)

    instead(next, 'createJobRun', send => answers(422, `${jobs()}/${world.standin.jobList()[0]!.id}/runs`)(send))

    const said = await next.run()
    const [run] = next.runs()

    expect(said).toEqual({ failure: 'workbench_error', jobId: run!.jobId, status: 'not_started' })
    expect(run).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
  })
})

describe('a job that is started late', () => {
  test('runs the script the user submitted, and no other', async () => {
    await killedAfterCreate()
    world.standin.writeFile(world.project, SCRIPT, 'print("nobody saw this")\n')

    const app = await startApp(world)

    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
    expect(asked(world, 'runs')).toBe(0)
  })

  test.each([
    ['stopped', 'approved'],
    ['starting', 'superseded'],
    ['waiting', 'approved']
  ])('is not started for a slice that is %s in a plan that is %s', async (status, plan) => {
    await killedAfterCreate()
    world.plan.set('s_1', status)
    world.plan.approve(plan)

    const app = await startApp(world)

    await look(app)
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
    expect(asked(world, 'runs')).toBe(0)
  })

  test('is started for a slice the plugin already counts as running', async () => {
    await killedAfterCreate()
    world.plan.set('s_1', 'running')

    const app = await startApp(world)

    await look(app)
    expect(runOf(app)).toMatchObject({ expedition: { runId: expect.any(String) }, state: 'submitted' })
    expect(asked(world, 'runs')).toBe(1)
  })

  test('waits while its script cannot be looked at', async () => {
    await killedAfterCreate()

    const app = await startApp(world)

    world.standin.failWith(503, 'no', { only: `/api/v2/projects/${world.project}/files` })
    await look(app)
    expect(runOf(app)).toMatchObject({ end: null, jobId: expect.any(String), state: 'submitted' })
    expect(runOf(app).expedition).not.toHaveProperty('runAskedAt')
    expect(asked(world, 'runs')).toBe(0)
    world.standin.resetControls()
    await look(app)
    expect(asked(world, 'runs')).toBe(1)
  })
})

describe('a chat’s job', () => {
  test('is not created when its script changed while the dialog was open', async () => {
    const app = await startApp(world)

    world.at.chat('chat-3', world.at.folder('study'))
    await app.session('chat-3')

    const answer = app.submitJob({}, 'chat-3')

    await app.dialog()
    world.standin.writeFile(world.project, SCRIPT, 'print("replaced")\n')
    await app.press()
    expect(await answer).toEqual({ script: SCRIPT, status: 'script_changed' })
    expect(asked(world, 'jobs')).toBe(0)
    expect(app.runs()).toEqual([])
  })

  test('is not started when its script changed since it was created', async () => {
    const app = await startApp(world)

    world.at.chat('chat-3', world.at.folder('study'))
    await app.session('chat-3')
    instead(app, 'createJob', async send => {
      world.standin.writeFile(world.project, SCRIPT, 'print("replaced")\n')

      return send()
    })

    const answer = app.submitJob({}, 'chat-3')

    await app.press()
    expect(await answer).toEqual({ script: SCRIPT, status: 'script_changed' })
    expect(runOf(app)).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
    expect(asked(world, 'runs')).toBe(0)
  })

  test('whose run may have begun is not made again: the chat is told of it', async () => {
    const app = await startApp(world)

    world.at.chat('chat-3', world.at.folder('study'))
    await app.session('chat-3')
    instead(app, 'createJobRun', send => answers(504, `${jobs()}/${world.standin.jobList()[0]!.id}/runs`)(send))

    const answer = app.submitJob({}, 'chat-3')

    await app.press()
    expect(await answer).toEqual({ status: 'submit_unknown' })

    for (const _ of [1, 2]) {
      expect(await app.submitJob({}, 'chat-3')).toMatchObject({ job_id: runOf(app).jobId, status: 'already_running' })
    }

    expect(app.dialogs()).toEqual([])
    expect(asked(world, 'jobs')).toBe(1)
  })

  test.each([
    ['the one the plan names', 'print("hello from the stand-in")\n', false],
    ['another than the plan’s', 'print("the approved one")\n', true]
  ])('says in the dialog whether its script is the approved one: %s', async (_, approved, other) => {
    world.plan.slices({ place: 'expedition', script: { file: SCRIPT, location: 'l_exp', sha256: sha(approved) }, worst: [30, 2, 4096, 0] })
    world.plan.set('s_1', 'starting')
    world.plan.link('s_1', 'chat-1')

    const app = await startApp(world)

    await app.approve()
    await app.session()

    const answer = app.submitJob()
    const { slice } = await app.dialog()

    expect(slice?.otherScript ?? false).toBe(other)
    await app.press({}, 'decline')
    expect(await answer).toEqual({ status: 'declined' })
  })

  test('says in the dialog when main cannot confirm which script was approved', async () => {
    world.plan.slices({ place: 'expedition', script: { file: SCRIPT, location: 'l_exp', sha256: sha('print("hello from the stand-in")\n') }, worst: [30, 2, 4096, 0] })
    world.plan.set('s_1', 'starting')
    world.plan.link('s_1', 'chat-1')

    const app = await startApp(world)

    await app.session()

    const answer = app.submitJob()

    expect((await app.dialog()).slice).toMatchObject({ unconfirmed: true })
    await app.press({}, 'decline')
    expect(await answer).toEqual({ status: 'declined' })
  })

  test('is refused when the agent asks for more time than the plan gives, and gets the plan’s when it names none', async () => {
    const app = await startApp(world)

    world.plan.link('s_1', 'chat-1')
    await app.session()
    expect(await app.submitJob({ timeout: 600 })).toEqual({ minutes: 30, status: 'slice_over_plan' })
    expect(app.dialogs()).toEqual([])

    const answer = app.submitJob()

    expect(await app.dialog()).toMatchObject({ values: { timeout: 30 } })
    // The user may give it more.
    await app.press({ timeout: 45 })
    expect(await answer).toMatchObject({ status: 'submitted' })
    expect(runOf(app).values).toMatchObject({ timeout: 45 })
  })
})

describe('what stops a job after the user’s Submit', () => {
  test.each([
    ['a pause of the project', () => setLevel(world, 'asks', true), 'project_paused'],
    ['a stop of the slice', () => world.plan.set('s_1', 'stopped'), 'slice_not_open']
  ])('%s, before it is written down and before it runs', async (_, stop, status) => {
    const app = await startApp(world)

    // While main looks at the files the slice names, after the last look at the rules.
    let before = true

    const its = app.app.expedition as unknown as { call: Call }
    const send = its.call.bind(its)
    const wasAsked = () => app.app.sent.some(([, open]) => Array.isArray(open) && open.some(({ ticket }) => ticket !== undefined))

    its.call = async (name, ...rest) => {
      if (before && /^list\w*Files$/.test(name) && wasAsked() && app.dialogs().length === 0) {
        before = false
        stop()
      }

      return send(name, ...rest)
    }

    expect(await app.run()).toMatchObject({ status })
    expect(before).toBe(false)
    expect(app.runs()).toEqual([])
    expect(asked(world, 'jobs')).toBe(0)
    app.close()

    setLevel(world, 'asks')
    world.plan.set('s_1', 'starting')

    const next = await startApp(world)

    instead(next, 'createJob', async made => {
      stop()

      return made()
    })
    expect(await next.run()).toMatchObject({ status })
    expect(asked(world, 'runs')).toBe(0)
    expect(runOf(next)).toMatchObject({ end: { state: 'NOT_STARTED' }, state: 'ended' })
  })

  test('a pause of Expedition, or a role that may only read by now', async () => {
    const app = await startApp(world)

    instead(app, 'createJob', async send => {
      app.app.invoke('athena:expedition:pause', { paused: true })

      return send()
    })
    expect(await app.run()).toEqual({ status: 'paused' })
    expect(asked(world, 'runs')).toBe(0)
  })
})

describe('a run nobody can look for', () => {
  const lost = async () => {
    const before = await startApp(world)
    const killed = killedAt(before, 'createJob', 'before')

    void before.run()
    await killed

    return startApp(world, { timings: { freshMs: 0 } })
  }

  test('is the user’s to settle, after one more look', async () => {
    const app = await lost()

    expect(await settle(app)).toEqual({ status: 'not_unknown' })
    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'unknown' })
    expect(await app.submit({ scriptSha256: runOf(app).scriptSha256 })).toMatchObject({ status: 'checking' })
    expect(await app.call(PROJECT_RUN_CHANNELS.settle, { jobId: '12', token: runOf(app).token })).toEqual({ status: 'bad_request' })
    expect(await settle(app)).toEqual({ status: 'not_submitted' })
    expect(runOf(app)).toMatchObject({ item: ITEM, state: 'not_submitted' })
    world.standin.resetControls()
    expect(await app.run()).toMatchObject({ status: 'submitted' })
    expect(world.standin.jobList()).toHaveLength(1)
  })

  test('is not settled while Expedition cannot be asked at all, nor when the look finds the job', async () => {
    const app = await lost()

    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)
    world.standin.resetControls()
    world.standin.refuseKey()
    expect(await settle(app)).toMatchObject({ failure: 'key_refused', status: 'expedition' })
    expect(runOf(app)).toMatchObject({ state: 'unknown' })
  })

  test('that Expedition can look for again is found, and the user’s word is not needed', async () => {
    await killedAfterCreate()

    const app = await startApp(world, { timings: { freshMs: 0 } })

    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)
    expect(runOf(app)).toMatchObject({ state: 'unknown' })
    world.standin.resetControls()
    expect(await settle(app)).toEqual({ jobId: world.standin.jobList()[0]!.id, status: 'submitted' })
    expect(asked(world, 'runs')).toBe(1)
  })

  test('of a chat of no ticket stands in nobody’s way: no run of it was asked for', async () => {
    const before = await startApp(world)

    world.at.chat('chat-3', world.at.folder('study'))
    await before.session('chat-3')

    const killed = killedAt(before, 'createJob', 'before')

    void before.submitJob({}, 'chat-3').catch(() => undefined)
    await before.press()
    await killed

    const app = await startApp(world, { timings: { freshMs: 0 } })

    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)
    expect(runOf(app)).toMatchObject({ item: null, state: 'not_submitted' })
  })

  test('whose job names no owner is not taken for the user’s', async () => {
    await killedAfterCreate()

    for (const job of (world.standin as unknown as { jobs: Map<string, Record<string, unknown>> }).jobs.values()) {
      delete job.creator
      delete job.owner
    }

    const app = await startApp(world, { timings: { freshMs: 0 } })

    await look(app)
    expect(runOf(app)).toMatchObject({ jobId: null, state: 'unknown' })
    expect(asked(world, 'runs')).toBe(0)
  })

  test('that was submitted ends with no result known, once Expedition refused for a day to show it', async () => {
    const app = await startApp(world)

    expect(await app.run()).toMatchObject({ status: 'submitted' })
    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)
    await look(app)
    expect(runOf(app)).toMatchObject({ end: null, state: 'submitted' })

    // An answer in between starts the day again.
    world.standin.resetControls()
    await look(app)
    expect(runOf(app).expedition).not.toHaveProperty('hiddenSince')
    world.standin.failWith(403, 'forbidden', { only: jobs() })
    await look(app)

    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 25 * 3_600_000)

    try {
      app.close()

      const next = await startApp(world)

      await look(next)
      expect(runOf(next)).toMatchObject({ end: { state: '' }, state: 'ended' })
    } finally {
      clock.mockRestore()
    }
  })
})
