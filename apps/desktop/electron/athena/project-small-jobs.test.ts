// F39 slice 17: which jobs Athena starts without asking, rule by rule, with made-up jobs and no cluster. The whole of main
// with a stand-in Slurm is in project-small-jobs-main.test.ts.
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Client } from 'ssh2'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { hpcSmallJobLimits } from './hpc-cluster-config'
import type { HpcJobValues } from './hpc-job-types'
import type { ProjectLevel } from './project-rule-types'
import type { ProjectRun } from './project-run-types'
import type { SliceWork } from './project-slices'
import { SMALL_JOB_LIMITS, type SmallJobLimits, type SmallJobNotice } from './project-small-job-types'
import { type SmallJobAsk, SmallJobs } from './project-small-jobs'
import { forgetSmallJobs, SMALL_JOBS_FILE, SmallJobRecord } from './project-small-record'
import { dryRunIsSmall, isSmall, scriptAsks } from './project-small-script'

const values: HpcJobValues = {
  account: 'lab_a',
  array: null,
  arrayParallel: null,
  cpusPerTask: 4,
  gpus: 0,
  memoryMb: 8192,
  partition: 'short',
  tasks: 1,
  timeSeconds: 1200
}

describe('the limits', () => {
  test.each<[string, Partial<HpcJobValues>, boolean]>([
    ['20 minutes and 4 CPUs', {}, true],
    ['exactly 2 hours', { timeSeconds: 7200 }, true],
    ['2 hours and 1 second', { timeSeconds: 7201 }, false],
    ['2 hours and 1 minute', { timeSeconds: 7260 }, false],
    ['no time', { timeSeconds: 0 }, false],
    ['a time that is no number', { timeSeconds: NaN }, false],
    ['16 CPUs', { cpusPerTask: 16 }, true],
    ['16 CPUs in 4 tasks', { cpusPerTask: 4, tasks: 4 }, true],
    ['17 CPUs', { cpusPerTask: 17 }, false],
    ['17 CPUs, one a task', { cpusPerTask: 1, tasks: 17 }, false],
    ['no CPU', { cpusPerTask: 0 }, false],
    ['64 GB', { memoryMb: 65536 }, true],
    ['1 MB more than 64 GB', { memoryMb: 65537 }, false],
    ['all the memory of the node, which Slurm asks for with 0', { memoryMb: 0 }, false],
    ['one GPU', { gpus: 1 }, false],
    ['an array', { array: '1-2' }, false],
    ['an array of one', { array: '1' }, false],
    ['a limit of an array and no array', { arrayParallel: 1 }, false],
    ['local scratch', { scratchMb: 1024 }, false]
  ])('%s: small is %s', (_name, more, small) => {
    expect(isSmall({ ...values, ...more }, SMALL_JOB_LIMITS)).toBe(small)
  })

  const config = (small_jobs: unknown) => hpcSmallJobLimits({ config: { hpc: { small_jobs } } } as never)

  test('an admin only lowers them', () => {
    expect(hpcSmallJobLimits(null)).toEqual({ atOnce: 2, cpus: 16, memoryMb: 65536, minutes: 120, perDay: 20 })
    expect(config(undefined)).toEqual(SMALL_JOB_LIMITS)
    expect(config({ at_once: 1, cpus: 2, memory_gb: 4, minutes: 30, per_day: 3 })).toEqual({
      atOnce: 1,
      cpus: 2,
      memoryMb: 4096,
      minutes: 30,
      perDay: 3
    })
    expect(config({ at_once: 50, cpus: 1000, memory_gb: 5000, minutes: 1e9, per_day: 500 })).toEqual(SMALL_JOB_LIMITS)
  })

  test.each([['text'], [[]], [{ minutes: 0 }], [{ minutes: -1 }], [{ minutes: '30' }], [{ cpus: 1.5 }], [{ hours: 2 }], [{ constructor: 1 }]])(
    'a config that says %o turns them off',
    given => {
      expect(config(given)).toBeNull()
    }
  )
})

