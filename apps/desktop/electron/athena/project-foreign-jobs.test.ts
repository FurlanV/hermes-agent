// @vitest-environment node
// F39 slice 22: the jobs in a project's folders that were not started from here: which ones Athena asks about, once, and
// what the user's "Cancel it" does.
//
// The login node runs real commands in a throwaway home with a small stand-in Slurm (project-runs.test-helper.ts).
// Nothing here leaves 127.0.0.1. POSIX only.

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { HPC_JOB_CHANNELS, type HpcJobRequest } from './hpc-job-types'
import { readHpcJobs } from './hpc-queue'
import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { PROJECT_FOREIGN_CANCEL } from './project-foreign-job-types'
import { folderHolds, PROJECT_FOREIGN_JOBS_FILE, readForeignJobs } from './project-foreign-jobs'
import { PROJECT_RULE_CHANNELS } from './project-rule-types'
import { hermesPlaces } from './project-rules.test-helper'
import type { ProjectRunCancelResult } from './project-run-types'
import { PROJECT_RUNS_FILE, readProjectRuns } from './project-runs'
import {
  type App,
  byHand,
  end,
  flag,
  kept,
  main,
  node,
  posix,
  queueFile,
  restart,
  runsHooks,
  script,
  type Setup,
  slurmCalls
} from './project-runs.test-helper'

runsHooks()

/** A login node, and a project with this folder on it: the harness's own, where chats work. */
async function withProject(setup: Setup = {}) {
  const h = await node(setup.signedIn)
  const at = hermesPlaces(h.athenaDir)

  at.project('p_1', 'Pilot', [at.folder('pilot')])
  at.chat('chat-1', at.folder('pilot'))
  at.onHpc('p_1', h.project)

  return { at, h }
}

const folder = (h: ShellHarness, name: string): string => {
  const made = path.join(h.clusterHome, name)

  mkdirSync(made, { recursive: true })

  return realpathSync(made)
}

/** Main, connected to the node, as when the user signed in. */
async function open(h: ShellHarness, setup: Setup = {}): Promise<App> {
  const app = await main(h, setup)

  expect(await app.cluster.signInQuietly()).toBeNull()

  return app
}

/** The next start of the app, with the same projects. */
async function again(h: ShellHarness, app: App): Promise<App> {
  const next = await restart(h, app)
  const at = hermesPlaces(next.athenaDir)

  at.project('p_1', 'Pilot', [at.folder('pilot')])
  at.chat('chat-1', at.folder('pilot'))
  at.onHpc('p_1', h.project)

  return next
}

const jobs = (app: Pick<App, 'athenaDir'>) => readForeignJobs(app.athenaDir).jobs
const ids = (app: Pick<App, 'athenaDir'>) => jobs(app).map(job => job.jobId).sort()

/** Wait for this many more looks at the queue. */
async function looks(h: ShellHarness, count = 2): Promise<void> {
  const before = slurmCalls(h, 'squeue').length

  await vi.waitFor(() => expect(slurmCalls(h, 'squeue').length).toBeGreaterThanOrEqual(before + count + 1), { timeout: 15_000 })
}

const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000 })
const cancel = (app: App, token: string) => app.invoke(PROJECT_FOREIGN_CANCEL, { token }) as Promise<ProjectRunCancelResult>
const level = (app: App) => app.invoke(PROJECT_RULE_CHANNELS.read, { project: 'p_1' })

test('the preload bridge and main use the same channel, which is row F39`s', () => {
  expect(readFileSync(path.join(__dirname, 'preload-bridge.ts'), 'utf8')).toContain(`'${PROJECT_FOREIGN_CANCEL}'`)
  expect(PROJECT_FOREIGN_CANCEL).toMatch(/^athena:projects:/)
})

