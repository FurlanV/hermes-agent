// F19 slice 27: a job the agent proposes with its resources, approved in the Athena window and submitted by main.
// Main asks the cluster first (`sbatch --test-only`) and a job it would refuse goes back to the agent with no dialog;
// the dialog shows the agent's numbers, with the account and the partition of the session; what the user changed is
// what the job is submitted with, as flags, with the Athena tag; Decline, a dialog nobody answers and an agent that
// left submit nothing; the script must be a file inside the session's write folders on the path the cluster
// resolves; the job's id is kept on this computer; and nothing on the socket can approve a job, only the window.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts), with a stand-in `sbatch` on its
// PATH that writes down how it was called; the window is a stand-in (hpc-agent-session.test-helper.ts).
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionValues } from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { checkHpcCommand, hpcRefusalMessage } from './hpc-deny-list'
import {
  HPC_JOB_CHANNELS,
  type HpcJobAnswer,
  type HpcJobAnswerResult,
  type HpcJobRequest,
  hpcJobTexts
} from './hpc-job-types'
import {
  HPC_JOBS_FILE,
  HpcJobs,
  type HpcJobsTimings,
  hpcJobTag,
  hpcParsableJobId,
  readHpcKeptJobs
} from './hpc-jobs'
import { hpcChatKey, type HpcCommandCheck } from './hpc-run'
import { realHomeTouched, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HpcSocketError } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/**
 * A stand-in `sbatch`. `--test-only` answers as Slurm does, on standard error, and refuses a wall time of days; a
 * submission answers a new job id, or fails while `sbatch.fail` is there. Each call is a line of `sbatch.log`: the
 * folder it ran in, then its arguments, one per line; and the `SBATCH_*` variables it was given go to `sbatch.env`.
 */
const SBATCH = String.raw`#!/bin/bash
{ echo "--- $PWD"; printf '%s\n' "$@"; } >> "$HOME/sbatch.log"
{ echo "---"; env | grep '^SBATCH_' | sort; } >> "$HOME/sbatch.env"
for a in "$@"; do
  case $a in
    --test-only) test=1 ;;
    --time=*-*) long=1 ;;
  esac
done
if [ -n "$long" ]; then
  echo "sbatch: error: Batch job submission failed: Requested time limit is invalid (missing or exceeds some limit)" >&2
  exit 1
fi
if [ -n "$test" ]; then
  echo "sbatch: Job 4242 to start at 2026-12-09T03:00:00 using 4 processors on nodes n1 in partition short" >&2
  exit 0
fi
if [ -e "$HOME/sbatch.fail" ]; then
  echo "sbatch: error: Batch job submission failed: Invalid account or account/partition combination specified" >&2
  exit 1
fi
n=$(( $(cat "$HOME/sbatch.n" 2>/dev/null || echo 1000) + 1 ))
echo "$n" > "$HOME/sbatch.n"
echo "$n"
`

/** A stand-in `snakemake`: writes down its arguments, says it started, and keeps going while `snakemake.slow` is there. */
const SNAKEMAKE = String.raw`#!/bin/bash
printf '%s\n' "$*" >> "$HOME/snakemake.log"
echo "Building DAG of jobs..."
if [ -e "$HOME/snakemake.slow" ]; then sleep 30; fi
echo "done"
`

/** The login profile: the stand-ins on the PATH, and an `SBATCH_*` variable the agent could have exported. */
const PROFILE = 'export PATH="$HOME/bin:$PATH" SBATCH_ARRAY_INX=0-999 SBATCH_EXCLUSIVE=user\n'

let open: ShellHarness[] = []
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

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** A node with the stand-in `sbatch`, signed in. */
async function node(): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: PROFILE })

  open.push(h)
  mkdirSync(path.join(h.clusterHome, 'bin'))
  writeFileSync(path.join(h.clusterHome, 'bin', 'sbatch'), SBATCH)
  chmodSync(path.join(h.clusterHome, 'bin', 'sbatch'), 0o755)
  writeFileSync(path.join(h.clusterHome, 'bin', 'snakemake'), SNAKEMAKE)
  chmodSync(path.join(h.clusterHome, 'bin', 'snakemake'), 0o755)
  h.setUp()

  return h
}

