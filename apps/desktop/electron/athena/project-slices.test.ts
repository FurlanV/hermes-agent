// F39 slice 11: the jobs of an approved plan's slices, over the whole of main as it is installed (project-runs.test-helper.ts),
// on a login node that runs real commands with a stand-in Slurm. What the plugin does to a slice (athena_projects) the test
// does here: tests/client/test_projects_slices.py has its half.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { HpcCredentialCipher } from './hpc-credential'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { SHELL_PASSWORD, type ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { APPROVALS_FILE } from './project-approvals'
import { PROJECT_NOTE_FILE } from './project-note'
import { readProjectProposals } from './project-proposals'
import { PROJECT_RULE_CHANNELS, type ProjectLevelResult } from './project-rule-types'
import { forgetProjectRules, PROJECT_RULES_FILE } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { PROJECT_RUN_CHANNELS, type ProjectRunSubmitResult } from './project-run-types'
import {
  type App,
  end,
  main,
  node,
  posix,
  restart,
  runsHooks,
  saved,
  script,
  type Setup,
  slurmCalls,
  start,
  submissions
} from './project-runs.test-helper'
import { overMost, PROJECT_SLICE_CHANNELS, type ProjectResultFile, type ProjectScriptResult, type SlicesApproveResult } from './project-slice-types'
import { ProjectSlices } from './project-slices'
import { approvalOf, type Plans, plans, tamper } from './project-slices.test-helper'

runsHooks()

const PROJECT = 'p_00000001'
const ITEM = 'w_00000001'
const TEXT = '#!/bin/bash\n#SBATCH --mem=1G\n./align.sh\n'
const ROWS = { F39c: 'on' } as const
const JOB = { memory: '1G', reason: 'Slice 1 of the plan.', time: '1:00:00' }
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
/** The project's folder on this computer: not in Athena's own, which nothing is copied from. */
const laptop = () => path.join(h.home, 'computer', 'pilot')

beforeEach(async () => {
  if (posix) {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    at.project(PROJECT, 'Pilot', [at.folder('pilot')])
    at.chat('chat-1', at.folder('pilot'))
    at.chat('chat-2', at.folder('other'))
    plan = plans(h.athenaDir, PROJECT, ITEM)
    folder = realpathSync(h.project)
    plan.place('l_hpc', 'hpc', folder)
    mkdirSync(laptop(), { recursive: true })
    plan.place('l_here', 'laptop', laptop())
  }
})

afterEach(() => forgetProjectRules(h?.athenaDir))

/** The user approves the plan with its page on the screen: the window tells main, and the plugin sets the state. */
function approve(on: App): SlicesApproveResult {
  plan.approve('in_review')

  const answer = on.invoke(PROJECT_SLICE_CHANNELS.approve, approvalOf(on.athenaDir, PROJECT, ITEM)) as SlicesApproveResult

  plan.approve('approved')

  return answer
}

/** Main with a session the user accepted for the project's folder, and an approved plan of two slices with scripts. */
async function app(setup: Setup = {}, sha256: null | string = hash(TEXT)): Promise<App> {
  script(h, 'one.sh', TEXT)
  script(h, 'two.sh', TEXT)
  plan.slices(
    { script: { file: 'one.sh', location: 'l_hpc', sha256 } },
    { script: { file: 'two.sh', location: 'l_hpc', sha256 } }
  )
  saved(h)

  const on = await main(h, { cipher, features: ROWS, ...setup })

  expect(approve(on)).toMatchObject({ status: 'ok' })

  return on
}

const named = (more: object) => ({ item: ITEM, project: PROJECT, ...more })
const shown = (on: App, more: object) => on.invoke(PROJECT_SLICE_CHANNELS.script, named(more)) as Promise<ProjectScriptResult>

const submit = (on: App, more: object, values: object = {}) =>
  on.invoke(PROJECT_RUN_CHANNELS.submit, named({ values, ...more })) as Promise<ProjectRunSubmitResult>

const ask = async (on: App, op: string, args: object) =>
  (await request(readPointer(on.athenaDir), op, args as Record<string, unknown>)).result?.result as Record<string, unknown>

const pause = (on: App, paused: boolean) => on.invoke(PROJECT_RULE_CHANNELS.pause, { paused, project: PROJECT }) as ProjectLevelResult
const dialogs = (on: App) => on.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

const dialog = (on: App) =>
  vi.waitFor(
    () => {
      expect(dialogs(on)).toHaveLength(1)

      return dialogs(on)[0]!
    },
    { timeout: 15_000 }
  )

const press = (on: App, { id, values }: HpcJobRequest, more: { overPlan?: true; values?: object } = {}) =>
  on.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id, ...more, values: { ...hpcJobTexts(values), ...more.values } })

