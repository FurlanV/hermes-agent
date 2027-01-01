// F39 slice 02: the ways a job could run twice, or its run be lost, that a review of the slice found. Over the whole of
// main as it is installed (project-runs.test-helper.ts), on a login node that runs real commands.
// - Slurm took the job and lost the connection before it said so; the user said that nothing was submitted while `sbatch`
//   still tried; a chat asks again with "Do not ask again" on; a chat submitted the script before main saw the end.
// - The script is the one main read and the user agreed to, up to the moment `sbatch` runs.
// - A record that is broken, or a newer Athena's, is not written over; an accounting that hangs is no reason to wait.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { readHpcKeptJobs } from './hpc-jobs'
import { HPC_RECEIPTS_ROOT } from './hpc-receipt'
import type { ShellHarness } from './hpc-shell.test-helper'
import { readPointer, request } from './hpc-socket.test-helper'
import { PROJECT_RUNS_FILE, readProjectRuns } from './project-runs'
import {
  type App,
  end,
  flag,
  main,
  ME,
  node,
  posix,
  queueFile,
  restart,
  runsHooks,
  S,
  script,
  type Setup,
  slurmCalls,
  stopped,
  submissions
} from './project-runs.test-helper'

runsHooks()

/** No look that waits for a receipt to get its id. */
const NOW: Setup = { runTimings: { freshMs: 0 } }

const queued = (h: ShellHarness): string[] =>
  (existsSync(queueFile(h)) ? readFileSync(queueFile(h), 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map(line => line.split(S)[0]!)

const says = (h: ShellHarness, words: string): void =>
  writeFileSync(path.join(h.clusterHome, 'sbatch.says'), `sbatch: error: Batch job submission failed: ${words}\n`)

/** The dialogs the window was shown. */
const dialogs = (app: App): HpcJobRequest[] => [
  ...new Map(
    app.window.sent
      .filter(message => message.channel === HPC_JOB_CHANNELS.changed)
      .flatMap(message => message.payload as HpcJobRequest[])
      .map(shown => [shown.id, shown])
  ).values()
]

/** The agent proposes the script in a chat; the user presses Submit when a dialog opens. */
async function propose(app: App, chat = 'chat-1', dontAskAgain = false): Promise<Record<string, unknown>> {
  const asked = request(readPointer(app.athenaDir), 'submit', { chat, memory: '1G', reason: 'Again.', script: 'job.sh', time: '1:00:00' })
  let over = false

  void asked.finally(() => {
    over = true
  })

  while (!over) {
    const shown = (app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[])[0]

    if (shown) {
      app.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', dontAskAgain, id: shown.id, values: hpcJobTexts(shown.values) })
    }

    await new Promise(resolve => setTimeout(resolve, 10))
  }

  return (await asked).result?.result as Record<string, unknown>
}

/** The run of a token, once it holds. */
const run = (app: App, token: string, holds: (found: ReturnType<typeof readProjectRuns>[number]) => void) =>
  vi.waitFor(
    () => {
      const found = readProjectRuns(app.athenaDir).find(known => known.token === token)!

      holds(found)

      return found
    },
    { timeout: 15_000 }
  )

describe.skipIf(!posix)('an error of sbatch`s that does not say whether the job was submitted', () => {
  test.each(['Zero Bytes were transmitted or received', 'Message receive failure', 'Unable to contact slurm controller (receive failure)'])(
    '"%s": the job is looked for, and found',
    async words => {
      const { app, h, token } = await stopped()

      flag(h, 'sbatch.timeout')
      says(h, words)
      expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
      expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'already_running' })
      expect(queued(h)).toEqual(['1001'])
    },
    60_000
  )

  test('a refusal is told at once, and Submit is on again', async () => {
    const { app, h, token } = await stopped()

    flag(h, 'sbatch.fail')
    says(h, 'Job violates accounting/QOS policy (job submit limit, user`s size and/or time limits)')
    expect(await app.submit(token)).toMatchObject({ message: expect.stringContaining('violates accounting'), status: 'submit_failed' })
    expect(app.runs()[0]!.state).toBe('not_submitted')
    flag(h, 'sbatch.fail', false)
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
  }, 60_000)
})

