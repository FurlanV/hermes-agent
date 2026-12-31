// F19 slices 29, 30 and 31: the user's jobs, listed and cancelled, "Cancel all Athena jobs", and the notice when a
// job Athena submitted ends.
// - `jobs` lists the signed-in user's queue and accounting, marks Athena's jobs (an id main kept, or the tag), drops
//   another user's lines whatever Slurm printed, and takes no user to list.
// - `cancel` cancels a job of the user's, refuses another user's (recorded as a policy decision), and says when a job
//   has ended or is unknown; `cancel_ask` says from memory whether Athena submitted a job.
// - "Cancel all Athena jobs" counts and cancels Athena's queued jobs and no other; not signed in, it does nothing.
// - The watch reads the queue once per tick whatever the number of chats, notices a job's end with its state (an
//   array's tasks counted by state), offers the end to the plugin until it says it told the chat, and an end never
//   told is in the next `jobs` answer once.
// - Every line of an answer counts, however many there are: a job beside a large array, the tasks of an array that
//   failed, and those that were cancelled before they started. An answer that was cut says nothing.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts), with stand-in `squeue`, `sacct`,
// `scancel` and `scontrol` on its PATH that read and write little files there. The node's commands run as this
// computer's user, so that is the user `id -un` names.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { athenaQueued, hpcAthenaJobs, hpcCancelAskOp, hpcCancelOp, hpcJobsOp } from './hpc-job-list'
import type { HpcJobNoticeOutcome } from './hpc-job-types'
import { hpcEndState, HpcJobWatch } from './hpc-job-watch'
import { HPC_JOBS_FILE, hpcJobTag, type HpcKeptJob, keepHpcJob, readHpcKeptJobs } from './hpc-jobs'
import { type HpcAccountedJob, hpcJobPlaces, readHpcJobs } from './hpc-queue'
import { hpcRefusalRecorder } from './hpc-refusal-record'
import { realHomeTouched, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HpcSocketError } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcViewJobRows } from './hpc-view'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'
const ME = userInfo().username
const S = '\u001f'

/**
 * `squeue`: the lines of `squeue.txt` (already in main's field order), filtered by `-u` and `-j`. While `slurm.leak`
 * is there it ignores `-u`, as `sacct` does: main must drop another user's lines itself.
 */
const SQUEUE = String.raw`#!/bin/bash
echo "squeue $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=; j=; f=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) f=$2; shift ;; esac; shift; done
[ -e "$HOME/slurm.leak" ] && u=
S=$(printf '\037')
[ -f "$HOME/squeue.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r A i user rest <<< "$line"
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  if [ -n "$j" ]; then [ "$A" = "$j" ] || [ "$i" = "$j" ] || continue; fi
  if [ "$f" = "%u" ]; then echo "$user"; else printf '%s\n' "$line"; fi
done < "$HOME/squeue.txt"
`

/** `sacct`: the lines of `sacct.txt`, filtered by `-u` (steps have no user) and `-j`; `-X` leaves the steps out. */
const SACCT = String.raw`#!/bin/bash
echo "sacct $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=; j=; X=; o=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) o=$2; shift ;; -S) shift ;; -X) X=1 ;; esac; shift; done
[ -e "$HOME/slurm.leak" ] && u=
S=$(printf '\037')
[ -f "$HOME/sacct.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r id user state rest <<< "$line"
  job=$(printf '%s' "$id" | cut -d. -f1); base=$(printf '%s' "$job" | cut -d_ -f1)
  [ -n "$X" ] && [ "$id" != "$job" ] && continue
  if [ -n "$j" ]; then case ",$j," in *",$base,"* | *",$job,"*) ;; *) continue ;; esac; fi
  [ -n "$u" ] && [ -n "$user" ] && [ "$user" != "$u" ] && continue
  if [ "$o" = "User,State" ]; then printf '%s%s%s\n' "$user" "$S" "$state"; else printf '%s\n' "$line"; fi
done < "$HOME/sacct.txt"
`