/** The project`s chat works on slice 1, with its session accepted. */
async function chat(setup: Setup = {}): Promise<App> {
  const on = await app(setup)

  expect(await on.chat('chat-1')).toMatchObject({ ok: true })
  plan.link('s_1', 'chat-1')
  plan.set('s_1', 'starting')

  return on
}

describe('more than the worst case', () => {
  const most = { cpus: 4, gpus: 0, memoryMb: 8192, minutes: 120 }

  const job = {
    account: null, array: null, arrayParallel: null, cpusPerTask: 4, gpus: 0, memoryMb: 8192, partition: null, tasks: 1, timeSeconds: 7200
  }

  test.each([
    [{}, []],
    [{ timeSeconds: 7201 }, ['time']],
    [{ tasks: 2 }, ['cpus']],
    [{ gpus: 1, memoryMb: 8193 }, ['memory', 'gpus']],
    // What the tasks of an array hold together counts, and how long they take one after another.
    [{ array: '1-3' }, ['cpus', 'memory']],
    [{ array: '1-3', arrayParallel: 1 }, ['time']],
    [{ array: '1-4', arrayParallel: 1, timeSeconds: 1800 }, []]
  ])('%o', (more, over) => {
    expect(overMost({ ...job, ...more }, most)).toEqual(over)
  })
})