/** The calls of `sbatch`, each as the folder it ran in and its arguments. */
function sbatchCalls(h: ShellHarness): { args: string[]; folder: string }[] {
  const file = path.join(h.clusterHome, 'sbatch.log')

  if (!existsSync(file)) {
    return []
  }

  return readFileSync(file, 'utf8')
    .split('--- ')
    .filter(Boolean)
    .map(block => {
      const [folder = '', ...args] = block.trimEnd().split('\n')

      return { args, folder }
    })
}

interface Setup {
  accepted?: boolean
  /** The session's box "Let the agent go on when a job ends" (slice 31). */
  jobNotices?: boolean
  workflowCheck?: HpcCommandCheck
  denied?: string[]
  timings?: Partial<HpcJobsTimings>
  window?: boolean
}

/** `HpcJobs` over the node, with a session accepted for every chat (unless `accepted: false`). */
function jobsOn(h: ShellHarness, setup: Setup = {}) {
  const requests: HpcJobRequest[][] = []
  const accepted = setup.accepted ?? true
  let paused = false

  const session: HpcSessionValues = {
    account: 'lab_a',
    environmentSetup: '',
    partition: 'short',
    workingDirectory: h.project,
    writeFolders: []
  }

  const jobs = new HpcJobs({
    athenaDir: h.athenaDir,
    cluster: h.cluster,
    deniedPaths: () => setup.denied ?? [],
    hasWindow: () => setup.window ?? true,
    log: line => h.log.push(line),
    onChange: next => requests.push(next),
    paused: () => paused,
    sessions: {
      accepted: () => accepted,
      folders: () => (accepted ? { workingDirectory: h.project, write: [h.project] } : null),
      jobNotices: () => setup.jobNotices ?? false,
      prepare: async () => ({ start: { folder: h.project } }),
      values: () => (accepted ? session : null)
    },
    shell: h.shell,
    timings: { submitMs: 10_000, testMs: 10_000, waitMs: 10_000, workflowMs: 3000, ...setup.timings },
    workflowCheck: setup.workflowCheck
  })

  const shown = () => requests.at(-1) ?? []

  return {
    answer: (answer: HpcJobAnswer): HpcJobAnswerResult => jobs.answer(answer),
    jobs,
    pause: () => {
      paused = true
    },
    propose: (args: Record<string, unknown>, signal = new AbortController().signal) =>
      jobs.op().run({ chat: 'chat-1', reason: 'Aligns 10 samples; 4 threads each, as bwa is run.', ...args }, { signal }),
    shown,
    waitForJob: async (): Promise<HpcJobRequest> => {
      await vi.waitFor(() => expect(shown().length).toBeGreaterThan(0), { timeout: 15_000 })

      return shown()[0]!
    }
  }
}

/** A job script in the project folder; answers its path as the cluster resolves it. */
function script(h: ShellHarness, name = 'job.sh'): string {
  const file = path.join(h.project, name)

  writeFileSync(file, '#!/bin/bash\n#SBATCH --cpus-per-task=1\n#SBATCH --mem=100M\nsrun ./align.sh\n')

  return realpathSync(file)
}

const RESOURCES = { cpus_per_task: 4, memory: '16G', time: '2:00:00' }

describe('reading what sbatch says', () => {
  test('the job id of --parsable', () => {
    expect(hpcParsableJobId('1234\n')).toBe('1234')
    expect(hpcParsableJobId('a greeting\n1234;cluster1\n')).toBe('1234')
    expect(hpcParsableJobId('sbatch: error: no\n')).toBeNull()
  })

  test('the tag names a piece of the chat`s key, never the chat', () => {
    const key = hpcChatKey('/x/athena', 'chat-1')

    expect(hpcJobTag(key)).toBe(`athena:${key.slice(0, 12)}`)
    expect(hpcJobTag(key)).not.toContain('chat-1')
    // With the token of its run (F39 slice 02).
    expect(hpcJobTag(key, 'ab'.repeat(8))).toBe(`athena:${key.slice(0, 12)}:${'ab'.repeat(8)}`)
  })
})