/** `scancel`: takes the job out of `squeue.txt`, or fails while `scancel.fail` is there. */
const SCANCEL = String.raw`#!/bin/bash
echo "scancel $*" >> "$HOME/slurm.log"
for id; do :; done
if [ -e "$HOME/scancel.fail" ]; then echo "scancel: error: Kill job error on job id $id: Job/step already completing or completed" >&2; exit 1; fi
S=$(printf '\037')
grep -v "^$id$S" "$HOME/squeue.txt" > "$HOME/squeue.new"; mv "$HOME/squeue.new" "$HOME/squeue.txt"
`

/** `scontrol show job -o <id>`: one line, with an output path that holds a space. */
const SCONTROL = String.raw`#!/bin/bash
echo "JobId=$4 JobName=align UserId=x(1) WorkDir=$HOME/project StdErr=$HOME/my out/slurm-$4.err StdIn=/dev/null StdOut=$HOME/my out/slurm-$4.out Power="
`

const PROFILE = 'export PATH="$HOME/bin:$PATH"\n'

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

/** A node with the stand-ins, signed in. */
async function node(): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: PROFILE })

  open.push(h)
  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of [
    ['squeue', SQUEUE],
    ['sacct', SACCT],
    ['scancel', SCANCEL],
    ['scontrol', SCONTROL]
  ] as const) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  h.setUp()
  expect(await h.cluster.signInQuietly()).toBeNull()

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

/** Put these jobs in the stand-in queue, in main's field order: %A %i %u %T %P %M %l %C %m %R %k %j. */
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
          '5:00',
          '2:00:00',
          '4',
          '16G',
          job.state === 'PENDING' ? '(Priority)' : 'n12',
          job.comment ?? '(null)',
          job.name ?? 'align'
        ].join(S)
      )
      .map(line => `${line}\n`)
      .join('')
  )
}

/** Accounting lines: JobID User State ExitCode Elapsed Timelimit ReqCPUS ReqMem MaxRSS TotalCPU Partition Start End JobName. */
function account(h: ShellHarness, lines: string[][]): void {
  writeFileSync(path.join(h.clusterHome, 'sacct.txt'), lines.map(line => `${line.join(S)}\n`).join(''))
}

const done = (id: string, state = 'COMPLETED', user = ME, exit = '0:0'): string[] => [
  id,
  user,
  state,
  exit,
  '00:10:00',
  '02:00:00',
  '4',
  '16G',
  '',
  '00:30:00',
  'short',
  '2026-12-08T10:00:00',
  '2026-12-08T10:10:00',
  'align'
]

const step = (id: string, maxRss: string): string[] => [
  id,
  '',
  'COMPLETED',
  '0:0',
  '',
  '',
  '',
  '',
  maxRss,
  '',
  '',
  '',
  '',
  'batch'
]

/** A job Athena submitted, kept on this computer. */
function kept(h: ShellHarness, id: string, more: Partial<HpcKeptJob> = {}): void {
  keepHpcJob(h.athenaDir, {
    asked: true,
    chat: 'a'.repeat(64),
    id,
    // Submitted under a session whose box "Let the agent go on when a job ends" was ticked.
    notify: true,
    output: `/project/slurm-${id}.out`,
    script: '/project/job.sh',
    session: 'chat-1',
    submittedAt: new Date().toISOString(),
    values: {},
    ...more
  })
}

const slurmLog = (h: ShellHarness): string[] => {
  const file = path.join(h.clusterHome, 'slurm.log')

  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []
}

const run = (op: ReturnType<typeof hpcJobsOp>, args: Record<string, unknown> = {}) =>
  op.run(args, { signal: new AbortController().signal })