describe.skipIf(!posix)('the first job of a slice with an approved script', () => {
  test('the user sees the script and at most the worst case, and Submit sends it once, as the slice`s', async () => {
    const on = await app()

    // Before it was started too: the window asks this first.
    expect(await shown(on, { slice: 's_1' })).toEqual({
      most: { cpus: 2, gpus: 0, memoryMb: 2048, minutes: 60 },
      script: path.join(folder, 'one.sh'),
      sha256: hash(TEXT),
      state: 'approved',
      status: 'ok',
      text: TEXT,
      values: expect.objectContaining({ account: 'lab_a', cpus_per_task: 2, gpus: 0, memory: '2G', time: '01:00:00' })
    })
    expect(submissions(h)).toEqual([])

    plan.set('s_1', 'starting')
    expect(await submit(on, { slice: 's_1' }, { account: 'lab_a' })).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(on.runs()[0]).toMatchObject({ item: ITEM, origin: 'ticket', previous: null, project: PROJECT, slice: 's_1' })
    expect(submissions(h)).toEqual([{ args: expect.arrayContaining(['--mem=2G', '--time=01:00:00', '--cpus-per-task=2']), folder }])

    // The plugin has not looked at the record yet: the slice still says that it starts.
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ jobId: '1001', status: 'already_running' })
    plan.set('s_1', 'running')
    expect(await submit(on, { slice: 's_1' })).toEqual({ status: 'slice_not_open' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('two presses at once send one job', async () => {
    const on = await app()

    plan.set('s_1', 'starting')

    const both = await Promise.all([submit(on, { slice: 's_1' }), submit(on, { slice: 's_1' })])

    expect(both.map(({ status }) => status).sort()).toEqual(['already_running', 'submitted'])
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('a start is for one job, also when that ended before the plugin took it in', async () => {
    const on = await app()

    plan.set('s_1', 'starting')

    const { token } = (await submit(on, { slice: 's_1' })) as { token: string }

    // No slice starts and ends in one second on a real cluster.
    await new Promise(resolve => setTimeout(resolve, 1100))
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')
    expect(await submit(on, { slice: 's_1' })).toEqual({ status: 'slice_not_open' })
    expect(await submit(on, { previous: token })).toEqual({ status: 'slice_not_open' })
    expect(submissions(h)).toHaveLength(1)

    // The user starts it again.
    await new Promise(resolve => setTimeout(resolve, 1100))
    plan.set('s_1', 'starting')
    expect(await submit(on, { previous: token })).toMatchObject({ jobId: '1002', status: 'submitted' })
  }, 60_000)

  test.each([
    ['it was not started', () => {}],
    ['it passed', () => plan.set('s_1', 'passed')],
    ['it waits for the check', () => plan.set('s_1', 'checking')],
    ['its plan is another version by now', () => (plan.set('s_1', 'starting'), plan.approve('superseded'))],
    ['its plan is not approved', () => (plan.set('s_1', 'starting'), plan.approve('in_review'))]
  ])('nothing is sent when %s', async (_why, before) => {
    const on = await app()

    before()
    expect(await submit(on, { slice: 's_1' })).toEqual({ status: 'slice_not_open' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('another ticket`s slice, a path and an unknown field are no request', async () => {
    const on = await app()

    plan.set('s_1', 'starting')
    expect(await submit(on, { item: 'w_00000002', slice: 's_1' })).toEqual({ status: 'unknown_run' })
    expect(await submit(on, { project: 'p_00000002', slice: 's_1' })).toEqual({ status: 'unknown_run' })
    expect(await submit(on, { slice: 's_9' })).toEqual({ status: 'unknown_run' })
    expect(await submit(on, { script: '/x.sh', slice: 's_1' })).toEqual({ status: 'bad_request' })
    expect(await submit(on, {})).toEqual({ status: 'bad_request' })
    expect(await submit(on, { previous: 'a'.repeat(16), slice: 's_1' })).toEqual({ status: 'bad_request' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('values over the worst case are asked about again', async () => {
    const on = await app()

    plan.set('s_1', 'starting')
    expect(await submit(on, { slice: 's_1' }, { memory: '4G', time: '3:00:00' })).toEqual({
      most: { cpus: 2, gpus: 0, memoryMb: 2048, minutes: 60 },
      over: ['time', 'memory'],
      status: 'over_plan'
    })
    expect(submissions(h)).toEqual([])
    expect(await submit(on, { above: true, slice: 's_1' }, { memory: '4G' })).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('a script that is not the approved one is shown, and sent only as it was shown', async () => {
    const on = await app()
    const other = `${TEXT}./more.sh\n`

    script(h, 'one.sh', other)
    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'changed', text: other })
    expect(await submit(on, { slice: 's_1' })).toEqual({ script: path.join(folder, 'one.sh'), sha256: hash(other), status: 'script_changed' })
    // It changed once more since.
    script(h, 'one.sh', `${other}./last.sh\n`)
    expect(await submit(on, { scriptSha256: hash(other), slice: 's_1' })).toMatchObject({ status: 'script_changed' })
    script(h, 'one.sh', other)
    expect(await submit(on, { scriptSha256: hash(other), slice: 's_1' })).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('one the plan could not compare by its content is confirmed first', async () => {
    const on = await app({}, null)

    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'new' })
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ status: 'script_changed' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('not connected, nothing is asked of the cluster and nothing is sent', async () => {
    const on = await app()

    h.cluster.signOut()
    await h.node.close()
    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ status: 'not_connected' })
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ status: 'not_connected' })
  }, 60_000)

  test('a slice with no script is for a chat, and one whose script is gone says so', async () => {
    const on = await app()

    plan.slices({}, { script: { file: 'gone.sh', location: 'l_hpc', sha256: hash(TEXT) } })
    expect(await shown(on, { slice: 's_1' })).toEqual({ status: 'chat' })
    expect(await shown(on, { slice: 's_2' })).toEqual({ problem: 'gone', script: 'gone.sh', status: 'slice_script' })
  }, 60_000)
})

describe.skipIf(!posix)('what the user approved', () => {
  /** A terminal command of the agent's changes the script, and what the plugin's file says of it. */
  const forge = (text: string) => {
    script(h, 'one.sh', text)
    tamper(h.athenaDir, "UPDATE athena_work_plan_sources SET fingerprint = ? WHERE path = 'one.sh'", hash(text))
  }

  test('is not what the plugin`s file says alone: a script changed there too is shown, and sent only as it was shown', async () => {
    const on = await app()
    const other = `${TEXT}./more.sh\n`

    forge(other)
    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'unconfirmed', text: other })
    expect(await submit(on, { slice: 's_1' })).toEqual({ script: path.join(folder, 'one.sh'), sha256: hash(other), status: 'script_changed' })
    expect(submissions(h)).toEqual([])
    expect(await submit(on, { scriptSha256: hash(other), slice: 's_1' })).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('is not a worst case that was raised in the plugin`s file: the approved one counts', async () => {
    const on = await app()

    tamper(h.athenaDir, 'UPDATE athena_work_slices SET worst_minutes = 9999')
    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({
      most: { minutes: 60 },
      state: 'unconfirmed',
      values: { time: '01:00:00' }
    })
    expect(await submit(on, { scriptSha256: hash(TEXT), slice: 's_1' }, { time: '6-06:00:00' })).toMatchObject({
      most: { minutes: 60 },
      over: ['time'],
      status: 'over_plan'
    })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('holds a chat`s job too', async () => {
    const on = await chat()

    tamper(h.athenaDir, 'UPDATE athena_work_slices SET worst_minutes = 9999')
    expect(await ask(on, 'submit', { chat: 'chat-1', ...JOB, script: 'one.sh', time: '6-06:00:00' })).toMatchObject({ status: 'slice_over_plan' })
    expect(dialogs(on)).toEqual([])
  }, 60_000)

  test.each<[string, Setup, () => void]>([
    ['was approved before main kept it', {}, () => writeFileSync(path.join(h.athenaDir, APPROVALS_FILE), '')],
    ['is in a record of another hand', {}, () => {
      const file = path.join(h.athenaDir, APPROVALS_FILE)

      writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"minutes": 60', '"minutes": 61'))
    }],
    ['cannot be kept without a secret store', { cipher: undefined }, () => {}]
  ])('and %s is not confirmed: the script is shown, and a Submit sends it', async (_name, setup, before) => {
    script(h, 'one.sh', TEXT)
    plan.slices({ script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) } })
    saved(h)

    const first = await main(h, { cipher, features: ROWS, ...setup })

    approve(first)
    before()

    const on = await restart(h, first, { cipher, features: ROWS, ...setup })

    plans(on.athenaDir, PROJECT, ITEM).set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'unconfirmed', text: TEXT })
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ status: 'script_changed' })
    expect(await submit(on, { scriptSha256: hash(TEXT), slice: 's_1' })).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('is still known after a start of the app', async () => {
    const on = await restart(h, await app(), { cipher, features: ROWS })

    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'approved' })
  }, 60_000)

  test('is nothing while the plan waits for it, and the row has to be on', async () => {
    const on = await app()

    plan.approve('in_review')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ state: 'planned' })
    on.rows({ F39c: 'off' })
    expect(() => on.invoke(PROJECT_SLICE_CHANNELS.approve, approvalOf(on.athenaDir, PROJECT, ITEM))).toThrow()
  }, 60_000)
})

describe.skipIf(!posix)('a script that is on this computer', () => {
  const here = () => writeFileSync(path.join(laptop(), 'three.sh'), TEXT)

  const planned = (on: App) => {
    plan.slices({ script: { file: 'three.sh', location: 'l_here', sha256: hash(TEXT) } })
    approve(on)
  }

  test('a Submit copies it to the HPC first, and only the one the user approved', async () => {
    const on = await app()
    const there = path.join(folder, 'three.sh')

    here()
    planned(on)
    plan.set('s_1', 'starting')
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ copiesTo: folder, script: there, state: 'approved', text: TEXT })
    // To look at it copies nothing.
    expect(existsSync(there)).toBe(false)

    writeFileSync(path.join(laptop(), 'three.sh'), 'echo changed\n')
    expect(await submit(on, { slice: 's_1' })).toEqual({ problem: 'gone', script: 'three.sh', status: 'slice_script' })
    expect(existsSync(there)).toBe(false)

    here()
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ status: 'submitted' })
    expect(readFileSync(there, 'utf8')).toBe(TEXT)
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('another file of that name on the HPC is never replaced, and the same one is used', async () => {
    const on = await app()

    here()
    planned(on)
    plan.set('s_1', 'starting')
    script(h, 'three.sh', 'echo other\n')
    expect(await submit(on, { slice: 's_1' })).toEqual({ problem: 'other', script: 'three.sh', status: 'slice_script' })
    expect(submissions(h)).toEqual([])
    script(h, 'three.sh', TEXT)
    expect(await shown(on, { slice: 's_1' })).toMatchObject({ script: path.join(folder, 'three.sh'), state: 'approved' })
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('what the copy left on the HPC has to be the script that was approved', async () => {
    const on = await app()

    here()
    planned(on)
    await shown(on, { slice: 's_1' })

    const client = on.cluster.client!
    let content = TEXT

    const slices = new ProjectSlices({
      athenaDir: on.athenaDir,
      bring: async ({ file, location, project, to }) => {
        expect([realpathSync(file), location, project]).toEqual([realpathSync(path.join(laptop(), 'three.sh')), 'l_hpc', PROJECT])

        return { path: script(h, to, content), status: 'copied' }
      },
      deniedPaths: () => [],
      on: () => true,
      paused: () => false,
      pausedIn: () => null
    })

    const slice = slices.of('s_1')!
    const found = await slices.findScript(client, slice)

    expect(found).toMatchObject({ copy: { folder, location: 'l_hpc', to: 'three.sh' }, script: path.join(folder, 'three.sh'), text: TEXT })
    expect(existsSync(path.join(folder, 'three.sh'))).toBe(false)
    content = 'echo other\n'
    expect(await slices.bring(client, slice, found as never)).toMatchObject({ problem: 'other' })
    content = TEXT
    expect(await slices.bring(client, slice, found as never)).toMatchObject({ sha256: hash(TEXT) })
    // The file here is not the approved one any more.
    writeFileSync(path.join(laptop(), 'three.sh'), 'echo changed\n')
    script(h, 'three.sh', 'echo other\n')
    expect(await slices.findScript(client, slice)).toMatchObject({ problem: 'other' })
  }, 60_000)
})

describe.skipIf(!posix)('a chat that works on a slice', () => {
  test('its job is the slice`s, after a dialog with the script', async () => {
    const on = await chat()
    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })
    const open = await dialog(on)

    expect(open).toMatchObject({
      scriptText: TEXT,
      slice: { most: { cpus: 2, gpus: 0, memoryMb: 2048, minutes: 60 }, position: 1, title: 'Slice 1' }
    })
    press(on, open)
    expect(await asked).toMatchObject({ job_id: '1001', status: 'submitted' })
    expect(on.runs()[0]).toMatchObject({ item: ITEM, origin: 'chat', project: PROJECT, slice: 's_1' })

    // The same slice again from the chat, before the plugin saw the job and after it.
    expect(await ask(on, 'submit', { chat: 'chat-1', script: 'two.sh', ...JOB })).toMatchObject({ job_id: '1001', status: 'already_running' })
    plan.set('s_1', 'running')
    expect(await ask(on, 'submit', { chat: 'chat-1', script: 'two.sh', ...JOB })).toEqual({ position: 1, status: 'slice_not_open' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('a job over the worst case is refused with the limits, and no dialog opens', async () => {
    const on = await chat()

    expect(await ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB, memory: '16G' })).toEqual({
      most: { cpus: '2', gpus: '0', memory: '2G', time: '01:00:00' },
      over: ['memory'],
      status: 'slice_over_plan'
    })
    expect(dialogs(on)).toEqual([])
  }, 60_000)

  test('a value the user raises above it in the dialog is asked about again', async () => {
    const on = await chat()
    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })
    const open = await dialog(on)

    expect(press(on, open, { values: { memory: '8G' } })).toEqual({ ok: false, over: ['memory'], reason: 'over_plan' })
    expect(dialogs(on)).toHaveLength(1)
    expect(press(on, open, { overPlan: true, values: { memory: '8G' } })).toEqual({ ok: true })
    expect(await asked).toMatchObject({ status: 'submitted', values: { memory: '8G' } })
  }, 60_000)

  test('a workflow run is not the job of a slice', async () => {
    const on = await chat()

    expect(await ask(on, 'submit', { chat: 'chat-1', command: 'snakemake --profile slurm', max_jobs: 2, ...JOB })).toEqual({ status: 'slice_no_workflow' })
  }, 60_000)

  test('between two slices it submits nothing, also as a chat that goes on from it; after the last it is a chat again', async () => {
    const on = await chat()

    at.chat('chat-3', at.folder('pilot'), { parent: 'chat-1' })
    expect(await on.chat('chat-3')).toMatchObject({ ok: true })

    for (const status of ['checking', 'failed', 'stopped', 'passed']) {
      plan.set('s_1', status)

      for (const from of ['chat-1', 'chat-3']) {
        expect(await ask(on, 'submit', { chat: from, script: 'one.sh', ...JOB })).toEqual({ position: 1, status: 'slice_not_open' })
      }
    }

    plan.set('s_2', 'passed')

    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })
    const open = await dialog(on)

    expect(open.slice).toBeUndefined()
    press(on, open)
    await asked
    expect(on.runs()[0]).toMatchObject({ item: null, slice: null })
  }, 60_000)

  test('the slice was stopped while the dialog was open: nothing is sent', async () => {
    const on = await chat()
    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })
    const open = await dialog(on)

    plan.set('s_1', 'stopped')
    press(on, open)
    expect(await asked).toEqual({ position: 1, status: 'slice_not_open' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('at "Only suggests" nothing is asked and no ticket is proposed: the agent offers its script', async () => {
    const on = await chat()

    on.invoke(PROJECT_RULE_CHANNELS.set, { level: 'suggests', project: PROJECT })
    expect(await ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })).toEqual({
      offer: true,
      project: 'Pilot',
      proposed: false,
      status: 'project_level'
    })
    expect(readProjectProposals(on.athenaDir)).toEqual([])
  }, 60_000)
})