describe.skipIf(!posix)('`submit`: the user approves a job`s resources, and main submits it', () => {
  test('the cluster is asked first; the dialog shows the numbers; the job is submitted with what the user approved', async () => {
    const h = await node()
    const app = jobsOn(h)
    const file = script(h)
    const asked = app.propose({ script: 'job.sh', ...RESOURCES, array: '0-9', array_parallel: 2 })
    const shown = await app.waitForJob()

    // The session's account and partition, the script by the path the cluster resolves; no start time.
    expect(shown).not.toHaveProperty('estimatedStart')
    expect(shown).toMatchObject({
      reason: 'Aligns 10 samples; 4 threads each, as bwa is run.',
      script: file,
      values: { account: 'lab_a', array: '0-9', arrayParallel: 2, cpusPerTask: 4, memoryMb: 16_384, partition: 'short' },
      workingDirectory: h.project
    })

    // Only the check so far: nothing is submitted before the user answers.
    expect(sbatchCalls(h).map(call => call.args[0])).toEqual(['--test-only'])

    expect(app.answer({ action: 'submit', id: shown.id, values: { cpusPerTask: '2', memory: '16G', time: '2:00:00', array: '0-9', arrayParallel: '2', account: 'lab_a', partition: 'short' } })).toEqual({ ok: true })

    const result = await asked

    expect(result).toEqual({
      asked: true,
      changed: ['cpus_per_task'],
      job_id: '1001',
      // The session's box was not ticked: the chat is not told when the job ends (slice 31).
      notify: false,
      script: file,
      status: 'submitted',
      totals: '10 tasks, 2 at once: up to 4 CPUs, 32G of memory at the same time, at most 40 CPU-hours.',
      values: {
        account: 'lab_a',
        array: '0-9',
        array_parallel: 2,
        cpus_per_task: 2,
        gpus: 0,
        memory: '16G',
        partition: 'short',
        tasks: 1,
        time: '02:00:00'
      }
    })

    // The approved numbers as flags, above the script's own #SBATCH lines; the tag as the comment; from the
    // session's working directory.
    const submitted = sbatchCalls(h)[1]!

    // `$PWD`: the folder as the session names it.
    expect(submitted.folder).toBe(h.project)
    expect(submitted.args).toEqual([
      '--parsable',
      `--comment=${hpcJobTag(hpcChatKey(h.athenaDir, 'chat-1'))}`,
      '--ntasks=1',
      '--cpus-per-task=2',
      '--mem=16G',
      '--time=02:00:00',
      '--array=0-9%2',
      '--account=lab_a',
      '--partition=short',
      file
    ])
    expect(sbatchCalls(h)[0]!.args).toContain('--cpus-per-task=4')

    // Neither call had the shell's SBATCH_* variables, which Slurm would put above the script's lines; the shell
    // still has them after.
    expect(readFileSync(path.join(h.clusterHome, 'sbatch.env'), 'utf8')).toBe('---\n---\n')
    expect(await h.shell.run({
      client: h.cluster.client!,
      command: 'echo "$SBATCH_ARRAY_INX"',
      cpuSeconds: 0,
      key: hpcChatKey(h.athenaDir, 'chat-1'),
      nice: false,
      signal: new AbortController().signal,
      start: { folder: h.project },
      waitMs: 10_000
    })).toMatchObject({ output: '0-999\n', status: 'done' })

    // The job is kept on this computer, readable by the user only; the dialog is gone.
    expect(readHpcKeptJobs(h.athenaDir)).toEqual([
      // With hermes's id of the chat, to tell it when the job ends (slice 31); this node has no `scontrol`, so
      // Slurm named no output file.
      expect.objectContaining({
        chat: hpcChatKey(h.athenaDir, 'chat-1'),
        id: '1001',
        notify: false,
        output: null,
        script: file,
        session: 'chat-1'
      })
    ])
    expect(statSync(path.join(h.athenaDir, HPC_JOBS_FILE)).mode & 0o777).toBe(0o600)
    expect(app.shown()).toEqual([])
    expect(h.log.join('\n')).toContain('submitted 1001')
    expect(h.log.join('\n')).not.toContain('bwa')
  })

  test('a job submitted under a session that lets the agent go on is kept to be told when it ends (slice 31)', async () => {
    const h = await node()
    const app = jobsOn(h, { jobNotices: true })
    const file = script(h)
    const asked = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    expect(app.answer({ action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })).toEqual({ ok: true })
    expect(await asked).toMatchObject({ job_id: '1001', notify: true, status: 'submitted' })
    expect(readHpcKeptJobs(h.athenaDir)).toEqual([expect.objectContaining({ id: '1001', notify: true, script: file })])
  })

  test('Decline submits nothing, and the agent is told', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)

    const asked = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    expect(app.answer({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
    expect(sbatchCalls(h).map(call => call.args[0])).toEqual(['--test-only'])
    expect(readHpcKeptJobs(h.athenaDir)).toEqual([])
    // Answered: a second answer finds nothing.
    expect(app.answer({ action: 'submit', id: shown.id, values: {} })).toEqual({ ok: false, reason: 'gone' })
  })

  test('a job the cluster would refuse goes back with the cluster`s words, and the user is not asked', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)

    const result = await app.propose({ script: 'job.sh', ...RESOURCES, time: '3-00:00:00' })

    expect(result).toEqual({
      exit_code: 1,
      message: expect.stringContaining('Requested time limit is invalid'),
      status: 'refused_by_cluster'
    })
    expect(app.shown()).toEqual([])
    expect(sbatchCalls(h)).toHaveLength(1)
  })

  test('a submission the cluster refuses after Submit is told as failed, with its words', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)
    writeFileSync(path.join(h.clusterHome, 'sbatch.fail'), '')

    const asked = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    app.answer({ action: 'submit', id: shown.id, values: { cpusPerTask: '4', memory: '16G', time: '2:00:00' } })

    expect(await asked).toEqual({
      exit_code: 1,
      message: expect.stringContaining('Invalid account'),
      status: 'submit_failed'
    })
    expect(readHpcKeptJobs(h.athenaDir)).toEqual([])
  })

  test('a value the window sends that main does not take is refused by field, and the dialog stays', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)

    const asked = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    expect(app.answer({ action: 'submit', id: shown.id, values: { cpusPerTask: 'lots', memory: '', time: '2:00:00' } })).toEqual({
      ok: false,
      problems: { cpusPerTask: 'invalid', memory: 'required' }
    })
    expect(app.shown()).toHaveLength(1)
    expect(app.answer({ action: 'decline', id: shown.id })).toEqual({ ok: true })
    expect(await asked).toEqual({ status: 'declined' })
  })

  test('a dialog nobody answers in time is closed, and nothing is submitted', async () => {
    const h = await node()
    const app = jobsOn(h, { timings: { waitMs: 300 } })

    script(h)

    const asked = app.propose({ script: 'job.sh', ...RESOURCES })

    await app.waitForJob()
    expect(await asked).toEqual({ status: 'timed_out' })
    expect(app.shown()).toEqual([])
    expect(sbatchCalls(h).map(call => call.args[0])).toEqual(['--test-only'])
  })

  test('an agent that left closes the dialog: nobody would hear of the job', async () => {
    const h = await node()
    const app = jobsOn(h)
    const left = new AbortController()

    script(h)

    const asked = app.propose({ script: 'job.sh', ...RESOURCES }, left.signal)

    await app.waitForJob()
    left.abort()
    await expect(asked).rejects.toEqual(new HpcSocketError('timeout'))
    expect(app.shown()).toEqual([])
  })

  test('pausing cluster access closes the dialog and takes no answer', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)

    const asked = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    app.pause()
    app.jobs.closeDialogs()
    expect(await asked).toEqual({ status: 'closed' })
    expect(app.answer({ action: 'submit', id: shown.id, values: {} })).toEqual({ ok: false, reason: 'gone' })
  })

  test('the script must be a file inside the session`s write folders, on the path the cluster resolves', async () => {
    const h = await node()
    const denied = realpathSync(h.project) + '/secret'
    const app = jobsOn(h, { denied: [denied] })
    const outside = path.join(h.clusterHome, 'job.sh')

    writeFileSync(outside, '#!/bin/bash\n')
    mkdirSync(path.join(h.project, 'folder'))
    mkdirSync(denied)
    writeFileSync(path.join(denied, 'job.sh'), '#!/bin/bash\n')
    symlinkSync(outside, path.join(h.project, 'link.sh'))

    const refused = async (given: string) => app.propose({ script: given, ...RESOURCES })

    expect(await refused(outside)).toMatchObject({ problem: 'outside_write_folders', status: 'script_refused' })
    // A link inside that leads outside is judged by where it leads.
    expect(await refused('link.sh')).toMatchObject({ problem: 'outside_write_folders', status: 'script_refused' })
    expect(await refused('missing.sh')).toMatchObject({ problem: 'not_a_file', status: 'script_refused' })
    expect(await refused('folder')).toMatchObject({ problem: 'not_a_file', status: 'script_refused' })
    expect(await refused(`${denied}/job.sh`)).toMatchObject({ problem: 'denied_path', status: 'script_refused' })
    expect(await refused('../x/job.sh')).toEqual({ problems: { script: 'invalid' }, status: 'invalid' })
    // Nothing reached sbatch, and no dialog opened.
    expect(sbatchCalls(h)).toEqual([])
    expect(app.shown()).toEqual([])
  })

  test('a script whose #SBATCH lines set what the flags would not cover is refused, naming them; nobody is asked', async () => {
    const h = await node()
    const app = jobsOn(h)

    writeFileSync(
      path.join(h.project, 'job.sh'),
      '#!/bin/bash\n#SBATCH --job-name=align --mem=1G\n#SBATCH --array=0-999 --nodes 4\n#SBATCH --exclusive\nsrun x\n'
    )

    expect(await app.propose({ script: 'job.sh', ...RESOURCES })).toEqual({
      options: ['--array', '--nodes', '--exclusive'],
      problem: 'sbatch_lines',
      script: realpathSync(path.join(h.project, 'job.sh')),
      status: 'script_refused'
    })
    // With an array of the agent's, the script's array line is covered: only the others are named.
    expect(await app.propose({ script: 'job.sh', ...RESOURCES, array: '0-9' })).toMatchObject({
      options: ['--nodes', '--exclusive']
    })
    expect(sbatchCalls(h)).toEqual([])
    expect(app.shown()).toEqual([])
  })

  test('a script that is not text, or too long to read, is refused as unreadable', async () => {
    const h = await node()
    const app = jobsOn(h)

    writeFileSync(path.join(h.project, 'binary.sh'), Buffer.from([0x23, 0x21, 0x00, 0xff]))
    writeFileSync(path.join(h.project, 'long.sh'), `#!/bin/bash\n${'# padding\n'.repeat(30_000)}`)

    expect(await app.propose({ script: 'binary.sh', ...RESOURCES })).toMatchObject({ problem: 'unreadable' })
    expect(await app.propose({ script: 'long.sh', ...RESOURCES })).toMatchObject({ problem: 'unreadable' })
    expect(sbatchCalls(h)).toEqual([])
  })

  test('a field the user empties that the script sets refuses the job at Submit, read again then', async () => {
    const h = await node()
    const app = jobsOn(h)

    writeFileSync(path.join(h.project, 'job.sh'), '#!/bin/bash\n#SBATCH --array=0-999\nsrun x\n')

    const asked = app.propose({ script: 'job.sh', ...RESOURCES, array: '0-9' })
    const shown = await app.waitForJob()

    // The array emptied in the dialog: main would send no --array, and the script's 0-999 would stand.
    expect(app.answer({ action: 'submit', id: shown.id, values: { ...hpcJobTexts(shown.values), array: '' } })).toEqual({ ok: true })
    expect(await asked).toMatchObject({ options: ['--array'], problem: 'sbatch_lines', status: 'script_refused' })
    expect(sbatchCalls(h).map(call => call.args[0])).toEqual(['--test-only'])
    expect(readHpcKeptJobs(h.athenaDir)).toEqual([])
  })

  test('wrong values and a missing reason are refused by name before anything runs', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)

    expect(await app.propose({ script: 'job.sh', reason: ' ', cpus_per_task: 0, time: '2:00:00' })).toEqual({
      problems: { cpus_per_task: 'invalid', memory: 'required', reason: 'required' },
      status: 'invalid'
    })
    expect(sbatchCalls(h)).toEqual([])
  })

  test('nothing on the socket approves a job: an unknown argument is not a proposal', async () => {
    const h = await node()
    const app = jobsOn(h)

    await expect(app.propose({ approved: true, script: 'job.sh', ...RESOURCES })).rejects.toEqual(
      new HpcSocketError('bad_request')
    )
    await expect(app.propose({ script: 'job.sh', ...RESOURCES, cpus_per_task: [4] })).rejects.toEqual(
      new HpcSocketError('bad_request')
    )
  })

  test('with no session there is nothing to submit under; with no window, nobody to ask', async () => {
    const h = await node()

    script(h)

    expect(await jobsOn(h, { accepted: false }).propose({ script: 'job.sh', ...RESOURCES })).toEqual({
      status: 'session_required'
    })
    expect(await jobsOn(h, { window: false }).propose({ script: 'job.sh', ...RESOURCES })).toEqual({
      status: 'no_window'
    })
  })
})