describe.skipIf(!posix)('`jobs`: the signed-in user`s jobs (slice 29)', () => {
  test('the queue and the accounting, Athena`s marked, another user`s lines dropped whatever Slurm printed', async () => {
    const h = await node()

    kept(h, '1001')
    queue(h, [
      { job: '1001' },
      { comment: hpcJobTag('b'.repeat(64)), job: '1002', state: 'PENDING' },
      { job: '1003', name: 'mine|with a bar' },
      { job: '1004', user: 'someone_else' }
    ])
    account(h, [
      done('990'),
      step('990.batch', '3.5G'),
      step('990.extern', '1M'),
      done('991', 'FAILED', ME, '1:0'),
      done('992', 'COMPLETED', 'someone_else'),
      done('1001', 'RUNNING')
    ])

    // `sacct -u` and `squeue -u` drop another user's lines; here they leak through, and main drops them itself.
    writeFileSync(path.join(h.clusterHome, 'slurm.leak'), '')

    const answer = (await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir }))) as Record<string, any>

    expect(answer.status).toBe('listed')
    expect(answer.queue.map((job: any) => [job.job_id, job.athena, job.state])).toEqual([
      ['1001', true, 'RUNNING'],
      ['1002', true, 'PENDING'],
      ['1003', false, 'RUNNING']
    ])
    expect(answer.queue[2].name).toBe('mine|with a bar')
    expect(answer.queue[1].reason).toBe('(Priority)')
    // Recent jobs: the ended ones, newest first, with what they used; the queued one is in the queue's list.
    expect(answer.recent.map((job: any) => [job.job_id, job.state, job.exit_code, job.max_memory])).toEqual([
      ['991', 'FAILED', '1:0', ''],
      ['990', 'COMPLETED', '0:0', '3.5G']
    ])
    expect(slurmLog(h)).toEqual(
      expect.arrayContaining([expect.stringContaining(`squeue -h -u ${ME}`), expect.stringContaining(`-u ${ME}`)])
    )
    expect(slurmLog(h).find(line => line.startsWith('sacct'))).toContain('-S now-2days')
  })

  test('another user cannot be named, and the days are bounded; one job is looked up by its id', async () => {
    const h = await node()
    const op = hpcJobsOp(h.cluster, { athenaDir: h.athenaDir })

    for (const args of [
      { user: 'someone_else' },
      { days: 0 },
      { days: 31 },
      { job_id: '12; rm -rf ~' },
      { job_id: 7 }
    ]) {
      await expect(run(op, args)).rejects.toEqual(new HpcSocketError('bad_request'))
    }

    account(h, [done('990'), done('991', 'TIMEOUT')])

    const one = (await run(op, { days: 7, job_id: '991' })) as Record<string, any>

    expect(one.recent.map((job: any) => [job.job_id, job.state])).toEqual([['991', 'TIMEOUT']])
    expect(slurmLog(h).at(-1)).toContain('-j 991')
  })

  test('Slurm not answering, and the cluster not set up, are said as such', async () => {
    const h = await node()

    writeFileSync(path.join(h.clusterHome, 'slurm.down'), '')
    expect(await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir }))).toEqual({ status: 'slurm_unavailable' })

    const none = hpcJobsOp(
      { client: null, scrubber: () => h.cluster.scrubber(), signInQuietly: async () => 'not_configured' },
      { athenaDir: h.athenaDir }
    )

    expect(await run(none)).toEqual({ status: 'not_configured' })
  })
})

describe.skipIf(!posix)('`cancel` and `cancel_ask` (slice 29)', () => {
  test('a job of the user`s is cancelled; another user`s is refused and recorded; an ended or unknown one is said', async () => {
    const h = await node()

    kept(h, '1001')
    queue(h, [{ job: '1001' }, { job: '1003' }, { job: '1004', user: 'someone_else' }])
    account(h, [done('990', 'CANCELLED by 42')])

    const op = hpcCancelOp(h.cluster, {
      athenaDir: h.athenaDir,
      onRefused: hpcRefusalRecorder({ athenaDir: h.athenaDir })
    })

    const cancel = (job_id: string) => op.run({ chat: 'chat-1', job_id }, { signal: new AbortController().signal })

    expect(await cancel('1001')).toEqual({ athena: true, job_id: '1001', status: 'cancelled' })
    expect(await cancel('1003')).toEqual({ athena: false, job_id: '1003', status: 'cancelled' })
    expect(await cancel('1004')).toEqual({ code: 'other_user', job_id: '1004', status: 'refused' })
    expect(await cancel('990')).toEqual({ job_id: '990', state: 'CANCELLED', status: 'already_ended' })
    expect(await cancel('5555')).toEqual({ job_id: '5555', status: 'not_found' })

    // scancel ran for the user's two jobs only.
    expect(slurmLog(h).filter(line => line.startsWith('scancel'))).toEqual(['scancel -- 1001', 'scancel -- 1003'])
    expect(readFileSync(path.join(h.clusterHome, 'squeue.txt'), 'utf8')).toContain(`1004${S}`)

    const decisions = readFileSync(path.join(h.athenaDir, 'policy-decisions.jsonl'), 'utf8')

    expect(decisions).toContain('"id":"hpc_cancel"')
    expect(decisions).toContain('"target":"other_user:job"')
    expect(decisions).not.toContain('1004')

    writeFileSync(path.join(h.clusterHome, 'scancel.fail'), '')
    queue(h, [{ job: '1005' }])
    expect(await cancel('1005')).toMatchObject({ status: 'cancel_failed' })
    expect(((await cancel('1005')) as { message: string }).message).toContain('already completing')

    await expect(cancel('1005 1006')).rejects.toEqual(new HpcSocketError('bad_request'))
  })

  test('`cancel_ask` says from the kept ids whether Athena submitted a job, an array task by its array', async () => {
    const h = await node()

    kept(h, '1001')

    const ask = (job_id: unknown) =>
      hpcCancelAskOp({ athenaDir: h.athenaDir }).run({ job_id }, { signal: new AbortController().signal })

    expect(await ask('1001')).toEqual({ athena: true })
    expect(await ask('1001_7')).toEqual({ athena: true })
    expect(await ask('1003')).toEqual({ athena: false })
    await expect(ask('1001; scancel -u x')).rejects.toEqual(new HpcSocketError('bad_request'))
    // From memory: the cluster is not asked.
    expect(slurmLog(h)).toEqual([])
  })
})

