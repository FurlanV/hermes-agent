// F39 slice 17: which jobs Athena starts without asking, rule by rule, with made-up jobs and no cluster. The whole of main
// with a stand-in Slurm is in project-small-jobs-main.test.ts.
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Client } from 'ssh2'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { hpcSmallJobLimits } from './hpc-cluster-config'
import type { HpcJobValues } from './hpc-job-types'
import type { HpcJobsRead } from './hpc-queue'
import type { ProjectLevel } from './project-rule-types'
import type { ProjectRun } from './project-run-types'
import type { SliceWork } from './project-slices'
import { SMALL_JOB_LIMITS, type SmallJobLimits, type SmallJobNotice } from './project-small-job-types'
import { type SmallJobAsk, SmallJobs, type SmallStart } from './project-small-jobs'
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
    ['a character that is not seen', './a.sh \u0085#SBATCH --array=1-9'],
    ['a letter that turns the line around', './a.sh \u202e# hs.b/.'],
    ['a letter that isolates one', './a.sh \u2066x'],
    ['a letter with no width', './a\u200b.sh'],
    ['a word joiner', './a\u2060.sh'],
    ['a byte order mark in the text', './a.sh \ufeff'],
    ['a line end that is none for bash', './a.sh \u2028# ./b.sh'],
    ['a paragraph end', './a.sh \u2029x'],
    ['a letter that takes room and shows nothing', './a\u3164.sh'],
    ['a blank that is none for bash', './a.sh\u00a0x'],
    ['a wide blank', './a.sh\u3000x'],
    ['bytes that are no text', './a\ufffd.sh']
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
    'scontrol requeue 12',
    'qsub more.sh',
    'bsub < more.sh',
    'msub more.sh',
    'condor_submit more.sub',
    'java -jar x.jar; cromwell run a.wdl',
    'python -m submitit.core._submit x',
    'toil-wdl-runner a.wdl || toil stats x',
    'eval "$command"',
    'env -u SLURM_JOB_ID srun --array=1 ./x.sh',
    'unset SLURM_JOB_ID; srun ./x.sh'
  ])('%s: a script that can submit more asks', line => {
    expect(asks(line)).toBe('submits')
  })

  test.each([
    '# sbatch is not called here',
    'echo "sbatched"',
    './sbatch_like.sh',
    'grep at-home list.txt',
    // A step of the job, within what the job has.
    'srun ./align.sh',
    'echo "Ångström é 漢字 🧬"',
    'evaluate.sh --in x'
  ])('%s goes', line => {
    expect(asks(line)).toBeNull()
  })

  test.each([
    'module load bwa',
    'set -e; ml bwa',
    'conda activate rna',
    'micromamba activate rna',
    'source activate rna',
    'source ~/.bashrc',
    '. "$HOME/.bash_profile"',
    'bash -l ./align.sh',
    'module load bwa\nsource /etc/profile.d/modules.sh'
  ])('%s: a script that needs the session`s setup asks', line => {
    expect(asks(...line.split('\n'))).toBe('setup')
  })

  test.each(['#!/bin/bash -l', '#!/usr/bin/env -S bash --login', '#!/bin/zsh', '#!/usr/bin/env tcsh', '#!/bin/bash --rcfile x'])(
    '%s: a shell that reads the account`s start files asks',
    first => {
      expect(scriptAsks(`${first}\n./align.sh\n`)).toBe('setup')
    }
  )

  test.each([
    'source /etc/profile.d/modules.sh\nmodule load bwa',
    'source /opt/conda/etc/profile.d/conda.sh\nconda activate rna',
    'source ./env.sh',
    'echo module load'
  ])('%s: a script that brings its setup goes', line => {
    expect(asks(...line.split('\n'))).toBeNull()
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
let plain = true
let slice: SliceWork
let found: object
let told: SmallJobNotice[] = []
let started: SmallStart

const SESSION = { account: 'lab_a', environmentSetup: '', partition: 'short' }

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
    rules: { level: () => level, paused: () => paused },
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
  plain: async () => plain,
  script: { path: '/p/one.sh', sha256: SHA, text: TEXT },
  session: SESSION,
  slice,
  start: started,
  values,
  ...more
})