describe.skipIf(!posix)('a script that Athena wrote and offers', () => {
  test('the user sees the lines that differ, and it is sent as it was shown', async () => {
    const on = await app()
    const fixed = `${TEXT}rm -f tmp.bam\n`

    plan.set('s_1', 'starting')

    const first = (await submit(on, { slice: 's_1' })) as { token: string }

    end(h, '1001', 'OUT_OF_MEMORY', { exit: '0:125' })
    await on.until('1001', 'ended')
    script(h, 'one-2.sh', fixed)
    plan.set('s_1', 'starting')
    plan.offer('f_1', path.join(folder, 'one-2.sh'), { previous: first.token, slice: 's_1' })

    const asked = { offer: 'f_1', previous: first.token }

    expect(await shown(on, asked)).toMatchObject({ before: TEXT, sha256: hash(fixed), state: 'new', text: fixed })
    expect(await submit(on, asked)).toMatchObject({ sha256: hash(fixed), status: 'script_changed' })
    expect(submissions(h)).toHaveLength(1)
    expect(await submit(on, { ...asked, scriptSha256: hash(fixed) })).toMatchObject({ jobId: '1002', status: 'submitted' })
    expect(on.runs()[0]).toMatchObject({ previous: first.token, script: path.join(folder, 'one-2.sh'), slice: 's_1' })
    // An offer of another ticket, and one that names another run, are none of this one's.
    plan.offer('f_2', path.join(folder, 'two.sh'), { item: 'w_00000009', previous: first.token, slice: 's_1' })
    expect(await submit(on, { ...asked, offer: 'f_2' })).toEqual({ status: 'unknown_run' })
  }, 60_000)

  test('the first script of a slice, in a project that only takes suggestions', async () => {
    const on = await app()

    on.invoke(PROJECT_RULE_CHANNELS.set, { level: 'suggests', project: PROJECT })
    plan.slices({})
    plan.set('s_1', 'starting')
    plan.offer('f_1', path.join(folder, 'one.sh'), { slice: 's_1' })
    expect(await shown(on, { offer: 'f_1', slice: 's_1' })).toMatchObject({ state: 'new', text: TEXT })
    expect(await submit(on, { offer: 'f_1', slice: 's_1' })).toMatchObject({ status: 'script_changed' })
    expect(await submit(on, { offer: 'f_1', scriptSha256: hash(TEXT), slice: 's_1' })).toMatchObject({ status: 'submitted' })
  }, 60_000)
})