describe('the script', () => {
  const asks = (...lines: string[]) => scriptAsks(['#!/bin/bash', ...lines, './align.sh', ''].join('\n'))

  test.each([
    ['none'],
    ['#SBATCH --mem=1G'],
    ['#SBATCH --time 0:20:00'],
    ['#SBATCH -t 0:20:00 -c 4 -n1'],
    ['#SBATCH -J align -o logs/%x.%j.out --error=logs/%j.err'],
    ['#SBATCH --mail-type=END,FAIL --mail-user=user@example.org'],
    ['# SBATCH_DIR is not a line for Slurm'],
    ['##SBATCH --array=1-100, which someone switched off']
  ])('%s goes', line => {
    expect(asks(line === 'none' ? '' : line)).toBeNull()
  })

  // The ways to make a job more than its flags say.
  test.each([
    ['an array', '#SBATCH --array=1-100'],
    ['an array, short', '#SBATCH -a 1-100'],
    ['an array after an option that is fine', '#SBATCH --mem=1G --array=1-100'],
    ['an array with a tab', '#SBATCH\t--array=1-100'],
    ['an array with no blank after the word', '#SBATCH--array=1-100'],
    ['an array for another reader', '#SLURM --array=1-100'],
    ['an array in small letters', '#sbatch --array=1-100'],
    ['an array of PBS', '#PBS -J 1-100'],
    ['an array of LSF', '#BSUB -J job[1-100]'],
    ['an array of PBS that is moved to the right', '  #PBS -t 1-100'],
    ['a GPU', '#SBATCH --gres=gpu:1'],
    ['GPUs', '#SBATCH --gpus=4'],
    ['GPUs for each node', '#SBATCH --gpus-per-node=1'],
    ['more nodes', '#SBATCH -N 4'],
    ['memory for each CPU', '#SBATCH --mem-per-cpu=64G'],
    ['a whole node', '#SBATCH --exclusive'],
    ['a second part of the job', '#SBATCH hetjob'],
    ['a second part, by its old name', '#SBATCH packjob'],
    ['a second part for another reader', '#SLURM packjob'],
    ['something harmless for another reader', '#SLURM --mem=1G'],
    ['more nodes, long', '#SBATCH --nodes=4'],
    ['GPUs for each task', '#SBATCH --gpus-per-task=1'],
    ['trackable resources for each task', '#SBATCH --tres-per-task=gres/gpu:1'],
    ['trackable resources for each job', '#SBATCH --tres-per-job=gres/gpu:1'],
    ['more tasks on each node', '#SBATCH --ntasks-per-node=8'],
    ['memory for each GPU', '#SBATCH --mem-per-gpu=64G'],
    ['another account', '#SBATCH --account=other'],
    ['another account, short', '#SBATCH -A other'],
    ['another partition, short', '#SBATCH -p long'],
    ['a job that waits for another', '#SBATCH --dependency=singleton'],
    ['a job for later', '#SBATCH --begin=now+1day'],
    ['a longer time than its lowest', '#SBATCH --time-min=1:00:00'],
    ['an option nobody knows', '#SBATCH --something-new=1'],
    ['another partition', '#SBATCH --partition=long'],
    ['another quality of service', '#SBATCH --qos=high'],
    ['a reservation', '#SBATCH --reservation=all'],
    ['the environment', '#SBATCH --export=ALL,SBATCH_ARRAY_INX=1-9'],
    ['another cluster', '#SBATCH -M other'],
    ['a second line for a command', '#SBATCH --wrap="sbatch x.sh"'],
    ['a folder', '#SBATCH --chdir=/'],
    ['a job that comes back', '#SBATCH --requeue'],
    ['an option that is cut short', '#SBATCH --arr=1-100'],
    ['a quote', '#SBATCH --job-name="a --array=1-9"'],
    ['a comment in the line', '#SBATCH --mem=1G # --array=1-9'],
    ['a value that is an option', '#SBATCH --job-name --array=1-9'],
    ['a value that is not there', '#SBATCH --time'],
    ['a line that goes on', '#SBATCH --mem=1G \\'],
    ['a letter that looks like another', '#SBATCH --mеm=1G'],
    ['a line of Windows', '#SBATCH --mem=1G\r'],
    ['a character that is not seen', './a.sh \u0085#SBATCH --array=1-9']
  ])('%s asks', (_name, line) => {
    expect(asks(line)).toBe('lines')
  })

  test('a line for Slurm counts wherever it is: also after the first command, and before it is one', () => {
    expect(asks('./first.sh', '#SBATCH --array=1-100')).toBe('lines')
    expect(asks('cat <<END', '#SBATCH --array=1-100', 'END')).toBe('lines')
    expect(scriptAsks('./align.sh\n')).toBe('lines')
    expect(scriptAsks('')).toBe('lines')
  })

  test.each([
    'sbatch more.sh',
    '/usr/bin/sbatch more.sh',
    'for i in 1 2 3; do sbatch "$i.sh"; done',
    'x=$(sbatch more.sh)',
    'salloc -N 4',
    'snakemake --jobs 100',
    'nextflow run main.nf',
    'crontab jobs.txt',
    'echo ./x.sh | at now',
    'ssh login sbatch more.sh',
    'scontrol requeue 12'
  ])('%s: a script that can submit more asks', line => {
    expect(asks(line)).toBe('submits')
  })

  test.each(['# sbatch is not called here', 'echo "sbatched"', './sbatch_like.sh', 'grep at-home list.txt'])('%s goes', line => {
    expect(asks(line)).toBeNull()
  })
})