describe.skipIf(!posix)('the user says that nothing was submitted while sbatch still tries', () => {
  /** A run the user can settle, and the command of which waits for `go`: then it gets its job. */
  async function trying() {
    const all = await stopped({ ...NOW, jobTimings: { lostMs: 5000, submitMs: 300 } })

    flag(all.h, 'sbatch.waits')
    expect(await all.app.submit(all.token)).toEqual({ status: 'submit_unknown' })
    expect(all.app.runs()[0]!.state).toBe('unknown')

    return { ...all, first: all.app.runs()[0]!.token, go: () => flag(all.h, 'sbatch.waits', false) }
  }

  test('its job is cancelled as soon as it has one, and the run says so', async () => {
    const { app, first, go, h, token } = await trying()

    expect(await app.settle({ notSubmitted: true, token: first })).toEqual({ status: 'not_submitted' })
    go()
    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, HPC_RECEIPTS_ROOT, first, 'late'))).toBe(true), { timeout: 15_000 })
    expect(slurmCalls(h, 'scancel')).toEqual(['scancel -- 1001'])
    expect(queued(h)).toEqual([])

    // The next look says it: at a connection, or some minutes later.
    h.node.drop()
    await run(app, first, found => expect(found.late).toEqual({ how: 'cancelled', jobId: '1001' }))
    expect(app.runs().find(known => known.token === first)).toMatchObject({ jobId: null, late: { jobId: '1001' }, state: 'not_submitted' })
    expect(app.runs()[0]).not.toHaveProperty('saidAt')
    expect(await app.submit(token)).toMatchObject({ jobId: '1002', status: 'submitted' })
    expect(queued(h)).toEqual(['1002'])
  }, 60_000)

  test('the command cannot cancel it: main does', async () => {
    const { app, first, go, h } = await trying()

    flag(h, 'scancel.fail')
    expect(await app.settle({ notSubmitted: true, token: first })).toEqual({ status: 'not_submitted' })
    go()
    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, HPC_RECEIPTS_ROOT, first, 'late'))).toBe(true), { timeout: 15_000 })
    expect(queued(h)).toEqual(['1001'])

    h.node.drop()
    await run(app, first, found => expect(found.late).toEqual({ how: 'runs', jobId: '1001' }))
    flag(h, 'scancel.fail', false)
    h.node.drop()
    await run(app, first, found => expect(found.late).toEqual({ how: 'cancelled', jobId: '1001' }))
    expect(queued(h)).toEqual([])
  }, 60_000)

  test('the queue shows its job later: it is the run`s, unless the work was submitted again; then it is cancelled', async () => {
    const line = (id: string, token: string) =>
      `${id}${S}${id}${S}${ME}${S}PENDING${S}short${S}0:00${S}1:00:00${S}1${S}1G${S}(None)${S}athena:0123456789ab:${token}${S}lab_a${S}1${S}job\n`

    const { app, h, token } = await stopped(NOW)

    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')

    for (const again of [false, true]) {
      expect(await app.submit(token)).toEqual({ status: 'submit_unknown' })

      const first = app.runs()[0]!.token

      expect(await app.settle({ notSubmitted: true, token: first })).toEqual({ status: 'not_submitted' })

      if (again) {
        flag(h, 'sbatch.dies', false)
        expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
      }

      writeFileSync(queueFile(h), line(again ? '3002' : '3001', first), { flag: 'a' })
      h.node.drop()

      if (again) {
        await run(app, first, found => expect(found).toMatchObject({ jobId: null, late: { how: 'cancelled', jobId: '3002' } }))
        expect(queued(h)).toEqual(['1001'])
      } else {
        await run(app, first, found => expect(found).toMatchObject({ jobId: '3001', state: 'submitted' }))
        end(h, '3001', 'FAILED')
        await app.until('3001', 'ended')
      }
    }
  }, 60_000)

  test('it cannot be written down on the cluster: then it is not taken, and why is said', async () => {
    const { app, first, go, h } = await trying()
    const receipt = path.join(h.clusterHome, HPC_RECEIPTS_ROOT, first)

    chmodSync(receipt, 0o500)
    expect(await app.settle({ notSubmitted: true, token: first })).toEqual({
      message: expect.stringMatching(/permission denied/i),
      status: 'not_recorded',
      where: 'cluster'
    })
    expect(app.runs()[0]!.state).toBe('unknown')
    chmodSync(receipt, 0o700)
    expect(await app.settle({ notSubmitted: true, token: first })).toEqual({ status: 'not_submitted' })
    go()
    await vi.waitFor(() => expect(readFileSync(path.join(receipt, 'late'), 'utf8')).toBe('1001 cancelled'), { timeout: 15_000 })
  }, 60_000)
})

