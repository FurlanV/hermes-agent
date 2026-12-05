// Test helper (F19 slice 17): a stand-in login node on loopback that really runs what it is asked to. An
// in-process SSH server that takes one user's password and runs each `exec` request with this machine's
// `/bin/bash`, the way OpenSSH's sshd runs a command for a session without a terminal:
//
// - the command line is handed to the user's shell (`bash -c <line>`), which is the leader of a new process group;
// - three pipes: the channel's input is the command's, its output and its errors go out as the channel's two
//   streams;
// - the exit status is sent when the shell exits; the channel closes when its output is at its end;
// - when the channel or the connection goes, the pipes are closed and nothing is signalled.
//
// The other helpers answer `exec` from a script (hpc-cluster.test-helper.ts) or refuse sessions
// (hpc-bridge.test-helper.ts); the agent's shell needs a bash that keeps a state file, runs in the background and
// dies of signals. Nothing here leaves 127.0.0.1. The bash it starts has a made-up home, which must be a throwaway
// folder: the shell's driver writes under `$HOME/.athena-hpc`. POSIX only.

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import { type Connection, Server as SshServer } from 'ssh2'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { keyLine, type KeyPair, newKeyPair } from './hpc-bridge.test-helper'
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

export interface ShellNodeOptions {
  /** The home folder of the user on the node. A throwaway folder under a temporary directory. */
  home: string
  /** The node's host key (default: a fresh one). */
  hostKey?: KeyPair
  /** How many sessions one connection may have open, like sshd's `MaxSessions` (default: no limit). */
  maxSessions?: number
  password: string
  username: string
}

export interface ShellNode {
  close: () => Promise<void>
  /** Every command line a signed-in client asked to run, in order. */
  commands: string[]
  /** TCP connections accepted so far. */
  connections: number
  /** Cut every open connection, as a network drop does. */
  drop: () => void
  hostKey: KeyPair
  /** Every answer a client gave to the password question. */
  passwords: string[]
  port: number
  /** How many commands are running now (their shell has not exited). */
  running: () => number
}

const inside = (folder: string, root: string): boolean => {
  const relative = path.relative(root, folder)

  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * The home the node's bash is given, checked: a folder of its own inside a temporary directory, and neither the
 * real home of whoever runs the tests nor anything in it. Throws otherwise, before anything is started.
 */
export function throwawayHome(home: string): string {
  const real = realpathSync(home)
  const user = realpathSync(homedir())
  const temporary = [tmpdir(), '/tmp'].map(folder => realpathSync(folder))

  if (real === user || inside(real, user) || inside(user, real) || !temporary.some(root => inside(real, root))) {
    throw new Error(`not a throwaway home for a test shell: ${home}`)
  }

  return real
}

export async function startShellNode(options: ShellNodeOptions): Promise<ShellNode> {
  const home = throwawayHome(options.home)
  const hostKey = options.hostKey ?? newKeyPair()
  const sockets = new Set<Socket>()
  const children = new Set<ChildProcess>()

  const env = {
    HOME: home,
    LANG: 'C',
    LOGNAME: options.username,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    SHELL: '/bin/bash',
    USER: options.username
  }

  const ssh = new SshServer({ hostKeys: [hostKey.private] }, (client: Connection) => {
    let open = 0

    client.on('error', () => {})
    client.on('authentication', context => {
      if (context.method !== 'password') {
        context.reject(['password'])

        return
      }

      node.passwords.push(context.password)

      if (context.username === options.username && context.password === options.password) {
        context.accept()
      } else {
        context.reject(['password'])
      }
    })
    client.on('ready', () => {
      client.on('session', (accept, reject) => {
        if (options.maxSessions !== undefined && open >= options.maxSessions) {
          reject()

          return
        }

        open += 1

        const session = accept()

        session.on('close', () => {
          open -= 1
        })
        session.on('pty', (_accept, refuse) => refuse?.())
        session.on('exec', (acceptExec, _reject, info) => {
          node.commands.push(info.command)

          const channel = acceptExec()
          // Its own session, as under sshd: a signal for the group of our tests never reaches it.
          const child = spawn('/bin/bash', ['-c', info.command], { cwd: home, detached: true, env })

          children.add(child)
          channel.on('error', () => {})
          child.stdin.on('error', () => {})
          child.on('error', () => {})
          channel.pipe(child.stdin)
          child.stdout.pipe(channel, { end: false })
          child.stderr.pipe(channel.stderr, { end: false })
          child.on('exit', (code, signal) => {
            try {
              if (signal) {
                channel.exit(signal.replace(/^SIG/, ''), false, '')
              } else {
                channel.exit(code ?? 0)
              }
            } catch {
              // the connection is gone
            }
          })
          child.on('close', () => {
            children.delete(child)

            try {
              channel.end()
            } catch {
              // the connection is gone
            }
          })
          // The channel or the connection went: the pipes close, and nothing is signalled.
          channel.on('close', () => {
            child.stdin.destroy()
            child.stdout.destroy()
            child.stderr.destroy()
          })
        })
      })
    })
  })

  const tcp = createServer(socket => {
    node.connections += 1
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    ssh.injectSocket(socket)
  })

  const node: ShellNode = {
    close: async () => {
      node.drop()

      // A shell that is still there after its pipes closed: only ones this node started, by their own pid.
      for (const child of children) {
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            // it ended in the meantime
          }
        }
      }

      await new Promise<void>(resolve => tcp.close(() => resolve()))
      ssh.close()
    },
    commands: [],
    connections: 0,
    drop: () => {
      for (const socket of sockets) {
        socket.destroy()
      }
    },
    hostKey,
    passwords: [],
    port: 0,
    running: () => [...children].filter(child => child.exitCode === null && child.signalCode === null).length
  }

  await new Promise<void>((resolve, reject) => {
    tcp.once('error', reject)
    tcp.listen(0, '127.0.0.1', () => resolve())
  })
  node.port = (tcp.address() as AddressInfo).port

  return node
}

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
    username: SHELL_USER
  })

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
