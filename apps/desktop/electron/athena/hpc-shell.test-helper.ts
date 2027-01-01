// Test helper (F19 slice 17): one launch of the app, with its shell, on a stand-in login node that really runs
// what it is asked to. The node itself is hpc-standin-node.ts: an in-process SSH server on loopback that takes one
// user's password and runs each `exec` request with this machine's `/bin/bash`, in a made-up home.
//
// The other helpers answer `exec` from a script (hpc-cluster.test-helper.ts) or refuse sessions
// (hpc-bridge.test-helper.ts); the agent's shell needs a bash that keeps a state file, runs in the background and
// dies of signals. Nothing here leaves 127.0.0.1. POSIX only.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { HpcCluster } from './hpc-cluster'
import {
  type HpcCommandCheck,
  hpcRunOp,
  type HpcRunRecord,
  type HpcRunResult,
  type HpcRunSessions,
  hpcShellKey
} from './hpc-run'
import { HpcSessions } from './hpc-sessions'
import { HpcShell, type HpcShellTimings } from './hpc-shell'
import { HPC_SHELL_STATE_ROOT } from './hpc-shell-driver'
import type { HpcOutputLimits } from './hpc-shell-output'
import type { HpcSocketOp } from './hpc-socket-types'
import { keyLine, type ShellNode, startShellNode } from './hpc-standin-node'

export { type ShellNode, type ShellNodeOptions, startShellNode, throwawayHome } from './hpc-standin-node'

// ── One launch of the app, with its shell, on such a node ───────────────────

export const SHELL_USER = 'researcher1'
export const SHELL_PASSWORD = 'correct horse battery staple'
// Quick to dial again after a drop. The keepalives are slow on purpose: with fast ones, a busy test run that
// stalls for a moment looks like a dead link, and a command is answered `connection_lost`. A test drops the
// connection itself (`node.drop`), which is noticed at once.
const TIMINGS = { backoffMs: [20, 40, 80], hostKeyRetryMs: 60_000, keepaliveCountMax: 3, keepaliveIntervalMs: 5000 }

export interface ShellHarnessOptions {
  /**
   * The sessions the `run` operation asks (default: every chat has one, which starts in the project folder and
   * sets nothing up, so a test of the shell needs no dialog; hpc-agent-session.test.ts has the real ones).
   */
  sessions?: HpcRunSessions
  check?: HpcCommandCheck
  cpuSeconds?: number
  limits?: Partial<HpcOutputLimits>
  maxSessions?: number
  nice?: boolean
  /** The node's password for the user (default: `SHELL_PASSWORD`). */
  password?: string
  /**
   * Folders of the user's home on the node, put first on the `PATH` of every command, with or without a login shell,
   * as a cluster's system folders are (default: none).
   */
  pathInHome?: readonly string[]
  /** What the node's login profile is (`~/.bash_profile`). */
  profile?: string
  timings?: Partial<HpcShellTimings>
}

export interface ShellHarness {
  athenaDir: string
  close: () => Promise<void>
  cluster: HpcCluster
  /** The user's home on the node. */
  clusterHome: string
  /** The made-up computer: the Profile and the node's folders are in it. */
  home: string
  log: string[]
  node: ShellNode
  op: HpcSocketOp
  /** The project folder of the settings, on the node. */
  project: string
  /** Every request the `run` operation answered. */
  records: HpcRunRecord[]
  /** A request to interrupt the chat's command. */
  interrupt: (chat?: null | string) => Promise<HpcRunResult>
  /** One `run` request, as the socket's operation answers it. It waits `wait` seconds (default: 20). */
  run: (command: string, chat?: null | string, wait?: number, signal?: AbortSignal) => Promise<HpcRunResult>
  /** A request to wait again for the chat's command, for `wait` seconds (default: 20). */
  wait: (chat?: null | string, wait?: number, signal?: AbortSignal) => Promise<HpcRunResult>
  /** Save the settings form and hand main the password, as a sign-in from the form does. */
  setUp: () => void
  sessions: HpcSessions
  shell: HpcShell
  /** Where the node keeps the state of a chat's shell. */
  stateDir: (chat: string) => string
}