describe.skipIf(!posix)('a chat asks again while its earlier try is not known', () => {
  test('"Do not ask again" is on: the dialog opens all the same and says it; once the user agreed it is not said again', async () => {
    const h = await node()

    script(h)

    const app = await main(h, NOW)

    await app.chat('chat-1')
    expect(await propose(app, 'chat-1', true)).toMatchObject({ job_id: '1001', status: 'submitted' })
    expect(dialogs(app)).toHaveLength(1)
    expect(dialogs(app)[0]).not.toHaveProperty('earlier')

    flag(h, 'squeue.down')
    flag(h, 'sbatch.dies')
    expect(await propose(app)).toEqual({ status: 'submit_unknown' })
    expect(dialogs(app)).toHaveLength(1)
    flag(h, 'sbatch.dies', false)

    // The queue does not answer still: 1002 may be there. Nobody but the user can say whether to go on.
    const earlier = readProjectRuns(h.athenaDir)[0]!.intendedAt

    expect(await propose(app)).toMatchObject({ job_id: '1003', status: 'submitted' })
    expect(dialogs(app)).toHaveLength(2)
    expect(dialogs(app)[1]).toMatchObject({ earlier })

    // They knew.
    expect(await propose(app)).toMatchObject({ job_id: '1004', status: 'submitted' })
    expect(dialogs(app)).toHaveLength(2)
  }, 60_000)

  test('the job is found while the dialog is open: nothing is submitted', async () => {
    const h = await node()

    script(h)

    const app = await main(h, NOW)

    await app.chat('chat-1')
    flag(h, 'squeue.down')
    flag(h, 'sbatch.dies')
    expect(await propose(app)).toEqual({ status: 'submit_unknown' })
    flag(h, 'sbatch.dies', false)

    const asked = request(readPointer(h.athenaDir), 'submit', { chat: 'chat-1', memory: '1G', reason: 'Again.', script: 'job.sh', time: '1:00:00' })

    const shown = await vi.waitFor(
      () => {
        const [open] = app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

        expect(open?.earlier).toBeDefined()

        return open!
      },
      { timeout: 20_000 }
    )

    flag(h, 'squeue.down', false)
    app.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })
    expect((await asked).result?.result).toMatchObject({ job_id: '1001', status: 'already_running' })
    expect(queued(h)).toEqual(['1001'])
  }, 60_000)

  test('a ticket in whose way the chat`s try is says which run it is, so the user can settle it', async () => {
    const { app, h, token } = await stopped(NOW)

    await app.chat('chat-1')
    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')
    expect(await propose(app)).toEqual({ status: 'submit_unknown' })
    flag(h, 'sbatch.dies', false)

    const [chats] = readProjectRuns(h.athenaDir)

    expect(chats).toMatchObject({ item: null, state: 'unknown' })
    expect(await app.submit(token)).toEqual({ since: chats!.intendedAt, status: 'checking', token: chats!.token })
    expect(await app.settle({ notSubmitted: true, token: chats!.token })).toEqual({ status: 'not_submitted' })
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
  }, 60_000)
})

describe.skipIf(!posix)('a chat submitted the script again before main saw that the job had stopped', () => {
  test('Slurm`s own time of the end counts, whatever the clock of the cluster says', async () => {
    const h = await node()

    script(h)

    // The clock of the cluster is five hours ahead, or in another zone.
    writeFileSync(path.join(h.clusterHome, 'bin', 'date'), '#!/bin/bash\nTZ=UTC-5 exec /bin/date "$@"\n', { mode: 0o755 })

    const app = await main(h, { paceMs: 600_000 })

    await app.chat('chat-1')
    expect(await propose(app)).toMatchObject({ job_id: '1001' })
    await new Promise(resolve => setTimeout(resolve, 1100))
    end(h, '1001', 'FAILED', { ended: new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 19) })
    await new Promise(resolve => setTimeout(resolve, 1100))
    expect(await propose(app)).toMatchObject({ job_id: '1002' })

    // Main looks at last.
    h.node.drop()

    const first = await app.until('1001', 'ended')

    expect(Math.abs(Date.parse(first.end!.endedAt!) - Date.now())).toBeLessThan(30_000)
    expect(await app.submit(first.token)).toMatchObject({ jobId: '1002', status: 'already_running' })
    expect(queued(h)).toEqual(['1002'])
  }, 60_000)

  test('no time of the end is known: a job of the script submitted after this one is in the way', async () => {
    const h = await node()

    script(h)

    const app = await main(h, { paceMs: 600_000 })

    await app.chat('chat-1')
    await propose(app)
    end(h, '1001', 'FAILED')
    await propose(app)
    h.node.drop()

    const first = await app.until('1001', 'ended')

    expect(first.end).not.toHaveProperty('endedAt')
    expect(await app.submit(first.token)).toMatchObject({ jobId: '1002', status: 'already_running' })
  }, 60_000)
})