describe('the dry run', () => {
  const said = (processors: number | string, partition: string) =>
    `sbatch: Job 12 to start at 2030-01-01T08:00:00 using ${processors} processors on nodes cn[01-02] in partition ${partition}\n`

  test.each([
    ['what was asked for', said(4, 'short'), true],
    ['16 processors', said(16, 'short'), true],
    ['a whole node', said(128, 'short'), false],
    ['another partition', said(4, 'long'), false],
    ['nothing', '', false],
    ['other words', 'sbatch: ok\n', false],
    ['two jobs', said(4, 'short') + said(4, 'short'), false],
    ['no number', said('many', 'short'), false]
  ])('that says %s', (_name, text, small) => {
    expect(dryRunIsSmall(text, 'short', SMALL_JOB_LIMITS)).toBe(small)
  })
})

// ── The decision ────────────────────────────────────────────────────────────

const TEXT = '#!/bin/bash\n#SBATCH --mem=1G\n./align.sh\n'
const SHA = createHash('sha256').update(TEXT).digest('hex')
const HOUR = 3_600_000
const NOON = Date.parse('2030-03-01T12:00:00Z')

let athenaDir = ''
let key: null | string = 'k'
let now = NOON
let runs: ProjectRun[] | null = []
let level: ProjectLevel = 'small'
let limits: null | SmallJobLimits = SMALL_JOB_LIMITS
let on = true
let paused = false
let accepted = true
let slice: SliceWork
let chatRule: { level: ProjectLevel; moved?: true; project: null | { id: string; name: string } } | null
let found: object
let told: SmallJobNotice[] = []

const sign = (text: string) => key && createHash('sha256').update(key + text).digest('hex')
const record = () => new SmallJobRecord(athenaDir, sign)

const jobs = () =>
  new SmallJobs({
    limits: () => limits,
    named: () => ({ id: 'p_1', name: 'Pilot' }),
    now: () => now,
    on: () => on,
    onRan: notice => told.push(notice),
    record: record(),
    rules: { forChat: () => chatRule, level: () => level, paused: () => paused },
    runs: () => {
      if (!runs) {
        throw new Error('damaged')
      }

      return runs
    },
    slices: { findScript: async () => found as never, of: id => (id === slice.id ? slice : null) }
  })

const run = (more: Partial<ProjectRun>): ProjectRun =>
  ({
    asked: false,
    intendedAt: new Date(now).toISOString(),
    item: 'w_1',
    project: 'p_1',
    slice: 's_9',
    state: 'running',
    token: 'f'.repeat(16),
    ...more
  }) as ProjectRun

const ask = (more: Partial<SmallJobAsk> = {}): SmallJobAsk => ({
  accepted: () => accepted,
  client: {} as Client,
  dryRun: 'sbatch: Job 12 to start at 2030-01-01T08:00:00 using 4 processors on nodes cn01 in partition short',
  script: { path: '/p/one.sh', sha256: SHA, text: TEXT },
  session: { account: 'lab_a', partition: 'short' },
  slice,
  values,
  ...more
})

/** The user chose the level, saw the script and allowed it. */
const allow = (small: SmallJobs) => {
  small.showed('s_1', SHA)
  expect(small.allow({ item: 'w_1', project: 'p_1', scripts: { s_1: SHA } })).toEqual({ allowed: ['s_1'], status: 'ok' })
}

const why = async (small: SmallJobs, more: Partial<SmallJobAsk> = {}) => {
  const answer = await small.look(ask(more))

  return 'why' in answer ? answer.why : answer.asks(SHA)
}

let count = 0

