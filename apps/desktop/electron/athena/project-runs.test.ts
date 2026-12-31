// F39 slice 01: the runs of the projects' work, over the whole of main as it is installed (hpc-socket.ts).
// - A chat's job is in `project-runs.json` and in `hpc-jobs.json`; it runs out of memory; the ticket's Submit repeats it
//   with more, with no dialog, in the folder it ran in and with the session the user last accepted there; it ends well.
// - The state and what a job used come from the reads the watch of Athena's jobs makes anyway.
// - Every refusal of `hpc_submit` holds for a ticket, and nothing is submitted then.
// - One run at a time for a ticket, also for two Submits at once.
// - Cancel and the log are for a run named by its token, never for a path or a job's id.
// - With row F39 off no channel answers and no file is written; the jobs of before are taken over once it is on.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts), with a small stand-in Slurm on its
// PATH: `sbatch` puts a job in the queue, `scancel` takes it out, and the test says how one ends.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionField } from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { HPC_JOBS_FILE, type HpcKeptJob, keepHpcJob, readHpcKeptJobs } from './hpc-jobs'
import type { HpcAccountedJob } from './hpc-queue'
import { HPC_SAVED_SESSIONS_FILE, saveHpcSession } from './hpc-saved-sessions'
import { realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { HPC_VIEW_CHANNELS, type HpcViewJobsResult, type HpcViewSession } from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import {
  PROJECT_RUN_CHANNELS,
  type ProjectRun,
  type ProjectRunCancelResult,
  type ProjectRunLogResult,
  type ProjectRunSubmitResult,
  type ProjectRunView
} from './project-run-types'
import { PROJECT_RUNS_FILE, projectRunUsage, readProjectRuns } from './project-runs'

const posix = process.platform !== 'win32'
const ME = userInfo().username
const S = '\u001f'
const DAY = 86_400_000
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/**
 * `sbatch`: each call is a block of `sbatch.log`, the folder it ran in and its arguments. A job of 999 GB is refused by
 * `--test-only`; `sbatch.fail` makes the real one fail, `sbatch.odd` makes it say no id, and `sbatch.slow` makes it slow.
 */
const SBATCH = String.raw`#!/bin/bash
{ echo "--- $PWD"; printf '%s\n' "$@"; } >> "$HOME/sbatch.log"
for a in "$@"; do case $a in --test-only) test=1 ;; --mem=999G) big=1 ;; esac; done
if [ -n "$big" ]; then echo "sbatch: error: Memory specification can not be satisfied" >&2; exit 1; fi
[ -n "$test" ] && exit 0
[ -e "$HOME/sbatch.slow" ] && sleep 1
if [ -e "$HOME/sbatch.fail" ]; then echo "sbatch: error: Invalid account" >&2; exit 1; fi
if [ -e "$HOME/sbatch.odd" ]; then echo "submitted, I think"; exit 0; fi
n=$(( $(cat "$HOME/sbatch.n" 2>/dev/null || echo 1000) + 1 ))
echo "$n" > "$HOME/sbatch.n"; pwd -P > "$HOME/workdir.$n"
S=$(printf '\037')
echo "$n$S$n$S$(id -un)$S""PENDING$S""short$S""0:00$S""1:00:00$S""1$S""1G$S(None)$S(null)$S""lab_a$S""1$S""job" >> "$HOME/squeue.txt"
echo "$n"
`

/** `squeue`: the lines of `squeue.txt`, filtered by `-u` and `-j`; without the account and the nodes unless asked. */
const SQUEUE = String.raw`#!/bin/bash
echo "squeue $*" >> "$HOME/slurm.log"
u=; j=; f=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) f=$2; shift ;; esac; shift; done
[ -f "$HOME/squeue.txt" ] || exit 0
awk -F "$(printf '\037')" -v OFS="$(printf '\037')" -v u="$u" -v j="$j" -v f="$f" '
  (u != "" && $3 != u) || (j != "" && $1 != j) { next }
  f == "%u" { print $3; next }
  f !~ /%a/ { print $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $14; next }
  { print }' "$HOME/squeue.txt"
`

/** `sacct`: the lines of `sacct.txt`, a job's steps with it, as `squeue` above. */
const SACCT = String.raw`#!/bin/bash
echo "sacct $*" >> "$HOME/slurm.log"
j=; o=
while [ $# -gt 0 ]; do case $1 in -u|-S) shift ;; -j) j=$2; shift ;; -o) o=$2; shift ;; esac; shift; done
[ -f "$HOME/sacct.txt" ] || exit 0
awk -F "$(printf '\037')" -v OFS="$(printf '\037')" -v j=",$j," -v o="$o" '
  { id = $1; sub(/[._].*/, "", id) }
  j != ",," && index(j, "," id ",") == 0 { next }
  o == "User,State" { print $2, $3; next }
  o !~ /Account/ { print $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $16; next }
  { print }' "$HOME/sacct.txt"
`

const SCANCEL = String.raw`#!/bin/bash
echo "scancel $*" >> "$HOME/slurm.log"
for id; do :; done
grep -v "^$id$(printf '\037')" "$HOME/squeue.txt" > "$HOME/squeue.new"; mv "$HOME/squeue.new" "$HOME/squeue.txt"
`

/** `scontrol show job -o <id>`: where the job runs, which `sbatch` wrote down, and its output there. */
const SCONTROL = String.raw`#!/bin/bash
d=$(cat "$HOME/workdir.$4") || exit 1
echo "JobId=$4 JobName=job WorkDir=$d StdErr=$d/slurm-$4.out StdIn=/dev/null StdOut=$d/slurm-$4.out Power="
`

let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** A login node with the stand-in Slurm. */
async function node(signedIn = true): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: 'export PATH="$HOME/bin:$PATH"\n' })

  closers.push(() => h.close())
  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of Object.entries({ sacct: SACCT, sbatch: SBATCH, scancel: SCANCEL, scontrol: SCONTROL, squeue: SQUEUE })) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  if (signedIn) {
    h.setUp()
  } else {
    // Set up, with nothing to sign in with.
    h.cluster.save({ projectFolder: h.project, username: SHELL_USER })
  }

  return h
}

