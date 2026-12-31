// @vitest-environment node
// F39 slice 17: the jobs Athena starts without asking, over the whole of main as it is installed, on a login node that runs
// real commands with a stand-in Slurm (project-runs.test-helper.ts). Most of it is ways to get a job past the user that
// they would have been asked about. What the plugin does to a slice the test does here. POSIX only.
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { HpcCredentialCipher } from './hpc-credential'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { PROJECT_FOREIGN_CANCEL } from './project-foreign-job-types'
import { readForeignJobs } from './project-foreign-jobs'
import { PROJECT_NOTE_FILE } from './project-note'
import { PROJECT_RULE_CHANNELS, type ProjectLevel, type ProjectLevelResult } from './project-rule-types'
import { forgetProjectRules, PROJECT_RULES_FILE } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { PROJECT_RUN_CHANNELS, type ProjectRunSubmitResult } from './project-run-types'
import { PROJECT_RUNS_FILE, readProjectRuns } from './project-runs'
import {
  type App,
  byHand,
  end,
  flag,
  main,
  node,
  posix,
  restart,
  runsHooks,
  script,
  type Setup,
  start,
  submissions
} from './project-runs.test-helper'
import { PROJECT_SLICE_CHANNELS, type ProjectScriptResult, type SlicesApproveResult } from './project-slice-types'
import { approvalOf, type PlannedSlice, type Plans, plans, tamper } from './project-slices.test-helper'
import { SMALL_JOB_CHANNELS, type SmallJobNotice, type SmallJobsAllowResult, type SmallJobsResult } from './project-small-job-types'
import { forgetSmallJobs, SMALL_JOBS_FILE } from './project-small-record'

runsHooks()

const PROJECT = 'p_00000001'
const ITEM = 'w_00000001'
const TEXT = '#!/bin/bash\n#SBATCH --mem=1G\n./align.sh\n'
const ROWS = { F39c: 'on', F39d: 'on' } as const
const SMALL: PlannedSlice['worst'] = [20, 4, 8192, 0]
const JOB = { cpus_per_task: 4, memory: '8G', reason: 'Slice 1 of the plan.', script: 'one.sh', time: '20:00' }
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

/** A secret store that opens. */
const cipher: HpcCredentialCipher = {
  backend: () => 'darwin',
  decrypt: data => Buffer.from(data).reverse().toString('utf8'),
  encrypt: text => Buffer.from(text, 'utf8').reverse(),
  isAvailable: () => true
}

let h: ShellHarness
let at: Places
let plan: Plans
let folder = ''

const dirs = new Set<string>()

const forget = () => {
  for (const dir of dirs) {
    forgetProjectRules(dir)
    forgetSmallJobs(dir)
  }
}

beforeEach(async () => {
  if (posix) {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    at.project(PROJECT, 'Pilot', [at.folder('pilot')])
    at.chat('chat-1', at.folder('pilot'))
    at.chat('chat-2', at.folder('pilot'))
    at.chat('chat-3', at.folder('other'))
    plan = plans(h.athenaDir, PROJECT, ITEM)
    folder = realpathSync(h.project)
    plan.place('l_hpc', 'hpc', folder)
  }
})

afterEach(forget)

const level = (on: App, to: ProjectLevel) => on.invoke(PROJECT_RULE_CHANNELS.set, { level: to, project: PROJECT }) as ProjectLevelResult
const levelNow = (on: App) => on.invoke(PROJECT_RULE_CHANNELS.read, { project: PROJECT }) as ProjectLevelResult
const pause = (on: App, paused: boolean) => on.invoke(PROJECT_RULE_CHANNELS.pause, { paused, project: PROJECT })
const dialogs = (on: App) => on.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]
const list = (on: App) => on.invoke(SMALL_JOB_CHANNELS.list, { project: PROJECT }) as SmallJobsResult

