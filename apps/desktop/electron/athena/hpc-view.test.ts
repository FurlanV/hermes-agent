// F20 slice 06: the user's jobs for the HPC page (`athena:hpc:view:jobs`).
// - The list is the signed-in user's queue and the jobs that ended in the last 7 days: a running, a waiting and a
//   failed job of the user's, and none of another user whatever Slurm printed. An array is one row.
// - A job Athena submitted is marked (an id main kept, or the tag while queued) and carries its chat's id.
// - The request names no user and no path. Main keeps what it read for 30 s; `refresh` reads again.
// - It is the user's own act: it works while the agent's access is paused. Not set up or not signed in, it says so
//   and asks nobody anything.
// - Only the main frame of an app window may ask, in the Athena build, with rows F19 and F20 on.
// - A marker password is in no answer, and no read marks a job's end as told.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts), with stand-in `squeue` and
// `sacct` on its PATH that print little files there, as in hpc-job-list.test.ts. The node's commands run as this
// computer's user, so that is the user `id -un` names.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { HPC_JOBS_FILE, hpcJobTag, type HpcKeptJob, keepHpcJob } from './hpc-jobs'
import { HPC_SCRUBBED } from './hpc-scrub'
import { realHomeTouched, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel } from './hpc-socket.test-helper'
import { hpcViewJobEnds, hpcViewJobRows, installAthenaHpcView } from './hpc-view'
import {
  HPC_VIEW_CHANNELS,
  HPC_VIEW_JOBS_KEPT_MS,
  type HpcViewJob,
  type HpcViewJobsResult,
  sortHpcViewJobs
} from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'
const ME = userInfo().username
const S = '\u001f'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** `squeue`: the lines of `squeue.txt` (in main's field order), filtered by `-u`; unless `slurm.leak` is there. */
const SQUEUE = String.raw`#!/bin/bash
echo "squeue $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -o) shift ;; esac; shift; done
[ -e "$HOME/slurm.leak" ] && u=
S=$(printf '\037')
[ -f "$HOME/squeue.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r A i user rest <<< "$line"
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  printf '%s\n' "$line"
done < "$HOME/squeue.txt"
`

/** `sacct`: the lines of `sacct.txt`, filtered by `-u`; unless `slurm.leak` is there. */
const SACCT = String.raw`#!/bin/bash
echo "sacct $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -o) shift ;; -S) shift ;; esac; shift; done
[ -e "$HOME/slurm.leak" ] && u=
S=$(printf '\037')
[ -f "$HOME/sacct.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r id user rest <<< "$line"
  [ -n "$u" ] && [ -n "$user" ] && [ "$user" != "$u" ] && continue
  printf '%s\n' "$line"
done < "$HOME/sacct.txt"
`

const PROFILE = 'export PATH="$HOME/bin:$PATH"\n'

let open: ShellHarness[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** A node with the stand-ins; signed in unless told not to. */
async function node(options: { password?: string; signIn?: boolean } = {}): Promise<ShellHarness> {
  const h = await startShellHarness({ password: options.password, profile: PROFILE })

  open.push(h)
  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of [
    ['squeue', SQUEUE],
    ['sacct', SACCT]
  ] as const) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  if (options.signIn !== false) {
    h.setUp()
    expect(await h.cluster.signInQuietly()).toBeNull()
  }

  return h
}

interface Queued {
  comment?: string
  id?: string
  job: string
  name?: string
  state?: string
  user?: string
}

/** The stand-in queue, in the order main asks for with the account and the nodes: … %R %k %a %D %j. */
function queue(h: ShellHarness, jobs: Queued[]): void {
  writeFileSync(
    path.join(h.clusterHome, 'squeue.txt'),
    jobs
      .map(job =>
        [
          job.job,
          job.id ?? job.job,
          job.user ?? ME,
          job.state ?? 'RUNNING',
          'short',
          job.state === 'PENDING' ? '0:00' : '5:00',
          '2:00:00',
          '4',
          '16G',
          job.state === 'PENDING' ? '(Priority)' : 'n12',
          job.comment ?? '(null)',
          'lab_acct',
          '2',
          job.name ?? 'align'
        ].join(S)
      )
      .map(line => `${line}\n`)
      .join('')
  )
}

/** Accounting lines: … Partition Start End Account NNodes JobName. */
function account(h: ShellHarness, lines: string[][]): void {
  writeFileSync(path.join(h.clusterHome, 'sacct.txt'), lines.map(line => `${line.join(S)}\n`).join(''))
}

const done = (id: string, state = 'COMPLETED', user = ME, end = '2026-12-08T10:10:00'): string[] => [
  id,
  user,
  state,
  state === 'FAILED' ? '1:0' : '0:0',
  '00:10:00',
  '02:00:00',
  '4',
  '16G',
  '',
  '00:30:00',
  'short',
  '2026-12-08T10:00:00',
  end,
  'lab_acct',
  '1',
  'call variants'
]

/** A job Athena submitted from the chat `chat-1`, kept on this computer. */
function kept(h: ShellHarness, id: string, more: Partial<HpcKeptJob> = {}): void {
  keepHpcJob(h.athenaDir, {
    asked: true,
    chat: 'a'.repeat(64),
    id,
    notify: true,
    output: `/project/slurm-${id}.out`,
    script: '/project/job.sh',
    session: 'chat-1',
    submittedAt: new Date().toISOString(),
    values: {},
    ...more
  })
}

const slurmLog = (h: ShellHarness, program = 'squeue'): string[] => {
  const file = path.join(h.clusterHome, 'slurm.log')

  return (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []).filter(line =>
    line.startsWith(program)
  )
}

interface Setup {
  f19?: 'off'
  f20?: 'off'
  variant?: 'stock'
}

/** The view's channels as main installs them, asked as an Athena window's main frame asks. */
function install(h: ShellHarness, setup: Setup = {}) {
  const window = fakeAthenaWindow()
  let now = Date.parse('2026-12-08T12:00:00Z')

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: setup.f19 ?? 'on', F20: setup.f20 ?? 'on' },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config })

  installAthenaHpcView({
    allWindows: window.allWindows,
    athenaDir: h.athenaDir,
    clientConfig: () => ({
      snapshot: () => ({ ...source.snapshot(), config, ...(setup.variant ? { variant: setup.variant } : {}) })
    }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    now: () => now
  })

  return {
    jobs: (payload?: unknown, event?: unknown) =>
      window.invoke(HPC_VIEW_CHANNELS.jobs, payload, event) as Promise<HpcViewJobsResult>,
    later: (ms: number) => {
      now += ms
    },
    window
  }
}