/** A small job goes: written down in both records. */
const goes = async (small: SmallJobs) => {
  const token = (count += 1).toString(16).padStart(16, '0')

  allow(small)

  const job = await small.look(ask())

  expect('why' in job ? job.why : job.asks(SHA)).toBeNull()
  runs!.unshift(run({ intendedAt: new Date(now).toISOString(), slice: 's_1', state: 'intended', token }))
  expect('took' in job && job.took(token)).toBe(true)

  return { end: () => void (runs!.find(one => one.token === token)!.state = 'ended'), token }
}

beforeEach(() => {
  athenaDir = path.join(mkdtempSync('/tmp/asml-'), 'athena')
  mkdirSync(athenaDir)
  key = 'k'
  now = NOON
  runs = []
  level = 'small'
  limits = SMALL_JOB_LIMITS
  on = accepted = true
  paused = false
  told = []
  chatRule = { level: 'small', project: { id: 'p_1', name: 'Pilot' } }
  found = { script: '/p/one.sh', sha256: SHA, text: TEXT }
  slice = {
    confirmed: true,
    id: 's_1',
    item: 'w_1',
    most: { cpus: 4, gpus: 0, memoryMb: 8192, minutes: 60 },
    names: [],
    over: false,
    place: 'hpc',
    plan: 'approved',
    planId: 'n_1',
    planned: { cpus: 4, gpus: 0, memoryMb: 8192, minutes: 60 },
    position: 1,
    project: 'p_1',
    script: { file: 'one.sh', folder: '/p', location: 'l_1', place: 'hpc', sha256: SHA },
    startedAt: 0,
    status: 'starting',
    title: 'Align'
  }
})

afterEach(() => {
  forgetSmallJobs(athenaDir)
  rmSync(path.dirname(athenaDir), { force: true, recursive: true })
})

describe('a job of a slice', () => {
  test('goes when the user saw its script and allowed it, from the page and from the slice`s chat', async () => {
    const small = jobs()

    small.renew()
    allow(small)
    expect(await why(small)).toBeNull()
    expect(await why(small, { chat: 'chat-1' })).toBeNull()
  })

  test.each<[string, string, () => void]>([
    ['the row is off, or one it needs', 'level', () => (on = false)],
    ['an admin turned it off', 'level', () => (limits = null)],
    ['the project asks before each job', 'level', () => (level = 'asks')],
    ['the project only suggests', 'level', () => (level = 'suggests')],
    ['the user paused the project', 'level', () => (paused = true)],
    ['the session was not accepted in this run of the app', 'session', () => (accepted = false)],
    ['the slice runs on Expedition', 'size', () => (slice.place = 'expedition')],
    ['the slice runs on this computer', 'size', () => (slice.place = 'laptop')],
    ['its place is not known', 'size', () => (slice.place = '')],
    ['the plan is not approved', 'not_allowed', () => (slice.plan = 'in_review')],
    ['the plan is another version by now', 'not_allowed', () => (slice.planId = 'n_2')],
    ['main cannot confirm what the user approved', 'not_allowed', () => (slice.confirmed = false)],
    ['the user did not start the slice', 'not_allowed', () => (slice.status = 'waiting')],
    ['it waits for the check', 'not_allowed', () => (slice.status = 'checking')],
    ['the plan was approved with another script', 'script', () => (slice.script!.sha256 = 'a'.repeat(64))],
    ['the plan could not compare its script', 'script', () => (slice.script!.sha256 = null)],
    ['the script on the HPC is another one', 'script', () => (found = { script: '/p/one.sh', sha256: 'b'.repeat(64), text: '' })],
    ['the script is somewhere else', 'script', () => (found = { script: '/q/one.sh', sha256: SHA, text: TEXT })],
    ['the script is gone', 'script', () => (found = { problem: 'gone', script: 'one.sh', status: 'slice_script' })],
    ['the script is on this computer only', 'script', () => (found = { copy: {}, script: '/p/one.sh', sha256: SHA, text: TEXT })],
    ['the record of the runs is damaged', 'record', () => (runs = null)]
  ])('asks when %s', async (_name, reason, before) => {
    const small = jobs()

    small.renew()
    allow(small)
    before()
    expect(await why(small)).toBe(reason)
  })

  test.each<[string, typeof chatRule]>([
    ['is in no project', null],
    ['cannot be placed', { level: 'small', project: null }],
    ['is in another project', { level: 'small', project: { id: 'p_2', name: 'Other' } }],
    ['is in a folder of a project that asks', { level: 'asks', project: { id: 'p_1', name: 'Pilot' } }],
    ['moved, and the user has not accepted that', { level: 'small', moved: true, project: { id: 'p_1', name: 'Pilot' } }]
  ])('asks for a chat that %s', async (_name, rule) => {
    const small = jobs()

    small.renew()
    allow(small)
    chatRule = rule
    expect(await why(small, { chat: 'chat-1' })).toBe('level')
  })

  test.each<[string, string, Partial<SmallJobAsk>]>([
    ['it is over a limit', 'size', { values: { ...values, timeSeconds: 7201 } }],
    ['it names no partition', 'partition', { session: { account: 'lab_a', partition: null }, values: { ...values, partition: null } }],
    ['its partition is not the session`s', 'partition', { values: { ...values, partition: 'long' } }],
    ['its account is not the session`s', 'partition', { values: { ...values, account: 'lab_b' } }],
    ['the dry run said nothing', 'cluster', { dryRun: '' }],
    ['the script main read is not the allowed one', 'script', { script: { path: '/p/one.sh', sha256: 'c'.repeat(64), text: TEXT } }]
  ])('asks when %s', async (_name, reason, more) => {
    const small = jobs()

    small.renew()
    allow(small)
    expect(await why(small, more)).toBe(reason)
  })

  test('what changed since it was looked at counts: the level, the pause, the session, the plan, the script', async () => {
    const small = jobs()

    small.renew()
    allow(small)

    const job = await small.look(ask({ chat: 'chat-1' }))

    if ('why' in job) {
      throw new Error(job.why)
    }

    expect(job.asks(SHA)).toBeNull()
    expect(job.asks('d'.repeat(64))).toBe('script')
    level = 'asks'
    expect(job.asks(SHA)).toBe('level')
    level = 'small'
    paused = true
    expect(job.asks(SHA)).toBe('level')
    paused = false
    accepted = false
    expect(job.asks(SHA)).toBe('session')
    accepted = true
    slice = { ...slice, status: 'running' }
    expect(job.asks(SHA)).toBe('not_allowed')
  })
})