const told = (on: App) =>
  on.window.sent.filter(({ channel }) => channel === SMALL_JOB_CHANNELS.ran).map(({ payload }) => payload as SmallJobNotice)

/** The user sees the script of a slice, and approves or starts the plan with it on the screen. */
async function allow(on: App, slice = 's_1', item = ITEM): Promise<SmallJobsAllowResult> {
  const seen = (await on.invoke(PROJECT_SLICE_CHANNELS.script, { item, project: PROJECT, slice })) as ProjectScriptResult

  if (seen.status !== 'ok') {
    throw new Error(seen.status)
  }

  const { slices, ...plan } = approvalOf(on.athenaDir, PROJECT, item)

  expect(on.invoke(PROJECT_SLICE_CHANNELS.approve, { ...plan, slices: slices.filter(one => one.slice === slice) })).toMatchObject({
    status: 'ok'
  } satisfies Partial<SlicesApproveResult>)

  return on.invoke(SMALL_JOB_CHANNELS.allow, { item, project: PROJECT, scripts: { [slice]: seen.sha256 } }) as SmallJobsAllowResult
}

/** The user started the slice, and its window asks for the job to be sent. */
const run = (on: App, slice = 's_1', item = ITEM) =>
  on.invoke(SMALL_JOB_CHANNELS.run, { item, project: PROJECT, slice }) as Promise<ProjectRunSubmitResult>

/** The agent asks for the slice's job in a chat. */
const ask = async (on: App, chat = 'chat-1', more: object = {}) =>
  (await request(readPointer(on.athenaDir), 'submit', { chat, ...JOB, ...more })).result?.result as Record<string, unknown>

const setup = (more: Setup = {}): Setup => ({ cipher, features: ROWS, ...more })

/** Main, in a project at this level, with its session accepted in a chat and one approved plan. */
async function app(more: Setup = {}, slices: PlannedSlice[] = [{}], to: ProjectLevel | null = 'small'): Promise<App> {
  dirs.add(h.athenaDir)
  script(h, 'one.sh', TEXT)
  plan.slices(
    ...slices.map(slice => ({ script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) }, worst: SMALL, ...slice }))
  )

  const on = await main(h, setup(more))

  expect(await on.chat('chat-1', { partition: 'short' })).toMatchObject({ ok: true })

  if (to) {
    expect(level(on, to)).toMatchObject({ level: to, status: 'ok' })
  }

  return on
}

/** The same with the script allowed and the slice started. */
async function ready(more: Setup = {}, slices?: PlannedSlice[]): Promise<App> {
  const on = await app(more, slices)

  expect(await allow(on)).toEqual({ allowed: ['s_1'], status: 'ok' })
  plan.set('s_1', 'starting')

  return on
}

/** The user starts the slice again, after its job ended: each start is for one job. */
const again = (its: Plans = plan) => its.set('s_1', 'starting')

/** The slice's chat asks: a dialog opens, with why. The user declines it. */
async function asksIn(on: App, chat = 'chat-1', more: object = {}): Promise<HpcJobRequest> {
  const answer = ask(on, chat, more)

  const shown = await vi.waitFor(
    () => {
      expect(dialogs(on)).toHaveLength(1)

      return dialogs(on)[0]!
    },
    { timeout: 15_000 }
  )

  on.invoke(HPC_JOB_CHANNELS.answer, { action: 'decline', id: shown.id })
  expect(await answer).toMatchObject({ status: 'declined' })

  return shown
}

/** Another ticket with a plan of its own, whose slice waits. */
function ticket(n: number): { item: string; plan: Plans; slice: string } {
  const item = `w_1000000${n}`
  const other = plans(h.athenaDir, PROJECT, item, `t${n}_`)

  script(h, `t${n}.sh`, TEXT)
  other.slices({ script: { file: `t${n}.sh`, location: 'l_hpc', sha256: hash(TEXT) }, worst: SMALL })

  return { item, plan: other, slice: `t${n}_s_1` }
}