describe('whether a folder holds another', () => {
  test.each([
    ['/lab/pilot', '/lab/pilot', true],
    ['/lab/pilot', '/lab/pilot/runs/7', true],
    ['/lab/pilot/', '/lab/pilot/runs', true],
    ['/lab/pilot', '/lab/pilot-2', false],
    ['/lab/pilot', '/lab', false],
    ['/lab/pilot', '/lab/pilot/../other', false],
    ['/lab/pilot', '/lab/pilot/a b\n;$(x)', true]
  ])('%s and %s', (outer, inner, holds) => {
    expect(folderHolds(outer, inner)).toBe(holds)
  })

  test('goes by where both really are, when the cluster could follow both', () => {
    const resolved = new Map([['/link', '/data/pilot'], ['/data/pilot/a', '/data/pilot/a'], ['/link/out', '/other']])

    expect(folderHolds('/link', '/data/pilot/a', resolved)).toBe(true)
    expect(folderHolds('/link', '/link/out', resolved)).toBe(false)
    expect(folderHolds('/link', '/link/gone', resolved)).toBe(true)
  })
})

describe.skipIf(!posix)('the jobs in the queue', () => {
  test('of ten jobs of three kinds, only those in the project`s folder that are not Athena`s are asked about', async () => {
    const { at, h } = await withProject()
    const link = path.join(h.clusterHome, 'link')

    symlinkSync(h.project, link)
    at.onHpc('p_1', folder(h, 'more'))
    at.project('p_old', 'Old', [], true)
    at.onHpc('p_old', folder(h, 'old'))

    // Athena's, with the tag of now, with the old one, with no comment, and an array.
    byHand(h, '2001', h.project, { comment: 'athena:0123456789ab:0123456789abcdef' })
    byHand(h, '2002', h.project, { comment: 'athena:0123456789ab' })
    byHand(h, '2003', h.project)
    byHand(h, '2004', h.project, { comment: 'athena:0123456789ab', ids: ['2004_1', '2004_[2-4]'] })

    for (const id of ['2001', '2002', '2003', '2004']) {
      kept(h, id, { ended: undefined })
    }

    // Not started from here: below the folder, by a link, an array, and one with a name and a folder of odd characters.
    const odd = folder(h, "more/it's $(touch x) \u001f é")

    byHand(h, '2005', folder(h, 'more/runs/7'))
    byHand(h, '2006', link)
    byHand(h, '2007', h.project, { ids: ['2007_1', '2007_2', '2007_[3-9%2]'] })
    byHand(h, '2008', odd, { name: 'a|b\\nc', state: 'PENDING' })
    // In a folder of no project, and in one of an archived project.
    byHand(h, '2009', folder(h, 'elsewhere'))
    byHand(h, '2010', folder(h, 'old'))
    // Another person's job in the project's folder.
    byHand(h, '2011', h.project, { user: 'somebody' })

    const app = await open(h)

    await until(() => expect(ids(app)).toEqual(['2005', '2006', '2007', '2008']))
    await looks(h)
    expect(ids(app)).toEqual(['2005', '2006', '2007', '2008'])

    const known = Object.fromEntries(jobs(app).map(job => [job.jobId, job]))

    expect(known['2007']).toMatchObject({
      cancel: null,
      cpus: '4',
      end: null,
      folder: h.project,
      memory: '16G',
      name: 'sweep',
      project: 'p_1',
      state: 'running',
      tasks: 9,
      timeLimit: '8:00:00'
    })
    expect(Math.abs(Date.parse(known['2007']!.submittedAt!) - Date.now())).toBeLessThan(60_000)
    expect(known['2008']).toMatchObject({ folder: odd, name: 'a|b\nc', state: 'waiting', tasks: null })
    expect(statSync(path.join(app.athenaDir, PROJECT_FOREIGN_JOBS_FILE)).mode & 0o777).toBe(0o600)
    // Its name and its folder are in no log.
    expect(h.log.join('\n')).toContain('2008 was not started from here')
    expect(h.log.join('\n')).not.toMatch(/sweep|touch/)
    expect(existsSync(path.join(h.clusterHome, 'x'))).toBe(false)
  })

  test('is one command a look, the one of the watch', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project)

    const app = await open(h, { paceMs: 60_000 })

    await until(() => expect(ids(app)).toEqual(['2001']))
    expect(slurmCalls(h, 'squeue')).toHaveLength(1)
    expect(slurmCalls(h, 'squeue')[0]).toContain('%Z')
  })

  test('is read whole when following a folder`s links hangs', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project)
    writeFileSync(path.join(h.clusterHome, 'bin', 'sort'), '#!/bin/sh\nexec sleep 5\n', { mode: 0o755 })

    expect(await h.cluster.signInQuietly()).toBeNull()

    const read = await readHpcJobs(h.cluster.client!, { accounting: { jobIds: ['2001'] }, folders: [h.project], timeoutMs: 1500 })

    expect(read).toMatchObject({ queue: [{ folder: h.project, jobId: '2001' }] })
  })

  test('that cannot be read asks nothing; without the accounting it still asks', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project)
    flag(h, 'squeue.down')
    flag(h, 'sacct.down')

    const app = await open(h)

    await looks(h)
    expect(jobs(app)).toEqual([])
    flag(h, 'squeue.down', false)
    await until(() => expect(ids(app)).toEqual(['2001']))
    // And a job that is gone has not ended before the accounting says how.
    writeFileSync(queueFile(h), '')
    await looks(h)
    expect(jobs(app)[0]!.end).toBeNull()
  })
})