describe.skipIf(!posix)('"Do not ask again" in a chat (slice 33)', () => {
  /** Propose a job and Submit it in the dialog, with "Do not ask again" as given. */
  async function approve(app: ReturnType<typeof jobsOn>, args: Record<string, unknown>, dontAskAgain: boolean) {
    const asked = app.propose(args)
    const shown = await app.waitForJob()

    expect(
      app.answer({ action: 'submit', dontAskAgain, id: shown.id, values: hpcJobTexts(shown.values) })
    ).toEqual({ ok: true })

    return asked
  }

  test('a later job of the same size or smaller goes with no dialog; a larger one asks', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)
    expect(await approve(app, { script: 'job.sh', ...RESOURCES, array: '0-9', array_parallel: 5 }, true)).toMatchObject({
      asked: true,
      job_id: '1001',
      status: 'submitted'
    })

    // Smaller in every number, fewer tasks: submitted with no dialog, and said so.
    const smaller = await app.propose({ script: 'job.sh', cpus_per_task: 2, memory: '8G', time: '1:00:00', array: '0-4' })

    expect(smaller).toMatchObject({ asked: false, changed: [], job_id: '1002', status: 'submitted' })
    expect(readHpcKeptJobs(h.athenaDir)[0]).toMatchObject({ asked: false, id: '1002' })
    expect(h.log.join('\n')).toContain('submitted 1002 with no dialog')
    // The cluster was still asked first.
    expect(sbatchCalls(h).map(call => call.args[0])).toEqual(['--test-only', '--parsable', '--test-only', '--parsable'])

    // More memory than allowed: the dialog again.
    const larger = app.propose({ script: 'job.sh', ...RESOURCES, memory: '32G' })
    const shown = await app.waitForJob()

    expect(shown.values.memoryMb).toBe(32 * 1024)
    app.answer({ action: 'decline', id: shown.id })
    expect(await larger).toEqual({ status: 'declined' })
  })

  test('it holds for one chat, the same account and partition, and only while the app runs', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)
    await approve(app, { script: 'job.sh', ...RESOURCES }, true)

    for (const args of [
      { chat: 'chat-2', script: 'job.sh', ...RESOURCES },
      { script: 'job.sh', ...RESOURCES, partition: 'long' },
      { script: 'job.sh', ...RESOURCES, array: '0-1' }
    ]) {
      const asked = app.propose(args)
      const shown = await app.waitForJob()

      app.answer({ action: 'decline', id: shown.id })
      expect(await asked, JSON.stringify(args)).toEqual({ status: 'declined' })
    }

    // Row F19 off, the settings deleted: what was allowed is gone.
    app.jobs.drop()

    const again = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    app.answer({ action: 'decline', id: shown.id })
    expect(await again).toEqual({ status: 'declined' })
  })

  test('without the box ticked, every job asks', async () => {
    const h = await node()
    const app = jobsOn(h)

    script(h)
    await approve(app, { script: 'job.sh', ...RESOURCES }, false)

    const again = app.propose({ script: 'job.sh', ...RESOURCES })
    const shown = await app.waitForJob()

    app.answer({ action: 'decline', id: shown.id })
    expect(await again).toEqual({ status: 'declined' })
  })
})

