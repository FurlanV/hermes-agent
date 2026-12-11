// F20 slice 07: one job from the HPC page (`athena:hpc:view:job-output`, `athena:hpc:view:job-cancel`).
// - Output answers the end of a running job's file, and the new end when asked again; at most 16 KiB; text only.
// - The request is a job id and nothing else: a path cannot be sent from the window.
// - The path is the one main kept, else the one Slurm names; under a denied folder it is refused, also via a link.
// - Another user's job is refused, for the output and for the cancel. Cancel cancels that job only.
// - Both work while the agent's access is paused; not signed in, they say so and ask nobody.
// - Only the main frame of an app window may ask, in the Athena build, with rows F19 and F20 on.
// - A marker password is in no answer, and no path or content is logged.
// The login node runs real commands in a throwaway home (hpc-shell.test-helper.ts), with stand-in `squeue`, `sacct`,
// `scancel` and `scontrol` on its PATH, as in hpc-job-list.test.ts.
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { type HpcKeptJob, keepHpcJob } from './hpc-jobs'
import { hpcJobOwner } from './hpc-queue'
import { HPC_SCRUBBED } from './hpc-scrub'
import { realHomeTouched, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel } from './hpc-socket.test-helper'
import { installAthenaHpcView } from './hpc-view'
import {
  HPC_VIEW_CHANNELS,
  HPC_VIEW_OUTPUT_BYTES,
  type HpcViewJobCancelResult,
  type HpcViewJobOutputResult,
  type HpcViewJobsResult
} from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

