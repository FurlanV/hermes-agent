// F23: a stand-in cluster and main's pieces as they are installed, for the tests of what row F23 gates
// (hpc-facts.test.ts, hpc-wait-reasons.test.ts, hpc-job-scratch.test.ts). The login node runs real commands in a
// throwaway home (hpc-shell.test-helper.ts), with stand-in `squeue`, `sacct` and `sbatch` on its PATH that print
// little files there or write down how they were called, as in hpc-job-list.test.ts, hpc-view.test.ts and
// hpc-jobs.test.ts. The node's commands run as this computer's user.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { expect, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import { HPC_JOB_CHANNELS, type HpcJobAnswerResult, type HpcJobRequest } from './hpc-job-types'
import { type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { readPointer, request } from './hpc-socket.test-helper'
import { installAthenaHpcView } from './hpc-view'
import { HPC_VIEW_CHANNELS, type HpcViewJobsResult } from './hpc-view-types'
import { applyMainPolicies } from './main-policy'

export const ME = userInfo().username
const S = '\u001f'

/**
 * `squeue`: `squeue-detail.txt` when main asks for the account and the nodes (`%a`, the HPC page), else
 * `squeue.txt` (`hpc_jobs`). Both are written by `queue`.
 */
const SQUEUE = String.raw`#!/bin/bash
f=
while [ $# -gt 0 ]; do case $1 in -o) f=$2; shift ;; esac; shift; done
case $f in *%a*) file="$HOME/squeue-detail.txt" ;; *) file="$HOME/squeue.txt" ;; esac
[ -f "$file" ] && cat "$file"
exit 0
`

/** `sacct`: the lines of `sacct.txt`, or nothing. */
const SACCT = String.raw`#!/bin/bash
[ -f "$HOME/sacct.txt" ] && cat "$HOME/sacct.txt"
exit 0
`

/**
 * `sbatch` (F23 slice 04): each call is a block of `sbatch.log`, its arguments one per line; `--test-only` answers as
 * Slurm does, a submission a new job id.
 */
const SBATCH = String.raw`#!/bin/bash
{ echo "---"; printf '%s\n' "$@"; } >> "$HOME/sbatch.log"
for a in "$@"; do [ "$a" = --test-only ] && { echo "sbatch: Job 4242 to start at 2026-12-10T03:00:00" >&2; exit 0; }; done
n=$(( $(cat "$HOME/sbatch.n" 2>/dev/null || echo 3000) + 1 ))
echo "$n" > "$HOME/sbatch.n"
echo "$n"
`

/** The calls of the stand-in `sbatch`, each as its arguments. */
export function sbatchCalls(h: ShellHarness): string[][] {
  const file = path.join(h.clusterHome, 'sbatch.log')

  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('---\n')
        .filter(Boolean)
        .map(block => block.trimEnd().split('\n'))
    : []
}

/** A job script in the project folder with these `#SBATCH` lines; answers its path as the cluster resolves it. */
export function jobScript(h: ShellHarness, directives: readonly string[] = [], name = 'job.sh'): string {
  const file = path.join(h.project, name)

  writeFileSync(file, `#!/bin/bash\n${directives.map(line => `#SBATCH ${line}\n`).join('')}sort big.tsv > out.tsv\n`)

  return realpathSync(file)
}

/** A node with the stand-ins, signed in. Close it with `h.close()`. */
export async function factsNode(): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: 'export PATH="$HOME/bin:$PATH"\n' })

  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of [
    ['squeue', SQUEUE],
    ['sacct', SACCT],
    ['sbatch', SBATCH]
  ] as const) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  h.setUp()
  expect(await h.cluster.signInQuietly()).toBeNull()

  return h
}

export interface FactsQueued {
  id?: string
  job: string
  /** As `squeue` prints `%R`: `(Priority)` for a job that waits, the nodes for one that runs. */
  reason: string
  state: 'PENDING' | 'RUNNING'
}

/** Put these jobs of the user's in the stand-in queue, in main's field order for both reads. */
export function queue(h: ShellHarness, jobs: readonly FactsQueued[]): void {
  const line = (job: FactsQueued, detail: boolean) =>
    [
      job.job,
      job.id ?? job.job,
      ME,
      job.state,
      'short',
      job.state === 'PENDING' ? '0:00' : '5:00',
      '2:00:00',
      '4',
      '16G',
      job.reason,
      '(null)',
      ...(detail ? ['lab_acct', '1'] : []),
      'align'
    ].join(S)

  for (const [file, detail] of [
    ['squeue.txt', false],
    ['squeue-detail.txt', true]
  ] as const) {
    writeFileSync(path.join(h.clusterHome, file), jobs.map(job => `${line(job, detail)}\n`).join(''))
  }
}