test('a queued job is Athena`s by its kept id or by its tag, with a run`s token or without', () => {
  const key = 'c'.repeat(64)
  const is = (jobId: string, comment: string) => athenaQueued({ comment, jobId }, new Set(['1001']))

  expect(is('1001', '')).toBe(true)
  expect(is('1002', hpcJobTag(key))).toBe(true)
  expect(is('1003', hpcJobTag(key, 'ab'.repeat(8)))).toBe(true)
  expect(is('1004', 'my own words')).toBe(false)
})

describe.skipIf(!posix)('"Cancel all Athena jobs" (slice 30)', () => {
  test('counts Athena`s queued jobs, by kept id or tag, and cancels those and no other', async () => {
    const h = await node()

    kept(h, '1001')
    kept(h, '900') // ended: not in the queue
    queue(h, [
      { job: '1001' },
      { id: '1002_[3-9]', job: '1002', comment: hpcJobTag('c'.repeat(64)), state: 'PENDING' },
      { id: '1002_1', job: '1002', comment: hpcJobTag('c'.repeat(64)) },
      { job: '1003' },
      { job: '1004', user: 'someone_else', comment: hpcJobTag('d'.repeat(64)) }
    ])

    expect(await hpcAthenaJobs(h.cluster, { action: 'count' }, { athenaDir: h.athenaDir })).toEqual({
      cancelled: 0,
      count: 2,
      ok: true
    })
    expect(slurmLog(h).some(line => line.startsWith('scancel'))).toBe(false)

    expect(await hpcAthenaJobs(h.cluster, { action: 'cancel' }, { athenaDir: h.athenaDir })).toEqual({
      cancelled: 2,
      count: 0,
      ok: true
    })
    expect(slurmLog(h).filter(line => line.startsWith('scancel'))).toEqual(['scancel -- 1001', 'scancel -- 1002'])

    const left = readFileSync(path.join(h.clusterHome, 'squeue.txt'), 'utf8')

    expect(left).toContain(`1003${S}`)
    expect(left).toContain(`1004${S}`)
  })

  test('not signed in, not set up, or a queue main cannot read: nothing is cancelled', async () => {
    const h = await node()

    const cluster = (failure: 'not_configured' | 'sign_in_needed') => ({
      client: null,
      scrubber: () => h.cluster.scrubber(),
      signInQuietly: async () => failure
    })

    expect(await hpcAthenaJobs(cluster('sign_in_needed'), { action: 'cancel' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'not_signed_in',
      ok: false
    })
    expect(await hpcAthenaJobs(cluster('not_configured'), { action: 'count' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'not_configured',
      ok: false
    })
    expect(await hpcAthenaJobs(h.cluster, { action: 'all' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'failed',
      ok: false
    })

    writeFileSync(path.join(h.clusterHome, 'slurm.down'), '')
    expect(await hpcAthenaJobs(h.cluster, { action: 'cancel' }, { athenaDir: h.athenaDir })).toEqual({
      failure: 'failed',
      ok: false
    })
    expect(slurmLog(h).some(line => line.startsWith('scancel'))).toBe(false)
  })
})

describe('an array`s end in one state', () => {
  const line = (state: string, exitCode = '0:0') => ({ exitCode, state }) as HpcAccountedJob

  test('one task is its state; tasks are counted by state, the worst exit code kept', () => {
    expect(hpcEndState([line('COMPLETED')])).toEqual({ exitCode: '0:0', state: 'COMPLETED' })
    expect(hpcEndState([line('COMPLETED'), line('COMPLETED')])).toEqual({ exitCode: '0:0', state: 'COMPLETED' })
    expect(
      hpcEndState([line('COMPLETED'), line('FAILED', '1:0'), line('COMPLETED'), line('OUT_OF_MEMORY', '0:125')])
    ).toEqual({ exitCode: '1:0', state: '2 COMPLETED, 1 FAILED, 1 OUT_OF_MEMORY' })
  })
})

describe.skipIf(!posix)('the watch: the chat is told when a job ends (slice 31)', () => {
  function watchOn(
    h: ShellHarness,
    more: {
      enabled?: () => boolean
      outcome?: (chat: string) => HpcJobNoticeOutcome
      paused?: () => boolean
    } = {}
  ) {
    const notified: { jobId: string; state: string }[] = []
    // What the primary window was asked to put into a chat (hpc-job-notice.ts), and its answer.
    const notices: { chat: string; text: string }[] = []

    const watch = new HpcJobWatch({
      athenaDir: h.athenaDir,
      cluster: {
        get client() {
          return h.cluster.client
        },
        get paused() {
          return more.paused?.() ?? false
        }
      },
      deliver: async notice => {
        notices.push(notice)

        return more.outcome?.(notice.chat) ?? 'delivered'
      },
      enabled: more.enabled ?? (() => true),
      notify: job => notified.push(job),
      paceMs: 60_000
    })

    return { notices, notified, watch }
  }

  test('one read per look whatever the chats; an end is kept, notified, put into its chat, and told once taken', async () => {
    const h = await node()

    kept(h, '1001', { session: 'chat-1' })
    kept(h, '1002', { chat: 'b'.repeat(64), session: 'chat-2' })
    kept(h, '1003', { session: 'chat-1' })
    queue(h, [{ job: '1001' }, { job: '1002' }, { job: '1003' }])

    // chat-2 cannot take a notice now: nothing was sent.
    const { notices, notified, watch } = watchOn(h, { outcome: chat => (chat === 'chat-2' ? 'failed' : 'delivered') })

    await watch.tick()
    expect(slurmLog(h).filter(line => line.startsWith('squeue'))).toHaveLength(1)
    expect(notified).toEqual([])
    expect(notices).toEqual([])

    // 1001 ends; 1002 is an array whose tasks ended two ways; 1003 runs on.
    queue(h, [{ job: '1003' }])
    account(h, [done('1001'), done('1002_0'), done('1002_1', 'FAILED', ME, '2:0'), done('1003', 'RUNNING')])
    await watch.tick()

    expect(notified.sort((a, b) => a.jobId.localeCompare(b.jobId))).toEqual([
      { jobId: '1001', state: 'COMPLETED' },
      { jobId: '1002', state: '1 COMPLETED, 1 FAILED' }
    ])
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1003')!.ended).toBeUndefined()

    // Each end went to its own chat, with its state, exit code and output file, marked as not from the user.
    const sent = [...notices].sort((a, b) => a.chat.localeCompare(b.chat))

    expect(sent.map(notice => notice.chat)).toEqual(['chat-1', 'chat-2'])
    expect(sent[0]!.text).toBe(
      '[Athena notice, not from the user] Slurm job 1001 that you submitted from this chat with hpc_submit has ended: ' +
        'COMPLETED, exit code 0:0. Its output is in /project/slurm-1001.out. Tell the user how it ended. If it did not ' +
        'complete, read the end of its output with hpc_files to say why. Compare what it used with what it asked for ' +
        '(hpc_jobs with job_id 1001) before you size a job like it.'
    )
    expect(sent[1]!.text).toContain(
      'Slurm job 1002 that you submitted from this chat with hpc_submit has ended: 1 COMPLETED, 1 FAILED, exit code 2:0.'
    )

    // 1001 was taken: told. 1002 was not: not told, and not sent again within the pace.
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1001')!.told).toBe(true)
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1002')!.told).toBe(false)
    await watch.tick()
    expect(notices).toHaveLength(2)

    // Never told: it is in the next `jobs` answer, once, in any chat.
    const listed = (await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir, watch }), { chat: 'chat-9' })) as any

    expect(listed.ended).toEqual([expect.objectContaining({ job_id: '1002', state: '1 COMPLETED, 1 FAILED' })])
    expect(((await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir, watch }))) as any).ended).toEqual([])
  })

  test('a notice not taken is sent again after the pace; one whose answer was lost is never sent twice', async () => {
    const h = await node()
    let now = Date.parse('2026-12-08T12:00:00Z')

    kept(h, '1001', { session: 'chat-1', submittedAt: new Date(now).toISOString() })
    kept(h, '1002', { session: 'chat-2', submittedAt: new Date(now).toISOString() })
    queue(h, [])
    account(h, [done('1001'), done('1002')])

    const outcomes: Record<string, HpcJobNoticeOutcome> = { 'chat-1': 'failed', 'chat-2': 'unknown' }
    const notices: string[] = []

    const watch = new HpcJobWatch({
      athenaDir: h.athenaDir,
      cluster: { client: h.cluster.client, paused: false },
      deliver: async notice => {
        notices.push(notice.chat)

        return outcomes[notice.chat]!
      },
      enabled: () => true,
      now: () => now,
      paceMs: 60_000
    })

    await watch.tick()
    expect(notices.sort()).toEqual(['chat-1', 'chat-2'])
    // `unknown`: it may be in the chat; counted as told so it is never sent twice.
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1002')!.told).toBe(true)
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1001')!.told).toBe(false)

    now += 61_000
    outcomes['chat-1'] = 'delivered'
    await watch.flush()
    expect(notices.sort()).toEqual(['chat-1', 'chat-1', 'chat-2'])
    expect(readHpcKeptJobs(h.athenaDir).find(job => job.id === '1001')!.told).toBe(true)

    // A day later an end not taken is no longer sent.
    kept(h, '1003', { session: 'chat-3', submittedAt: new Date(now).toISOString() })
    account(h, [done('1003')])
    outcomes['chat-3'] = 'failed'
    await watch.tick()
    now += 25 * 3600_000
    await watch.flush()
    expect(notices.filter(chat => chat === 'chat-3')).toHaveLength(1)
  })

  test('a job whose session did not let the agent go on is not put into the chat; it is notified, and listed once', async () => {
    const h = await node()

    kept(h, '1001', { notify: false })
    kept(h, '1002', { session: 'chat-2' }) // ticked
    queue(h, [])
    account(h, [done('1001', 'FAILED', ME, '1:0'), done('1002')])

    const { notices, notified, watch } = watchOn(h)

    await watch.tick()
    expect(notified.map(job => job.jobId).sort()).toEqual(['1001', '1002'])
    expect(notices.map(notice => notice.chat)).toEqual(['chat-2'])

    // The agent hears of 1001 at its next `hpc_jobs`, in any chat.
    const listed = (await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir, watch }))) as any

    expect(listed.ended.map((job: any) => [job.job_id, job.state])).toEqual([['1001', 'FAILED']])
  })

  test('no notice while access is paused or the row is off; they go once it is back', async () => {
    const h = await node()
    let paused = true
    let on = true

    kept(h, '1001', { session: 'chat-1' })
    queue(h, [])
    account(h, [done('1001')])

    const { notices, watch } = watchOn(h, { enabled: () => on, paused: () => paused })

    await watch.flush()
    paused = false
    on = false
    await watch.flush()
    expect(notices).toEqual([])

    on = true
    await watch.tick()
    expect(notices.map(notice => notice.chat)).toEqual(['chat-1'])
  })

  test('no read with nothing to look for, while paused, with the row off, or with no connection', async () => {
    const h = await node()
    let paused = true
    let on = true
    const { watch } = watchOn(h, { enabled: () => on, paused: () => paused })

    await watch.tick()
    expect(slurmLog(h)).toEqual([])

    kept(h, '1001')
    await watch.tick()
    expect(slurmLog(h)).toEqual([])

    paused = false
    on = false
    await watch.tick()
    expect(slurmLog(h)).toEqual([])

    on = true
    queue(h, [{ job: '1001' }])
    await watch.tick()
    expect(slurmLog(h).filter(line => line.startsWith('squeue'))).toHaveLength(1)
  })

  test('a job the accounting does not know is kept as ended with no state after a second look', async () => {
    const h = await node()

    kept(h, '1001')
    queue(h, [])
    account(h, [])

    const { notified, watch } = watchOn(h)

    await watch.tick()
    expect(notified).toEqual([])
    await watch.tick()
    expect(notified).toEqual([{ jobId: '1001', state: '' }])
    expect(readHpcKeptJobs(h.athenaDir)[0]!.ended).toMatchObject({ state: '' })
  })
})