const listed = (result: HpcViewJobsResult): HpcViewJob[] => {
  if ('failure' in result) {
    throw new Error(`no list: ${result.failure}`)
  }

  return result.jobs
}

describe.skipIf(!posix)('the user`s jobs for the HPC page (`athena:hpc:view:jobs`)', () => {
  test('a running, a waiting and a failed job of the user, none of another user; an array is one row', async () => {
    const h = await node()
    const app = install(h)

    kept(h, '1001')
    kept(h, '991')
    queue(h, [
      { job: '1001' },
      { comment: hpcJobTag('b'.repeat(64)), job: '1002', state: 'PENDING' },
      { job: '1004', user: 'someone_else' },
      // An array: one task runs, the others wait.
      { id: '1005_1', job: '1005', name: 'per sample' },
      { id: '1005_[2-4]', job: '1005', name: 'per sample', state: 'PENDING' }
    ])
    account(h, [
      done('980_1', 'COMPLETED', ME, '2026-12-07T09:00:00'),
      done('980_2', 'FAILED', ME, '2026-12-07T09:30:00'),
      done('990'),
      done('991', 'FAILED', ME, '2026-12-08T11:00:00'),
      done('992', 'COMPLETED', 'someone_else'),
      // Still in the queue: the queue's row is the one shown.
      done('1001', 'RUNNING')
    ])
    // `squeue -u` and `sacct -u` drop another user's lines; here they leak through, and main drops them itself.
    writeFileSync(path.join(h.clusterHome, 'slurm.leak'), '')

    const answer = await app.jobs()
    const jobs = listed(answer)

    // Running, then waiting, then the ended ones, the last to end first.
    expect(jobs.map(job => [job.id, job.phase, job.state])).toEqual([
      ['1005', 'running', '1 PENDING, 1 RUNNING'],
      ['1001', 'running', 'RUNNING'],
      ['1002', 'waiting', 'PENDING'],
      ['991', 'ended', 'FAILED'],
      ['990', 'ended', 'COMPLETED'],
      ['980', 'ended', '1 COMPLETED, 1 FAILED']
    ])
    expect(JSON.stringify(answer)).not.toContain('someone_else')
    expect(jobs.map(job => [job.id, job.array])).toEqual([
      ['1005', true],
      ['1001', false],
      ['1002', false],
      ['991', false],
      ['990', false],
      ['980', true]
    ])
    // Athena's: an id main kept, with its chat; or the tag while queued, with no chat this computer knows.
    expect(jobs.map(job => [job.id, job.athena, job.chat])).toEqual([
      ['1005', false, null],
      ['1001', true, 'chat-1'],
      ['1002', true, null],
      ['991', true, 'chat-1'],
      ['990', false, null],
      ['980', false, null]
    ])
    expect(jobs[1]).toEqual({
      account: 'lab_acct',
      array: false,
      athena: true,
      chat: 'chat-1',
      elapsed: '5:00',
      ended: '',
      id: '1001',
      name: 'align',
      nodes: '2',
      partition: 'short',
      phase: 'running',
      reason: '',
      state: 'RUNNING',
      timeLimit: '2:00:00'
    } satisfies HpcViewJob)
    expect(jobs[2]).toMatchObject({ elapsed: '0:00', reason: 'Priority' })
    expect(jobs[3]).toMatchObject({
      account: 'lab_acct',
      elapsed: '00:10:00',
      ended: '2026-12-08T11:00:00',
      name: 'call variants',
      nodes: '1',
      timeLimit: '02:00:00'
    })
    expect(jobs[5]!.ended).toBe('2026-12-07T09:30:00')
    expect(answer).toMatchObject({ accountingRead: true, queueRead: true })

    // One step on the cluster, for the signed-in user and the last 7 days.
    expect(slurmLog(h)).toEqual([expect.stringContaining(`squeue -h -u ${ME}`)])
    expect(slurmLog(h, 'sacct')).toEqual([expect.stringMatching(new RegExp(`-u ${ME} -S now-7days`))])
  })

  test('the request names no user and no path: one that does is refused, and nothing is read', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [{ job: '1001' }])

    for (const payload of [
      { user: 'someone_else' },
      { path: '/etc/passwd' },
      { refresh: true, user: ME },
      { refresh: 'yes' },
      'someone_else',
      ['someone_else']
    ]) {
      expect(await app.jobs(payload), JSON.stringify(payload)).toEqual({ failure: 'bad_request', ok: false })
    }

    expect(slurmLog(h)).toEqual([])
    // What the preload sends.
    expect(listed(await app.jobs({})).map(job => job.id)).toEqual(['1001'])
    expect(slurmLog(h).every(line => line.includes(`-u ${ME} `))).toBe(true)
  })

  test('what was read is kept for 30 s; `refresh` reads again; Athena`s mark is worked out each time', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [{ job: '1001' }])

    const first = await app.jobs()

    queue(h, [{ job: '1001' }, { job: '1002' }])
    // Two windows asking together, and one asking again: still the one read.
    const [second, third] = await Promise.all([app.jobs(), app.jobs({})])

    expect(slurmLog(h)).toHaveLength(1)
    expect(second).toEqual(first)
    expect(third).toEqual(first)

    // A job Athena submitted since the read is marked without another read.
    kept(h, '1001')
    expect(listed(await app.jobs())[0]).toMatchObject({ athena: true, chat: 'chat-1', id: '1001' })
    expect(slurmLog(h)).toHaveLength(1)

    expect(listed(await app.jobs({ refresh: true })).map(job => job.id)).toEqual(['1002', '1001'])
    expect(slurmLog(h)).toHaveLength(2)

    app.later(HPC_VIEW_JOBS_KEPT_MS - 1)
    await app.jobs()
    expect(slurmLog(h)).toHaveLength(2)

    app.later(1)
    await app.jobs()
    expect(slurmLog(h)).toHaveLength(3)

    // Requests that arrive together share one read.
    await Promise.all([app.jobs({ refresh: true }), app.jobs({ refresh: true })])
    expect(slurmLog(h)).toHaveLength(4)
  })

  test('it is the user`s own act: it works while the agent`s cluster access is paused', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [{ job: '1001' }, { job: '1002', state: 'PENDING' }])
    h.cluster.setPaused({ paused: true })

    expect(listed(await app.jobs()).map(job => [job.id, job.phase])).toEqual([
      ['1001', 'running'],
      ['1002', 'waiting']
    ])
  })

  test('not set up, not signed in, or Slurm not answering: it says so, and asks nobody anything', async () => {
    const h = await node({ signIn: false })
    const app = install(h)

    expect(await app.jobs()).toEqual({ failure: 'not_configured', ok: false })

    // The settings are saved, and main holds nothing to sign in with.
    h.cluster.save({ projectFolder: h.project, username: 'researcher1' })
    expect(await app.jobs()).toEqual({ failure: 'not_signed_in', ok: false })
    // No dialog: nothing was sent to the window.
    expect(app.window.sent).toEqual([])
    expect(slurmLog(h)).toEqual([])

    const up = await node()
    const signedIn = install(up)

    writeFileSync(path.join(up.clusterHome, 'slurm.down'), '')
    expect(await signedIn.jobs()).toEqual({ failure: 'slurm_unavailable', ok: false })
    expect(signedIn.window.sent).toEqual([])
  })

  test('only the main frame of an app window, in the Athena build, with rows F19 and F20 on', async () => {
    const h = await node()

    queue(h, [{ job: '1001' }])

    for (const setup of [{ f20: 'off' }, { f19: 'off' }, { variant: 'stock' }] as Setup[]) {
      expect(() => install(h, setup).jobs(), JSON.stringify(setup)).toThrow(/athena:hpc:view:jobs/)
    }

    const app = install(h)
    const { webContents } = app.window.allWindows()[0]!
    const mainFrame = (webContents as unknown as { mainFrame: unknown }).mainFrame

    // A frame inside the window, another sender, and no sender at all.
    expect(() => app.jobs({}, { sender: webContents, senderFrame: { name: 'a frame in the page' } })).toThrow()
    expect(() => app.jobs({}, { sender: { mainFrame }, senderFrame: mainFrame })).toThrow()
    expect(listed(await app.jobs({}))).toHaveLength(1)
    expect(() => app.window.handlers.get(HPC_VIEW_CHANNELS.jobs)!(undefined, {})).toThrow()
    expect(slurmLog(h)).toHaveLength(1)

    // The window closed: it is no longer one of the app's.
    app.window.close()
    expect(() => app.jobs()).toThrow()

    // The channel is under row F19's wildcard, so the IPC guard registers it only while that row is on.
    expect(HPC_VIEW_CHANNELS.jobs).toBe('athena:hpc:view:jobs')
    expect(isPolicyIpcChannel(HPC_VIEW_CHANNELS.jobs)).toBe(true)
  })

  test('main registers the channel where it installs the HPC socket', async () => {
    const h = await node()
    const window = fakeAthenaWindow()
    const quit: (() => void)[] = []

    const config = {
      ...bundled,
      features: { ...(bundled.features as object), F19: 'on', F20: 'on' },
      hpc: { login_host: '127.0.0.1', login_port: h.node.port },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    }

    const source = new AthenaClientConfig({
      athenaDir: h.athenaDir,
      bundledDefault: config,
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    applyMainPolicies(source.snapshot())
    installAthenaHpcSocket({
      modelAllowed: everyModel,
      allWindows: window.allWindows,
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir: h.athenaDir,
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
      cluster: h.cluster,
      ipcMain: window.ipcMain,
      log: () => {},
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    try {
      queue(h, [{ job: '1001' }])
      expect(listed((await window.invoke(HPC_VIEW_CHANNELS.jobs, {})) as HpcViewJobsResult)).toHaveLength(1)
    } finally {
      quit.forEach(listener => listener())
    }
  })

  test('a marker password is in no answer of the channel, and not in the log', async () => {
    const MARKER = 'M4rk3r-p@ssw0rd-7f3a9c'
    const h = await node({ password: MARKER })
    const app = install(h)

    // The user put the password where Slurm repeats it: a job's name, in the queue and in the accounting.
    queue(h, [
      { job: '1001', name: `align ${MARKER}` },
      { job: '1002', name: `wait ${MARKER}`, state: 'PENDING' }
    ])
    account(h, [[...done('990').slice(0, -1), `old ${MARKER}`]])

    const answers = [
      await app.jobs(),
      await app.jobs(),
      await app.jobs({ refresh: true }),
      await app.jobs({ user: MARKER })
    ]

    expect(listed(answers[0]!).map(job => job.name)).toEqual([
      `align ${HPC_SCRUBBED}`,
      `wait ${HPC_SCRUBBED}`,
      `old ${HPC_SCRUBBED}`
    ])

    for (const text of [JSON.stringify(answers), h.log.join('\n')]) {
      expect(text).not.toContain(MARKER)
      expect(text).not.toContain(Buffer.from(MARKER).toString('base64'))
    }

    // No job's name is logged either.
    expect(h.log.join('\n')).not.toMatch(/align|old /)
  })

  test('no read marks a job`s end as told to a chat, or changes what main keeps of Athena`s jobs', async () => {
    const h = await node()
    const app = install(h)

    // One end main knows and never told, and one job that ended since main last looked.
    kept(h, '990', { ended: { at: '2026-12-08T10:10:05.000Z', exitCode: '0:0', state: 'COMPLETED' }, told: false })
    kept(h, '991')
    queue(h, [{ job: '1001' }])
    account(h, [done('990'), done('991', 'FAILED')])

    const file = path.join(h.athenaDir, HPC_JOBS_FILE)
    const before = readFileSync(file, 'utf8')

    expect(listed(await app.jobs()).map(job => [job.id, job.state])).toEqual([
      ['1001', 'RUNNING'],
      ['991', 'FAILED'],
      ['990', 'COMPLETED']
    ])
    await app.jobs({ refresh: true })

    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(JSON.parse(before).jobs.map((job: HpcKeptJob) => [job.id, job.told])).toEqual([
      ['991', undefined],
      ['990', false]
    ])
  })
})

describe('the rows of the list', () => {
  const row = (id: string, phase: HpcViewJob['phase'], ended = ''): HpcViewJob => ({
    account: '',
    array: false,
    athena: false,
    chat: null,
    elapsed: '',
    ended,
    id,
    name: '',
    nodes: '',
    partition: '',
    phase,
    reason: '',
    state: '',
    timeLimit: ''
  })

  test('running, then waiting, then ended, the last to end first', () => {
    expect(
      sortHpcViewJobs([
        row('5', 'ended', '2026-12-01T10:00:00'),
        row('9', 'waiting'),
        row('6', 'ended', '2026-12-02T10:00:00'),
        row('7', 'running'),
        row('8', 'running'),
        row('4', 'ended')
      ]).map(job => job.id)
    ).toEqual(['8', '7', '9', '6', '5', '4'])
  })

  test('with no accounting the queue is listed; an end Slurm does not date is empty', () => {
    const queued = {
      comment: '',
      cpus: '1',
      elapsed: '1:00',
      id: '7',
      jobId: '7',
      memory: '1G',
      name: 'a',
      partition: 'short',
      reason: 'n1',
      state: 'COMPLETING',
      timeLimit: '1:00:00'
    }

    expect(hpcViewJobRows({ accounting: null, queue: [queued] }, new Map())).toMatchObject([
      { account: '', id: '7', nodes: '', phase: 'running', reason: '' }
    ])

    const accounted = {
      cpuTime: '',
      cpus: '1',
      elapsed: '00:01:00',
      end: 'Unknown',
      exitCode: '0:0',
      id: '6',
      jobId: '6',
      maxMemory: '',
      memory: '1G',
      name: 'b',
      partition: 'short',
      start: 'Unknown',
      state: 'NODE_FAIL',
      timeLimit: '01:00:00'
    }

    expect(hpcViewJobRows({ accounting: [accounted], queue: null }, new Map([['6', 'chat-9']]))).toMatchObject([
      { athena: true, chat: 'chat-9', ended: '', id: '6', phase: 'ended', state: 'NODE_FAIL' }
    ])
  })

  // F37 slice 20: what a job's card in its chat shows, from the same read.
  test('an array has its tasks: those in the queue, and those that ended while others run', () => {
    const line = (id: string, state: string) => ({
      comment: '',
      cpus: '1',
      elapsed: '1:00',
      id,
      jobId: '7',
      memory: '1G',
      name: 'a',
      partition: 'short',
      reason: 'n1',
      state,
      timeLimit: '1:00:00'
    })

    const ended = (id: string, state: string, exitCode: string) => ({
      ...line(id, state),
      cpuTime: '',
      end: 'Unknown',
      exitCode,
      maxMemory: '',
      start: 'Unknown'
    })

    const read = {
      accounting: [
        ended('7_1', 'COMPLETED', '0:0'),
        ended('7_2', 'FAILED', '1:0'),
        // The accounting has the task that runs, and the ones that wait, too.
        ended('7_3', 'RUNNING', '0:0'),
        ended('7_4', 'RUNNING', '0:0'),
        ended('7_[5-8%2]', 'PENDING', '0:0')
      ],
      queue: [line('7_3', 'RUNNING'), line('7_[5-8%2]', 'PENDING'), line('7_[9,11,...]', 'PENDING')]
    }

    expect(hpcViewJobRows(read, new Map())[0]!.tasks!.map(task => [task.id, task.state, task.count])).toEqual([
      ['7_3', 'RUNNING', 1],
      ['7_[5-8%2]', 'PENDING', 4],
      ['7_[9,11,...]', 'PENDING', null],
      ['7_1', 'COMPLETED', 1],
      ['7_2', 'FAILED', 1]
    ])
    expect(hpcViewJobRows({ ...read, queue: [] }, new Map())[0]!.tasks!.find(task => task.id === '7_2')!.exitCode).toBe(
      '1:0'
    )
    expect(
      hpcViewJobRows({ accounting: [{ ...ended('6', 'FAILED', '2:0'), jobId: '6' }], queue: [] }, new Map())
    ).toMatchObject([{ exitCode: '2:0', id: '6' }])
  })

  test('a job Athena submitted that is too old for the list comes with how main saw it end', () => {
    const job = (id: string, end?: HpcKeptJob['ended']) => ({ id, ...(end ? { ended: end } : {}) }) as HpcKeptJob
    const at = '2026-11-20T10:00:00.000Z'

    expect(
      hpcViewJobEnds(
        [
          job('5', { at, exitCode: '1:0', state: 'FAILED' }),
          job('6'),
          job('7', { at, exitCode: '0:0', state: 'COMPLETED' })
        ],
        new Set(['7'])
      )
    ).toEqual([{ at: Date.parse(at), exitCode: '1:0', id: '5', state: 'FAILED' }])
  })
})
