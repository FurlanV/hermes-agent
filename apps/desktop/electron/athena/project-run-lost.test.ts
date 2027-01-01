// F39 slice 02: a job is never submitted twice, and one whose answer was lost is found again, over the whole of main as it
// is installed (project-runs.test-helper.ts), with the receipts on a login node that runs real commands.
// - The app is killed before the run is written down, after it, after `sbatch`, and before the id is written: the next
//   start knows what became of it, and the queue has one job at most.
// - The shell on the login node dies: the job is found in the queue by its token, else in the accounting. Where nothing has
//   it the user decides, and Submit stays off until then.
// - A run that cannot be written down, here or on the cluster, is not sent.
// - One run of the same work at a time: two windows, two chats, a ticket and a chat.
// - The laptop was closed while a job ran: the ticket is right at the next connection.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { readHpcKeptJobs } from './hpc-jobs'
import { HPC_RECEIPTS_ROOT } from './hpc-receipt'
import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import type { RunStop } from './project-run-dev'
import { findLostRuns } from './project-run-lost'
import { PROJECT_RUNS_FILE, readProjectRuns } from './project-runs'
import {
  type App,
  DAY,
  end,
  flag,
  kept,
  main,
  ME,
  node,
  posix,
  queueFile,
  restart,
  runsHooks,
  S,
  saved,
  script,
  type Setup,
  slurmCalls,
  stopped,
  submissions
} from './project-runs.test-helper'

runsHooks()

/** No look by the clock, and none that waits for a receipt to get its id. */
const NOW: Setup = { runTimings: { freshMs: 0 } }

/** Stops a submission at this step for ever, as an app that is killed there. */
function stopAt(step: 'after_sbatch' | 'after_write' | 'before_write'): { reached: Promise<void>; stop: RunStop } {
  let reach!: () => void

  const reached = new Promise<void>(resolve => {
    reach = resolve
  })

  return {
    reached,
    stop: {
      at: at => {
        if (at !== step) {
          return Promise.resolve()
        }

        reach()

        return new Promise(() => {})
      },
      secondsBeforeId: () => 0
    }
  }
}

const receipts = (h: ShellHarness): string => path.join(h.clusterHome, HPC_RECEIPTS_ROOT)

/** The state of the ticket's newest run, once it is one of these. */
const settledAs = (app: App, ...states: string[]) =>
  vi.waitFor(
    () => {
      const run = readProjectRuns(app.athenaDir)[0]!

      expect(states).toContain(run.state)

      return run
    },
    { timeout: 15_000 }
  )