const flag = (h: ShellHarness, name: string, on = true): void =>
  on ? writeFileSync(path.join(h.clusterHome, name), '') : rmSync(path.join(h.clusterHome, name))

/** The jobs `sbatch` was asked for, without those of `--test-only`. */
function submissions(h: ShellHarness): { args: string[]; folder: string }[] {
  const file = path.join(h.clusterHome, 'sbatch.log')

  return (existsSync(file) ? readFileSync(file, 'utf8') : '')
    .split('--- ')
    .filter(Boolean)
    .map(block => {
      const [folder = '', ...args] = block.trimEnd().split('\n')

      return { args, folder }
    })
    .filter(({ args }) => !args.includes('--test-only'))
}

const slurmCalls = (h: ShellHarness, program: string): string[] => {
  const file = path.join(h.clusterHome, 'slurm.log')

  return (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []).filter(line => line.startsWith(program))
}

const queueFile = (h: ShellHarness) => path.join(h.clusterHome, 'squeue.txt')

/** The job starts. */
const start = (h: ShellHarness, id: string): void =>
  writeFileSync(
    queueFile(h),
    readFileSync(queueFile(h), 'utf8')
      .split('\n')
      .map(line => (line.startsWith(`${id}${S}`) ? line.replace('PENDING', 'RUNNING') : line))
      .join('\n')
  )

/** The job leaves the queue, and the accounting says how. */
function end(h: ShellHarness, id: string, state: string, used: { elapsed?: string; exit?: string; memory?: string } = {}): void {
  const line = (job: string, user: string, memory: string) =>
    [job, user, state, used.exit ?? '0:0', used.elapsed ?? '00:04:00', '01:00:00', '1', '1G', memory, '00:03:00', 'short', 'a', 'b', 'lab_a', '1', 'job']
      .join(S)
      .concat('\n')

  writeFileSync(
    queueFile(h),
    readFileSync(queueFile(h), 'utf8')
      .split('\n')
      .filter(entry => !entry.startsWith(`${id}${S}`))
      .join('\n')
  )
  appendFileSync(path.join(h.clusterHome, 'sacct.txt'), line(id, ME, '') + line(`${id}.batch`, '', used.memory ?? '900M'))
}

interface Setup {
  denied?: string[]
  features?: Record<string, 'off' | 'on'>
  signedIn?: boolean
}