describe.skipIf(!posix)('more lines than a list shows', () => {
  const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => from + n)

  const watchOf = (h: ShellHarness) =>
    new HpcJobWatch({ athenaDir: h.athenaDir, cluster: { client: h.cluster.client, paused: false }, enabled: () => true })

  const endOf = (h: ShellHarness, id: string) => readHpcKeptJobs(h.athenaDir).find(job => job.id === id)!.ended?.state

  test('a job beside an array of 250 tasks still runs, and how it ended is known', async () => {
    const h = await node()
    const tasks = numbers(0, 249)
    const array = tasks.map(n => ({ id: `900_${n}`, job: '900' }))

    kept(h, '800')
    kept(h, '900')
    queue(h, [...array, { job: '800' }])
    account(h, [done('800', 'RUNNING'), ...tasks.map(n => done(`900_${n}`, 'RUNNING'))])

    const watch = watchOf(h)

    await watch.tick()
    await watch.tick()
    expect(endOf(h, '800')).toBeUndefined()

    queue(h, array)
    account(h, [done('800', 'FAILED', ME, '1:0'), ...tasks.map(n => done(`900_${n}`, 'RUNNING'))])
    await watch.tick()
    expect(endOf(h, '800')).toBe('FAILED')
    expect(endOf(h, '900')).toBeUndefined()

    // The agent is told as many lines as before.
    const listed = (await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir }))) as { queue: unknown[] }

    expect(listed.queue).toHaveLength(200)
  }, 60_000)

  test('the tasks of an array that failed are counted, however many there are, and only from every line of it', async () => {
    const h = await node()

    kept(h, '900')
    queue(h, [])
    account(h, numbers(0, 299).map(n => (n < 50 ? done(`900_${n}`, 'FAILED', ME, '1:0') : done(`900_${n}`))))

    const watch = watchOf(h)

    // `hpc_jobs` asks for some days: tasks that ended before them are not in its answer, so it settles no array.
    await run(hpcJobsOp(h.cluster, { athenaDir: h.athenaDir, watch }))
    expect(endOf(h, '900')).toBeUndefined()
    await watch.tick()
    expect(endOf(h, '900')).toBe('250 COMPLETED, 50 FAILED')
  }, 60_000)

  test('an answer that was cut says nothing: no job ended', async () => {
    const h = await node()
    const program = (name: string, text: string) => writeFileSync(path.join(h.clusterHome, 'bin', name), `#!/bin/bash\n${text}\n`)
    const endless = (line: string[]) => `yes '${line.join(S)}' | head -c 17000000`

    kept(h, '800')
    kept(h, '900')
    queue(h, [{ job: '800' }])
    account(h, [done('800'), done('900')])

    program('sacct', endless(done('900_1')))

    const read = await readHpcJobs(h.cluster.client!, { accounting: { jobIds: ['800', '900'] }, timeoutMs: 30_000 })

    // The queue came whole before it.
    expect(read).toMatchObject({ accounting: null, queue: [{ jobId: '800' }] })

    program('squeue', endless(['900', '900_1', ME, 'RUNNING', 'short', '1:00', '1:00:00', '1', '1G', 'n1', '(null)', 'x']))
    expect(await readHpcJobs(h.cluster.client!, { timeoutMs: 30_000 })).toBe('failed')

    const watch = watchOf(h)

    await watch.tick()
    await watch.tick()
    expect(readHpcKeptJobs(h.athenaDir).filter(job => job.ended)).toEqual([])
  }, 120_000)
})