describe('what the user allows', () => {
  test('only a script main showed in this run of the app, of a slice of this ticket on the HPC', () => {
    const small = jobs()
    const allowed = (scripts: object, more: object = {}) => small.allow({ item: 'w_1', project: 'p_1', scripts, ...more })

    small.renew()
    expect(allowed({ s_1: SHA })).toEqual({ allowed: [], status: 'ok' })
    small.showed('s_1', 'e'.repeat(64))
    expect(allowed({ s_1: SHA })).toEqual({ allowed: [], status: 'ok' })
    expect(allowed({ s_1: 'e'.repeat(64) })).toEqual({ allowed: [], status: 'ok' })
    small.showed('s_1', SHA)
    expect(allowed({ s_1: SHA }, { item: 'w_2' })).toEqual({ allowed: [], status: 'ok' })
    expect(allowed({ s_1: SHA }, { project: 'p_2' })).toEqual({ allowed: [], status: 'ok' })
    expect(allowed({ s_9: SHA })).toEqual({ allowed: [], status: 'ok' })
    slice.place = 'expedition'
    expect(allowed({ s_1: SHA })).toEqual({ allowed: [], status: 'ok' })
    slice.place = 'hpc'
    slice.plan = 'superseded'
    expect(allowed({ s_1: SHA })).toEqual({ allowed: [], status: 'ok' })
    slice.plan = 'in_review'
    expect(allowed({ s_1: SHA })).toEqual({ allowed: ['s_1'], status: 'ok' })
    // Another start of the app has shown nothing.
    expect(jobs().allow({ item: 'w_1', project: 'p_1', scripts: { s_1: SHA } })).toEqual({ allowed: [], status: 'ok' })
  })

  test.each([[null], [{}], [{ item: 'w_1', project: 'p_1' }], [{ item: 'w_1', project: 'p_1', scripts: { s_1: 'x' } }], [{ item: '../x', project: 'p_1', scripts: {} }], [{ item: 'w_1', more: 1, project: 'p_1', scripts: {} }]])(
    '%o is no request',
    given => {
      expect(jobs().allow(given)).toEqual({ status: 'bad_request' })
    }
  )

  test('nothing while the project is not at small jobs, and nothing when it cannot be written down', () => {
    const small = jobs()

    small.showed('s_1', SHA)
    // The user never chose the level: there is no record.
    expect(small.allow({ item: 'w_1', project: 'p_1', scripts: { s_1: SHA } })).toEqual({ status: 'not_saved' })
    small.renew()
    level = 'asks'
    expect(small.allow({ item: 'w_1', project: 'p_1', scripts: { s_1: SHA } })).toEqual({ status: 'off' })
  })

  test('one allowance is one job: the slice started again asks', async () => {
    const small = jobs()

    small.renew()

    const { end } = await goes(small)

    end()
    expect(await why(small)).toBe('not_allowed')
    allow(small)
    expect(await why(small)).toBeNull()
  })
})