const posix = process.platform !== 'win32'
const ME = userInfo().username
const S = '\u001f'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** `squeue`: the lines of `squeue.txt` (in main's field order), filtered by `-u` and `-j`; `-o %u` prints the user. */
const SQUEUE = String.raw`#!/bin/bash
echo "squeue $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=; j=; f=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) f=$2; shift ;; esac; shift; done
S=$(printf '\037')
[ -f "$HOME/squeue.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r A i user rest <<< "$line"
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  if [ -n "$j" ]; then [ "$A" = "$j" ] || [ "$i" = "$j" ] || continue; fi
  if [ "$f" = "%u" ]; then echo "$user"; else printf '%s\n' "$line"; fi
done < "$HOME/squeue.txt"
`

/** `sacct`: the lines of `sacct.txt`, filtered by `-u` and `-j`; `-o User,State` prints those two. */
const SACCT = String.raw`#!/bin/bash
echo "sacct $*" >> "$HOME/slurm.log"
[ -e "$HOME/slurm.down" ] && exit 1
u=; j=; o=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) o=$2; shift ;; -S) shift ;; esac; shift; done
S=$(printf '\037')
[ -f "$HOME/sacct.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r id user state rest <<< "$line"
  if [ -n "$j" ]; then [ "$id" = "$j" ] || continue; fi
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  if [ "$o" = "User,State" ]; then printf '%s%s%s\n' "$user" "$S" "$state"; else printf '%s\n' "$line"; fi
done < "$HOME/sacct.txt"
`

/** `scancel`: takes the job out of `squeue.txt`, or fails with what `scancel.fail` holds. */
const SCANCEL = String.raw`#!/bin/bash
echo "scancel $*" >> "$HOME/slurm.log"
for id; do :; done
if [ -e "$HOME/scancel.fail" ]; then cat "$HOME/scancel.fail" >&2; exit 1; fi
S=$(printf '\037')
grep -v "^$id$S" "$HOME/squeue.txt" > "$HOME/squeue.new"; mv "$HOME/squeue.new" "$HOME/squeue.txt"
`

/** `scontrol show job -o <id>`: one line, with the output path `stdout-<id>.txt` holds; fails when there is none. */
const SCONTROL = String.raw`#!/bin/bash
echo "scontrol $*" >> "$HOME/slurm.log"
[ -f "$HOME/stdout-$4.txt" ] || exit 1
echo "JobId=$4 JobName=align UserId=x(1) StdErr=/dev/null StdIn=/dev/null StdOut=$(cat "$HOME/stdout-$4.txt") Power="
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
    ['sacct', SACCT],
    ['scancel', SCANCEL],
    ['scontrol', SCONTROL]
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

/** The stand-in queue: `[job id, user]`, in the order main asks for with the account and the nodes. */
function queue(h: ShellHarness, jobs: [id: string, user?: string][]): void {
  writeFileSync(
    path.join(h.clusterHome, 'squeue.txt'),
    jobs
      .map(([id, user = ME]) =>
        [id, id, user, 'RUNNING', 'short', '5:00', '2:00:00', '4', '16G', 'n12', '(null)', 'lab', '1', 'align'].join(S)
      )
      .map(line => `${line}\n`)
      .join('')
  )
}

/** The stand-in accounting: `[job id, user, state]`. */
function account(h: ShellHarness, jobs: [id: string, user: string, state: string][]): void {
  writeFileSync(
    path.join(h.clusterHome, 'sacct.txt'),
    jobs
      .map(([id, user, state]) =>
        [id, user, state, '0:0', '00:10:00', '02:00:00', '4', '16G', '', '00:30:00', 'short', 'a', 'b', 'lab', '1', 'x']
          .join(S)
          .concat('\n')
      )
      .join('')
  )
}

/** A job Athena submitted, kept on this computer with where it writes. */
function kept(h: ShellHarness, id: string, output: null | string): void {
  keepHpcJob(h.athenaDir, {
    asked: true,
    chat: 'a'.repeat(64),
    id,
    output,
    script: '/project/job.sh',
    session: 'chat-1',
    submittedAt: new Date().toISOString(),
    values: {}
  } satisfies HpcKeptJob)
}

/** Where Slurm says a job writes (`scontrol show job`). */
const slurmNames = (h: ShellHarness, id: string, file: string): void =>
  writeFileSync(path.join(h.clusterHome, `stdout-${id}.txt`), file)

const slurmLog = (h: ShellHarness, program: string): string[] => {
  const file = path.join(h.clusterHome, 'slurm.log')

  return (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []).filter(line =>
    line.startsWith(program)
  )
}

interface Setup {
  denied?: () => string[]
  f19?: 'off'
  f20?: 'off'
  variant?: 'stock'
}

/** The view's channels as main installs them, asked as an Athena window's main frame asks. */
function install(h: ShellHarness, setup: Setup = {}) {
  const window = fakeAthenaWindow()

  const config = () => ({
    ...bundled,
    features: { ...(bundled.features as object), F19: setup.f19 ?? 'on', F20: setup.f20 ?? 'on' },
    hpc: { denied_paths: setup.denied?.() ?? [], login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({ athenaDir: h.athenaDir, bundledDefault: config() })

  installAthenaHpcView({
    allWindows: window.allWindows,
    athenaDir: h.athenaDir,
    clientConfig: () => ({
      snapshot: () => ({
        ...source.snapshot(),
        config: config(),
        ...(setup.variant ? { variant: setup.variant } : {})
      })
    }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: line => h.log.push(line)
  })

  return {
    cancel: (payload: unknown, event?: unknown) =>
      window.invoke(HPC_VIEW_CHANNELS.jobCancel, payload, event) as Promise<HpcViewJobCancelResult>,
    jobs: (payload?: unknown) => window.invoke(HPC_VIEW_CHANNELS.jobs, payload) as Promise<HpcViewJobsResult>,
    output: (payload: unknown, event?: unknown) =>
      window.invoke(HPC_VIEW_CHANNELS.jobOutput, payload, event) as Promise<HpcViewJobOutputResult>,
    window
  }
}

const text = (result: HpcViewJobOutputResult): string => {
  if ('failure' in result) {
    throw new Error(`no output: ${result.failure}`)
  }

  return result.text
}

const ids = (result: HpcViewJobsResult): string[] => {
  if ('failure' in result) {
    throw new Error(`no list: ${result.failure}`)
  }

  return result.jobs.map(job => job.id)
}

describe.skipIf(!posix)('a job`s output for the HPC page (`athena:hpc:view:job-output`)', () => {
  test('the end of a running job`s file, by the path main kept; asked again, what was written since', async () => {
    const h = await node()
    const app = install(h)
    const file = path.join(h.project, 'slurm-1001.out')

    queue(h, [['1001']])
    kept(h, '1001', file)
    // Slurm names another file: the one main kept at the submission is read.
    slurmNames(h, '1001', path.join(h.project, 'other.out'))
    writeFileSync(path.join(h.project, 'other.out'), 'not this one\n')
    writeFileSync(file, 'step 1 done\n')

    const first = await app.output({ id: '1001' })

    expect(first).toEqual({ at: expect.any(Number), ok: true, size: 12, text: 'step 1 done\n', truncated: false })

    writeFileSync(file, 'step 1 done\nstep 2 done\n')
    expect(text(await app.output({ id: '1001' }))).toBe('step 1 done\nstep 2 done\n')

    // Whose the job is was asked of the cluster each time, and nothing of the path or the text is logged.
    expect(slurmLog(h, 'squeue')).toEqual(['squeue -h -j 1001 -o %u', 'squeue -h -j 1001 -o %u'])
    expect(h.log.join('\n')).not.toMatch(/slurm-1001|step 1|other\.out/)
  })

  test('a job main did not submit: the file Slurm names, a space in the path kept; a task of an array', async () => {
    const h = await node()
    const app = install(h)
    const folder = path.join(h.project, 'my out')

    mkdirSync(folder)
    queue(h, [['1002'], ['1003']])
    slurmNames(h, '1002', path.join(folder, 'slurm-1002.out'))
    writeFileSync(path.join(folder, 'slurm-1002.out'), 'aligned 12 reads\n')

    expect(text(await app.output({ id: '1002' }))).toBe('aligned 12 reads\n')
    expect(slurmLog(h, 'scontrol')).toEqual(['scontrol show job -o 1002'])

    // An array Athena submitted is kept under the array's id.
    kept(h, '1003', path.join(h.project, 'array.out'))
    writeFileSync(path.join(h.project, 'array.out'), 'task\n')
    writeFileSync(
      path.join(h.clusterHome, 'squeue.txt'),
      ['1003', '1003_2', ME, 'RUNNING', 'short', '5:00', '2:00:00', '4', '16G', 'n12', '(null)', 'lab', '1', 'a']
        .join(S)
        .concat('\n')
    )
    expect(text(await app.output({ id: '1003_2' }))).toBe('task\n')
  })

  test('a long file is cut to its last 16 KiB, on a whole character; a file that is not text is not shown', async () => {
    const h = await node()
    const app = install(h)
    const file = path.join(h.project, 'long.out')
    // Three bytes each, so the cut falls inside a character.
    const long = `${'start\n'}${'€'.repeat(20_000)}\nthe end\n`

    queue(h, [['1001'], ['1002'], ['1003']])
    kept(h, '1001', file)
    writeFileSync(file, long)

    const answer = await app.output({ id: '1001' })

    expect(answer).toMatchObject({ ok: true, size: Buffer.byteLength(long), truncated: true })

    const shown = text(answer)

    expect(shown.endsWith('€€€\nthe end\n')).toBe(true)
    expect(shown).not.toContain('start')
    expect(shown).not.toContain('�')
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(HPC_VIEW_OUTPUT_BYTES)
    expect(Buffer.byteLength(shown)).toBeGreaterThan(HPC_VIEW_OUTPUT_BYTES - 4)
    expect(long.endsWith(shown)).toBe(true)

    // Exactly 16 KiB is shown whole.
    kept(h, '1002', path.join(h.project, 'exact.out'))
    writeFileSync(path.join(h.project, 'exact.out'), 'x'.repeat(HPC_VIEW_OUTPUT_BYTES))
    expect(await app.output({ id: '1002' })).toMatchObject({ size: HPC_VIEW_OUTPUT_BYTES, truncated: false })

    kept(h, '1003', path.join(h.project, 'binary.out'))
    writeFileSync(path.join(h.project, 'binary.out'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x00]))
    expect(await app.output({ id: '1003' })).toEqual({ failure: 'not_text', ok: false })
  })

  test('a path cannot be sent from the window: the request is a job id and nothing else', async () => {
    const h = await node()
    const app = install(h)
    const secret = path.join(h.clusterHome, 'secret.txt')

    writeFileSync(secret, 'the secret\n')
    queue(h, [['1001']])
    kept(h, '1001', path.join(h.project, 'slurm-1001.out'))
    writeFileSync(path.join(h.project, 'slurm-1001.out'), 'the output\n')

    for (const payload of [
      { id: '1001', path: secret },
      { id: '1001', output: secret },
      { id: '1001', user: 'someone_else' },
      { path: secret },
      { id: secret },
      { id: '1001/../secret.txt' },
      { id: '1001 ; cat secret.txt' },
      { id: 1001 },
      { id: ['1001'] },
      '1001',
      ['1001'],
      null,
      undefined
    ]) {
      const answers = [await app.output(payload), await app.cancel(payload)]

      expect(answers, JSON.stringify(payload)).toEqual([
        { failure: 'bad_request', ok: false },
        { failure: 'bad_request', ok: false }
      ])
    }

    // Nothing was asked of the cluster, and the job is still there.
    expect(slurmLog(h, '')).toEqual([])
    expect(text(await app.output({ id: '1001' }))).toBe('the output\n')
  })

  test('a file under a denied folder is refused, also through a link; the list is read for every request', async () => {
    const h = await node()
    let denied: string[] = []
    const app = install(h, { denied: () => denied })
    const secret = path.join(h.home, 'cluster', 'patients')

    mkdirSync(secret)
    writeFileSync(path.join(secret, 'slurm-1001.out'), 'patient 12\n')
    symlinkSync(secret, path.join(h.project, 'results'))
    symlinkSync(path.join(secret, 'slurm-1001.out'), path.join(h.project, 'latest.out'))
    queue(h, [['1001'], ['1002'], ['1003'], ['1004']])
    kept(h, '1001', path.join(secret, 'slurm-1001.out'))
    // Through a folder that is a link, and through a file that is one.
    kept(h, '1002', path.join(h.project, 'results', 'slurm-1001.out'))
    slurmNames(h, '1003', path.join(h.project, 'latest.out'))
    kept(h, '1004', path.join(h.project, 'fine.out'))
    writeFileSync(path.join(h.project, 'fine.out'), 'fine\n')

    // Not denied yet: the user's own file is shown.
    expect(text(await app.output({ id: '1002' }))).toBe('patient 12\n')

    denied = [secret]

    for (const id of ['1001', '1002', '1003']) {
      const answer = await app.output({ id })

      expect(answer, id).toEqual({ failure: 'denied_path', ok: false })
      expect(JSON.stringify(answer)).not.toContain('patient')
    }

    expect(text(await app.output({ id: '1004' }))).toBe('fine\n')
    // A file that is not there yet in a denied folder is refused too, not looked for.
    kept(h, '1004', path.join(h.project, 'results', 'later.out'))
    expect(await app.output({ id: '1004' })).toEqual({ failure: 'denied_path', ok: false })
    expect(h.log.join('\n')).not.toMatch(/patients|patient 12/)
  })

  test('another user`s job is refused, queued or ended, whatever main kept; an unknown job is not found', async () => {
    const h = await node()
    const app = install(h)
    const file = path.join(h.project, 'theirs.out')

    writeFileSync(file, 'their output\n')
    queue(h, [['2001', 'someone_else'], ['1001']])
    account(h, [
      ['2002', 'someone_else', 'COMPLETED'],
      ['990', ME, 'COMPLETED']
    ])

    // Even with a path kept for the id on this computer, and one Slurm names.
    for (const id of ['2001', '2002', '3000']) {
      kept(h, id, file)
      slurmNames(h, id, file)
    }

    expect(await app.output({ id: '2001' })).toEqual({ failure: 'other_user', ok: false })
    expect(await app.output({ id: '2002' })).toEqual({ failure: 'other_user', ok: false })
    expect(await app.output({ id: '3000' })).toEqual({ failure: 'not_found', ok: false })
    expect(slurmLog(h, 'scontrol')).toEqual([])

    // An ended job of the user's: the file main kept is still read.
    kept(h, '990', path.join(h.project, 'done.out'))
    writeFileSync(path.join(h.project, 'done.out'), 'done\n')
    expect(text(await app.output({ id: '990' }))).toBe('done\n')

    expect(await hpcJobOwner(h.cluster.client!, '2001', 10_000)).toEqual({ owner: 'other_user' })
    expect(await hpcJobOwner(h.cluster.client!, '1001', 10_000)).toEqual({ output: null, owner: 'user' })
    expect(await hpcJobOwner(h.cluster.client!, '990', 10_000)).toEqual({ output: null, owner: 'user' })
    expect(await hpcJobOwner(h.cluster.client!, 'x', 10_000)).toBe('failed')
  })

  test('no output file known, a file that is not there yet, a folder: it says which', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [['1001'], ['1002'], ['1003'], ['1004']])
    account(h, [['990', ME, 'COMPLETED']])
    // Slurm names none, and main kept none; an ended job Slurm no longer describes.
    kept(h, '1001', null)
    expect(await app.output({ id: '1001' })).toEqual({ failure: 'no_output_file', ok: false })
    expect(await app.output({ id: '990' })).toEqual({ failure: 'no_output_file', ok: false })
    // Not a full path, or one with `..`: not a file main reads.
    slurmNames(h, '1004', 'slurm-1004.out')
    expect(await app.output({ id: '1004' })).toEqual({ failure: 'no_output_file', ok: false })
    kept(h, '1004', `${h.project}/../../home/x.out`)
    expect(await app.output({ id: '1004' })).toEqual({ failure: 'no_output_file', ok: false })

    kept(h, '1002', path.join(h.project, 'slurm-1002.out'))
    expect(await app.output({ id: '1002' })).toEqual({ failure: 'file_missing', ok: false })

    kept(h, '1003', h.project)
    expect(await app.output({ id: '1003' })).toEqual({ failure: 'unreadable', ok: false })

    writeFileSync(path.join(h.clusterHome, 'slurm.down'), '')
    expect(await app.output({ id: '1002' })).toEqual({ failure: 'not_found', ok: false })
  })
})