/** The jobs in the queue. */
const queued = (h: ShellHarness): string[] =>
  (existsSync(queueFile(h)) ? readFileSync(queueFile(h), 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map(line => line.split(S)[0]!)

/** The queue forgets every job. */
const forget = (h: ShellHarness): void => writeFileSync(queueFile(h), '')

describe.skipIf(!posix)('the app is killed while a job is submitted', () => {
  test('before the run is written down: nothing is known of it, and nothing was submitted', async () => {
    const { reached, stop } = stopAt('before_write')
    const { app, h, token } = await stopped({ ...NOW, runStop: stop })

    void app.submit(token)
    await reached

    const next = await restart(h, app, NOW)

    expect(next.runs().map(run => run.state)).toEqual(['ended'])
    expect(await next.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(queued(h)).toEqual(['1001'])
  }, 60_000)

  test('after it is written, before sbatch: Submit is off until the next connection, which says at once that nothing was submitted', async () => {
    const { reached, stop } = stopAt('after_write')
    const { app, h, token } = await stopped({ ...NOW, runStop: stop })

    void app.submit(token)
    await reached

    const next = await restart(h, app, { signedIn: false })
    const [run] = next.runs()

    expect(run).toMatchObject({ item: 'w_00000001', jobId: null, state: 'intended', submittedAt: null })
    expect(await next.submit(token)).toEqual({ since: run!.intendedAt, status: 'checking', token: run!.token })

    // The default times: no receipt is an answer, whatever its age.
    const connected = await restart(h, next)

    expect((await settledAs(connected, 'not_submitted')).token).toBe(run!.token)
    expect(await connected.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(queued(h)).toEqual(['1001'])
    // The look left its own receipt: a submission still on its way could not submit any more.
    expect(readdirSync(path.join(receipts(h), run!.token))).toEqual(['none'])
  }, 60_000)

  test('after sbatch, before the answer is kept: the job is found, and kept as if the answer had come', async () => {
    const { reached, stop } = stopAt('after_sbatch')
    const { app, file, h, token } = await stopped({ ...NOW, runStop: stop })

    void app.submit(token, { memory: '4G' })
    await reached

    const next = await restart(h, app)
    const run = await settledAs(next, 'submitted')

    expect(run).toMatchObject({
      folder: realpathSync(h.project),
      jobId: '1001',
      output: `${realpathSync(h.project)}/slurm-1001.out`,
      script: file,
      submittedAt: expect.stringMatching(/Z$/)
    })
    expect(readHpcKeptJobs(next.athenaDir)[0]).toMatchObject({ asked: true, id: '1001', script: file, session: null, values: { memory: '4G' } })
    expect(await next.submit(token)).toMatchObject({ jobId: '1001', status: 'already_running' })
    expect(submissions(h)).toHaveLength(1)

    // It is followed as any other.
    end(h, '1001', 'COMPLETED')
    expect((await next.until('1001', 'ended')).end?.state).toBe('COMPLETED')
  }, 60_000)

  test('while sbatch runs: the command on the cluster goes on, and its receipt gets the id', async () => {
    const { app, h, token } = await stopped()

    flag(h, 'sbatch.slow')
    void app.submit(token)
    await vi.waitFor(() => expect(submissions(h)).toHaveLength(1), { timeout: 15_000 })

    // The receipt is new and has no id yet: nobody is asked, and it is looked at again.
    const next = await restart(h, app, { runTimings: { soonMs: 200 } })

    expect(next.runs()[0]?.state).toBe('intended')
    expect(await settledAs(next, 'submitted', 'unknown')).toMatchObject({ jobId: '1001', state: 'submitted' })
    expect(queued(h)).toEqual(['1001'])
  }, 60_000)
})

describe.skipIf(!posix)('the answer is lost while the app runs', () => {
  test('the connection drops: the job is looked for before the answer', async () => {
    const { app, h, token } = await stopped({ runTimings: { soonMs: 200 } })

    flag(h, 'sbatch.slow')

    const answer = app.submit(token)

    await vi.waitFor(() => expect(submissions(h)).toHaveLength(1), { timeout: 15_000 })
    h.node.drop()

    // `sbatch` is still at it when the look comes: then the ticket is told a little later.
    const said = await answer

    expect(['submitted', 'submit_unknown']).toContain(said.status)
    expect(app.runs()).toHaveLength(2)
    expect(await settledAs(app, 'submitted')).toMatchObject({ jobId: '1001' })
    expect(queued(h)).toEqual(['1001'])
  }, 60_000)

  test('the shell on the login node dies, or Slurm did not answer in time: the token in the queue says which job it is', async () => {
    const { app, h, token } = await stopped()

    flag(h, 'sbatch.dies')
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(readdirSync(path.join(receipts(h), app.runs()[0]!.token))).toEqual(['begun'])
    end(h, '1001', 'FAILED')
    await app.until('1001', 'ended')
    flag(h, 'sbatch.dies', false)

    flag(h, 'sbatch.timeout')
    expect(await app.submit(token)).toMatchObject({ jobId: '1002', status: 'submitted' })
    expect(submissions(h)).toHaveLength(2)
  }, 60_000)

  test.each([
    ['Comment', (tag: string) => `1001${S}${tag}`],
    ['SubmitLine', (tag: string) => `1001_4${S}sbatch --parsable --comment=${tag} /x/job.sh`]
  ])('the job left the queue: the accounting says it, where it keeps the %s', async (field, line) => {
    const { app, h, token } = await stopped(NOW)

    flag(h, 'squeue.down')
    flag(h, 'sbatch.dies')
    // The queue does not answer: it may have the job, so nobody is asked.
    expect(await app.submit(token)).toEqual({ status: 'submit_unknown' })
    expect(app.runs()[0]!.state).toBe('intended')

    writeFileSync(path.join(h.clusterHome, 'sacct.fields'), `${field}\n`)
    writeFileSync(
      path.join(h.clusterHome, 'sacct.lines'),
      `1000${S}athena:0123456789ab:${'0'.repeat(16)}\n${line(`athena:0123456789ab:${app.runs()[0]!.token}`)}\n`
    )
    forget(h)
    flag(h, 'squeue.down', false)
    h.node.drop()
    expect(await settledAs(app, 'submitted')).toMatchObject({ jobId: '1001' })
  }, 60_000)

  test('while access is paused nothing is asked; once it is on again the run is looked for', async () => {
    const { reached, stop } = stopAt('after_sbatch')
    const { app, h, token } = await stopped({ ...NOW, runStop: stop })

    void app.submit(token)
    await reached
    h.cluster.setPaused({ paused: true })

    const next = await restart(h, app)

    // The pause is of the settings, which a restart keeps.
    expect(next.cluster.paused).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(next.runs()[0]!.state).toBe('intended')
    next.cluster.setPaused({ paused: false })
    await settledAs(next, 'submitted')
  }, 60_000)
})

describe.skipIf(!posix)('nobody can say what became of a run', () => {
  /** A ticket whose run is `unknown`: the shell died before the job was in the queue. */
  async function unknown() {
    const all = await stopped(NOW)

    writeFileSync(path.join(all.h.clusterHome, 'sbatch.dies'), 'before')
    // With the accounting down too: that is no reason to wait.
    flag(all.h, 'sacct.down')
    expect(await all.app.submit(all.token)).toEqual({ status: 'submit_unknown' })
    flag(all.h, 'sacct.down', false)
    flag(all.h, 'sbatch.dies', false)

    const run = all.app.runs()[0]!

    expect(run.state).toBe('unknown')
    expect(await all.app.submit(all.token)).toEqual({ since: run.intendedAt, status: 'checking', token: run.token })

    return { ...all, run }
  }

  test('many answers lost at once: the next look does not wait longer for that', async () => {
    const { app, h, token } = await stopped({ runTimings: { freshMs: 6000, soonMs: 200 } })

    for (let id = 901; id < 912; id += 1) {
      kept(h, String(id))
    }

    const next = await restart(h, app, { runTimings: { freshMs: 6000, soonMs: 200 } })
    const tickets = next.runs().map((run, at) => ({ item: `w_${String(at).padStart(8, '0')}`, previous: run.token }))

    expect(tickets).toHaveLength(12)
    expect(tickets.map(({ previous }) => previous)).toContain(token)
    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')

    // Each of them is looked for before its answer, and its receipt is too new to say anything.
    const answers = await Promise.all(tickets.map(({ item, previous }) => next.submit(previous, {}, { item })))

    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set(['submit_unknown']))
    await vi.waitFor(() => expect(next.runs().filter(run => run.state === 'unknown')).toHaveLength(12), { timeout: 25_000 })
  }, 60_000)

  test('"It was not submitted": Submit is on again', async () => {
    const { app, h, run, token } = await unknown()

    expect(await app.settle({ notSubmitted: true, token: run.token })).toEqual({ status: 'not_submitted' })
    expect(app.runs()[0]!.state).toBe('not_submitted')
    // Said once.
    expect(await app.settle({ notSubmitted: true, token: run.token })).toEqual({ status: 'not_unknown' })
    expect(await app.candidates(run.token)).toEqual({ status: 'not_unknown' })
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(queued(h)).toEqual(['1001'])
  }, 60_000)

  test('"It is this job": one of the user`s, and no other run`s', async () => {
    const { app, h, run } = await unknown()

    const line = (id: string, user: string, comment: string) =>
      [id, id, user, 'RUNNING', 'short', '1:00', '1:00:00', '1', '1G', 'n1', comment, 'lab_a', '1', `job ${id}`].join(S)

    writeFileSync(
      queueFile(h),
      [
        line('2001', ME, '(null)'),
        line('2002', ME, `athena:0123456789ab:${'0'.repeat(16)}`),
        line('2003', 'someone_else', '(null)'),
        line('900', ME, 'athena:0123456789ab')
      ].join('\n')
    )

    // Those Athena knows, those of other runs and another user's are not offered.
    expect(await app.candidates(run.token)).toEqual({
      jobs: [{ elapsed: '1:00', jobId: '2001', name: 'job 2001', partition: 'short', state: 'RUNNING' }],
      status: 'ok'
    })
    expect(await app.settle({ jobId: '900', token: run.token })).toEqual({ status: 'known_job' })
    expect(await app.settle({ jobId: '2003', token: run.token })).toEqual({ status: 'other_user' })
    expect(await app.settle({ jobId: '2999', token: run.token })).toEqual({ status: 'not_found' })
    expect(app.runs()[0]!.state).toBe('unknown')

    expect(await app.settle({ jobId: '2001', token: run.token })).toEqual({ jobId: '2001', status: 'submitted' })
    await app.until('2001', 'running')
    expect(readHpcKeptJobs(h.athenaDir)[0]).toMatchObject({ id: '2001', session: null })
  }, 60_000)

  test('main looks once more: a job that is there by now is the answer, and without the queue there is none', async () => {
    const { app, h, run } = await unknown()

    flag(h, 'squeue.down')
    expect(await app.settle({ notSubmitted: true, token: run.token })).toEqual({ status: 'slurm_unavailable' })
    expect(await app.candidates(run.token)).toEqual({ status: 'slurm_unavailable' })
    expect(app.runs()[0]!.state).toBe('unknown')
    flag(h, 'squeue.down', false)

    writeFileSync(
      queueFile(h),
      `3001${S}3001${S}${ME}${S}PENDING${S}short${S}0:00${S}1:00:00${S}1${S}1G${S}(None)${S}athena:0123456789ab:${run.token}${S}lab_a${S}1${S}job\n`
    )
    expect(await app.settle({ notSubmitted: true, token: run.token })).toEqual({ jobId: '3001', status: 'submitted' })
  }, 60_000)

  test('a request that is not one of the two answers, a run that is not there, and no connection', async () => {
    const { app, h, run } = await unknown()
    const { token } = run

    for (const answer of [null, {}, { token }, { notSubmitted: false, token }, { jobId: '1;id', token }, { jobId: '1', notSubmitted: true, token }]) {
      expect(await app.settle(answer), JSON.stringify(answer)).toEqual({ status: 'bad_request' })
    }

    expect(await app.settle({ notSubmitted: true, token: '0'.repeat(16) })).toEqual({ status: 'unknown_run' })
    expect(await app.candidates('0'.repeat(16))).toEqual({ status: 'unknown_run' })

    const next = await restart(h, app, { signedIn: false })

    expect(await next.settle({ notSubmitted: true, token })).toEqual({ reason: 'not_signed_in', status: 'not_connected' })
    expect(await next.candidates(token)).toEqual({ reason: 'not_signed_in', status: 'not_connected' })
    expect(next.runs()[0]!.state).toBe('unknown')
  }, 60_000)
})

describe.skipIf(!posix)('a run that cannot be written down is not sent', () => {
  test('on this computer', async () => {
    const { app, h, token } = await stopped()

    chmodSync(h.athenaDir, 0o500)

    try {
      expect(await app.submit(token)).toEqual({
        message: expect.stringContaining('permission denied'),
        status: 'not_recorded',
        where: 'computer'
      })
    } finally {
      chmodSync(h.athenaDir, 0o700)
    }

    expect(submissions(h)).toEqual([])
    expect(existsSync(receipts(h)) ? readdirSync(receipts(h)) : []).toEqual([])
    expect(await app.submit(token)).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('a record that is there and cannot be read is not written over', async () => {
    const { app, h, token } = await stopped()
    const file = path.join(h.athenaDir, PROJECT_RUNS_FILE)
    const before = readFileSync(file, 'utf8')
    const answer = app.submit(token)

    await vi.waitFor(() => expect(h.log.join('\n')).toContain('signed in'), { timeout: 15_000 })
    chmodSync(file, 0o000)
    expect(await answer).toMatchObject({ status: 'not_recorded', where: 'computer' })
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('on the cluster: the home cannot be written to, or the receipt cannot be made', async () => {
    const { app, h, token } = await stopped()

    chmodSync(h.clusterHome, 0o500)

    try {
      expect(await app.submit(token)).toMatchObject({ status: 'failed_to_start' })
    } finally {
      chmodSync(h.clusterHome, 0o700)
    }

    // The shell's own folder is there; the receipts' cannot be made.
    writeFileSync(path.join(h.clusterHome, '.athena'), '')
    expect(await app.submit(token)).toEqual({
      message: expect.stringMatching(/\.athena.*\n.*cannot be written to$/s),
      status: 'not_recorded',
      where: 'cluster'
    })
    expect(app.runs()).toHaveLength(1)
    rmSync(path.join(h.clusterHome, '.athena'))

    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    end(h, '1001', 'FAILED')
    await app.until('1001', 'ended')

    // The folder is known by now: the command itself finds that it cannot make the receipt.
    chmodSync(receipts(h), 0o500)
    expect(await app.submit(token)).toEqual({
      message: expect.stringMatching(/permission denied/i),
      status: 'not_recorded',
      where: 'cluster'
    })
    chmodSync(receipts(h), 0o700)
    expect(app.runs()[0]!.state).toBe('not_submitted')
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)
})

describe.skipIf(!posix)('one run of the same work at a time', () => {
  /** The agent proposes the ticket's script in a chat; the user presses Submit when a dialog opens. */
  async function propose(app: App, h: ShellHarness, chat: string): Promise<Record<string, unknown>> {
    const asked = request(readPointer(h.athenaDir), 'submit', { chat, memory: '1G', reason: 'Again.', script: 'job.sh', time: '1:00:00' })
    let over = false

    void asked.finally(() => {
      over = true
    })

    while (!over) {
      const shown = (app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[])[0]

      if (shown) {
        app.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })
      }

      await new Promise(resolve => setTimeout(resolve, 10))
    }

    return (await asked).result?.result as Record<string, unknown>
  }

  test('a ticket runs the script: the agents of two chats are told so, with no dialog; it is over, and they may', async () => {
    const { app, h, token } = await stopped()

    await app.chat('chat-1')
    await app.chat('chat-2')
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })

    const dialogs = app.window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed).length
    const said = { job_id: '1001', since: app.runs()[0]!.submittedAt, status: 'already_running' }

    expect(await Promise.all([propose(app, h, 'chat-1'), propose(app, h, 'chat-2')])).toEqual([said, said])
    expect(app.window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed)).toHaveLength(dialogs)

    // Another script is another job.
    script(h, 'other.sh')
    expect(await app.chatJob('chat-1', 'other.sh')).toBe('1002')

    end(h, '1001', 'FAILED')
    await app.until('1001', 'ended')
    expect(await propose(app, h, 'chat-2')).toMatchObject({ job_id: '1003', status: 'submitted' })

    // That one was submitted after the ticket's job had stopped: the ticket does not repeat it beside it.
    expect(await app.submit(token)).toMatchObject({ jobId: '1003', status: 'already_running' })
    expect(submissions(h)).toHaveLength(3)
  }, 60_000)

  test('a ticket and a chat at once: one of them submits', async () => {
    const { app, h, token } = await stopped()

    await app.chat('chat-1')

    const both = await Promise.all([app.submit(token), propose(app, h, 'chat-1')])
    const statuses = both.map(answer => answer.status)

    expect(statuses.sort()).toEqual(['already_running', 'submitted'])
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('a chat`s job whose answer was lost is found and told in the same answer; found later, it is told once', async () => {
    const h = await node()

    script(h)

    const app = await main(h, NOW)

    await app.chat('chat-1')
    flag(h, 'sbatch.dies')
    expect(await propose(app, h, 'chat-1')).toMatchObject({ job_id: '1001', status: 'submitted' })
    expect(readProjectRuns(h.athenaDir)[0]).toMatchObject({ jobId: '1001', origin: 'chat', session: 'chat-1', state: 'submitted' })

    flag(h, 'squeue.down')
    expect(await propose(app, h, 'chat-1')).toEqual({ status: 'submit_unknown' })
    flag(h, 'squeue.down', false)
    flag(h, 'sbatch.dies', false)

    // The agent asks again: the job is there. It never heard of it, so it is told, and nothing is submitted.
    const second = readProjectRuns(h.athenaDir)[0]!

    expect(await propose(app, h, 'chat-1')).toEqual({ job_id: '1002', since: second.intendedAt, status: 'already_running' })
    // It knows now: the same script once more is a job of its own, as ever.
    expect(await propose(app, h, 'chat-1')).toMatchObject({ job_id: '1003', status: 'submitted' })
    expect(queued(h)).toEqual(['1001', '1002', '1003'])
  }, 60_000)
})

describe.skipIf(!posix)('the end of a job', () => {
  test('the laptop was closed while the job ran: the ticket is right at the next connection, not a pace later', async () => {
    const { app, h, token } = await stopped()

    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })

    const next = await restart(h, app, { signedIn: false })

    end(h, '1001', 'TIMEOUT')

    const connected = await restart(h, next, { paceMs: 600_000 })

    expect((await connected.until('1001', 'ended')).end?.state).toBe('TIMEOUT')
  }, 60_000)

  test('a run of two months ago is still asked about; one the accounting no longer knows ends with no result', async () => {
    const h = await node()
    const at = new Date(Date.now() - 60 * DAY).toISOString()

    script(h)
    saved(h)
    kept(h, '900', { ended: undefined, submittedAt: at })
    kept(h, '901', { ended: undefined, submittedAt: at })
    forget(h)
    end(h, '900', 'COMPLETED')

    const app = await main(h)

    expect(await h.cluster.signInQuietly()).toBeNull()
    expect((await app.until('900', 'ended')).end?.state).toBe('COMPLETED')

    const forgotten = await app.until('901', 'ended')

    expect(forgotten.end).toEqual({ at: expect.any(String), exitCode: '', state: '' })
    // Its ticket may have another run.
    expect(await app.submit(forgotten.token)).toMatchObject({ jobId: '1001', status: 'submitted' })
  }, 60_000)

  test('a job hpc-jobs.json has dropped is kept there again while its run is not over', async () => {
    const { app, h, token } = await stopped()

    await app.submit(token)
    writeFileSync(path.join(h.athenaDir, 'hpc-jobs.json'), JSON.stringify({ jobs: [], v: 1 }))
    end(h, '1001', 'COMPLETED')

    const next = await restart(h, app)

    expect((await next.until('1001', 'ended')).end?.state).toBe('COMPLETED')
  }, 60_000)
})

describe.skipIf(!posix)('what the cluster says of a run', () => {
  test('the clock of the laptop is wrong by an hour: nothing changes', async () => {
    const h = await node()
    const run = { intendedAt: new Date().toISOString(), token: 'a'.repeat(16) }

    expect(await h.cluster.signInQuietly()).toBeNull()
    mkdirSync(path.join(receipts(h), run.token), { recursive: true })

    for (const off of [-3600_000, 3600_000]) {
      const ask = { freshMs: 60_000, now: Date.now() + off, timeoutMs: 10_000 }

      // New by the cluster's own clock.
      expect(await findLostRuns(h.cluster.client!, [run], ask)).toEqual(new Map([[run.token, 'unsure']]))
      expect(slurmCalls(h, 'sacct').at(-1)).toContain('-S now-2days')
    }

    // `sbatch` tries again by itself: a command that wrote nothing yet is new for three times as long.
    const old = new Date(Date.now() - 240_000)

    utimesSync(path.join(receipts(h), run.token), old, old)
    expect(await findLostRuns(h.cluster.client!, [run], { freshMs: 60_000, now: Date.now() - 3600_000, timeoutMs: 10_000 })).toEqual(
      new Map([[run.token, 'unknown']])
    )
  }, 60_000)

  test('a home with no room for the look`s own receipt: not submitted, once no command can be on its way any more', async () => {
    const h = await node()
    const now = Date.now()
    const ask = { freshMs: 0, now, timeoutMs: 10_000 }
    const run = (minutes: number, token: string) => ({ intendedAt: new Date(now - minutes * 60_000).toISOString(), token })
    const [young, old] = [run(1, 'a'.repeat(16)), run(11, 'b'.repeat(16))]

    expect(await h.cluster.signInQuietly()).toBeNull()
    mkdirSync(receipts(h), { recursive: true })
    chmodSync(receipts(h), 0o500)
    expect(await findLostRuns(h.cluster.client!, [young, old], ask)).toEqual(
      new Map([
        [young.token, 'unsure'],
        [old.token, 'not_submitted']
      ])
    )
    chmodSync(receipts(h), 0o700)
  }, 60_000)
})