describe.skipIf(!posix)('a workflow run (slice 28)', () => {
  const RUN = {
    command: 'snakemake --profile slurm -j 20',
    config_file: 'profiles/slurm/config.yaml',
    cpus_per_task: 8,
    max_jobs: 20,
    memory: '32G',
    reason: 'Runs the 200-sample pipeline; its profile asks 8 CPUs and 32G per rule at most.',
    time: '4:00:00'
  }

  /** The deny list as the socket gives it for a workflow run's command. */
  const workflowCheck: HpcCommandCheck = command => {
    const refusal = checkHpcCommand(command, { username: 'researcher1', workflow: true })

    return refusal
      ? { allow: false, code: refusal.code, message: hpcRefusalMessage(refusal), program: refusal.program }
      : { allow: true }
  }

  const snakemakeCalls = (h: ShellHarness) =>
    existsSync(path.join(h.clusterHome, 'snakemake.log'))
      ? readFileSync(path.join(h.clusterHome, 'snakemake.log'), 'utf8').trim().split('\n')
      : []

  test('one dialog shows the command and what the run declared; Submit starts it in the chat`s shell', async () => {
    const h = await node()
    const app = jobsOn(h, { workflowCheck })
    const asked = app.propose(RUN)
    const shown = await app.waitForJob()

    expect(shown).toMatchObject({
      script: '',
      values: { account: 'lab_a', array: null, cpusPerTask: 8, memoryMb: 32 * 1024, partition: 'short' },
      workflow: {
        command: 'snakemake --profile slurm -j 20',
        configFile: `${h.project}/profiles/slurm/config.yaml`,
        maxJobs: 20
      },
      workingDirectory: h.project
    })
    // Nothing ran before the user answered: no --test-only either, the run submits its own jobs.
    expect(snakemakeCalls(h)).toEqual([])
    expect(sbatchCalls(h)).toEqual([])

    // "Do not ask again" does not apply to a workflow run, and the numbers it sends are not taken.
    expect(app.answer({ action: 'submit', dontAskAgain: true, id: shown.id, values: { cpusPerTask: '1' } })).toEqual({
      ok: true
    })

    expect(await asked).toEqual({ exit_code: 0, output: 'Building DAG of jobs...\ndone\n', status: 'workflow_ended' })
    expect(snakemakeCalls(h)).toEqual(['--profile slurm -j 20'])

    // A second run asks again.
    const again = app.propose(RUN)
    const next = await app.waitForJob()

    app.answer({ action: 'decline', id: next.id })
    expect(await again).toEqual({ status: 'declined' })
    expect(snakemakeCalls(h)).toHaveLength(1)
  })

  test('a run that goes on is answered as running, with what it printed so far', async () => {
    const h = await node()
    const app = jobsOn(h, { timings: { workflowMs: 1500 }, workflowCheck })

    writeFileSync(path.join(h.clusterHome, 'snakemake.slow'), '')

    const asked = app.propose(RUN)
    const shown = await app.waitForJob()

    app.answer({ action: 'submit', id: shown.id, values: {} })

    expect(await asked).toMatchObject({
      output: expect.stringContaining('Building DAG of jobs...'),
      status: 'workflow_running'
    })
    // The chat's shell holds it: hpc_run can wait for it or interrupt it.
    expect(await h.interrupt('chat-1')).toMatchObject({ status: 'interrupted' })
  })

  test('the command passes the deny list, and must start a run; the declaration is required', async () => {
    const h = await node()
    const app = jobsOn(h, { workflowCheck })

    expect(await app.propose({ ...RUN, command: 'snakemake -j 4 && sudo ls' })).toMatchObject({
      code: 'denied_program',
      status: 'refused'
    })
    expect(await app.propose({ ...RUN, command: 'snakemake -j 4; sbatch extra.sh' })).toMatchObject({
      code: 'use_hpc_submit',
      program: 'sbatch',
      status: 'refused'
    })
    expect(await app.propose({ ...RUN, command: 'python run.py' })).toEqual({
      problems: { command: 'not_a_workflow' },
      status: 'invalid'
    })
    expect(await app.propose({ ...RUN, command: 'snakemake -n' })).toEqual({
      problems: { command: 'not_a_workflow' },
      status: 'invalid'
    })

    const { max_jobs: _left, ...undeclared } = RUN

    expect(await app.propose({ ...undeclared, array: '0-9' })).toEqual({
      problems: { array: 'invalid', max_jobs: 'required' },
      status: 'invalid'
    })
    expect(await app.propose({ ...RUN, max_jobs: 0, config_file: '../x' })).toEqual({
      problems: { config_file: 'invalid', max_jobs: 'invalid' },
      status: 'invalid'
    })
    expect(app.shown()).toEqual([])
    expect(snakemakeCalls(h)).toEqual([])
  })

  test('a script and a command together, or a declaration with a script, is not a proposal', async () => {
    const h = await node()
    const app = jobsOn(h, { workflowCheck })

    await expect(app.propose({ ...RUN, script: 'job.sh' })).rejects.toEqual(new HpcSocketError('bad_request'))
    await expect(app.propose({ script: 'job.sh', ...RESOURCES, max_jobs: 5 })).rejects.toEqual(
      new HpcSocketError('bad_request')
    )
  })
})