/** The jobs every F23 test lists: one per kind of reason, one not on the list, one running and an array. */
export const QUEUE: readonly FactsQueued[] = [
  { job: '2001', reason: '(QOSMaxJobsPerUserLimit)', state: 'PENDING' },
  { job: '2002', reason: '(DependencyNeverSatisfied)', state: 'PENDING' },
  { job: '2003', reason: '(Resources)', state: 'PENDING' },
  { job: '2004', reason: '(Priority)', state: 'PENDING' },
  { job: '2005', reason: '(BeginTime)', state: 'PENDING' },
  { job: '2006', reason: 'n12', state: 'RUNNING' },
  { id: '2007_[1-4]', job: '2007', reason: '(AssocMaxJobsLimit)', state: 'PENDING' }
]

export interface FactsSetup {
  /** Row F23's flag in the config; unset, the build default. */
  f23?: 'off' | 'on'
  /**
   * The socket's dialogs go to an Athena window (F23 slice 04: `submit`), whose answers come over its IPC. Unset, the
   * socket has no window, as for `jobs`.
   */
  window?: boolean
}

/**
 * Main's socket (`jobs`, as `hpc_jobs` asks it) and the HPC page's list (`athena:hpc:view:jobs`), installed as main
 * installs them, with this config. `close` must be called.
 */
export async function installFacts(h: ShellHarness, setup: FactsSetup = {}) {
  const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

  const features = {
    ...(bundled.features as object),
    F19: 'on',
    F20: 'on',
    ...(setup.f23 ? { F23: setup.f23 } : {})
  }

  const config = {
    ...bundled,
    features,
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  applyMainPolicies(source.snapshot())

  const clientConfig = () => ({ snapshot: () => ({ ...source.snapshot(), config }) })
  const window = fakeAthenaWindow()
  const quit: (() => void)[] = []

  installAthenaHpcView({
    allWindows: window.allWindows,
    athenaDir: h.athenaDir,
    clientConfig,
    cluster: h.cluster,
    ipcMain: window.ipcMain
  })

  const server = installAthenaHpcSocket({
    allWindows: setup.window ? window.allWindows : () => [],
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig,
    cluster: h.cluster,
    ipcMain: setup.window ? window.ipcMain : { handle: () => {} },
    ...(setup.window ? { jobTimings: { waitMs: 10_000 }, sessionTimings: { waitMs: 10_000 } } : {}),
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  await vi.waitFor(() => expect(server.listening).toBe(true))

  /** The job the window shows now, if any. */
  const shownJob = () =>
    (
      window.sent.filter(message => message.channel === HPC_JOB_CHANNELS.changed).at(-1)?.payload as
        HpcJobRequest[] | undefined
    )?.[0]

  return {
    /** Accept a session for the chat in the window (needs `window`). */
    accept: (chat = 'chat-1') => acceptSession(readPointer(h.athenaDir), window, { chat }),
    /** The user's answer to a job dialog, from the window's main frame (needs `window`). */
    answerJob: (answer: unknown) => window.invoke(HPC_JOB_CHANNELS.answer, answer) as HpcJobAnswerResult,
    close: () => quit.forEach(listener => listener()),
    /** What `hpc_jobs` is answered over the socket. */
    jobs: async (args: Record<string, unknown> = {}) =>
      (await request(readPointer(h.athenaDir), 'jobs', { chat: 'chat-1', ...args })).result?.result as Record<
        string,
        unknown
      >,
    /** The job the window shows now, if any (needs `window`). */
    shownJob,
    /** What `hpc_submit` is answered over the socket (needs `window` for a dialog). */
    submit: async (args: Record<string, unknown>) =>
      (await request(readPointer(h.athenaDir), 'submit', { chat: 'chat-1', reason: 'Sorts a 300 GB file.', ...args }))
        .result?.result as Record<string, unknown>,
    /** Wait until the window shows a job (needs `window`). */
    waitForJob: async (): Promise<HpcJobRequest> => {
      await vi.waitFor(() => expect(shownJob()).toBeDefined(), { timeout: 15_000 })

      return shownJob()!
    },
    /** The HPC page's list. */
    view: () => window.invoke(HPC_VIEW_CHANNELS.jobs, { refresh: true }) as Promise<HpcViewJobsResult>
  }
}