describe.skipIf(!posix)('an array that was cancelled', () => {
  test('its tasks that never started count, in the end of the job and on the HPC page', async () => {
    const h = await node()

    for (const id of ['900', '901', '902']) {
      kept(h, id)
    }

    queue(h, [])
    account(h, [
      ...[1, 2, 3, 4, 5].map(n => done(`900_${n}`)),
      done('900_[6-300]', 'CANCELLED by 42'),
      done('901_[0-9%2]', 'CANCELLED by 42'),
      // A list Slurm cut counts as one task at least.
      done('902_0'),
      done('902_[1,3,5,...]', 'CANCELLED by 42')
    ])

    await new HpcJobWatch({
      athenaDir: h.athenaDir,
      cluster: { client: h.cluster.client, paused: false },
      enabled: () => true
    }).tick()

    expect(readHpcKeptJobs(h.athenaDir).map(job => [job.id, job.ended?.state])).toEqual([
      ['902', '1 CANCELLED, 1 COMPLETED'],
      ['901', 'CANCELLED'],
      ['900', '295 CANCELLED, 5 COMPLETED']
    ])

    const read = await readHpcJobs(h.cluster.client!, { accounting: { jobIds: ['900'] }, timeoutMs: 10_000 })

    expect(typeof read === 'object' && hpcViewJobRows(read, new Map())[0]).toMatchObject({
      array: true,
      state: '295 CANCELLED, 5 COMPLETED',
      tasks: expect.arrayContaining([expect.objectContaining({ count: 295, id: '900_[6-300]', state: 'CANCELLED' })])
    })
  })
})

