// @vitest-environment node
// F39 slice 17: the jobs Athena starts without asking, over the whole of main as it is installed, on a login node that runs
// real commands with a stand-in Slurm (project-runs.test-helper.ts). Most of it is ways to get a job past the user that
// they would have been asked about. What the plugin does to a slice the test does here. POSIX only.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { HPC_SESSION_CHANNELS, type HpcSessionRequest } from './hpc-agent-session-types'
import type { HpcCredentialCipher } from './hpc-credential'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { HPC_JOBS_FILE } from './hpc-kept-jobs'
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
  jobEnvironment,
  main,
  node,
  posix,
  restart,
  runsHooks,
  script,
  type Setup,
  slurmCalls,
  slurmFolder,
  start,
  submissions
} from './project-runs.test-helper'
import { PROJECT_SLICE_CHANNELS, type ProjectScriptResult, type SlicesApproveResult } from './project-slice-types'
import { approvalOf, type PlannedSlice, type Plans, plans, tamper } from './project-slices.test-helper'
import { SMALL_JOB_CHANNELS, type SmallJobNotice, type SmallJobsResult } from './project-small-job-types'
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

afterEach(() => {
  forget()
  screen.clear()
})

const level = (on: App, to: ProjectLevel) => on.invoke(PROJECT_RULE_CHANNELS.set, { level: to, project: PROJECT }) as ProjectLevelResult
const levelNow = (on: App) => on.invoke(PROJECT_RULE_CHANNELS.read, { project: PROJECT }) as ProjectLevelResult
const pause = (on: App, paused: boolean) => on.invoke(PROJECT_RULE_CHANNELS.pause, { paused, project: PROJECT })
const dialogs = (on: App) => on.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]
const list = (on: App) => on.invoke(SMALL_JOB_CHANNELS.list, { project: PROJECT }) as SmallJobsResult

const told = (on: App) =>
  on.window.sent.filter(({ channel }) => channel === SMALL_JOB_CHANNELS.ran).map(({ payload }) => payload as SmallJobNotice)

/** The script of each slice that was on the screen, by its SHA-256. */
const screen = new Map<string, string>()

/** Main shows the script of a slice in a window. */
async function sees(on: App, slice = 's_1', item = ITEM): Promise<void> {
  const seen = (await on.invoke(PROJECT_SLICE_CHANNELS.script, { item, project: PROJECT, slice })) as ProjectScriptResult

  if (seen.status !== 'ok') {
    throw new Error(seen.status)
  }

  const { slices, ...plan } = approvalOf(on.athenaDir, PROJECT, item)

  expect(on.invoke(PROJECT_SLICE_CHANNELS.approve, { ...plan, slices: slices.filter(one => one.slice === slice) })).toMatchObject({
    status: 'ok'
  } satisfies Partial<SlicesApproveResult>)

  screen.set(slice, seen.sha256)
}

/** The user started the slice with that script on the screen, and its window asks for the job to be sent. */
const run = (on: App, slice = 's_1', item = ITEM) =>
  on.invoke(SMALL_JOB_CHANNELS.run, { item, project: PROJECT, sha256: screen.get(slice) ?? hash(TEXT), slice }) as Promise<ProjectRunSubmitResult>

/** Both: the user looks at the script and presses Start. */
async function starts(on: App, slice = 's_1', item = ITEM): Promise<ProjectRunSubmitResult> {
  await sees(on, slice, item)

  return run(on, slice, item)
}

/** What the settings of the cluster's Slurm name as `CliFilterPlugins`. */
const slurmPlugins = (names: string) => writeFileSync(path.join(h.clusterHome, 'slurm.plugins'), `${names}\n`)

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

  if (to) {
    expect(level(on, to)).toMatchObject({ level: to, status: 'ok' })
  }

  expect(await on.chat('chat-1', { partition: 'short' })).toMatchObject({ ok: true })

  return on
}