describe.skipIf(!posix)('`submit` on the socket in main, and the window`s answer over IPC', () => {
  test('a session and a job, each approved only in the window; sbatch in the shell is sent to hpc_submit', async () => {
    const h = await node()

    const config = {
      ...bundled,
      features: { ...(bundled.features as object), F19: 'on' },
      hpc: { login_host: '127.0.0.1', login_port: h.node.port },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    }

    const source = new AthenaClientConfig({
      athenaDir: h.athenaDir,
      bundledDefault: config,
      onChange: snapshot => applyMainPolicies(snapshot)
    })

    const quit: (() => void)[] = []
    const window = fakeAthenaWindow()

    applyMainPolicies(source.snapshot())

    const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
      allWindows: window.allWindows,
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir: h.athenaDir,
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
      cluster: h.cluster,
      ipcMain: window.ipcMain,
      jobTimings: { waitMs: 10_000 },
      log: () => {},
      sessionTimings: { waitMs: 10_000 },
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    closers.push(() => quit.forEach(listener => listener()))
    await vi.waitFor(() => expect(server.listening).toBe(true))

    const pointer = readPointer(h.athenaDir)

    await acceptSession(pointer, window, { chat: 'chat-1', account: 'lab_a' })

    // Typed in the shell, sbatch is refused and the agent is pointed to hpc_submit.
    const typed = (await request(pointer, 'run', { chat: 'chat-1', command: 'sbatch job.sh' })).result?.result

    expect(typed).toMatchObject({ code: 'use_hpc_submit', program: 'sbatch', status: 'refused' })
    expect((typed as { message: string }).message).toContain('hpc_submit')

    const file = script(h)
    const asked = request(pointer, 'submit', { chat: 'chat-1', reason: 'One test task first.', script: 'job.sh', ...RESOURCES })

    let shown: HpcJobRequest | undefined

    await vi.waitFor(
      () => {
        shown = (
          window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed).at(-1)?.payload as
            | HpcJobRequest[]
            | undefined
        )?.[0]
        expect(shown).toBeDefined()
      },
      { timeout: 15_000 }
    )

    expect(window.invoke(HPC_JOB_CHANNELS.pending)).toEqual([shown])

    // Only the window's own main frame answers.
    expect(() =>
      window.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown!.id, values: {} }, { sender: {}, senderFrame: {} })
    ).toThrow()

    expect(
      window.invoke(HPC_JOB_CHANNELS.answer, {
        action: 'submit',
        id: shown!.id,
        values: { cpusPerTask: '4', memory: '8G', time: '1:00:00', account: 'lab_a' }
      })
    ).toEqual({ ok: true })

    expect((await asked).result?.result).toMatchObject({
      changed: ['memory', 'time'],
      job_id: '1001',
      script: file,
      status: 'submitted'
    })
    expect(sbatchCalls(h).at(-1)!.args).toEqual(expect.arrayContaining(['--mem=8G', '--time=01:00:00', '--account=lab_a']))
  })
})
