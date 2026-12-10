// A stand-in login node on loopback that really runs what it is asked to (F19 slice 17). An in-process SSH server
// that takes one user's password and runs each `exec` request with this machine's `/bin/bash`, the way OpenSSH's
// sshd runs a command for a session without a terminal:
//
// - the command line is handed to the user's shell (`bash -c <line>`), which is the leader of a new process group;
// - three pipes: the channel's input is the command's, its output and its errors go out as the channel's two
//   streams;
// - the exit status is sent when the shell exits; the channel closes when its output is at its end;
// - when the channel or the connection goes, the pipes are closed and nothing is signalled.
//
// Never part of the app: the tests start it (hpc-shell.test-helper.ts), and so does the stand-in a developer runs
// to try the HPC cluster tools without the cluster (dev/hpc-standin.ts). Nothing here leaves 127.0.0.1. The bash it
// starts has a made-up home, which must be a throwaway folder: the shell's driver writes under `$HOME/.athena-hpc`.
// POSIX only.
//
// It imports nothing of the app's, and ssh2 by its default export, so plain `node` runs it as it is.

import { type ChildProcess, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { type AddressInfo, createServer, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

import type { Connection } from 'ssh2'
import ssh2 from 'ssh2'

const { Server: SshServer, utils } = ssh2

export interface KeyPair {
  private: string
  public: string
}

/**
 * A fresh ed25519 key pair. ssh2's own generator now and then (about 1 in 250) writes a pair that ssh2 cannot parse
 * back ("Malformed OpenSSH private key"), so a pair is only handed out once both halves parse.
 */
export function newKeyPair(): KeyPair {
  for (;;) {
    const pair = utils.generateKeyPairSync('ed25519')

    if (!(utils.parseKey(pair.private) instanceof Error) && !(utils.parseKey(pair.public) instanceof Error)) {
      return pair
    }
  }
}

/** The key line of a public key as `known_hosts` has it, without a comment: `ssh-ed25519 AAAA…`. */
export const keyLine = (publicKey: string): string => publicKey.trim().split(/\s+/).slice(0, 2).join(' ')

export interface ShellNodeOptions {
  /** The home folder of the user on the node. A throwaway folder under a temporary directory. */
  home: string
  /** The node's host key (default: a fresh one). */
  hostKey?: KeyPair
  /** How many sessions one connection may have open, like sshd's `MaxSessions` (default: no limit). */
  maxSessions?: number
  password: string
  /**
   * Folders put before the node's own on the `PATH` of every command, as a cluster's system folders are (F23 slice
   * 06: Slurm's commands are on the cluster's path without a login shell). Default: none.
   */
  path?: readonly string[]
  /** The port on 127.0.0.1 to listen on (default: one the system picks). */
  port?: number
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
 * real home of whoever runs it nor anything in it. Throws otherwise, before anything is started.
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
    PATH: [...(options.path ?? []), '/usr/bin:/bin:/usr/sbin:/sbin'].join(':'),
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
          // Its own session, as under sshd: a signal for the group of whoever started the node never reaches it.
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
    tcp.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })
  node.port = (tcp.address() as AddressInfo).port

  return node
}