describe.skipIf(!posix)('a job Athena submitted', () => {
  test('is not asked about; and is, once main`s records of it are lost: its tag is only a comment', async () => {
    const { h } = await withProject()
    const app = await open(h)

    await app.chat('chat-1')

    const file = script(h)
    const own = await app.chatJob('chat-1', file)

    byHand(h, '2001', h.project)
    await until(() => expect(ids(app)).toEqual(['2001']))
    // One of main's lists is enough.
    rmSync(path.join(app.athenaDir, PROJECT_RUNS_FILE))

    const next = await again(h, app)

    await looks(h)
    expect(ids(next)).toEqual(['2001'])
    // With the row off its tag has no token.
    next.rows({ F39: 'off' })
    await next.chat('chat-1')

    const before = await next.chatJob('chat-1', file)

    next.rows({ F39: 'on' })
    await looks(h)
    expect(ids(next)).toEqual(['2001'])
    // Both are gone, and the tag is all there is.
    rmSync(path.join(next.athenaDir, 'hpc-jobs.json'))
    rmSync(path.join(next.athenaDir, PROJECT_RUNS_FILE), { force: true })
    await until(() => expect(ids(next)).toEqual([own, before, '2001'].sort()))
  })

  test('is known by the tag of its run only while main looks for the job of that run', async () => {
    const { h } = await withProject()
    const app = await open(h, { runTimings: { freshMs: 0, soonMs: 100 } })

    await app.chat('chat-1')

    await app.chatJob('chat-1', script(h))

    const [comment] = /athena:\w+:[0-9a-f]{16}/.exec(readFileSync(queueFile(h), 'utf8'))!

    // What a script that submits more jobs can write: any word, a run nobody knows, and the tag of its own job.
    byHand(h, '2001', h.project, { comment: 'athena:x' })
    byHand(h, '2002', h.project, { comment: comment.replace(/[0-9a-f]{16}$/, '0123456789abcdef') })
    byHand(h, '2003', h.project, { comment })
    await until(() => expect(ids(app)).toEqual(['2001', '2002', '2003']))
  })

  test('is not asked about before its run is settled, also when Slurm does not show its tag', async () => {
    const { h } = await withProject()
    const app = await open(h)

    await app.chat('chat-1')
    flag(h, 'sbatch.waits')

    const asked = app.chatJob('chat-1', script(h))

    await until(() => expect(readProjectRuns(app.athenaDir)[0]?.state).toBe('intended'))
    byHand(h, '2001', h.project)
    byHand(h, '2002', h.project, { submitted: new Date(Date.now() - 3600_000) })
    // One of before the run is none of its jobs.
    await until(() => expect(ids(app)).toEqual(['2002']))
    await looks(h)
    expect(ids(app)).toEqual(['2002'])
    // The run has its job, and that is another one.
    flag(h, 'sbatch.waits', false)
    await asked
    await until(() => expect(ids(app)).toEqual(['2001', '2002']))
  })

  test('is not asked about while nobody can say whether its run was submitted', async () => {
    const { h } = await withProject()
    const app = await open(h, { runTimings: { freshMs: 0, soonMs: 100 } })

    await app.chat('chat-1')
    flag(h, 'sacct.down')
    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')
    await app.chatJob('chat-1', script(h))
    await until(() => expect(readProjectRuns(app.athenaDir)[0]?.state).toBe('unknown'))
    byHand(h, '2001', h.project)
    await looks(h)
    expect(jobs(app)).toEqual([])
    app.settle({ notSubmitted: true, token: readProjectRuns(app.athenaDir)[0]!.token })
    await until(() => expect(ids(app)).toEqual(['2001']))
  })

  test('by a workflow run is not asked about, also after a restart; one submitted later is', async () => {
    const { h } = await withProject()
    const app = await open(h)

    await app.chat('chat-1')

    const manager = path.join(h.clusterHome, 'bin', 'snakemake')

    writeFileSync(manager, '#!/bin/sh\nwhile [ ! -e "$HOME/done" ]; do sleep 0.05; done\n', { mode: 0o755 })

    const asked = request(readPointer(app.athenaDir), 'submit', {
      chat: 'chat-1',
      memory: '1G',
      reason: 'The whole pipeline.',
      time: '1:00:00',
      command: 'snakemake --jobs 2',
      max_jobs: 2
    })

    const shown = await until(() => {
      expect(app.invoke(HPC_JOB_CHANNELS.pending)).toHaveLength(1)
    }).then(() => (app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[])[0]!)

    app.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: {} })
    await until(() => expect(readForeignJobs(app.athenaDir).workflows).toHaveLength(1))
    byHand(h, '2001', h.project)
    await looks(h)
    expect(jobs(app)).toEqual([])
    expect(readForeignJobs(app.athenaDir).workflows[0]!.until).toBeNull()
    flag(h, 'done')
    await asked
    expect(readForeignJobs(app.athenaDir).workflows[0]!.until).not.toBeNull()

    const next = await again(h, app)

    byHand(h, '2002', h.project, { submitted: new Date(Date.now() + 600_000) })
    await until(() => expect(ids(next)).toEqual(['2002']))
  })
})