describe.skipIf(!posix)('cancelling a job from the HPC page (`athena:hpc:view:job-cancel`)', () => {
  test('it cancels that job only, and the next list is read from the cluster', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [['1001'], ['1002'], ['1003']])
    expect(ids(await app.jobs())).toEqual(['1003', '1002', '1001'])

    expect(await app.cancel({ id: '1002' })).toEqual({ ok: true })
    expect(slurmLog(h, 'scancel')).toEqual(['scancel -- 1002'])

    // Without `refresh`: main dropped the list it kept.
    expect(ids(await app.jobs())).toEqual(['1003', '1001'])
    expect(h.log.join('\n')).toContain('cancelled 1002 from the HPC page')
  })

  test('another user`s job is refused and not cancelled; an ended or unknown job says so', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [['2001', 'someone_else'], ['1001']])
    account(h, [
      ['2002', 'someone_else', 'COMPLETED'],
      ['990', ME, 'FAILED']
    ])

    expect(await app.cancel({ id: '2001' })).toEqual({ failure: 'other_user', ok: false })
    expect(await app.cancel({ id: '2002' })).toEqual({ failure: 'other_user', ok: false })
    expect(await app.cancel({ id: '990' })).toEqual({ failure: 'already_ended', ok: false, state: 'FAILED' })
    expect(await app.cancel({ id: '3000' })).toEqual({ failure: 'not_found', ok: false })
    expect(slurmLog(h, 'scancel')).toEqual([])
    expect(readFileSync(path.join(h.clusterHome, 'squeue.txt'), 'utf8')).toContain('2001')
    // The user's own act: no policy refusal is recorded against the agent.
    expect(existsSync(path.join(h.athenaDir, 'policy-decisions.jsonl'))).toBe(false)

    // Slurm's own refusal, in its words.
    writeFileSync(path.join(h.clusterHome, 'scancel.fail'), 'scancel: error: Kill job error on job id 1001\n')
    expect(await app.cancel({ id: '1001' })).toEqual({
      failure: 'failed',
      message: 'scancel: error: Kill job error on job id 1001',
      ok: false
    })
  })
})