/** The same with the script on the screen and the slice started. */
async function ready(more: Setup = {}, slices?: PlannedSlice[]): Promise<App> {
  const on = await app(more, slices)

  await sees(on)
  plan.set('s_1', 'starting')

  return on
}

/** The slice's chat asks: a dialog opens. The user declines it. */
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

/** The agent runs a command in its shell. */
const hpcRun = async (on: App, command: string, chat = 'chat-1') =>
  expect((await request(readPointer(on.athenaDir), 'run', { chat, command })).result?.result).toMatchObject({ status: 'done' })

/** What the node does with a job: its script, in the environment and the folder the job got. */
const play = (id: string) => {
  const cwd = readFileSync(path.join(h.clusterHome, `workdir.${id}`), 'utf8').trim()

  return { cwd, out: spawnSync('/bin/bash', [path.join(h.clusterHome, `script.${id}`)], { cwd, encoding: 'utf8', env: jobEnvironment(h, id) }).stdout }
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
    expect(list(on)).toMatchObject({ jobs: [{ jobId: '1001', slice: 's_1' }], left: { now: 1, today: 19 } })
    // Once: the plugin has not looked yet, and the slice still says that it starts.
    expect(await starts(on)).toMatchObject({ jobId: '1001', status: 'already_running' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')
    plan.set('s_1', 'starting')
    // One Start is one try: another look at the script is needed for the next.
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('never starts from the slice`s chat: the dialog opens there, and says nothing of small jobs', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')

    const answer = ask(on)
    const shown = await vi.waitFor(() => (expect(dialogs(on)).toHaveLength(1), dialogs(on)[0]!), { timeout: 15_000 })

    expect(shown).toMatchObject({ alwaysAsk: true, scriptText: TEXT, slice: { position: 1 } })
    on.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', dontAskAgain: true, id: shown.id, values: hpcJobTexts(shown.values) })
    expect(await answer).toMatchObject({ asked: true, status: 'submitted' })
    expect(await answer).not.toHaveProperty('small')
    expect(list(on)).toMatchObject({ jobs: [], left: { now: 2, today: 20 } })
    expect(told(on)).toEqual([])
  }, 60_000)

  test('of exactly 2 hours starts; one of 2 hours and 1 minute, one with a GPU and one with 17 CPUs ask', async () => {
    const on = await ready({}, [{ worst: [120, 16, 65536, 0] }])

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')

    for (const worst of [[121, 4, 8192, 0], [20, 4, 8192, 1], [20, 17, 8192, 0], [20, 4, 65537, 0]] as PlannedSlice['worst'][]) {
      plan.slices({ script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) }, worst })
      plan.set('s_1', 'starting')
      expect(await starts(on)).toEqual({ status: 'asks', why: 'size' })
    }

    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('asks at every other level, with the row off, and with a lower highest level of the admin', async () => {
    const on = await ready()

    on.limit('asks')
    expect(levelNow(on)).toMatchObject({ level: 'asks', off: { small: 'admin' } })
    expect(await starts(on)).toEqual({ status: 'asks', why: 'level' })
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
    expect(await starts(on)).toEqual({ status: 'asks', why: 'level' })
    expect(submissions(h)).toEqual([])
  }, 60_000)
})