/** The user saw the script and pressed Start: the last one is answered. */
const press = (small: SmallJobs) => {
  small.over(started)
  small.showed('s_1', SHA)
  started = small.start('s_1', SHA)!
  expect(started).toEqual({ plan: slice.planId, sha256: SHA, slice: 's_1' })
}

const why = async (small: SmallJobs, more: Partial<SmallJobAsk> = {}) => {
  const answer = await small.look(ask(more))

  return 'why' in answer ? answer.why : answer.asks(SHA)
}

let count = 0

/** A small job goes: written down in both records, and in the queue. */
const goes = async (small: SmallJobs) => {
  const token = (count += 1).toString(16).padStart(16, '0')
  const jobId = String(1000 + count)

  press(small)

  const job = await small.look(ask())

  expect('why' in job ? job.why : job.asks(SHA)).toBeNull()
  runs!.unshift(run({ intendedAt: new Date(now).toISOString(), slice: 's_1', state: 'intended', token }))
  expect('took' in job && job.took(token)).toBe(true)

  if ('sent' in job) {
    job.sent(token, jobId)
  }

  return {
    /** Main sees in Slurm how it ended. */
    end: () => {
      runs!.find(one => one.token === token)!.state = 'ended'
      small.seen({ accounting: [{ exitCode: '0:0', id: jobId, jobId, state: 'COMPLETED' }] as HpcJobsRead['accounting'], queue: [] }, () => false)
    },
    jobId,
    token
  }
}