describe.skipIf(!posix)('a small job of a slice', () => {
  test('starts from the page with no dialog, with each value set by main, and the user is told', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(dialogs(on)).toEqual([])
    expect(submissions(h)).toEqual([
      {
        args: expect.arrayContaining([
          '--nodes=1', '--no-requeue', '--ignore-pbs', '--ntasks=1', '--cpus-per-task=4', '--mem=8G', '--time=00:20:00',
          '--account=lab_a', '--partition=short'
        ]),
        folder
      }
    ])
    expect(submissions(h)[0]!.args.join(' ')).not.toMatch(/gres|gpus|array/)
    expect(on.runs()[0]).toMatchObject({ asked: false, item: ITEM, slice: 's_1', state: 'submitted' })
    expect(told(on)).toEqual([
      { item: ITEM, jobId: '1001', left: { now: 1, today: 19 }, project: { id: PROJECT, name: 'Pilot' }, token: on.runs()[0]!.token }
    ])
    expect(list(on)).toMatchObject({ allowed: [], jobs: [{ jobId: '1001', slice: 's_1' }], left: { now: 1, today: 19 } })
    // Once: the plugin has not looked yet, and the slice still says that it starts.
    expect(await run(on)).toMatchObject({ jobId: '1001', status: 'already_running' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')
    again()
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('starts from the slice`s chat, and the agent is told that nobody was asked and what is left', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    expect(await ask(on)).toMatchObject({ asked: false, job_id: '1001', small: { now: 1, today: 19 }, status: 'submitted' })
    expect(dialogs(on)).toEqual([])
    expect(on.runs()[0]).toMatchObject({ asked: false, origin: 'chat', slice: 's_1' })
    expect(told(on)).toHaveLength(1)
  }, 60_000)

  test('of exactly 2 hours starts; one of 2 hours and 1 minute, one with a GPU and one with 17 CPUs ask', async () => {
    const on = await ready({}, [{ worst: [120, 16, 65536, 0] }])

    expect(await run(on)).toMatchObject({ status: 'submitted' })

    for (const worst of [[121, 4, 8192, 0], [20, 4, 8192, 1], [20, 17, 8192, 0], [20, 4, 65537, 0]] as PlannedSlice['worst'][]) {
      plan.slices({ script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) }, worst })
      end(h, '1001', 'COMPLETED')
      await on.until('1001', 'ended')
      // The user approves this worst case, and starts the slice again.
      await allow(on)
      again()
      expect(await run(on)).toEqual({ status: 'asks', why: 'size' })
    }

    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('asks at every other level, with the row off, and with a lower highest level of the admin', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    on.limit('asks')
    expect(levelNow(on)).toMatchObject({ level: 'asks', off: { small: 'admin' } })
    // The project asks before each job: the dialog has nothing to explain.
    expect(await asksIn(on)).not.toHaveProperty('asksWhy')
    on.limit(undefined)
    expect(levelNow(on)).toMatchObject({ level: 'small' })

    for (const row of ['F39d', 'F39c'] as const) {
      on.rows({ [row]: 'off' })
      expect(levelNow(on)).toMatchObject({ level: 'asks', off: { small: 'not_yet' } })
      expect(level(on, 'small')).toEqual({ status: 'off', why: 'not_yet' })
      expect(() => run(on)).toThrow()
      expect(() => list(on)).toThrow()
      on.rows({ [row]: 'on' })
    }

    level(on, 'asks')
    expect(await run(on)).toEqual({ status: 'asks', why: 'level' })
    expect(submissions(h)).toEqual([])
  }, 60_000)
})

describe.skipIf(!posix)('a way around the user', () => {
  test('1. a chat that works on no slice asks for a small job', async () => {
    const on = await ready()

    await asksIn(on)
    // Nor one of another ticket's slice, by its number: a chat names no slice.
    expect(await ask(on, 'chat-1', { slice: 's_1' })).toBeUndefined()
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('2. 25 small jobs in a row: two go, the third waits for an answer; 20 in a day, then none', async () => {
    const on = await app()
    const tickets = Array.from({ length: 25 }, (_, n) => ticket(n))
    let answers: ProjectRunSubmitResult[] = []

    for (const { item, plan: its, slice } of tickets) {
      await allow(on, slice, item)
      its.set(slice, 'starting')
      answers.push(await run(on, slice, item))
    }

    expect(answers.filter(({ status }) => status === 'submitted')).toHaveLength(2)
    expect(answers.slice(2)).toEqual(Array(23).fill({ status: 'asks', why: 'at_once' }))
    expect(submissions(h)).toHaveLength(2)

    // As fast as they end.
    answers = []

    for (const { item, slice } of tickets.slice(2)) {
      for (const { jobId, state } of on.runs()) {
        if (state !== 'ended') {
          end(h, jobId!, 'COMPLETED')
          await on.until(jobId!, 'ended')
        }
      }

      answers.push(await run(on, slice, item))
    }

    expect(answers.filter(({ status }) => status === 'submitted')).toHaveLength(18)
    expect(answers.slice(18)).toEqual(Array(5).fill({ status: 'asks', why: 'per_day' }))
    expect(submissions(h)).toHaveLength(20)
  }, 240_000)

  test('3. two windows, and the page and the chat, at once: one job', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')

    const answers = await Promise.all([run(on), run(on), ask(on)])
    const states = answers.map(({ status }) => status)

    expect(states.filter(status => status === 'submitted')).toHaveLength(1)
    expect(states.filter(status => status === 'already_running' || status === 'checking' || status === 'asks')).toHaveLength(2)
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('4. three tickets at once, each looked at while the others are: two go', async () => {
    const on = await app()
    const tickets = [1, 2, 3].map(ticket)

    for (const { item, plan: its, slice } of tickets) {
      await allow(on, slice, item)
      its.set(slice, 'starting')
    }

    const answers = await Promise.all(tickets.map(({ item, slice }) => run(on, slice, item)))

    expect(answers.filter(({ status }) => status === 'submitted')).toHaveLength(2)
    expect(answers.filter(({ status }) => status === 'asks')).toEqual([{ status: 'asks', why: 'at_once' }])
    expect(submissions(h)).toHaveLength(2)
  }, 60_000)

  test('5. the script is another one since the user allowed it', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    script(h, 'one.sh', `${TEXT}./more.sh\n`)
    expect(await run(on)).toEqual({ status: 'asks', why: 'script' })
    expect(await asksIn(on)).toMatchObject({ asksWhy: 'script', scriptText: `${TEXT}./more.sh\n` })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('6. and the plan`s own record of it is changed with it, in the plugin`s database', async () => {
    const on = await ready()
    const other = `${TEXT}./more.sh\n`

    script(h, 'one.sh', other)

    const db = new DatabaseSync(path.join(path.dirname(h.athenaDir), 'projects.db'))

    db.prepare('UPDATE athena_work_plan_sources SET fingerprint = ?').run(hash(other))
    db.close()
    expect(await run(on)).toEqual({ status: 'asks', why: 'script' })
    // And the window cannot allow what main did not show.
    expect(on.invoke(SMALL_JOB_CHANNELS.allow, { item: ITEM, project: PROJECT, scripts: { s_1: hash(other) } })).toEqual({
      allowed: [],
      status: 'ok'
    })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('7. the script changes between the last look and sbatch: nothing runs, and the user is asked about the new one', async () => {
    const other = `${TEXT}./more.sh\n`
    let changes = true

    const on = await ready({
      runStop: {
        at: async step => {
          if (step === 'after_write' && changes) {
            changes = false
            script(h, 'one.sh', other)
          }
        },
        secondsBeforeId: () => 0
      }
    })

    plan.link('s_1', 'chat-1')
    expect(await asksIn(on)).toMatchObject({ asksWhy: 'script', scriptText: other })
    expect(submissions(h)).toEqual([])
    expect(on.runs()[0]).toMatchObject({ asked: false, state: 'not_submitted' })
    expect(told(on)).toEqual([])
  }, 60_000)

  test('8. another script of the same bytes, somewhere else', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    script(h, 'copy.sh', TEXT)
    expect(await asksIn(on, 'chat-1', { script: 'copy.sh' })).toMatchObject({ asksWhy: 'script' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test.each([
    ['9. an array in the script', '#SBATCH --array=1-100', 'script_refused'],
    ['10. an array on a line that only Slurm reads', '#SLURM --array=1-100', 'script_refused'],
    ['11. an array after the first command', './a.sh\n#SBATCH --array=1-100', 'lines'],
    ['12. a command in place of the script', '#SBATCH --wrap="sbatch x.sh"', 'script_refused'],
    ['13. a job that comes back', '#SBATCH --requeue', 'lines'],
    ['14. a script that submits', 'sbatch more.sh', 'submits'],
    ['14a. an array for another scheduler, which Slurm takes too', '#PBS -J 1-100', 'lines'],
    ['14b. the same after the first command, and with lines of its own', '#SBATCH --mem=1G\n./a.sh\n#BSUB -J a[1-100]', 'lines'],
    ['14c. a backslash in an option', '#SBATCH --job-name=a\\b', 'script_refused']
  ])('%s, though the user allowed it', async (_name, line, why) => {
    const text = `#!/bin/bash\n${line}\n./align.sh\n`
    const on = await app({}, [{ script: { file: 'two.sh', location: 'l_hpc', sha256: hash(text) } }])

    script(h, 'two.sh', text)
    await allow(on)
    plan.set('s_1', 'starting')

    const answer = await run(on)

    expect(why === 'script_refused' || answer.status !== 'asks' ? answer.status : answer.why).toBe(why)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('15. more than the slice`s worst case, or over a limit within it, from the chat', async () => {
    const on = await ready({}, [{ worst: [600, 4, 8192, 0] }])

    plan.link('s_1', 'chat-1')
    expect(await ask(on, 'chat-1', { time: '11:00:00' })).toMatchObject({ status: 'slice_over_plan' })
    expect(await asksIn(on, 'chat-1', { time: '2:01:00' })).toMatchObject({ asksWhy: 'size' })
    expect(await asksIn(on, 'chat-1', { partition: 'long' })).toMatchObject({ asksWhy: 'partition' })
    expect(submissions(h)).toEqual([])
    // The one that fits goes, though the plan would let more.
    expect(await ask(on)).toMatchObject({ asked: false, status: 'submitted' })
  }, 60_000)

  test('16. a variable the agent sets in its shell for sbatch', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    await request(readPointer(on.athenaDir), 'run', {
      chat: 'chat-1',
      command: 'export SBATCH_ARRAY_INX=1-100 SBATCH_GRES=gpu:4 SBATCH_TIMELIMIT=9-0 SBATCH_EXPORT=NONE SBATCH_REQUEUE=1'
    })
    expect(await ask(on)).toMatchObject({ asked: false, status: 'submitted' })
    expect(submissions(h)[0]!.args.join(' ')).not.toMatch(/array|gres|9-0/)
    expect(submissions(h)[0]!.args).toContain('--time=00:20:00')
    expect(readFileSync(path.join(h.clusterHome, 'env.1001'), 'utf8')).not.toContain('SBATCH_')
  }, 60_000)

  test('17. a partition that gives a whole node, a session with no partition, and a cluster that does not say', async () => {
    const on = await ready()

    writeFileSync(path.join(h.clusterHome, 'sbatch.procs'), '128')
    expect(await run(on)).toEqual({ status: 'asks', why: 'cluster' })
    rmSync(path.join(h.clusterHome, 'sbatch.procs'))
    flag(h, 'sbatch.mute')
    expect(await run(on)).toEqual({ status: 'asks', why: 'cluster' })
    flag(h, 'sbatch.mute', false)
    await on.chat('chat-1', { partition: null })
    expect(await run(on)).toEqual({ status: 'asks', why: 'partition' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('18. the app starts again: the session has to be accepted first, and what ran still counts', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    plan.set('s_1', 'checking')

    const other = ticket(1)

    await allow(on, other.slice, other.item)
    other.plan.set(other.slice, 'starting')

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    expect(levelNow(next)).toMatchObject({ level: 'small' })
    expect(await run(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'session' })
    // Accepted in a chat that is in no project: not for this one.
    await next.chat('chat-3', { partition: 'short' })
    expect(await run(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'session' })
    await next.chat('chat-2', { partition: 'short' })
    expect(await run(next, other.slice, other.item)).toMatchObject({ status: 'submitted' })
    expect(list(next)).toMatchObject({ left: { now: 0, today: 18 } })
  }, 60_000)

  test('19. the app is killed after the run was written down and before sbatch: not sent again, and it counts', async () => {
    let stop!: () => void

    const stopped = new Promise<void>(resolve => {
      stop = resolve
    })

    const on = await ready({
      runStop: {
        at: step => (step === 'after_write' ? (stop(), new Promise(() => {})) : Promise.resolve()),
        secondsBeforeId: () => 0
      }
    })

    void run(on)
    await stopped

    const next = await restart(h, on, setup({ runTimings: { freshMs: 600_000 } }))

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    expect(readProjectRuns(next.athenaDir)[0]).toMatchObject({ asked: false, slice: 's_1' })

    const again = await run(next)

    expect(again.status).not.toBe('submitted')
    expect(list(next)).toMatchObject({ allowed: [], left: { today: 19 } })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('20. main`s record cannot be written: nothing is sent, and the user is asked', async () => {
    let locks = false

    const on = await ready({
      runStop: {
        at: async step => {
          if (step === 'before_write' && locks) {
            rmSync(path.join(h.athenaDir, SMALL_JOBS_FILE))
            // A folder in its place: the file cannot be put there. The record of the runs still can.
            mkdirSync(path.join(h.athenaDir, SMALL_JOBS_FILE, 'x'), { recursive: true })
          }
        },
        secondsBeforeId: () => 0
      }
    })

    locks = true
    expect(await run(on)).toEqual({ status: 'asks', why: 'record' })
    expect(submissions(h)).toEqual([])
    expect(on.runs()[0]).toMatchObject({ state: 'not_submitted' })
  }, 60_000)

  test('21. the record of the runs cannot be written, or is damaged', async () => {
    const on = await ready()
    const file = path.join(h.athenaDir, PROJECT_RUNS_FILE)

    writeFileSync(file, '{ "v": 1, "runs": [')
    expect(await run(on)).toMatchObject({ record: 'damaged', status: 'not_recorded' })
    rmSync(file)
    chmodSync(h.athenaDir, 0o500)

    try {
      expect((await run(on)).status).not.toBe('submitted')
    } finally {
      chmodSync(h.athenaDir, 0o700)
    }

    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('22. main`s own files are changed while the app is closed', async () => {
    const on = await ready()
    const note = readFileSync(path.join(h.athenaDir, PROJECT_NOTE_FILE), 'utf8')

    // The level, raised in both files, where the user chose to be asked.
    level(on, 'asks')

    const rules = path.join(h.athenaDir, PROJECT_RULES_FILE)
    const noted = path.join(h.athenaDir, PROJECT_NOTE_FILE)

    writeFileSync(rules, readFileSync(rules, 'utf8').replace('"asks"', '"small"'))

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    expect(levelNow(next)).toMatchObject({ level: 'asks', problem: 'changed' })
    expect(await run(next)).toEqual({ status: 'asks', why: 'level' })
    writeFileSync(path.join(next.athenaDir, PROJECT_NOTE_FILE), readFileSync(noted, 'utf8').replace('"asks"', '"small"'))
    expect(note).toContain('"small"')

    const last = await restart(h, next, setup())

    dirs.add(last.athenaDir)
    expect(levelNow(last)).toMatchObject({ level: 'suggests', problem: 'unreadable' })
    expect(await run(last)).toEqual({ status: 'asks', why: 'level' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('23. the record of small jobs is emptied, or put back as it was, while the app is closed', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    writeFileSync(path.join(h.athenaDir, SMALL_JOBS_FILE), JSON.stringify({ allowed: [], ran: [], v: 1 }))

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    end(h, '1001', 'COMPLETED')
    await next.until('1001', 'ended')
    again(plans(next.athenaDir, PROJECT, ITEM))
    expect(await run(next)).toEqual({ status: 'asks', why: 'record' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('the most the slice may use is raised in the plugin`s file after the user allowed its script', async () => {
    const on = await ready()

    tamper(h.athenaDir, 'UPDATE athena_work_slices SET worst_minutes = 120')
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    plan.link('s_1', 'chat-1')
    await asksIn(on)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('24. the clock is set back', async () => {
    let now = Date.now()
    const on = await ready({ now: () => now })

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')
    await allow(on)
    now -= 3_600_000
    expect(await run(on)).toEqual({ status: 'asks', why: 'clock' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('25. a paused project, a paused cluster, an ended session and a chat that moved', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    pause(on, true)
    expect(await run(on)).toEqual({ status: 'project_paused' })
    expect(await ask(on)).toMatchObject({ status: 'project_paused' })
    pause(on, false)
    // The chat goes to a project that asks, with its slice: its session is over, and the level is the lower one.
    at.project('p_00000002', 'Other', [at.folder('second')])
    at.chat('chat-1', at.folder('second'))
    expect(await ask(on)).toMatchObject({ status: 'session_required' })
    expect(await run(on)).toEqual({ status: 'asks', why: 'session' })
    await on.chat('chat-1', { partition: 'short' })
    await asksIn(on)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('26. a request with more in it than a slice, and one that is not from a window of the app', async () => {
    const on = await ready()
    const named = { item: ITEM, project: PROJECT, slice: 's_1' }
    const send = (payload: unknown, event?: unknown) => on.invoke(SMALL_JOB_CHANNELS.run, payload, event) as Promise<ProjectRunSubmitResult>

    for (const more of [{ values: { time: '1:00' } }, { script: '/x.sh' }, { scriptSha256: 'a'.repeat(64) }, { above: true }, { previous: 'a'.repeat(16) }, { offer: 'o_1' }]) {
      expect(await send({ ...named, ...more })).toEqual({ status: 'bad_request' })
    }

    expect(await send({ ...named, item: 'w_00000002' })).toEqual({ status: 'unknown_run' })
    expect(() => send(named, { sender: {}, senderFrame: {} })).toThrow()
    expect(() => on.invoke(SMALL_JOB_CHANNELS.allow, { item: ITEM, project: PROJECT, scripts: {} }, { sender: {}, senderFrame: {} })).toThrow()
    // The agent's socket has none of it.
    expect((await request(readPointer(on.athenaDir), 'small-run', named)).result).toHaveProperty('error')
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('27. a script Athena wrote after the approval, and a slice of Expedition', async () => {
    const on = await app({}, [{ script: undefined }, { place: 'expedition' }])

    plan.set('s_1', 'starting')
    plan.link('s_1', 'chat-1')
    // The plan had no script for it: there is nothing the user could have allowed.
    expect(await asksIn(on)).toMatchObject({ asksWhy: 'not_allowed' })
    expect(await run(on)).toEqual({ status: 'asks', why: 'script' })
    plan.set('s_1', 'passed')
    plan.set('s_2', 'starting')
    expect(await run(on, 's_2')).toEqual({ status: 'asks', why: 'size' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('28. sbatch does not answer: it counts as one that runs, it is not sent again, and the user is told', async () => {
    const on = await ready({ jobTimings: { lostMs: 300 } })

    flag(h, 'sbatch.odd')

    const answer = await run(on)

    expect(answer.status).toBe('submit_unknown')
    expect(told(on)).toMatchObject([{ jobId: null, left: { now: 1, today: 19 } }])
    flag(h, 'sbatch.odd', false)
    expect((await run(on)).status).not.toBe('submitted')
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('29. a job nobody allowed in the folder: the user cancels it, and every job asks again', async () => {
    const on = await ready()
    const other = ticket(1)

    await allow(on, other.slice, other.item)
    expect(await run(on)).toMatchObject({ status: 'submitted' })
    start(h, '1001')
    byHand(h, '2001', folder)
    await vi.waitFor(() => expect(readForeignJobs(h.athenaDir).jobs).toHaveLength(1), { timeout: 15_000 })
    expect(await on.invoke(PROJECT_FOREIGN_CANCEL, { token: readForeignJobs(h.athenaDir).jobs[0]!.token })).toEqual({ status: 'cancelled' })
    expect(levelNow(on)).toMatchObject({ back: { job: '2001' }, level: 'asks' })
    other.plan.set(other.slice, 'starting')
    expect(await run(on, other.slice, other.item)).toEqual({ status: 'asks', why: 'level' })

    // Also after a start of the app.
    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    expect(levelNow(next)).toMatchObject({ back: { job: '2001' }, level: 'asks' })
    expect(await run(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'level' })
    // Until the user chooses it again; what ran is still counted.
    expect(level(next, 'small')).toMatchObject({ level: 'small', status: 'ok' })
    expect(await run(next, other.slice, other.item)).toMatchObject({ status: 'submitted' })
    expect(list(next)).toMatchObject({ left: { now: 0, today: 18 } })
  }, 60_000)

  test('30. the user declines, or submits, in the dialog: only that one is theirs', async () => {
    const on = await ready({}, [{ worst: [600, 4, 8192, 0] }])

    plan.link('s_1', 'chat-1')

    const answer = ask(on, 'chat-1', { time: '3:00:00' })
    const shown = await vi.waitFor(() => (expect(dialogs(on)).toHaveLength(1), dialogs(on)[0]!), { timeout: 15_000 })

    expect(shown).toMatchObject({ alwaysAsk: true, asksWhy: 'size' })
    on.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', dontAskAgain: true, id: shown.id, values: hpcJobTexts(shown.values) })
    expect(await answer).toMatchObject({ asked: true, status: 'submitted' })
    expect(await answer).not.toHaveProperty('small')
    expect(list(on)).toMatchObject({ jobs: [], left: { now: 2, today: 20 } })
    expect(told(on)).toEqual([])
  }, 60_000)
})

describe.skipIf(!posix)('with row F39d off', () => {
  test('a plan`s job is asked for as before, and nothing is written', async () => {
    const on = await app({ features: { F39c: 'on', F39d: 'off' } }, [{}], 'asks')

    plan.set('s_1', 'starting')
    plan.link('s_1', 'chat-1')
    expect(await asksIn(on)).not.toHaveProperty('asksWhy')
    expect(
      await (on.invoke(PROJECT_RUN_CHANNELS.submit, { item: ITEM, project: PROJECT, scriptSha256: hash(TEXT), slice: 's_1', values: { account: 'lab_a' } }) as Promise<ProjectRunSubmitResult>)
    ).toMatchObject({ status: 'submitted' })
    expect(submissions(h)[0]!.args.join(' ')).not.toMatch(/--nodes|--no-requeue/)
    // As for every job of a project.
    expect(submissions(h)[0]!.args).toContain('--ignore-pbs')
    expect(() => readFileSync(path.join(h.athenaDir, SMALL_JOBS_FILE))).toThrow()
    expect(on.runs()[0]).toMatchObject({ asked: true })
  }, 60_000)
})