describe('how many', () => {
  test('two at a time, the ones with an unknown outcome too, over all projects', async () => {
    const small = jobs()

    small.renew()

    const first = await goes(small)

    await goes(small)
    allow(small)
    expect(await why(small)).toBe('at_once')
    // Nobody can say whether it was submitted.
    runs!.find(one => one.token === first.token)!.state = 'unknown'
    expect(await why(small)).toBe('at_once')
    first.end()
    expect(await why(small)).toBeNull()
    // One of another project counts.
    runs!.push(run({ project: 'p_2' }))
    expect(await why(small)).toBe('at_once')
  })

  test('one the user was asked about, and one of a chat`s "Do not ask again", are not counted', async () => {
    const small = jobs()

    small.renew()
    allow(small)
    runs = [run({ asked: true }), run({ asked: true }), run({ slice: null }), run({ slice: null })]
    expect(await why(small)).toBeNull()
  })

  test('twenty in 24 hours, however they ended', async () => {
    const small = jobs()

    small.renew()

    for (let at = 0; at < 20; at += 1) {
      const { end } = await goes(small)

      end()
      now += 60_000
    }

    allow(small)
    expect(await why(small)).toBe('per_day')
    expect(small.list({ project: 'p_1' })).toMatchObject({ left: { now: 2, today: 0 } })
    // The first of them was more than 24 hours ago.
    now = NOON + 24 * HOUR + 1
    expect(await why(small)).toBeNull()
  })

  test('a run that something took out of the other record still counts: a day as running, and for the day', async () => {
    const small = jobs()

    small.renew()
    await goes(small)
    await goes(small)
    runs = []
    allow(small)
    expect(await why(small)).toBe('at_once')
    now += 24 * HOUR + 1
    expect(await why(small)).toBeNull()
  })

  test('the admin`s own numbers count', async () => {
    const small = jobs()

    small.renew()
    limits = { ...SMALL_JOB_LIMITS, atOnce: 1, perDay: 2 }

    const first = await goes(small)

    allow(small)
    expect(await why(small)).toBe('at_once')
    first.end()
    ;(await goes(small)).end()
    allow(small)
    expect(await why(small)).toBe('per_day')
  })
})