beforeEach(() => {
  athenaDir = path.join(mkdtempSync('/tmp/asml-'), 'athena')
  mkdirSync(athenaDir)
  key = 'k'
  now = NOON
  runs = []
  level = 'small'
  limits = SMALL_JOB_LIMITS
  on = accepted = plain = true
  paused = false
  told = []
  started = { plan: '', sha256: '', slice: 's_1' }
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
  test('goes when the user pressed Start with its script on the screen', async () => {
    const small = jobs()

    small.renew(false)
    press(small)
    expect(await why(small)).toBeNull()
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
    ['the plugin did not start the slice', 'not_allowed', () => (slice.status = 'waiting')],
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

    small.renew(false)
    press(small)
    before()
    expect(await why(small)).toBe(reason)
  })

  test.each<[string, string, Partial<SmallJobAsk>]>([
    ['it is over a limit', 'size', { values: { ...values, timeSeconds: 7201 } }],
    ['it names no partition', 'partition', { session: { ...SESSION, partition: null }, values: { ...values, partition: null } }],
    ['its partition is not the session`s', 'partition', { values: { ...values, partition: 'long' } }],
    ['its account is not the session`s', 'partition', { values: { ...values, account: 'lab_b' } }],
    ['the dry run said nothing', 'cluster', { dryRun: '' }],
    ['Slurm may add options to it', 'cluster', { plain: async () => false }],
    ['the session has a setup, which the job does not get', 'setup', { session: { ...SESSION, environmentSetup: 'module load bwa' } }],
    ['the script main read is not the one they saw', 'script', { script: { path: '/p/one.sh', sha256: 'c'.repeat(64), text: TEXT } }]
  ])('asks when %s', async (_name, reason, more) => {
    const small = jobs()

    small.renew(false)
    press(small)
    expect(await why(small, more)).toBe(reason)
  })

  test('what changed since it was looked at counts: the level, the pause, the session, the plan, the script', async () => {
    const small = jobs()

    small.renew(false)
    press(small)

    const job = await small.look(ask())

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

describe('a Start', () => {
  test('counts only for a script that main showed since the last one, by exactly its text', () => {
    const small = jobs()

    small.renew(false)
    // Nothing was shown, another text was, or of another slice.
    expect(small.start('s_1', SHA)).toBeNull()
    small.showed('s_1', 'e'.repeat(64))
    expect(small.start('s_1', SHA)).toBeNull()
    small.showed('s_2', SHA)
    expect(small.start('s_1', SHA)).toBeNull()
    small.showed('s_1', SHA)

    const first = small.start('s_1', SHA)

    expect(first).toEqual({ plan: 'n_1', sha256: SHA, slice: 's_1' })
    // One press is one try, and while it goes on there is no other.
    expect(small.start('s_1', SHA)).toBeNull()
    small.showed('s_1', SHA)
    expect(small.start('s_1', SHA)).toBeNull()
    small.over(first!)
    expect(small.start('s_1', SHA)).toBeNull()
    // Another start of the app has shown nothing.
    small.showed('s_1', SHA)
    expect(jobs().start('s_1', SHA)).toBeNull()
  })

  test.each<[string, (small: SmallJobs) => void]>([
    ['its answer', small => small.over(started)],
    ['a Submit of the slice', small => small.submitted('s_1')],
    ['a pause, or another level', small => small.changed()]
  ])('is over with %s, also for a job that is on its way', async (_name, ends) => {
    const small = jobs()

    small.renew(false)
    press(small)

    const job = await small.look(ask())

    ends(small)
    expect('asks' in job && job.asks(SHA)).toBe('not_allowed')
    expect(await why(small)).toBe('not_allowed')
    // Nor with a new one that is not its own.
    small.showed('s_1', SHA)

    const next = small.start('s_1', SHA)!

    expect('asks' in job && job.asks(SHA)).toBe('not_allowed')
    expect(await why(small, { start: next })).toBeNull()
  })

  test('is written nowhere: an old record that is put back starts nothing', async () => {
    const small = jobs()

    small.renew(false)
    press(small)
    expect(Object.keys(JSON.parse(readFileSync(path.join(athenaDir, SMALL_JOBS_FILE), 'utf8'))).sort()).toEqual(['from', 'ran', 'sig', 'v'])
    forgetSmallJobs(athenaDir)
    expect(await why(jobs())).toBe('not_allowed')
  })
})

describe('how many', () => {
  test('two at a time, the ones with an unknown outcome too, over all projects', async () => {
    const small = jobs()

    small.renew(false)

    const first = await goes(small)

    await goes(small)
    press(small)
    expect(await why(small)).toBe('at_once')
    first.end()
    expect(await why(small)).toBeNull()

    // Nobody can say whether it was submitted.
    const lost = await small.look(ask())

    runs!.unshift(run({ slice: 's_1', state: 'unknown', token: 'e'.repeat(16) }))
    expect('took' in lost && lost.took('e'.repeat(16))).toBe(true)
    expect(await why(small)).toBe('at_once')
    now += 24 * HOUR + 1
    expect(await why(small)).toBe('at_once')
    // Main finds out that nothing was.
    small.settled([{ jobId: null, state: 'not_submitted', token: 'e'.repeat(16) }])
    expect(await why(small)).toBeNull()
    // One of another project counts.
    runs!.push(run({ project: 'p_2' }))
    expect(await why(small)).toBe('at_once')
  })

  test('one the user was asked about, and one of a chat`s "Do not ask again", are not counted', async () => {
    const small = jobs()

    small.renew(false)
    press(small)
    runs = [run({ asked: true }), run({ asked: true }), run({ slice: null }), run({ slice: null })]
    expect(await why(small)).toBeNull()
  })

  test('twenty in 24 hours, however they ended', async () => {
    const small = jobs()

    small.renew(false)

    for (let at = 0; at < 20; at += 1) {
      const { end } = await goes(small)

      end()
      now += 60_000
    }

    press(small)
    expect(await why(small)).toBe('per_day')
    expect(small.list({ project: 'p_1' })).toMatchObject({ left: { now: 2, today: 0 } })
    // The first of them was more than 24 hours ago.
    now = NOON + 24 * HOUR + 1
    expect(await why(small)).toBeNull()
  })

  test('a job runs until main sees in Slurm that it ended, whatever the record of the runs says', async () => {
    const small = jobs()

    small.renew(false)

    const first = await goes(small)
    const second = await goes(small)
    const line = (jobId: string, state: string) => ({ exitCode: '0:0', id: jobId, jobId, state })

    const seen = (queue: object[] | null, accounting: object[] | null, unknown = false) =>
      small.seen({ accounting, queue } as Pick<HpcJobsRead, 'accounting' | 'queue'>, () => unknown)

    runs!.forEach(one => (one.state = 'ended'))
    press(small)
    expect(await why(small)).toBe('at_once')
    // Taken out of it.
    runs = []
    expect(await why(small)).toBe('at_once')
    // Two days in the queue.
    now += 48 * HOUR
    expect(await why(small)).toBe('at_once')
    // It is in the queue, Slurm did not answer, it is not over for the accounting, or main did not look twice.
    seen([line(first.jobId, 'PENDING'), line(second.jobId, 'RUNNING')], [line(first.jobId, 'COMPLETED')])
    seen(null, [line(first.jobId, 'COMPLETED')])
    seen([], null)
    seen([line(second.jobId, 'RUNNING')], [line(first.jobId, 'COMPLETING')])
    seen([line(second.jobId, 'RUNNING')], [])
    expect(await why(small)).toBe('at_once')
    seen([line(second.jobId, 'RUNNING')], [line(first.jobId, 'FAILED')])
    expect(await why(small)).toBeNull()
    // It stays so after a start of the app.
    forgetSmallJobs(athenaDir)
    expect(record().get()!.ran).toMatchObject([{ end: { state: 'FAILED' }, job: first.jobId, minutes: 20 }, { end: null, job: second.jobId }])
  })

  test('a job that Slurm does not know any more counts as running for the time it asked for', async () => {
    const small = jobs()

    small.renew(false)
    await goes(small)
    await goes(small)
    now += 60_000
    small.seen({ accounting: [], queue: [] }, () => true)
    press(small)
    expect(await why(small)).toBe('at_once')
    now += 19 * 60_000
    expect(await why(small)).toBeNull()
  })

  test('the id of a job that main found later is kept, and its end is then Slurm`s word', async () => {
    const small = jobs()

    small.renew(false)
    press(small)

    const job = await small.look(ask())

    expect('took' in job && job.took('a'.repeat(16))).toBe(true)
    small.settled([{ jobId: '1001', state: 'submitted', token: 'a'.repeat(16) }])
    expect(record().get()!.ran).toMatchObject([{ end: null, job: '1001' }])
    // Not again: another job than the one that was found is not its.
    small.settled([{ jobId: '1', state: 'submitted', token: 'a'.repeat(16) }])
    small.settled([{ jobId: null, state: 'not_submitted', token: 'a'.repeat(16) }])
    expect(record().get()!.ran).toMatchObject([{ end: null, job: '1001' }])
  })

  test('the admin`s own numbers count', async () => {
    const small = jobs()

    small.renew(false)
    limits = { ...SMALL_JOB_LIMITS, atOnce: 1, perDay: 2 }

    const first = await goes(small)

    press(small)
    expect(await why(small)).toBe('at_once')
    first.end()
    ;(await goes(small)).end()
    press(small)
    expect(await why(small)).toBe('per_day')
  })
})

describe('the record', () => {
  test('is main`s own, signed, and the next start of the app goes by it', async () => {
    const small = jobs()

    small.renew(false)
    await goes(small)
    await goes(small)
    press(small)
    forgetSmallJobs(athenaDir)

    const next = jobs()

    press(next)
    expect(await why(next)).toBe('at_once')
    expect(JSON.parse(readFileSync(path.join(athenaDir, SMALL_JOBS_FILE), 'utf8'))).toMatchObject({
      from: 0,
      ran: [{ at: NOON, end: null, minutes: 20, project: 'p_1', slice: 's_1' }, {}],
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
      'has an end put in',
      file => {
        const data = JSON.parse(readFileSync(file, 'utf8'))

        writeFileSync(file, JSON.stringify({ ...data, ran: data.ran.map((one: object) => ({ ...one, end: { at: NOON, state: 'COMPLETED' } })) }))
      }
    ],
    ['has no signature', file => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), sig: undefined }))],
    [
      'has a job that is none',
      file => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ran: [{ at: 'x' }] }))
    ]
  ])('that %s lets nothing go, and for a day after the user chose the level again', async (_name, damage) => {
    const small = jobs()

    small.renew(false)
    await goes(small)
    damage(path.join(athenaDir, SMALL_JOBS_FILE))
    forgetSmallJobs(athenaDir)

    const next = jobs()

    press(next)
    expect(await why(next)).toBe('record')
    expect(next.list({ project: 'p_1' })).toMatchObject({ left: { now: 0, today: 0 }, stopped: 'record' })
    // What ran before is not known: the day counts as full.
    next.renew(true)
    expect(await why(next)).toBe('counting')
    expect(next.list({ project: 'p_1' })).toMatchObject({ from: new Date(NOON + 24 * HOUR).toISOString(), left: { now: 0, today: 0 }, stopped: 'counting' })
    // Chosen once more, or in another project, it is still so.
    now += HOUR
    next.renew(true)
    next.renew(false)
    expect(await why(next)).toBe('counting')
    now = NOON + 24 * HOUR + 1
    expect(await why(next)).toBeNull()
    // The one main still knows of goes on.
    expect(next.list({ project: 'p_1' })).toMatchObject({ left: { now: 1, today: 20 } })
  })

  test('lists a job that the other record lost, and what it says of it', async () => {
    const small = jobs()

    small.renew(false)

    const first = await goes(small)

    now += 1000

    const second = await goes(small)

    first.end()
    now += HOUR
    runs = []
    expect(small.list({ project: 'p_1' })).toMatchObject({
      jobs: [
        { at: new Date(NOON + 1000).toISOString(), end: null, item: 'w_1', jobId: second.jobId, slice: 's_1', state: 'running', token: second.token },
        { end: 'COMPLETED', jobId: first.jobId, state: 'ended', token: first.token }
      ],
      left: { now: 1, today: 18 }
    })
    expect(small.list({ project: 'p_2' })).toMatchObject({ jobs: [] })
  })

  test('that cannot be written lets nothing go, and changes nothing', async () => {
    const small = jobs()

    small.renew(false)
    press(small)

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
    small.renew(false)
    press(small)
    expect(await why(small)).toBe('record')
    key = 'k'
    small.renew(false)
    press(small)
    // Locked when the app starts, and opened later.
    forgetSmallJobs(athenaDir)
    key = null
    expect(await why(jobs())).toBe('record')
    key = 'k'
    // It is read then, and there.
    expect(await why(jobs())).toBe('not_allowed')
  })

  test('with the clock set back there is no count, until the user chooses the level again', async () => {
    const small = jobs()

    small.renew(false)
    ;(await goes(small)).end()
    press(small)
    // A little is the clock being set right.
    now -= 30_000
    expect(await why(small)).toBeNull()
    now -= 2 * HOUR
    expect(await why(small)).toBe('clock')
    expect(small.list({ project: 'p_1' })).toMatchObject({ stopped: 'clock' })
    small.renew(false)
    expect(await why(small)).toBeNull()
    expect(small.list({ project: 'p_1' })).toMatchObject({ left: { now: 2, today: 19 } })
  })

  test('the clock set forward and back again makes no room', async () => {
    const small = jobs()

    small.renew(false)
    limits = { ...SMALL_JOB_LIMITS, perDay: 1 }
    ;(await goes(small)).end()
    now += 25 * HOUR
    ;(await goes(small)).end()
    now -= 25 * HOUR
    press(small)
    expect(await why(small)).toBe('clock')
  })
})

test('the user is told of each one, with what is left; the list has what ran in the project, the newest first', async () => {
  const small = jobs()

  small.renew(false)
  press(small)

  const job = await small.look(ask())

  if ('why' in job) {
    throw new Error(job.why)
  }

  runs!.unshift(run({ jobId: '1001', slice: 's_1', state: 'submitted', submittedAt: '2030-03-01T12:00:01Z', token: 'a'.repeat(16) }))
  job.took('a'.repeat(16))
  job.sent('a'.repeat(16), '1001')
  runs!.push(run({ asked: true }), run({ project: 'p_2' }))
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