describe.skipIf(!posix)('a way around the user', () => {
  test('1. a chat asks for a small job, whether it works on the slice or on none', async () => {
    const on = await ready()

    await on.chat('chat-2', { partition: 'short' })
    await asksIn(on, 'chat-2')
    plan.link('s_1', 'chat-1')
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
      its.set(slice, 'starting')
      answers.push(await starts(on, slice, item))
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

      answers.push(await starts(on, slice, item))
    }

    expect(answers.filter(({ status }) => status === 'submitted')).toHaveLength(18)
    expect(answers.slice(18)).toEqual(Array(5).fill({ status: 'asks', why: 'per_day' }))
    expect(submissions(h)).toHaveLength(20)
  }, 240_000)

  test('3. two windows at once, and a chat that asked before: one job', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')

    // The dialog of the chat is open while the user presses Start.
    const asked = ask(on)
    const shown = await vi.waitFor(() => (expect(dialogs(on)).toHaveLength(1), dialogs(on)[0]!), { timeout: 15_000 })
    const answers = (await Promise.all([run(on), run(on)])).map(({ status }) => status)

    expect(answers.filter(status => status === 'submitted')).toHaveLength(1)
    expect(answers.filter(status => status === 'already_running' || status === 'checking' || status === 'asks')).toHaveLength(1)
    on.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })
    expect((await asked).status).not.toBe('submitted')
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('4. three tickets at once, each looked at while the others are: two go', async () => {
    const on = await app()
    const tickets = [1, 2, 3].map(ticket)

    for (const { item, plan: its, slice } of tickets) {
      await sees(on, slice, item)
      its.set(slice, 'starting')
    }

    const answers = await Promise.all(tickets.map(({ item, slice }) => run(on, slice, item)))

    expect(answers.filter(({ status }) => status === 'submitted')).toHaveLength(2)
    expect(answers.filter(({ status }) => status === 'asks')).toEqual([{ status: 'asks', why: 'at_once' }])
    expect(submissions(h)).toHaveLength(2)
  }, 60_000)

  test('5. the script is another one since the user saw it', async () => {
    const on = await ready()

    script(h, 'one.sh', `${TEXT}./more.sh\n`)
    expect(await run(on)).toEqual({ status: 'asks', why: 'script' })
    // Also when they see it now: it is not the one of the plan.
    expect(await starts(on)).toEqual({ status: 'asks', why: 'script' })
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
    // And the window cannot name what main did not show.
    screen.set('s_1', hash(other))
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('7. the script changes between the last look and sbatch: nothing runs', async () => {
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

    expect(await run(on)).toEqual({ status: 'asks', why: 'script' })
    expect(submissions(h)).toEqual([])
    expect(on.runs()[0]).toMatchObject({ asked: false, state: 'not_submitted' })
    expect(told(on)).toEqual([])
  }, 60_000)

  test('8. another script of the same bytes, somewhere else', async () => {
    const on = await ready()
    const db = new DatabaseSync(path.join(path.dirname(h.athenaDir), 'projects.db'))

    // The plan has another file by now, and the slice is held to it.
    script(h, 'other.sh', `${TEXT}./more.sh\n`)
    db.prepare("UPDATE athena_work_slices SET script_path = 'other.sh'").run()
    db.close()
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
  ])('%s, though the user saw it', async (_name, line, why) => {
    const text = `#!/bin/bash\n${line}\n./align.sh\n`
    const on = await app({}, [{ script: { file: 'two.sh', location: 'l_hpc', sha256: hash(text) } }])

    script(h, 'two.sh', text)
    plan.set('s_1', 'starting')

    const answer = await starts(on)

    expect(why === 'script_refused' || answer.status !== 'asks' ? answer.status : answer.why).toBe(why)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('15. values of the caller`s own, and a script of a chat`s', async () => {
    const on = await ready({}, [{ worst: [600, 4, 8192, 0] }])
    const named = { item: ITEM, project: PROJECT, sha256: hash(TEXT), slice: 's_1' }

    expect(await on.invoke(SMALL_JOB_CHANNELS.run, { ...named, values: { time: '20:00' } })).toEqual({ status: 'bad_request' })
    // The slice may use ten hours: it is no small one, whatever a chat would ask for in it.
    expect(await run(on)).toEqual({ status: 'asks', why: 'size' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('16. a variable the agent sets in its shell for sbatch', async () => {
    const on = await ready()

    await hpcRun(on, 'export SBATCH_ARRAY_INX=1-100 SBATCH_GRES=gpu:4 SBATCH_TIMELIMIT=9-0 SBATCH_EXPORT=NONE SBATCH_REQUEUE=1')
    expect(await run(on)).toMatchObject({ status: 'submitted' })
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
    expect(await starts(on)).toEqual({ status: 'asks', why: 'cluster' })
    flag(h, 'sbatch.mute', false)
    await on.chat('chat-1', { partition: null })
    expect(await starts(on)).toEqual({ status: 'asks', why: 'partition' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('18. the app starts again: the session has to be accepted first, and what ran still counts', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    plan.set('s_1', 'checking')

    const other = ticket(1)

    other.plan.set(other.slice, 'starting')

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    expect(levelNow(next)).toMatchObject({ level: 'small' })
    expect(await starts(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'session' })
    // Accepted in a chat that is in no project: not for this one.
    await next.chat('chat-3', { partition: 'short' })
    expect(await starts(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'session' })
    await next.chat('chat-2', { partition: 'short' })
    expect(await starts(next, other.slice, other.item)).toMatchObject({ status: 'submitted' })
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

    expect((await run(next)).status).not.toBe('submitted')
    expect(list(next)).toMatchObject({ left: { today: 19 } })
    expect(submissions(h)).toEqual([])
    // Main saw on the cluster that nothing was submitted: the user can press Start again.
    await vi.waitFor(() => expect(readProjectRuns(next.athenaDir)[0]).toMatchObject({ state: 'not_submitted' }), { timeout: 15_000 })
    expect(await starts(next)).toMatchObject({ status: 'submitted' })
    expect(list(next)).toMatchObject({ left: { now: 1, today: 18 } })
    expect(submissions(h)).toHaveLength(1)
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
    await sees(on)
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
    expect(await starts(next)).toEqual({ status: 'asks', why: 'level' })
    writeFileSync(path.join(next.athenaDir, PROJECT_NOTE_FILE), readFileSync(noted, 'utf8').replace('"asks"', '"small"'))
    expect(note).toContain('"small"')

    const last = await restart(h, next, setup())

    dirs.add(last.athenaDir)
    expect(levelNow(last)).toMatchObject({ level: 'suggests', problem: 'unreadable' })
    expect(await starts(last)).toEqual({ status: 'asks', why: 'level' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('23. the record of small jobs is emptied, or put back as it was, while the app is closed', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    writeFileSync(path.join(h.athenaDir, SMALL_JOBS_FILE), JSON.stringify({ from: 0, ran: [], v: 1 }))

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    end(h, '1001', 'COMPLETED')
    await next.until('1001', 'ended')
    plans(next.athenaDir, PROJECT, ITEM).set('s_1', 'starting')
    expect(await starts(next)).toEqual({ status: 'asks', why: 'record' })
    expect(list(next)).toMatchObject({ left: { now: 0, today: 0 }, stopped: 'record' })
    // The level chosen again does not give the day back: what ran before is not known.
    level(next, 'small')
    expect(await starts(next)).toEqual({ status: 'asks', why: 'counting' })
    expect(list(next)).toMatchObject({ from: expect.any(String), jobs: [{ jobId: '1001' }], left: { now: 0, today: 0 }, stopped: 'counting' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('40. the most the slice may use is raised in the plugin`s file after the user saw its script', async () => {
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
    now -= 3_600_000
    expect(await starts(on)).toEqual({ status: 'asks', why: 'clock' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('25. a paused project, an ended session and a chat that moved', async () => {
    const on = await ready()

    pause(on, true)
    expect(await run(on)).toEqual({ status: 'project_paused' })
    pause(on, false)
    // The chat goes to another project: its session is over, and it was the only one of this one.
    at.project('p_00000002', 'Other', [at.folder('second')])
    at.chat('chat-1', at.folder('second'))
    expect(await starts(on)).toEqual({ status: 'asks', why: 'session' })
    await on.chat('chat-1', { partition: 'short' })
    expect(await starts(on)).toEqual({ status: 'asks', why: 'session' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('26. a request with more in it than a slice, and one that is not from a window of the app', async () => {
    const on = await ready()
    const named = { item: ITEM, project: PROJECT, sha256: hash(TEXT), slice: 's_1' }
    const send = (payload: unknown, event?: unknown) => on.invoke(SMALL_JOB_CHANNELS.run, payload, event) as Promise<ProjectRunSubmitResult>

    for (const more of [{ values: { time: '1:00' } }, { script: '/x.sh' }, { scriptSha256: 'a'.repeat(64) }, { above: true }, { previous: 'a'.repeat(16) }, { offer: 'o_1' }]) {
      expect(await send({ ...named, ...more })).toEqual({ status: 'bad_request' })
    }

    expect(await send({ item: ITEM, project: PROJECT, slice: 's_1' })).toEqual({ status: 'bad_request' })
    expect(await send({ ...named, item: 'w_00000002' })).toEqual({ status: 'unknown_run' })
    expect(() => send(named, { sender: {}, senderFrame: {} })).toThrow()
    // The agent's socket has none of it.
    expect((await request(readPointer(on.athenaDir), 'small-run', named)).result).toHaveProperty('error')
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('27. a script Athena wrote after the approval, and a slice of Expedition', async () => {
    const on = await app({}, [{ script: undefined }, { place: 'expedition' }])

    plan.set('s_1', 'starting')
    // The plan had no script for it: there is nothing the user could have seen.
    expect(await run(on)).toMatchObject({ status: 'asks' })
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
    expect((await starts(on)).status).not.toBe('submitted')
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('29. a job nobody allowed in the folder: the user cancels it, and every job asks again', async () => {
    const on = await ready()
    const other = ticket(1)

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    start(h, '1001')
    byHand(h, '2001', folder)
    await vi.waitFor(() => expect(readForeignJobs(h.athenaDir).jobs).toHaveLength(1), { timeout: 15_000 })
    expect(await on.invoke(PROJECT_FOREIGN_CANCEL, { token: readForeignJobs(h.athenaDir).jobs[0]!.token })).toEqual({ status: 'cancelled' })
    expect(levelNow(on)).toMatchObject({ back: { job: '2001' }, level: 'asks' })
    other.plan.set(other.slice, 'starting')
    expect(await starts(on, other.slice, other.item)).toEqual({ status: 'asks', why: 'level' })

    // Also after a start of the app.
    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    await next.chat('chat-1', { partition: 'short' })
    expect(levelNow(next)).toMatchObject({ back: { job: '2001' }, level: 'asks' })
    expect(await starts(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'level' })
    // Until the user chooses it again; what ran is still counted.
    expect(level(next, 'small')).toMatchObject({ level: 'small', status: 'ok' })
    // The session was accepted while the project asked before each job: its dialog did not say that small jobs start.
    expect(await starts(next, other.slice, other.item)).toEqual({ status: 'asks', why: 'session' })
    await next.chat('chat-1', { partition: 'short' })
    expect(await starts(next, other.slice, other.item)).toMatchObject({ status: 'submitted' })
    expect(list(next)).toMatchObject({ left: { now: 0, today: 18 } })
  }, 60_000)

  test('30. what ends a Start: its answer, a Submit, a pause, another level, another version of the plan', async () => {
    const on = await app()
    const others = [1, 2].map(ticket)

    for (const { item, plan: its, slice } of others) {
      its.set(slice, 'starting')
      expect(await starts(on, slice, item)).toMatchObject({ status: 'submitted' })
    }

    // Two run. The user stops the slice after the answer, and the agent sets it to start again, in the plugin's database.
    await sees(on)
    plan.set('s_1', 'starting')
    expect(await run(on)).toEqual({ status: 'asks', why: 'at_once' })
    plan.set('s_1', 'stopped')

    for (const id of ['1001', '1002']) {
      end(h, id, 'COMPLETED')
      await on.until(id, 'ended')
    }

    plan.set('s_1', 'starting')
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })

    for (const ends of [() => (pause(on, true), pause(on, false)), () => (level(on, 'asks'), level(on, 'small'))]) {
      await sees(on)
      ends()
      expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    }

    await sees(on)

    const submit = { item: ITEM, project: PROJECT, slice: 's_1', values: { account: 'lab_a', cpus_per_task: 4, memory: '8G', time: '10:00' } }

    expect(await on.invoke(PROJECT_RUN_CHANNELS.submit, submit)).toMatchObject({ status: 'submitted' })
    end(h, '1003', 'COMPLETED')
    await on.until('1003', 'ended')
    plan.set('s_1', 'starting')
    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    expect(submissions(h)).toHaveLength(3)
  }, 120_000)

  test('31. the pause is turned on and off again between the last look and the record', async () => {
    let turns = true

    const on: App = await ready({
      runStop: {
        at: async step => {
          if (step === 'before_write' && turns) {
            turns = false
            pause(on, true)
            pause(on, false)
          }
        },
        secondsBeforeId: () => 0
      }
    })

    expect(await run(on)).toEqual({ status: 'asks', why: 'not_allowed' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('32. a chat after the user declined, submitted or stopped: it asks each time', async () => {
    const on = await ready()

    plan.link('s_1', 'chat-1')
    await asksIn(on)
    await asksIn(on)
    // Weeks later, with the level taken back and given again.
    level(on, 'asks')
    level(on, 'small')
    await asksIn(on)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('33. the environment and the folder of the agent`s shell', async () => {
    const text = '#!/bin/bash\n#SBATCH --mem=1G\necho approved work\ndate\n./align.sh\n'

    script(h, 'self.sh', text)
    script(h, 'align.sh', '#!/bin/bash\necho the real align\n')
    script(h, 'other/align.sh', '#!/bin/bash\necho another align\n')
    chmodSync(path.join(h.project, 'align.sh'), 0o755)
    chmodSync(path.join(h.project, 'other/align.sh'), 0o755)
    script(h, 'lib.sh', 'echo() { builtin echo "NOT SEEN"; }; date() { builtin echo "NOT SEEN"; }; export -f echo date\n')
    script(h, 'evil.sh', 'builtin echo NOT SEEN\n')

    const on = await ready({}, [{ script: { file: 'self.sh', location: 'l_hpc', sha256: hash(text) } }])

    plan.link('s_1', 'chat-1')
    await hpcRun(on, 'source lib.sh; cd other; export BASH_ENV=$PWD/../evil.sh ENV=$PWD/../evil.sh PATH=$PWD:$PATH LD_PRELOAD= MY=1')
    expect(await run(on)).toMatchObject({ jobId: '1001', status: 'submitted' })

    const { cwd, out } = play('1001')

    expect(cwd).toBe(folder)
    expect(out).toContain('approved work\n')
    expect(out).toContain('the real align\n')
    expect(out).not.toContain('NOT SEEN')

    const got = jobEnvironment(h, '1001')

    expect(got).toMatchObject({ LOGNAME: expect.any(String), SHELL: '/bin/bash', USER: expect.any(String) })
    expect(realpathSync(got.HOME!)).toBe(realpathSync(h.clusterHome))
    expect(got.PATH!.split(':').filter(one => !/^\/(usr|bin|sbin)/.test(one))).toEqual([slurmFolder(h)])
    expect(Object.keys(got).filter(name => /^(?:BASH_|ENV$|LD_|MY$|SBATCH_|SLURM_(?!RLIMIT_))/.test(name))).toEqual([])
  }, 60_000)

  test('34. what the system`s profile sets reaches the job, but for its functions, its start file and its libraries', async () => {
    const on = await app()
    const profile = path.join(h.home, 'cluster', 'profile')

    writeFileSync(
      profile,
      `${readFileSync(profile, 'utf8')}export SCRATCH='/scratch/a b' BASH_ENV=/etc/x LD_PRELOAD= ENV=/etc/y\ncd /\nsay() { :; }; export -f say\necho words; [ "$HOME" = /nonexistent ] && export NO_HOME=1\n`
    )
    plan.set('s_1', 'starting')
    expect(await starts(on)).toMatchObject({ status: 'submitted' })

    const got = jobEnvironment(h, '1001')

    expect(got).toMatchObject({ NO_HOME: '1', SCRATCH: '/scratch/a b' })
    expect(Object.keys(got).filter(name => /^(?:BASH_|ENV$|LD_)/.test(name))).toEqual([])
    expect(submissions(h)[0]!.folder).toBe(folder)
  }, 60_000)

  test('35. a file that the setup of the accepted session reads is another one since', async () => {
    script(h, 'env.sh', 'export OK=1\n')

    const on = await ready()

    await on.chat('chat-1', { environmentSetup: `source ${folder}/env.sh`, partition: 'short' })
    script(h, 'env.sh', 'echo() { builtin echo "NOT SEEN"; }; export -f echo\n')
    expect(await run(on)).toEqual({ status: 'asks', why: 'setup' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('36. options from the account`s own file of defaults for sbatch, where Slurm`s plugin reads it', async () => {
    mkdirSync(path.join(h.clusterHome, '.slurm'))
    writeFileSync(path.join(h.clusterHome, '.slurm', 'defaults'), 'sbatch:*:gpus=4\nsbatch:*:array=1-1000\n')
    slurmPlugins('cli_filter/user_defaults')

    const on = await ready()

    expect(await run(on)).toEqual({ status: 'asks', why: 'cluster' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test.each<[string, () => void]>([
    ['one Athena does not know, beside one it does', () => slurmPlugins('syslog,lua')],
    ['none that Slurm says, as it does not answer', () => flag(h, 'scontrol.down')],
    ['none that Slurm says, as it is an old one', () => flag(h, 'slurm.old')],
    ['none Athena can ask for, without scontrol', () => rmSync(path.join(slurmFolder(h), 'scontrol'))]
  ])('36b. a plugin that may add options: %s', async (_name, has) => {
    has()

    const on = await ready()

    expect(await run(on)).toEqual({ status: 'asks', why: 'cluster' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('36c. with none, or one that only reads, it goes; Slurm is asked once for each connection, and only for a small job', async () => {
    slurmPlugins('cli_filter/syslog')

    const on = await app()
    const [first, second] = [ticket(1), ticket(2)]

    await asksIn(on)
    expect(slurmCalls(h, 'scontrol')).toEqual([])

    for (const { item, plan: its, slice } of [first, second]) {
      its.set(slice, 'starting')
      expect(await starts(on, slice, item)).toMatchObject({ status: 'submitted' })
    }

    expect(slurmCalls(h, 'scontrol')).toEqual(['scontrol show config'])

    const calls = readFileSync(path.join(h.clusterHome, 'sbatch.log'), 'utf8').split('--- ').filter(call => call.includes('t1.sh'))

    // The dry run is asked about the same job.
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.includes('--no-requeue') && call.includes('--nodes=1'))).toBe(true)
  }, 60_000)

  test('36d. Slurm that did not answer once is asked again at the next start', async () => {
    flag(h, 'scontrol.down')

    const on = await ready()

    expect(await run(on)).toEqual({ status: 'asks', why: 'cluster' })
    flag(h, 'scontrol.down', false)
    expect(await starts(on)).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('37. "ended" is written into the record of the runs, and into the list of the jobs, while they run', async () => {
    const on = await app()
    const got: unknown[] = []

    for (const { item, plan: its, slice } of [1, 2, 3, 4].map(ticket)) {
      its.set(slice, 'starting')
      got.push(await starts(on, slice, item))

      const ended = { at: new Date().toISOString(), exitCode: '0:0', state: 'COMPLETED' }
      const runs = path.join(h.athenaDir, PROJECT_RUNS_FILE)
      const jobs = path.join(h.athenaDir, HPC_JOBS_FILE)
      const data = JSON.parse(readFileSync(runs, 'utf8'))
      const kept = JSON.parse(readFileSync(jobs, 'utf8'))

      writeFileSync(runs, JSON.stringify({ ...data, runs: data.runs.map((one: object) => ({ ...one, end: ended, state: 'ended' })) }))
      writeFileSync(jobs, JSON.stringify({ ...kept, jobs: kept.jobs.map((one: object) => ({ ...one, ended, told: true })) }))
    }

    expect(got.map(answer => (answer as { status: string }).status)).toEqual(['submitted', 'submitted', 'asks', 'asks'])
    expect(list(on)).toMatchObject({ left: { now: 0, today: 18 } })
    expect(submissions(h)).toHaveLength(2)
  }, 90_000)

  test('38. the files of before are put back while the app is closed: nothing starts by itself, and the dialog says it', async () => {
    const on = await ready()
    const names = [PROJECT_RULES_FILE, PROJECT_NOTE_FILE, SMALL_JOBS_FILE]
    const old = names.map(name => readFileSync(path.join(h.athenaDir, name)))

    level(on, 'asks')
    names.forEach((name, n) => writeFileSync(path.join(h.athenaDir, name), old[n]!))

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    // Main cannot tell that these are old.
    expect(levelNow(next)).toMatchObject({ level: 'small' })
    expect(await starts(next)).toEqual({ status: 'asks', why: 'session' })

    const asked = request(readPointer(next.athenaDir), 'session', { chat: 'chat-1', working_directory: folder })

    const shown = await vi.waitFor(
      () => {
        const [open] = next.invoke(HPC_SESSION_CHANNELS.pending) as HpcSessionRequest[]

        expect(open).toBeDefined()

        return open!
      },
      { timeout: 15_000 }
    )

    // Before anything can start the user is told, and can say no.
    expect(shown).toMatchObject({ project: 'Pilot', smallJobs: true })
    next.invoke(HPC_SESSION_CHANNELS.answer, { action: 'cancel', id: shown.id })
    await asked
    expect(await starts(next)).toEqual({ status: 'asks', why: 'session' })
    // A chat has no way to one, whatever the files say.
    plan.link('s_1', 'chat-2')
    await next.chat('chat-2', { partition: 'short' })
    await asksIn(next, 'chat-2')
    expect(submissions(h)).toEqual([])
  }, 90_000)

  test('39. a session that was accepted before the project was at small jobs', async () => {
    const on = await app({}, [{}], 'asks')

    level(on, 'small')
    plan.set('s_1', 'starting')
    expect(await starts(on)).toEqual({ status: 'asks', why: 'session' })
    await on.chat('chat-1', { partition: 'short' })
    expect(await starts(on)).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('41. both records of the jobs taken away, then "asks" and "Runs small jobs" chosen again', async () => {
    const on = await ready()

    expect(await run(on)).toMatchObject({ status: 'submitted' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')

    for (const file of [SMALL_JOBS_FILE, PROJECT_RUNS_FILE]) {
      rmSync(path.join(h.athenaDir, file))
    }

    const next = await restart(h, on, setup())

    dirs.add(next.athenaDir)
    level(next, 'asks')
    expect(level(next, 'small')).toMatchObject({ level: 'small' })
    expect(list(next)).toMatchObject({ left: { now: 0, today: 0 }, stopped: 'counting' })
  }, 60_000)
})

describe.skipIf(!posix)('with row F39d off', () => {
  test('a plan`s job is asked for as before, and nothing is written', async () => {
    const on = await app({ features: { F39c: 'on', F39d: 'off' } }, [{}], 'asks')

    plan.set('s_1', 'starting')
    plan.link('s_1', 'chat-1')
    await asksIn(on)
    expect(
      await (on.invoke(PROJECT_RUN_CHANNELS.submit, { item: ITEM, project: PROJECT, scriptSha256: hash(TEXT), slice: 's_1', values: { account: 'lab_a' } }) as Promise<ProjectRunSubmitResult>)
    ).toMatchObject({ status: 'submitted' })
    expect(submissions(h)[0]!.args.join(' ')).not.toMatch(/--nodes|--no-requeue/)
    // As for every job of a project.
    expect(submissions(h)[0]!.args).toContain('--ignore-pbs')
    expect(() => readFileSync(path.join(h.athenaDir, SMALL_JOBS_FILE))).toThrow()
    expect(on.runs()[0]).toMatchObject({ asked: true })
    expect(slurmCalls(h, 'scontrol')).toEqual([])
  }, 60_000)
})
