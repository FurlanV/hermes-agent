// F23: a stand-in cluster and main's pieces as they are installed, for the tests of what row F23 gates
// (hpc-facts.test.ts, hpc-wait-reasons.test.ts). The login node runs real commands in a throwaway home
// (hpc-shell.test-helper.ts), with stand-in `squeue` and `sacct` on its PATH that print little files there, as in
// hpc-job-list.test.ts and hpc-view.test.ts. The node's commands run as this computer's user.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { expect, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { fakeAthenaWindow } from './hpc-agent-session.test-helper'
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

/** A node with the stand-ins, signed in. Close it with `h.close()`. */
export async function factsNode(): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: 'export PATH="$HOME/bin:$PATH"\n' })

  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of [
    ['squeue', SQUEUE],
    ['sacct', SACCT]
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
    allWindows: () => [],
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig,
    cluster: h.cluster,
    ipcMain: { handle: () => {} },
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  await vi.waitFor(() => expect(server.listening).toBe(true))

  return {
    close: () => quit.forEach(listener => listener()),
    /** What `hpc_jobs` is answered over the socket. */
    jobs: async (args: Record<string, unknown> = {}) =>
      (await request(readPointer(h.athenaDir), 'jobs', { chat: 'chat-1', ...args })).result?.result as Record<
        string,
        unknown
      >,
    /** The HPC page's list. */
    view: () => window.invoke(HPC_VIEW_CHANNELS.jobs, { refresh: true }) as Promise<HpcViewJobsResult>
  }
}