describe.skipIf(!posix)('Pause all', () => {
  test('what runs goes on, and nothing new starts by any way until the user lets it', async () => {
    const on = await chat()

    plan.link('s_1', null)

    const first = (await submit(on, { slice: 's_1' })) as { token: string }

    start(h, '1001')
    await on.until('1001', 'running')
    expect(pause(on, true)).toMatchObject({ paused: { at: expect.any(String) }, status: 'ok' })

    // A chat of the project, with a script and with a workflow run; at "Only suggests" too, where it would be a ticket.
    for (const level of ['asks', 'suggests']) {
      on.invoke(PROJECT_RULE_CHANNELS.set, { level, project: PROJECT })
      expect(await ask(on, 'submit', { chat: 'chat-1', script: 'two.sh', ...JOB })).toEqual({ project: 'Pilot', status: 'project_paused' })
      expect(await ask(on, 'submit', { chat: 'chat-1', command: 'snakemake', max_jobs: 2, ...JOB })).toEqual({ project: 'Pilot', status: 'project_paused' })
    }

    expect(readProjectProposals(on.athenaDir)).toEqual([])
    // Another project's chat is not held.
    expect((await ask(on, 'submit', { chat: 'chat-2', script: 'two.sh', ...JOB })).status).toBe('session_required')

    expect(slurmCalls(h, 'scancel')).toEqual([])
    end(h, '1001', 'FAILED', { exit: '1:0' })
    await on.until('1001', 'ended')

    // The user's own: a slice, and a rerun.
    plan.set('s_1', 'starting')
    expect(await shown(on, { previous: first.token })).toEqual({ status: 'project_paused' })
    expect(await submit(on, { previous: first.token })).toEqual({ status: 'project_paused' })
    expect(submissions(h)).toHaveLength(1)

    expect(pause(on, false)).not.toHaveProperty('paused')
    expect(await submit(on, { previous: first.token })).toMatchObject({ status: 'submitted' })
  }, 90_000)

  test('it is there after the app was closed, and taking it out of one of main`s files does not lift it', async () => {
    const on = await app()

    pause(on, true)

    const next = await restart(h, on, { cipher, features: ROWS })

    plan = plans(next.athenaDir, PROJECT, ITEM)
    plan.set('s_1', 'starting')
    expect(await submit(next, { slice: 's_1' })).toEqual({ status: 'project_paused' })

    const file = path.join(next.athenaDir, PROJECT_RULES_FILE)
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { projects: Record<string, object> }

    expect(kept.projects[PROJECT]).toEqual({ paused: true, pausedAt: expect.any(String) })
    expect(JSON.parse(readFileSync(path.join(next.athenaDir, PROJECT_NOTE_FILE), 'utf8'))).toMatchObject({ projects: { [PROJECT]: { paused: true } } })
    writeFileSync(file, JSON.stringify({ projects: {}, v: 1 }))
    forgetProjectRules(next.athenaDir)
    expect(await submit(next, { slice: 's_1' })).toEqual({ status: 'project_paused' })
    forgetProjectRules(next.athenaDir)
  }, 90_000)

  test('it holds a job whose dialog was open', async () => {
    const on = await chat()

    plan.link('s_1', null)

    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB })
    const open = await dialog(on)

    pause(on, true)
    press(on, open)
    expect(await asked).toEqual({ project: 'Pilot', status: 'project_paused' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('only a window can pause, a project that is there, and with row F39c on', async () => {
    const on = await app()
    const channel = PROJECT_RULE_CHANNELS.pause

    expect(on.invoke(channel, { paused: true, project: 'p_none' })).toEqual({ status: 'unknown_project' })
    expect(on.invoke(channel, { level: 'asks', paused: true, project: PROJECT })).toEqual({ status: 'bad_request' })
    expect(on.invoke(channel, { paused: 'yes', project: PROJECT })).toEqual({ status: 'bad_request' })
    expect(() => on.invoke(channel, { paused: true, project: PROJECT }, { sender: {}, senderFrame: {} })).toThrow()
    pause(on, true)
    on.rows({ F39c: 'off' })
    expect(() => pause(on, false)).toThrow()
    expect(on.invoke(PROJECT_RULE_CHANNELS.read, { project: PROJECT })).not.toHaveProperty('paused')
    expect(() => on.invoke(PROJECT_SLICE_CHANNELS.script, named({ slice: 's_1' }))).toThrow()
    expect(() => on.invoke(PROJECT_SLICE_CHANNELS.result, { name: 'a', token: 'b' })).toThrow()
  }, 60_000)

  test('with row F39c off a chat of a slice, and of a paused project, is as before', async () => {
    const on = await chat()

    pause(on, true)
    on.rows({ F39c: 'off' })

    const asked = ask(on, 'submit', { chat: 'chat-1', script: 'one.sh', ...JOB, memory: '16G' })
    const open = await dialog(on)

    expect(open).not.toHaveProperty('slice')
    press(on, open)
    expect(await asked).toMatchObject({ status: 'submitted' })
    expect(on.runs()[0]).toMatchObject({ item: null, slice: null })
  }, 60_000)
})

describe.skipIf(!posix)('what a slice made', () => {
  const PNG = Buffer.from('89504e470d0a1a0a00', 'hex')
  const NAMES = ['out/qc.csv', 'plot.png', 'large.csv', 'old.csv', 'gone.csv', 'secret.csv', 'away.csv', '../up.csv']

  const make = () => {
    const put = (name: string, content: Buffer | string) => {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
      writeFileSync(path.join(folder, name), content)
    }

    put('out/qc.csv', 'sample,reads\na,1\nb,2')
    put('plot.png', PNG)
    put('large.csv', 'x\n'.repeat(40_000))
    put('old.csv', 'x\n')
    utimesSync(path.join(folder, 'old.csv'), new Date(0), new Date(Date.now() - 86_400_000))
    mkdirSync(path.join(folder, 'closed'), { recursive: true })
    put('closed/secret.csv', 'x\n')
    symlinkSync(path.join(folder, 'closed', 'secret.csv'), path.join(folder, 'secret.csv'))
    writeFileSync(path.join(h.clusterHome, 'away.csv'), 'x\n')
    symlinkSync(path.join(h.clusterHome, 'away.csv'), path.join(folder, 'away.csv'))
  }

  const results = (on: App, token: string) =>
    vi.waitFor(
      () => {
        const found = on.runs().find(run => run.token === token)?.results

        expect(found).toBeDefined()

        return found!
      },
      { timeout: 15_000 }
    )

  test('its named files are looked for when the job ended; small ones are shown', async () => {
    const on = await app({ denied: [path.join(realpathSync(h.project), 'closed')] })

    plan.slices({ names: NAMES, script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) } })
    plan.set('s_1', 'starting')

    const { token } = (await submit(on, { slice: 's_1' })) as { token: string }

    make()
    end(h, '1001', 'COMPLETED')

    const none = { lines: null, old: false, path: null, size: null }

    expect(await results(on, token)).toEqual([
      { lines: 3, name: 'out/qc.csv', old: false, path: path.join(folder, 'out/qc.csv'), size: 20 },
      { lines: null, name: 'plot.png', old: false, path: path.join(folder, 'plot.png'), size: 9 },
      { lines: 40_000, name: 'large.csv', old: false, path: path.join(folder, 'large.csv'), size: 80_000 },
      { lines: 1, name: 'old.csv', old: true, path: path.join(folder, 'old.csv'), size: 2 },
      ...['gone.csv', 'secret.csv', 'away.csv', '../up.csv'].map(name => ({ ...none, name }))
    ])

    const read = (name: string) => on.invoke(PROJECT_SLICE_CHANNELS.result, { name, token }) as Promise<ProjectResultFile>

    expect(await read('out/qc.csv')).toEqual({ status: 'ok', text: 'sample,reads\na,1\nb,2' })
    expect(await read('plot.png')).toEqual({ picture: `data:image/png;base64,${PNG.toString('base64')}`, status: 'ok' })
    expect(await read('large.csv')).toEqual({ status: 'not_shown' })
    expect(await read('secret.csv')).toEqual({ status: 'missing' })
    expect(await read('/etc/passwd')).toEqual({ status: 'unknown_run' })
    // It was put behind a link since.
    appendFileSync(path.join(folder, 'out', 'more.csv'), '')
  }, 60_000)

  test('of two files of one name the newest is taken, and the password is in no text that is shown', async () => {
    const on = await app()
    const before = path.join(folder, 'before')

    // The job runs in the first folder; an old result of the same name is there.
    plan.place('l_before', 'hpc', before)
    mkdirSync(before, { recursive: true })
    plan.slices({ names: ['times.csv'], script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) } })
    plan.set('s_1', 'starting')

    const { token } = (await submit(on, { slice: 's_1' })) as { token: string }

    writeFileSync(path.join(folder, 'times.csv'), 'old\n')
    utimesSync(path.join(folder, 'times.csv'), new Date(0), new Date(Date.now() - 86_400_000))
    writeFileSync(path.join(before, 'times.csv'), `new\nthe password is ${SHELL_PASSWORD}\n`)
    end(h, '1001', 'COMPLETED')
    expect(await results(on, token)).toEqual([
      expect.objectContaining({ lines: 2, old: false, path: path.join(before, 'times.csv') })
    ])

    const shown = (await on.invoke(PROJECT_SLICE_CHANNELS.result, { name: 'times.csv', token })) as { status: string; text: string }

    expect(shown.status).toBe('ok')
    expect(shown.text).toContain('the password is')
    expect(shown.text).not.toContain(SHELL_PASSWORD)
  }, 60_000)

  test('the app was closed while the job ended: they are found at the next start', async () => {
    const on = await app()

    plan.slices({ names: ['old.csv', 'out/qc.csv'], script: { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) } })
    plan.set('s_1', 'starting')

    const { token } = (await submit(on, { slice: 's_1' })) as { token: string }

    make()
    // Closed first, and the job ended after that.
    const next = await restart(h, on, { features: ROWS, paceMs: 200 })

    end(h, '1001', 'COMPLETED')
    expect((await results(next, token)).map(({ old, size }) => [old, size])).toEqual([[true, 2], [false, 20]])
  }, 60_000)
})