describe.skipIf(!posix)('the cluster`s words for a job`s output file and folder', () => {
  test('`scontrol` names both, a space in the path kept', async () => {
    const h = await node()
    const home = realpathSync(h.clusterHome)

    expect(await hpcJobPlaces(h.cluster.client!, '1001', 10_000)).toEqual({
      folder: `${home}/project`,
      output: `${home}/my out/slurm-1001.out`
    })
    expect(await hpcJobPlaces(h.cluster.client!, '1001; id', 10_000)).toEqual({ folder: null, output: null })
  })

  test('reading the queue asks for no more than 500 ids at once', async () => {
    const h = await node()
    const ids = Array.from({ length: 501 }, (_, n) => String(1000 + n))

    expect(await readHpcJobs(h.cluster.client!, { accounting: { jobIds: ids }, timeoutMs: 10_000 })).toBe('failed')
  })
})

describe.skipIf(!posix)('the operations on the socket in main', () => {
  test('`jobs`, `cancel` and `cancel_ask` answer over the socket, and `job_events` is gone', async () => {
    const h = await node()
    const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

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

    applyMainPolicies(source.snapshot())

    const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
      allWindows: () => [],
      app: { on: (_event, listener) => quit.push(listener) },
      athenaDir: h.athenaDir,
      clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
      cluster: h.cluster,
      ipcMain: { handle: () => {} },
      log: () => {},
      timings: { handshakeMs: 500, pingMs: 20 }
    })

    closers.push(() => quit.forEach(listener => listener()))
    await vi.waitFor(() => expect(server.listening).toBe(true))

    const pointer = readPointer(h.athenaDir)

    kept(h, '1001')
    queue(h, [{ job: '1001' }, { job: '1003' }])

    expect((await request(pointer, 'jobs', { chat: 'chat-1' })).result?.result).toMatchObject({ status: 'listed' })
    expect((await request(pointer, 'cancel_ask', { job_id: '1001' })).result?.result).toEqual({ athena: true })
    expect((await request(pointer, 'cancel', { chat: 'chat-1', job_id: '1003' })).result?.result).toEqual({
      athena: false,
      job_id: '1003',
      status: 'cancelled'
    })
    // The plugin no longer asks for job ends: the Desktop tells the chat itself (hpc-job-notice.ts).
    expect((await request(pointer, 'job_events', {})).result).toMatchObject({ error: 'unknown_op', ok: false })
    expect(existsSync(path.join(h.athenaDir, HPC_JOBS_FILE))).toBe(true)
  })
})