describe.skipIf(!posix)('a record main cannot read whole', () => {
  test.each([
    ['damaged', (text: string) => text.slice(0, text.length - 40)],
    ['damaged', (text: string) => text.replace(/"script": "[^"]*"/, '"script": 7')],
    ['newer', (text: string) => text.replace('"v": 1', '"v": 2')],
    ['newer', (text: string) => text.replace('"state": "ended"', '"state": "held"')]
  ] as const)('%s: it is not written over, nothing is submitted, and why is said', async (record, spoil) => {
    const { app, h, token } = await stopped()
    const file = path.join(h.athenaDir, PROJECT_RUNS_FILE)
    const text = spoil(readFileSync(file, 'utf8'))

    writeFileSync(file, text)

    const said = { message: expect.stringContaining(file), record, status: 'not_recorded', where: 'computer' }

    expect(await app.submit(token)).toEqual(said)
    await app.chat('chat-1')
    expect(await propose(app)).toEqual(said)
    expect(submissions(h)).toEqual([])

    const next = await restart(h, app)

    expect(readFileSync(path.join(next.athenaDir, PROJECT_RUNS_FILE), 'utf8')).toBe(text)

    // The way out: the file is moved away.
    rmSync(path.join(next.athenaDir, PROJECT_RUNS_FILE))

    const after = await restart(h, next)

    expect(await after.submit(after.runs()[0]!.token)).toMatchObject({ status: 'submitted' })
  }, 60_000)
})

describe.skipIf(!posix)('the accounting hangs', () => {
  test('the queue has the run`s job: that is the answer; it has not: the user can say', async () => {
    const { app, h, token } = await stopped({ runTimings: { freshMs: 0, stepMs: 1500 } })

    flag(h, 'sacct.hangs')
    flag(h, 'sbatch.dies')
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
    writeFileSync(queueFile(h), '')
    flag(h, 'sacct.hangs', false)
    end(h, '1001', 'FAILED')
    await app.until('1001', 'ended')

    flag(h, 'sacct.hangs')
    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')
    expect(await app.submit(token)).toEqual({ status: 'submit_unknown' })

    const { state, token: lost } = app.runs()[0]!

    expect(state).toBe('unknown')
    expect(await app.candidates(lost)).toEqual({ jobs: [], status: 'ok' })
    expect(await app.settle({ notSubmitted: true, token: lost })).toEqual({ status: 'not_submitted' })
  }, 60_000)

  test('a queue that was cut is none', async () => {
    const { app, h, token } = await stopped({ runTimings: { freshMs: 0, stepMs: 1500 } })

    writeFileSync(path.join(h.clusterHome, 'sbatch.dies'), 'before')
    flag(h, 'squeue.hangs')
    expect(await app.submit(token)).toEqual({ status: 'submit_unknown' })
    expect(app.runs()[0]!.state).toBe('intended')
  }, 60_000)
})

describe.skipIf(!posix)('the script changes', () => {
  const OTHER = '#!/bin/bash\n#SBATCH --exclusive\n#SBATCH --nodes=50\n./align.sh\n'

  /** Swaps the script when the command that submits begins, so many times. */
  const swapAtSubmit = (h: ShellHarness, file: string, text: string, times: number): void => {
    writeFileSync(path.join(h.clusterHome, 'swap.text'), text)
    writeFileSync(path.join(h.clusterHome, 'swap.n'), String(times))
    // The shell of the chat begins with it when a job is submitted: the first with row F39 off, the second with it on.
    writeFileSync(
      path.join(h.project, 'swap.sh'),
      `swap() { n=$(cat "$HOME/swap.n"); if [ "$n" -gt 0 ] && [ -e "$HOME/swap.on" ]; then echo $((n - 1)) > "$HOME/swap.n"; ` +
        `{ cat "$HOME/swap.text"; echo "# $n"; } > '${file}'; fi; }\n` +
        `compgen() { swap; builtin compgen "$@"; }\nfunction /usr/bin/env { swap; command /usr/bin/env "$@"; }\n`
    )
  }

  /** With row F39 off the first of them is the dry run: the swap is on once `sbatch` was asked that. */
  const afterTheTest = async (h: ShellHarness): Promise<void> => {
    await vi.waitFor(() => expect(readFileSync(path.join(h.clusterHome, 'sbatch.log'), 'utf8')).toContain('--test-only'), {
      interval: 2,
      timeout: 15_000
    })
    flag(h, 'swap.on')
  }

  test.each(['on', 'off'] as const)('between the last check and sbatch, for a chat with row F39 %s', async F39 => {
    const h = await node()
    const file = script(h)

    swapAtSubmit(h, file, '#!/bin/bash\n./align.sh --twice\n', 1)

    const app = await main(h, { features: { F39 } })

    await app.chat('chat-1', { environmentSetup: `. '${h.project}/swap.sh'` })
    void afterTheTest(h)

    // With F39 the user approved the script they were asked about; without, the new one is read and checked again.
    const answer = await propose(app)

    expect(answer).toMatchObject(F39 === 'on' ? { script: file, status: 'script_changed' } : { job_id: '1001', status: 'submitted' })
    expect(readFileSync(path.join(h.clusterHome, 'swap.n'), 'utf8').trim()).toBe('0')
    expect(submissions(h)).toHaveLength(F39 === 'on' ? 0 : 1)
    expect(dialogs(app)).toHaveLength(1)

    // To one the values do not cover: never sent.
    flag(h, 'swap.on', false)
    rmSync(path.join(h.clusterHome, 'sbatch.log'))
    script(h)
    swapAtSubmit(h, file, OTHER, 1)
    void afterTheTest(h)
    expect(await propose(app)).toMatchObject({ options: ['--exclusive', '--nodes'], problem: 'sbatch_lines', status: 'script_refused' })
    expect(submissions(h)).toEqual([])

    // Each time it is read.
    flag(h, 'swap.on', false)
    rmSync(path.join(h.clusterHome, 'sbatch.log'))
    script(h)
    swapAtSubmit(h, file, '#!/bin/bash\n./align.sh --twice\n', 9)
    void afterTheTest(h)
    expect(await propose(app)).toMatchObject(
      F39 === 'on' ? { script: file, status: 'script_changed' } : { problem: 'changing', script: file, status: 'script_refused' }
    )
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('since the job a ticket repeats: the user is told, and confirms the script they were told of', async () => {
    const h = await node()
    const file = script(h)
    const app = await main(h)

    await app.chat('chat-1')
    await propose(app)
    end(h, '1001', 'FAILED')

    const { scriptSha256: before, token } = await app.until('1001', 'ended')

    script(h, 'job.sh', '#!/bin/bash\n./align.sh --other\n')

    const first = await app.submit(token)

    expect(first).toEqual({ script: file, sha256: expect.stringMatching(/^[0-9a-f]{64}$/), status: 'script_changed' })
    expect(app.runs()).toHaveLength(1)

    const { sha256 } = first as { sha256: string }

    expect(sha256).not.toBe(before)

    // A third version meanwhile: asked again.
    script(h, 'job.sh', '#!/bin/bash\n./align.sh --third\n')

    const second = (await app.submit(token, {}, { scriptSha256: sha256 })) as { sha256: string; status: string }

    expect(second.status).toBe('script_changed')
    expect(second.sha256).not.toBe(sha256)
    expect(submissions(h)).toHaveLength(1)
    expect(await app.submit(token, {}, { scriptSha256: second.sha256 })).toMatchObject({ jobId: '1002', status: 'submitted' })
    expect(app.runs()[0]!.scriptSha256).toBe(second.sha256)

    for (const bad of ['', 'x', 7, null, 'A'.repeat(64)]) {
      expect(await app.submit(token, {}, { scriptSha256: bad })).toEqual({ status: 'bad_request' })
    }
  }, 60_000)

  test('a script of before F39 has no hash to compare; one swapped at the last moment is told', async () => {
    const { app, file, h, token } = await stopped()

    expect(readHpcKeptJobs(h.athenaDir)).toHaveLength(1)
    // The ticket's shell reads it.
    swapAtSubmit(h, file, '#!/bin/bash\n./align.sh --twice\n', 1)
    writeFileSync(path.join(h.clusterHome, '.bash_profile'), `export PATH="$HOME/bin:$PATH"\n. '${h.project}/swap.sh'\n`)
    void afterTheTest(h)
    expect(await app.submit(token)).toMatchObject({ status: 'script_changed' })
    expect(submissions(h)).toEqual([])
    expect(app.runs()[0]!.state).toBe('not_submitted')
    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })
  }, 60_000)
})