describe.skipIf(!posix)('a job that was asked about', () => {
  test('is not found a second time: not after a restart, and not when it runs again', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project, { state: 'PENDING' })

    const app = await open(h)

    await until(() => expect(ids(app)).toEqual(['2001']))

    const { token } = jobs(app)[0]!
    const next = await again(h, app)

    await looks(h)
    expect(jobs(next).map(job => job.token)).toEqual([token])
    end(h, '2001', 'FAILED')
    await until(() => expect(jobs(next)[0]!.end?.state).toBe('FAILED'))
    byHand(h, '2001', h.project)
    await until(() => expect(jobs(next)[0]).toMatchObject({ end: null, state: 'running', token }))
  })

  test('is cancelled by the user: it leaves the queue, the project asks before each job, and the agent is told once', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project, { ids: ['2001_1', '2001_[2-9]'] })

    const app = await open(h)

    await app.chat('chat-1')
    await until(() => expect(ids(app)).toEqual(['2001']))
    expect(level(app)).toEqual({ level: 'asks', off: { small: 'not_yet' }, status: 'ok' })

    const { token } = jobs(app)[0]!

    app.window.sent.length = 0
    expect(await cancel(app, token)).toEqual({ status: 'cancelled' })
    // Slurm took the cancel; that it ended is for a look to say.
    expect(jobs(app)[0]).toMatchObject({ cancel: { how: 'cancelled' }, end: null })
    expect(level(app)).toMatchObject({ back: { job: '2001' }, level: 'asks' })
    expect(app.window.sent.map(({ channel }) => channel)).toContain(PROJECT_RULE_CHANNELS.changed)
    expect(slurmCalls(h, 'scancel')).toEqual(['scancel -- 2001'])
    expect(slurmCalls(h, 'squeue').length).toBeGreaterThan(0)
    end(h, '2001', 'CANCELLED')
    await until(() => expect(jobs(app)[0]!.end?.state).toBe('CANCELLED'))

    const run = () => request(readPointer(app.athenaDir), 'run', { chat: 'chat-1', command: 'true' })

    expect((await run()).result).toMatchObject({ result: { project_level_back: { job_id: '2001', project: 'Pilot' } } })
    expect((await run()).result?.result).not.toHaveProperty('project_level_back')
    // The user sets a level: what was before it is over.
    app.invoke(PROJECT_RULE_CHANNELS.set, { level: 'asks', project: 'p_1' })
    expect(level(app)).not.toHaveProperty('back')
  })

  test('stays as it is when Slurm does not take the cancel, and a project that only suggests stays so', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project)
    byHand(h, '2002', h.project)

    const app = await open(h)

    await until(() => expect(ids(app)).toHaveLength(2))
    app.invoke(PROJECT_RULE_CHANNELS.set, { level: 'suggests', project: 'p_1' })
    flag(h, 'scancel.fail')

    const token = (id: string) => jobs(app).find(job => job.jobId === id)!.token

    expect(await cancel(app, token('2001'))).toMatchObject({ status: 'failed' })
    expect(jobs(app).every(job => job.cancel === null)).toBe(true)
    flag(h, 'scancel.fail', false)
    expect(await cancel(app, token('2001'))).toEqual({ status: 'cancelled' })
    expect(level(app)).toEqual({ level: 'suggests', off: { small: 'not_yet' }, status: 'ok' })
    // One that ended meanwhile: there is nothing to cancel, and the user still said that it is not theirs.
    end(h, '2002', 'COMPLETED')
    expect(await cancel(app, token('2002'))).toEqual({ state: 'COMPLETED', status: 'already_ended' })
    expect(jobs(app).find(job => job.jobId === '2002')).toMatchObject({ cancel: { how: 'over' }, end: { state: 'COMPLETED' } })
  })

  test('is cancelled only from a window of the app, and by its token', async () => {
    const { h } = await withProject()

    byHand(h, '2001', h.project)

    const app = await open(h)

    await until(() => expect(ids(app)).toEqual(['2001']))
    expect(await cancel(app, 'x')).toEqual({ status: 'bad_request' })
    expect(await cancel(app, '0'.repeat(16))).toEqual({ status: 'unknown_run' })
    expect(() => app.invoke(PROJECT_FOREIGN_CANCEL, { token: jobs(app)[0]!.token }, { sender: {}, senderFrame: {} })).toThrow()
    app.rows({ F19: 'off' })
    expect(() => app.invoke(PROJECT_FOREIGN_CANCEL, { token: jobs(app)[0]!.token })).toThrow()
    expect(slurmCalls(h, 'scancel')).toEqual([])
  })
})

describe.skipIf(!posix)('when it is off', () => {
  test.each([
    ['with row F39 off', { features: { F39: 'off' } }],
    ['by the admin', { hpc: { ask_unknown_jobs: false } }],
    ['with no folder on the HPC', { none: true }]
  ] as [string, { none?: boolean } & Setup][])('%s, the watch reads what it did before, and only for a job of Athena`s', async (_name, setup) => {
    const h = await node()
    const at = hermesPlaces(h.athenaDir)

    at.project('p_1', 'Pilot', [at.folder('pilot')])

    if (!setup.none) {
      at.onHpc('p_1', h.project)
    }

    byHand(h, '2001', h.project)

    const app = await open(h, setup)

    await new Promise(resolve => setTimeout(resolve, 500))
    expect(slurmCalls(h, 'squeue')).toEqual([])
    kept(h, '2003', { ended: undefined })
    byHand(h, '2003', h.project)
    await looks(h)
    expect(slurmCalls(h, 'squeue').join('\n')).not.toContain('%Z')
    expect(existsSync(path.join(app.athenaDir, PROJECT_FOREIGN_JOBS_FILE))).toBe(false)
  })
})