describe.skipIf(!posix)('a plan of three slices', () => {
  test('each is started by the user, the second fails, and the third waits', async () => {
    const on = await app()
    const one = { file: 'one.sh', location: 'l_hpc', sha256: hash(TEXT) }

    plan.slices({ script: one }, { script: { ...one, file: 'two.sh' } }, { script: one })
    plan.set('s_1', 'starting')
    expect(await submit(on, { slice: 's_1' })).toMatchObject({ jobId: '1001', status: 'submitted' })
    plan.set('s_1', 'running')
    expect(await submit(on, { slice: 's_2' })).toEqual({ status: 'slice_not_open' })
    end(h, '1001', 'COMPLETED')
    await on.until('1001', 'ended')
    plan.set('s_1', 'checking')
    expect(await submit(on, { slice: 's_2' })).toEqual({ status: 'slice_not_open' })
    // "Looks right, continue", and Start.
    plan.set('s_1', 'passed')
    plan.set('s_2', 'starting')

    const second = (await submit(on, { slice: 's_2' })) as { token: string }

    end(h, '1002', 'FAILED', { exit: '1:0' })
    await on.until('1002', 'ended')
    plan.set('s_2', 'failed')
    expect(await submit(on, { slice: 's_3' })).toEqual({ status: 'slice_not_open' })
    // Its job is not repeated either until the user starts the slice again.
    expect(await submit(on, { previous: second.token })).toEqual({ status: 'slice_not_open' })
    plan.set('s_2', 'starting')
    expect(await submit(on, { previous: second.token })).toMatchObject({ jobId: '1003', status: 'submitted' })
    expect(on.runs().map(({ slice }) => slice)).toEqual(['s_2', 's_2', 's_1'])
    expect(submissions(h)).toHaveLength(3)
  }, 90_000)
})