describe.skipIf(!posix)('both, as the user`s own acts', () => {
  test('they work while the agent`s cluster access is paused', async () => {
    const h = await node()
    const app = install(h)

    queue(h, [['1001'], ['1002']])
    kept(h, '1001', path.join(h.project, 'slurm-1001.out'))
    writeFileSync(path.join(h.project, 'slurm-1001.out'), 'running\n')
    h.cluster.setPaused({ paused: true })

    expect(text(await app.output({ id: '1001' }))).toBe('running\n')
    expect(await app.cancel({ id: '1001' })).toEqual({ ok: true })
    expect(ids(await app.jobs())).toEqual(['1002'])
  })

  test('not set up or not signed in: they say so, and open no dialog', async () => {
    const h = await node({ signIn: false })
    const app = install(h)

    expect(await app.output({ id: '1001' })).toEqual({ failure: 'not_configured', ok: false })
    expect(await app.cancel({ id: '1001' })).toEqual({ failure: 'not_configured', ok: false })

    h.cluster.save({ projectFolder: h.project, username: 'researcher1' })
    expect(await app.output({ id: '1001' })).toEqual({ failure: 'not_signed_in', ok: false })
    expect(await app.cancel({ id: '1001' })).toEqual({ failure: 'not_signed_in', ok: false })
    expect(app.window.sent).toEqual([])
    expect(slurmLog(h, '')).toEqual([])
  })

  test('only the main frame of an app window, in the Athena build, with rows F19 and F20 on', async () => {
    const h = await node()

    queue(h, [['1001']])
    kept(h, '1001', path.join(h.project, 'slurm-1001.out'))
    writeFileSync(path.join(h.project, 'slurm-1001.out'), 'running\n')

    for (const setup of [{ f20: 'off' }, { f19: 'off' }, { variant: 'stock' }] as Setup[]) {
      const off = install(h, setup)

      expect(() => off.output({ id: '1001' }), JSON.stringify(setup)).toThrow(/athena:hpc:view:job-output/)
      expect(() => off.cancel({ id: '1001' }), JSON.stringify(setup)).toThrow(/athena:hpc:view:job-cancel/)
    }

    const app = install(h)
    const { webContents } = app.window.allWindows()[0]!
    const mainFrame = (webContents as unknown as { mainFrame: unknown }).mainFrame

    for (const ask of [app.output, app.cancel]) {
      // A frame inside the window, and another sender.
      expect(() => ask({ id: '1001' }, { sender: webContents, senderFrame: { name: 'a frame in the page' } })).toThrow()
      expect(() => ask({ id: '1001' }, { sender: { mainFrame }, senderFrame: mainFrame })).toThrow()
    }

    expect(slurmLog(h, '')).toEqual([])
    expect(text(await app.output({ id: '1001' }))).toBe('running\n')

    app.window.close()
    expect(() => app.output({ id: '1001' })).toThrow()
    expect(() => app.cancel({ id: '1001' })).toThrow()
    expect(slurmLog(h, 'scancel')).toEqual([])

    // Under row F19's wildcard, so the IPC guard registers them only while that row is on.
    expect(HPC_VIEW_CHANNELS.jobOutput).toBe('athena:hpc:view:job-output')
    expect(HPC_VIEW_CHANNELS.jobCancel).toBe('athena:hpc:view:job-cancel')
    expect(isPolicyIpcChannel(HPC_VIEW_CHANNELS.jobOutput)).toBe(true)
    expect(isPolicyIpcChannel(HPC_VIEW_CHANNELS.jobCancel)).toBe(true)
  })

  test('main registers both where it installs the HPC socket, with the config`s denied folders', async () => {
    const h = await node()
    const window = fakeAthenaWindow()
    const quit: (() => void)[] = []
    const secret = path.join(h.home, 'cluster', 'patients')

    const config = {
      ...bundled,
      features: { ...(bundled.features as object), F19: 'on', F20: 'on' },
      hpc: { denied_paths: [secret], login_host: '127.0.0.1', login_port: h.node.port },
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
      mkdirSync(secret)
      writeFileSync(path.join(secret, 'a.out'), 'patient 12\n')
      queue(h, [['1001']])
      kept(h, '1001', path.join(secret, 'a.out'))

      expect(await window.invoke(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' })).toEqual({
        failure: 'denied_path',
        ok: false
      })
      expect(await window.invoke(HPC_VIEW_CHANNELS.jobCancel, { id: '1001' })).toEqual({ ok: true })
    } finally {
      quit.forEach(listener => listener())
    }
  })

  test('a marker password is in no answer of the two channels, and not in the log', async () => {
    const MARKER = 'M4rk3r-p@ssw0rd-7f3a9c'
    const h = await node({ password: MARKER })
    const app = install(h)
    const file = path.join(h.project, 'slurm-1001.out')

    queue(h, [['1001'], ['1002']])
    account(h, [['990', ME, `FAILED${MARKER}`]])
    kept(h, '1001', file)
    // The job printed the password, at the end of a long file and at its start.
    writeFileSync(file, `${MARKER}\n${'x'.repeat(HPC_VIEW_OUTPUT_BYTES)}\nexport PASS=${MARKER}\n`)
    writeFileSync(path.join(h.clusterHome, 'scancel.fail'), `scancel: error: ${MARKER}\n`)

    const answers = [
      await app.output({ id: '1001' }),
      await app.output({ id: MARKER }),
      await app.output({ id: '1001', path: MARKER }),
      await app.cancel({ id: '1002' }),
      await app.cancel({ id: '990' }),
      await app.cancel({ id: MARKER })
    ]

    expect(text(answers[0] as HpcViewJobOutputResult).endsWith(`\nexport PASS=${HPC_SCRUBBED}\n`)).toBe(true)
    expect(answers[3]).toEqual({ failure: 'failed', message: `scancel: error: ${HPC_SCRUBBED}`, ok: false })

    for (const said of [JSON.stringify(answers), h.log.join('\n')]) {
      expect(said).not.toContain(MARKER)
      expect(said).not.toContain(Buffer.from(MARKER).toString('base64'))
    }
  })
})