describe('the record', () => {
  test('is main`s own, signed, and the next start of the app goes by it', async () => {
    const small = jobs()

    small.renew()
    await goes(small)
    await goes(small)
    allow(small)
    forgetSmallJobs(athenaDir)

    const next = jobs()

    expect(await why(next)).toBe('at_once')
    expect(JSON.parse(readFileSync(path.join(athenaDir, SMALL_JOBS_FILE), 'utf8'))).toMatchObject({
      allowed: [{ plan: 'n_1', project: 'p_1', sha256: SHA, slice: 's_1' }],
      sig: expect.stringMatching(/^[0-9a-f]{64}$/),
      v: 1
    })
  })

  test.each<[string, (file: string) => void]>([
    ['is gone', file => rmSync(file)],
    ['is no JSON', file => writeFileSync(file, '{')],
    ['is empty', file => writeFileSync(file, '')],
    ['is another version`s', file => writeFileSync(file, readFileSync(file, 'utf8').replace('"v": 1', '"v": 2'))],
    ['has a job taken out', file => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ran: [] }))],
    [
      'has a script put in',
      file => {
        const data = JSON.parse(readFileSync(file, 'utf8'))

        writeFileSync(file, JSON.stringify({ ...data, allowed: [...data.allowed, { plan: 'n_1', project: 'p_1', sha256: 'f'.repeat(64), slice: 's_1' }] }))
      }
    ],
    ['has no signature', file => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), sig: undefined }))],
    [
      'has a job that is none',
      file => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ran: [{ at: 'x' }] }))
    ]
  ])('that %s allows nothing, until the user chooses the level again', async (_name, damage) => {
    const small = jobs()

    small.renew()
    ;(await goes(small)).end()
    allow(small)
    damage(path.join(athenaDir, SMALL_JOBS_FILE))
    forgetSmallJobs(athenaDir)

    const next = jobs()

    expect(await why(next)).toBe('record')
    expect(next.list({ project: 'p_1' })).toMatchObject({ allowed: [], left: { now: 0, today: 0 }, stopped: 'record' })
    next.renew()
    // The jobs of the day main still knows of are counted again. No script is allowed.
    expect(await why(next)).toBe('not_allowed')
    expect(next.list({ project: 'p_1' })).toMatchObject({ left: { now: 2, today: 19 } })
  })

  test('that cannot be written lets nothing go, and changes nothing', async () => {
    const small = jobs()

    small.renew()
    allow(small)

    const job = await small.look(ask())

    chmodSync(athenaDir, 0o500)

    try {
      expect('took' in job && job.took('a'.repeat(16))).toBe(false)
      expect(record().get()!.ran).toEqual([])
    } finally {
      chmodSync(athenaDir, 0o700)
    }

    expect(await why(small)).toBeNull()
  })

  test('is none without a key: on a system with no secret store, and while it is locked', async () => {
    const small = jobs()

    key = null
    small.renew()
    small.showed('s_1', SHA)
    expect(small.allow({ item: 'w_1', project: 'p_1', scripts: { s_1: SHA } })).toEqual({ status: 'not_saved' })
    expect(await why(small)).toBe('record')
    key = 'k'
    small.renew()
    allow(small)
    // Locked when the app starts, and opened later.
    forgetSmallJobs(athenaDir)
    key = null
    expect(await why(jobs())).toBe('record')
    key = 'k'
    expect(await why(jobs())).toBeNull()
  })

  test('with the clock set back there is no count, until the user chooses the level again', async () => {
    const small = jobs()

    small.renew()
    ;(await goes(small)).end()
    allow(small)
    // A little is the clock being set right.
    now -= 30_000
    expect(await why(small)).toBeNull()
    now -= 2 * HOUR
    expect(await why(small)).toBe('clock')
    expect(small.list({ project: 'p_1' })).toMatchObject({ stopped: 'clock' })
    small.renew()
    expect(await why(small)).toBeNull()
    expect(small.list({ project: 'p_1' })).toMatchObject({ left: { now: 2, today: 19 } })
  })

  test('the clock set forward and back again makes no room', async () => {
    const small = jobs()

    small.renew()
    limits = { ...SMALL_JOB_LIMITS, perDay: 1 }
    ;(await goes(small)).end()
    now += 25 * HOUR
    ;(await goes(small)).end()
    now -= 25 * HOUR
    allow(small)
    expect(await why(small)).toBe('clock')
  })
})

test('the user is told of each one, with what is left; the list has what ran in the project, the newest first', async () => {
  const small = jobs()

  small.renew()
  allow(small)

  const job = await small.look(ask())

  if ('why' in job) {
    throw new Error(job.why)
  }

  runs!.unshift(run({ jobId: '1001', slice: 's_1', state: 'submitted', submittedAt: '2030-03-01T12:00:01Z', token: 'a'.repeat(16) }))
  job.took('a'.repeat(16))
  job.sent('a'.repeat(16), '1001')
  runs!.push(run({ asked: true }), run({ project: 'p_2' }))
  expect(job.left()).toEqual({ now: 0, today: 18 })
  expect(told).toEqual([
    { item: 'w_1', jobId: '1001', left: { now: 1, today: 19 }, project: { id: 'p_1', name: 'Pilot' }, token: 'a'.repeat(16) }
  ])
  expect(small.list({ project: 'p_1' })).toMatchObject({
    jobs: [{ at: '2030-03-01T12:00:01Z', jobId: '1001', slice: 's_1', state: 'submitted', token: 'a'.repeat(16) }],
    limits: SMALL_JOB_LIMITS,
    status: 'ok'
  })
  expect(small.list({ project: 'p_1', x: 1 })).toEqual({ status: 'bad_request' })
  on = false
  expect(small.list({ project: 'p_1' })).toEqual({ status: 'off' })
})