/** Main's HPC pieces as they are installed, with rows F19, F20 and F39 on, and a window. */
async function main(h: ShellHarness, setup: Setup = {}) {
  const window = fakeAthenaWindow()
  const quit: (() => void)[] = []
  let features: Record<string, string> = { F19: 'on', F20: 'on', F39: 'on', ...setup.features }
  let denied = setup.denied ?? []

  const config = () => ({
    ...bundled,
    features: { ...(bundled.features as object), ...features },
    hpc: { denied_paths: denied, login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config() })
  const snapshot = () => ({ ...source.snapshot(), config: config() })

  applyMainPolicies(snapshot())

  const server = installAthenaHpcSocket({
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig: () => ({ snapshot }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: line => h.log.push(line),
    modelAllowed: everyModel,
    timings: { handshakeMs: 500, pingMs: 20 },
    watchTimings: { paceMs: 100 }
  })

  closers.push(() => quit.forEach(listener => listener()))

  if (features.F19 === 'on') {
    await vi.waitFor(() => expect(server.listening).toBe(true))
  }

  const invoke = (channel: string, payload?: unknown, event?: unknown) => window.invoke(channel, payload, event)

  return {
    cancel: (payload: unknown) => invoke(PROJECT_RUN_CHANNELS.cancel, payload) as Promise<ProjectRunCancelResult>,
    /** How often main told the window that the record changed. */
    changes: () => window.sent.filter(message => message.channel === PROJECT_RUN_CHANNELS.changed).length,
    /** Accept a session in a chat, as the user does. */
    chat: (chat: string, changes: Partial<Record<HpcSessionField, null | string>> = {}) =>
      acceptSession(readPointer(h.athenaDir), window, { account: 'lab_a', chat }, changes),
    /** The agent submits a job in a chat, and the user presses Submit in its dialog. */
    chatJob: async (chat: string, script: string, values: Record<string, unknown> = {}): Promise<string> => {
      const job = { memory: '1G', reason: 'A small test.', script, time: '1:00:00', ...values }
      const asked = request(readPointer(h.athenaDir), 'submit', { chat, ...job })

      const shown = await vi.waitFor(
        () => {
          const [open] = invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

          expect(open).toBeDefined()

          return open!
        },
        { timeout: 15_000 }
      )

      invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

      return ((await asked).result?.result as { job_id: string }).job_id
    },
    deny: (folder: string) => {
      denied = [folder]
    },
    invoke,
    log: (payload: unknown) => invoke(PROJECT_RUN_CHANNELS.log, payload) as Promise<ProjectRunLogResult>,
    rows: (next: Record<string, 'off' | 'on'>) => {
      features = { ...features, ...next }
      applyMainPolicies(snapshot())
    },
    runs: () => invoke(PROJECT_RUN_CHANNELS.runs) as ProjectRunView[],
    submit: (previous: string, values: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
      invoke(PROJECT_RUN_CHANNELS.submit, {
        item: 'w_00000001',
        previous,
        project: 'p_00000001',
        values,
        ...more
      }) as Promise<ProjectRunSubmitResult>,
    /** Wait until the run of a job is in this state. */
    until: (jobId: string, state: ProjectRun['state']) =>
      vi.waitFor(
        () => {
          const run = readProjectRuns(h.athenaDir).find(known => known.jobId === jobId)

          expect(run?.state).toBe(state)

          return run!
        },
        { timeout: 15_000 }
      ),
    window
  }
}

/** A job script in the project folder; answers its path as the cluster resolves it. */
function script(h: ShellHarness, name = 'job.sh', text = '#!/bin/bash\n#SBATCH --mem=100M\n./align.sh\n'): string {
  const file = path.join(h.project, name)

  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)

  return realpathSync(file)
}

/** A job an older Athena kept, which ended. */
function kept(h: ShellHarness, id: string, more: Partial<HpcKeptJob> = {}): void {
  keepHpcJob(h.athenaDir, {
    asked: true,
    chat: 'a'.repeat(32),
    ended: { at: new Date().toISOString(), exitCode: '0:125', state: 'OUT_OF_MEMORY' },
    id,
    output: null,
    script: path.join(realpathSync(h.project), 'job.sh'),
    session: 'chat-1',
    submittedAt: new Date().toISOString(),
    told: true,
    values: { account: 'lab_a', cpus_per_task: 1, gpus: 0, memory: '1G', partition: null, tasks: 1, time: '01:00:00' },
    ...more
  })
}

/** The session the user last accepted in the project folder. */
const saved = (h: ShellHarness, more: { environmentSetup?: string; workingDirectory?: string; writeFolders?: string[] } = {}) =>
  saveHpcSession(h.athenaDir, {
    account: 'lab_a',
    environmentSetup: '',
    partition: null,
    workingDirectory: h.project,
    writeFolders: [],
    ...more
  })

/** Main with one job of before that ran out of memory, its script there and a saved session for it. */
async function stopped(setup: Setup = {}) {
  const h = await node(setup.signedIn)
  const file = script(h)

  kept(h, '900')
  saved(h)

  const app = await main(h, setup)

  return { app, file, h, token: setup.features?.F39 === 'off' ? '' : app.runs()[0]!.token }
}

describe('what a job used', () => {
  const line = (elapsed: string, maxMemory: string) => ({ elapsed, maxMemory }) as HpcAccountedJob

  test('the longest task and the most memory one task held; null for what Slurm did not say', () => {
    expect(projectRunUsage([line('00:04:10', '1023.6M')])).toEqual({ elapsedSeconds: 250, maxRssMb: 1024 })
    expect(projectRunUsage([line('1-02:00:00', '2G'), line('03:00:00', '3145728K')])).toEqual({
      elapsedSeconds: 93_600,
      maxRssMb: 3072
    })
    expect(projectRunUsage([line('00:00:00', '')])).toEqual({ elapsedSeconds: 0, maxRssMb: null })
    expect(projectRunUsage([line('', '')])).toBeNull()
    expect(projectRunUsage([])).toBeNull()
  })
})

test('the preload bridge and main use the same channels, which are row F39`s', () => {
  const preload = readFileSync(path.join(import.meta.dirname, 'preload-bridge.ts'), 'utf8')

  for (const channel of Object.values(PROJECT_RUN_CHANNELS)) {
    expect(preload).toContain(`'${channel}'`)
    // So the IPC guard takes them away while the row is off.
    expect(isPolicyIpcChannel(channel)).toBe(true)
  }
})

describe.skipIf(!posix)('a stopped job of a chat, repeated from its ticket', () => {
  test('it runs out of memory, is submitted again with more, and ends well; its log is read', async () => {
    const h = await node()
    const app = await main(h)
    const file = script(h)

    // The session says how the shell starts; the job is submitted from a folder below its working directory.
    await app.chat('chat-1', { environmentSetup: 'export FROM_SETUP=yes' })
    mkdirSync(path.join(h.project, 'trial'))
    await request(readPointer(h.athenaDir), 'run', { chat: 'chat-1', command: 'cd trial' })
    expect(await app.chatJob('chat-1', 'job.sh')).toBe('1001')

    const folder = realpathSync(path.join(h.project, 'trial'))
    const [first] = readProjectRuns(h.athenaDir)

    expect(first).toEqual({
      asked: true,
      end: null,
      folder,
      intendedAt: first!.submittedAt,
      item: null,
      jobId: '1001',
      origin: 'chat',
      output: `${folder}/slurm-1001.out`,
      place: 'hpc',
      previous: null,
      project: null,
      script: file,
      scriptSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      session: 'chat-1',
      slice: null,
      state: 'submitted',
      submittedAt: expect.stringMatching(/^\d{4}-.*Z$/),
      token: expect.stringMatching(/^[0-9a-f]{16}$/),
      usage: null,
      values: expect.objectContaining({ account: 'lab_a', cpus_per_task: 1, memory: '1G', time: '01:00:00' })
    })
    expect(statSync(path.join(h.athenaDir, PROJECT_RUNS_FILE)).mode & 0o777).toBe(0o600)

    // It starts, and runs out of memory. Both are told to the window, which asks again.
    start(h, '1001')
    await app.until('1001', 'running')
    writeFileSync(path.join(folder, 'slurm-1001.out'), 'reading\nKilled\n')
    end(h, '1001', 'OUT_OF_MEMORY', { elapsed: '00:04:00', exit: '0:125', memory: '1023M' })

    const failed = await app.until('1001', 'ended')

    expect(failed.end).toEqual({ at: expect.any(String), exitCode: '0:125', state: 'OUT_OF_MEMORY' })
    expect(failed.usage).toEqual({ elapsedSeconds: 240, maxRssMb: 1023 })
    expect(app.changes()).toBe(3)

    // The windows are told no chat's id.
    expect(app.runs()).toHaveLength(1)
    expect(app.runs()[0]).not.toHaveProperty('session')
    expect(await app.log({ token: failed.token })).toEqual({ status: 'ok', text: 'reading\nKilled\n', truncated: false })

    // The ticket's Submit: no dialog, the values the user saw, in the folder of the first job.
    const dialogs = app.window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed).length
    const answer = await app.submit(failed.token, { memory: '4G' })

    expect(answer).toEqual({ jobId: '1002', status: 'submitted', token: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(app.window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed)).toHaveLength(dialogs)

    const again = submissions(h)[1]!

    expect(realpathSync(again.folder)).toBe(folder)
    expect(again.args).toEqual(expect.arrayContaining(['--mem=4G', '--time=01:00:00', '--account=lab_a', file]))
    expect(again.args.find(arg => arg.startsWith('--comment='))).toMatch(/^--comment=athena:[0-9a-f]{12}$/)

    expect(readProjectRuns(h.athenaDir)[0]).toMatchObject({
      folder,
      item: 'w_00000001',
      jobId: '1002',
      origin: 'ticket',
      previous: failed.token,
      project: 'p_00000001',
      scriptSha256: failed.scriptSha256,
      session: null,
      state: 'submitted',
      token: 'token' in answer ? answer.token : '',
      values: { memory: '4G' }
    })
    // It is in hpc-jobs.json too, whose format is as before.
    expect(Object.keys(readHpcKeptJobs(h.athenaDir)[0]!).sort()).toEqual(
      ['asked', 'chat', 'id', 'notify', 'output', 'script', 'session', 'submittedAt', 'values'].sort()
    )

    // The HPC page lists it as Athena's; the ticket's shell is no chat's session.
    const page = (await app.invoke(HPC_VIEW_CHANNELS.jobs, {})) as HpcViewJobsResult

    expect('jobs' in page && page.jobs.find(job => job.id === '1002')).toMatchObject({ athena: true, chat: null })
    expect(((await app.invoke(HPC_VIEW_CHANNELS.sessions)) as HpcViewSession[]).map(({ chat }) => chat)).toEqual(['chat-1'])

    end(h, '1002', 'COMPLETED', { elapsed: '00:10:00', memory: '2G' })
    expect(await app.until('1002', 'ended')).toMatchObject({
      end: { exitCode: '0:0', state: 'COMPLETED' },
      usage: { elapsedSeconds: 600, maxRssMb: 2048 }
    })

    // The ticket tells how its job ended: the agent of a chat is told of the chat's job only.
    const told = (await request(readPointer(h.athenaDir), 'jobs', { chat: 'chat-1' })).result?.result as {
      ended: { job_id: string }[]
    }

    expect(told.ended.map(job => job.job_id)).toEqual(['1001'])
    expect(h.log.join('\n')).not.toContain(file)
  }, 60_000)

  test('Cancel stops the run`s job, which is over once Slurm says so; the ticket may then have another', async () => {
    const { app, h, token } = await stopped()

    expect(await app.submit(token)).toMatchObject({ jobId: '1001', status: 'submitted' })

    const run = readProjectRuns(h.athenaDir)[0]!

    // Slurm forgets it from the queue at once; the accounting says it is over a little later.
    expect(await app.cancel({ token: run.token })).toEqual({ status: 'cancelled' })
    expect(slurmCalls(h, 'scancel')).toEqual(['scancel -- 1001'])
    end(h, '1001', 'CANCELLED', { elapsed: '00:00:00', memory: '' })
    expect((await app.until('1001', 'ended')).end?.state).toBe('CANCELLED')

    // Over is over: the cluster is not asked again.
    expect(await app.cancel({ token: run.token })).toEqual({ state: 'CANCELLED', status: 'already_ended' })
    expect(slurmCalls(h, 'scancel')).toHaveLength(1)

    // And the ticket may have another run.
    expect(await app.submit(run.token)).toMatchObject({ jobId: '1002', status: 'submitted' })
  }, 60_000)

  test('a read of the watch is the only one: the record adds none', async () => {
    const { app, h, token } = await stopped()

    // Nothing runs: nothing is read.
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(slurmCalls(h, 'sq')).toEqual([])

    await app.submit(token)
    end(h, '1001', 'COMPLETED')
    await app.until('1001', 'ended')

    const queue = slurmCalls(h, 'squeue').length

    expect(slurmCalls(h, 'sacct')).toHaveLength(queue)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(slurmCalls(h, 'squeue')).toHaveLength(queue)
  }, 60_000)
})

describe.skipIf(!posix)('one run at a time', () => {
  test('a second Submit is told since when the first runs, also when both come at once', async () => {
    const { app, h, token } = await stopped()

    flag(h, 'sbatch.slow')

    const [first, second] = await Promise.all([app.submit(token), app.submit(token)])

    expect(first).toMatchObject({ jobId: '1001', status: 'submitted' })
    expect(second).toEqual({ jobId: null, since: expect.stringMatching(/Z$/), status: 'already_running' })

    const running = readProjectRuns(h.athenaDir)[0]!
    const answer = { jobId: '1001', since: running.submittedAt, status: 'already_running' }

    // The same ticket, and another one that would repeat the same run.
    expect(await app.submit(token)).toEqual(answer)
    expect(await app.submit(token, {}, { item: 'w_00000002' })).toEqual(answer)
    // Its own run, which is not over.
    expect(await app.submit(running.token)).toEqual(answer)
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)

  test('a chat`s job that still runs is not repeated; another ticket`s run is unknown', async () => {
    const h = await node()

    script(h)
    saved(h)
    kept(h, '900', { ended: undefined })
    kept(h, '901')

    const app = await main(h)
    const token = (id: string) => app.runs().find(run => run.jobId === id)!.token

    writeFileSync(queueFile(h), `900${S}900${S}${ME}${S}RUNNING${S}short${S}1:00${S}1:00:00${S}1${S}1G${S}n1${S}(null)${S}lab_a${S}1${S}job\n`)
    expect(await app.submit(token('900'))).toMatchObject({ jobId: '900', status: 'already_running' })

    await app.submit(token('901'))
    end(h, '1001', 'TIMEOUT')
    await app.until('1001', 'ended')
    expect(await app.submit(token('1001'), {}, { item: 'w_00000002' })).toEqual({ status: 'unknown_run' })
    expect(await app.submit(token('1001'), {}, { project: 'p_00000002' })).toEqual({ status: 'unknown_run' })
    expect(submissions(h)).toHaveLength(1)
  }, 60_000)
})

describe.skipIf(!posix)('what is refused, with nothing submitted', () => {
  test('not connected, not set up, and paused', async () => {
    const { app, h, token } = await stopped({ signedIn: false })

    expect(await app.submit(token)).toEqual({ reason: 'not_signed_in', status: 'not_connected' })
    expect(await app.cancel({ token })).toEqual({ state: 'OUT_OF_MEMORY', status: 'already_ended' })
    expect(await app.log({ token })).toEqual({ reason: 'not_signed_in', status: 'not_connected' })

    h.setUp()
    h.cluster.setPaused({ paused: true })
    expect(await app.submit(token)).toEqual({ status: 'paused' })
    // The user's own acts go on while the agent's access is paused: Slurm is asked, and knows no such job.
    expect(await app.log({ token })).toEqual({ status: 'not_found' })

    h.cluster.setPaused({ paused: false })
    h.cluster.delete()
    expect(await app.submit(token)).toEqual({ reason: 'not_configured', status: 'not_connected' })
    expect(submissions(h)).toEqual([])
    expect(app.runs()).toHaveLength(1)
  }, 60_000)

  test('the script is gone, or its #SBATCH lines ask for what the values do not say', async () => {
    const { app, file, h, token } = await stopped()

    rmSync(file)
    expect(await app.submit(token)).toEqual({ problem: 'not_a_file', script: file, status: 'script_refused' })

    script(h, 'job.sh', '#!/bin/bash\n#SBATCH --nodes=4\n./align.sh\n')
    expect(await app.submit(token)).toEqual({
      options: ['--nodes'],
      problem: 'sbatch_lines',
      script: file,
      status: 'script_refused'
    })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('sbatch refuses, before or at the submission; one that said no id is unknown, not refused', async () => {
    const { app, h, token } = await stopped()

    expect(await app.submit(token, { memory: '999G' })).toEqual({
      exit_code: 1,
      message: 'sbatch: error: Memory specification can not be satisfied',
      status: 'refused_by_cluster'
    })
    expect(submissions(h)).toEqual([])

    flag(h, 'sbatch.fail')
    expect(await app.submit(token, { account: 'lab_b' })).toEqual({
      exit_code: 1,
      message: 'sbatch: error: Invalid account',
      status: 'submit_failed'
    })
    flag(h, 'sbatch.fail', false)
    flag(h, 'sbatch.odd')
    expect(await app.submit(token)).toEqual({ status: 'submit_unknown' })
    expect(app.runs()).toHaveLength(1)
  }, 60_000)

  test('no saved session has a folder that holds the script', async () => {
    const { app, h, token } = await stopped()

    rmSync(path.join(h.athenaDir, HPC_SAVED_SESSIONS_FILE))
    expect(await app.submit(token)).toEqual({ status: 'no_folder' })

    const other = path.join(h.home, 'cluster', 'projects', 'other')

    mkdirSync(other)
    saved(h, { workingDirectory: other })
    expect(await app.submit(token)).toEqual({ status: 'no_folder' })

    // A session of before sessions had folders: the user never accepted any.
    writeFileSync(
      path.join(h.athenaDir, HPC_SAVED_SESSIONS_FILE),
      JSON.stringify({ sessions: [{ workingDirectory: h.project }], v: 1 })
    )
    expect(await app.submit(token)).toEqual({ status: 'no_folder' })
    expect(submissions(h)).toEqual([])

    // A write folder of another session holds it: that session, and the job starts in its working directory, since
    // an older Athena did not keep the job's folder.
    saved(h, { workingDirectory: other, writeFolders: [h.project] })
    expect(await app.submit(token)).toMatchObject({ status: 'submitted' })
    expect(realpathSync(submissions(h)[0]!.folder)).toBe(realpathSync(other))
  }, 60_000)

  test('a session whose folder is a link to where the script is', async () => {
    const h = await node()
    const link = path.join(h.home, 'cluster', 'projects', 'link')

    script(h)
    kept(h, '900')
    symlinkSync(h.project, link)
    saved(h, { workingDirectory: link })

    const app = await main(h)

    expect(await app.submit(app.runs()[0]!.token)).toMatchObject({ status: 'submitted' })
  }, 60_000)

  test('a folder denied since, a setup main refuses, and one that fails', async () => {
    const { app, file, h, token } = await stopped()

    app.deny(realpathSync(h.project))
    expect(await app.submit(token)).toEqual({ problem: 'denied_path', script: file, status: 'script_refused' })
    app.deny('/nowhere')

    saved(h, { environmentSetup: 'sbatch other.sh' })
    expect(await app.submit(token)).toEqual({
      problems: { environmentSetup: 'not_allowed' },
      status: 'session_refused'
    })

    saved(h, { environmentSetup: 'echo no such module; false' })
    expect(await app.submit(token)).toEqual({
      exit_code: 1,
      output: 'no such module\n',
      status: 'session_setup_failed'
    })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('values main does not take, and requests that name more than a run', async () => {
    const { app, h, token } = await stopped()

    expect(await app.submit(token, { memory: 'lots', time: '' })).toEqual({
      problems: { memory: 'invalid', time: 'required' },
      status: 'invalid'
    })
    expect(await app.submit('0'.repeat(16))).toEqual({ status: 'unknown_run' })

    for (const more of [{ script: '/etc/passwd' }, { folder: '/' }, { values: { command: 'id' } }, { values: null }, { item: '' }, { previous: '900' }]) {
      expect(await app.submit(token, {}, more), JSON.stringify(more)).toEqual({ status: 'bad_request' })
    }

    for (const payload of [null, {}, { token: 900 }, { id: '900' }, { path: '/etc/passwd', token }]) {
      expect(await app.cancel(payload)).toEqual({ status: 'bad_request' })
      expect(await app.log(payload)).toEqual({ status: 'bad_request' })
    }

    expect(await app.log({ token: '0'.repeat(16) })).toEqual({ status: 'unknown_run' })
    expect(submissions(h)).toEqual([])
  }, 60_000)

  test('local scratch while row F23 is off', async () => {
    const { app, token } = await stopped({ features: { F23: 'off' } })

    expect(await app.submit(token, { scratch: '10G' })).toEqual({ status: 'scratch_unavailable' })
  }, 60_000)

  test('a field the user emptied is not filled in from the session', async () => {
    const { app, h, token } = await stopped()

    expect(await app.submit(token, { account: null })).toMatchObject({ status: 'submitted' })
    expect(submissions(h)[0]!.args.filter(arg => arg.startsWith('--account'))).toEqual([])
  }, 60_000)
})

describe.skipIf(!posix)('the record, and row F39', () => {
  test('the jobs of before are taken over once; an ended run is dropped after 90 days, an active one never', async () => {
    const h = await node()
    const at = (days: number) => new Date(Date.now() - days * DAY).toISOString()
    const ended = (days: number) => ({ at: at(days), exitCode: '0:0', state: 'COMPLETED' })

    kept(h, '900', { ended: undefined, submittedAt: at(2) })
    kept(h, '901', { ended: ended(1), submittedAt: at(1) })
    kept(h, '902', { ended: ended(91), submittedAt: at(92) })

    const old = { ...runLike('a'.repeat(16), '800'), end: ended(91), state: 'ended' }
    const active = { ...runLike('b'.repeat(16), '801'), intendedAt: at(200), submittedAt: at(200) }

    writeFileSync(path.join(h.athenaDir, PROJECT_RUNS_FILE), JSON.stringify({ runs: [old, active, { token: 'x' }], v: 1 }))

    const app = await main(h)

    expect(app.runs().map(run => [run.jobId, run.origin, run.state])).toEqual([
      ['901', 'chat', 'ended'],
      ['900', 'chat', 'submitted'],
      ['801', 'chat', 'submitted']
    ])
    expect(readProjectRuns(h.athenaDir)[0]).toMatchObject({ folder: null, session: 'chat-1' })

    // Again, at the next change of the config: nothing is new, nothing is written.
    const before = readFileSync(path.join(h.athenaDir, PROJECT_RUNS_FILE), 'utf8')

    app.rows({ F39: 'on' })
    expect(readFileSync(path.join(h.athenaDir, PROJECT_RUNS_FILE), 'utf8')).toBe(before)
    expect(app.changes()).toBe(1)
    // Written whole and renamed: no half file is left.
    expect(readdirSync(h.athenaDir).filter(name => name.endsWith('.tmp'))).toEqual([])
  }, 60_000)

  test('a missing or broken file is no runs', async () => {
    const h = await node()

    expect(readProjectRuns(h.athenaDir)).toEqual([])

    for (const text of ['', '{"v":1,"runs"', '{"v":2,"runs":[]}', '[]', 'null']) {
      writeFileSync(path.join(h.athenaDir, PROJECT_RUNS_FILE), text)
      expect(readProjectRuns(h.athenaDir), text).toEqual([])
    }
  })

  test('with the row off no channel answers, no file is written and hpc_submit is as before; on, it catches up', async () => {
    const { app, h } = await stopped({ features: { F39: 'off' } })
    const file = path.join(h.athenaDir, PROJECT_RUNS_FILE)

    for (const channel of [PROJECT_RUN_CHANNELS.submit, PROJECT_RUN_CHANNELS.cancel, PROJECT_RUN_CHANNELS.log, PROJECT_RUN_CHANNELS.runs]) {
      expect(() => app.invoke(channel, {}), channel).toThrow(channel)
    }

    await app.chat('chat-1')
    await app.chatJob('chat-1', 'job.sh')
    end(h, '1001', 'TIMEOUT')
    await vi.waitFor(() => expect(readHpcKeptJobs(h.athenaDir)[0]!.ended?.state).toBe('TIMEOUT'), { timeout: 15_000 })

    expect(existsSync(file)).toBe(false)
    expect(existsSync(path.join(h.athenaDir, HPC_JOBS_FILE))).toBe(true)
    expect(app.changes()).toBe(0)

    app.rows({ F39: 'on' })
    expect(app.runs().map(run => [run.jobId, run.end?.state])).toEqual([
      ['1001', 'TIMEOUT'],
      ['900', 'OUT_OF_MEMORY']
    ])
  }, 60_000)

  test('only the main frame of an app window asks; with row F19 off the runs are listed and nothing reaches the cluster', async () => {
    const { app, h, token } = await stopped()
    const { webContents } = app.window.allWindows()[0]!
    const mainFrame = (webContents as unknown as { mainFrame: unknown }).mainFrame

    for (const event of [
      { sender: webContents, senderFrame: { name: 'a frame in the page' } },
      { sender: { mainFrame }, senderFrame: mainFrame }
    ]) {
      for (const channel of [PROJECT_RUN_CHANNELS.submit, PROJECT_RUN_CHANNELS.cancel, PROJECT_RUN_CHANNELS.log, PROJECT_RUN_CHANNELS.runs]) {
        expect(() => app.invoke(channel, { token }, event)).toThrow(channel)
      }
    }

    app.rows({ F19: 'off' })
    expect(app.runs()).toHaveLength(1)

    for (const act of [() => app.submit(token), () => app.cancel({ token }), () => app.log({ token })]) {
      expect(act).toThrow()
    }

    expect(h.node.commands).toEqual([])
  }, 60_000)
})

/** A run as the file holds one. */
function runLike(token: string, jobId: string): ProjectRun {
  const now = new Date().toISOString()

  return {
    asked: true,
    end: null,
    folder: null,
    intendedAt: now,
    item: null,
    jobId,
    origin: 'chat',
    output: null,
    place: 'hpc',
    previous: null,
    project: null,
    script: '/project/job.sh',
    scriptSha256: null,
    session: 'chat-1',
    slice: null,
    state: 'submitted',
    submittedAt: now,
    token,
    usage: null,
    values: {}
  }
}