/** One launch of the app's sign-in and cluster on a node that is up. Not signed in. */
export function launchShellCluster({ athenaDir, log, node }: { athenaDir: string; log: string[]; node: ShellNode }): {
  cluster: HpcCluster
  sessions: HpcSessions
} {
  const sessions = new HpcSessions({
    athenaDir,
    hostKeys: { [`127.0.0.1:${node.port}`]: [keyLine(node.hostKey.public)] },
    keyProvider: () => null,
    log: line => log.push(line),
    timings: TIMINGS
  })

  const cluster = new HpcCluster({
    athenaDir,
    log: line => log.push(line),
    sessions,
    snapshot: () => ({
      config: {
        ...(BUNDLED_DEFAULT_CONFIG as Record<string, unknown>),
        hpc: { login_host: '127.0.0.1', login_port: node.port }
      }
    }),
    timings: { commandTimeoutMs: 10_000, signInTimeoutMs: 3000 }
  })

  return { cluster, sessions }
}

/**
 * A made-up computer and a login node that runs real commands, and one launch of the app on them: its sessions,
 * its cluster, the agent's shell and the `run` operation. Not signed in until `setUp`.
 */
export async function startShellHarness(options: ShellHarnessOptions = {}): Promise<ShellHarness> {
  // Short on purpose: the socket is in the Profile, and a socket path has a hard limit.
  const home = mkdtempSync('/tmp/ahsh-')
  const athenaDir = path.join(home, 'hermes', 'athena')
  const clusterHome = path.join(home, 'cluster', 'home', SHELL_USER)
  const project = path.join(home, 'cluster', 'projects', SHELL_USER)
  const password = options.password ?? SHELL_PASSWORD
  const log: string[] = []
  const records: HpcRunRecord[] = []

  for (const folder of [athenaDir, clusterHome, project]) {
    mkdirSync(folder, { recursive: true })
  }

  if (options.profile !== undefined) {
    writeFileSync(path.join(clusterHome, '.bash_profile'), options.profile)
  }

  const node = await startShellNode({
    home: clusterHome,
    maxSessions: options.maxSessions,
    password,
    path: options.pathInHome?.map(folder => path.join(clusterHome, folder)),
    username: SHELL_USER
  })

  const { cluster, sessions } = launchShellCluster({ athenaDir, log, node })
  const shell = new HpcShell({ limits: options.limits, scrubber: () => cluster.scrubber(), timings: options.timings })

  const op = hpcRunOp(cluster, shell, {
    athenaDir,
    check: options.check,
    cpuSeconds: options.cpuSeconds,
    nice: options.nice,
    record: entry => records.push(entry),
    sessions: options.sessions ?? { accepted: () => true, prepare: async () => ({ start: { folder: project } }) }
  })

  const of = (chat: null | string) => (chat === null ? {} : { chat })

  return {
    athenaDir,
    close: async () => {
      shell.stop()
      cluster.stop()
      await node.close()
      rmSync(home, { force: true, recursive: true })
    },
    cluster,
    clusterHome,
    home,
    interrupt: (chat = 'chat-1') =>
      op.run({ action: 'interrupt', ...of(chat) }, { signal: new AbortController().signal }) as Promise<HpcRunResult>,
    log,
    node,
    op,
    project,
    records,
    run: (command, chat = 'chat-1', wait = 20, signal = new AbortController().signal) =>
      op.run({ command, wait_seconds: wait, ...of(chat) }, { signal }) as Promise<HpcRunResult>,
    setUp: () => {
      if (!cluster.save({ projectFolder: project, username: SHELL_USER }).ok) {
        throw new Error('the settings were not saved')
      }

      sessions.signIn.enter(SHELL_USER, password)
    },
    sessions,
    shell,
    stateDir: chat => path.join(clusterHome, HPC_SHELL_STATE_ROOT, hpcShellKey('chat', chat)),
    wait: (chat = 'chat-1', wait = 20, signal = new AbortController().signal) =>
      op.run({ action: 'wait', wait_seconds: wait, ...of(chat) }, { signal }) as Promise<HpcRunResult>
  }
}

/** Whether a process this test started (it wrote its pid down) is still there. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

/** Whether the real home of whoever runs the tests has the folder the shell's driver writes on a cluster. */
export const realHomeTouched = (): boolean => existsSync(path.join(homedir(), '.athena-hpc'))
