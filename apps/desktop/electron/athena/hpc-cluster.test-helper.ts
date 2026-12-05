// Test helper (F19 slice 14): a stand-in HPC cluster login node on loopback. An in-process SSH server that takes one
// user's password (or one public key), answers each `exec` from a handler the test gives, and forwards
// `direct-tcpip` channels like the login node of the bridge tests (hpc-bridge.test-helper.ts, which refuses
// sessions). Nothing here leaves 127.0.0.1, and no real host is ever named in a connection.
//
// And a stand-in for the system's secret store (F19 slice 15, `testCipher`): no test asks the real one.

import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import path from 'node:path'

import { type AuthenticationType, type Connection, Server as SshServer, utils } from 'ssh2'

import { type KeyPair, newKeyPair } from './hpc-bridge.test-helper'
import type { HpcCredentialCipher } from './hpc-credential'

/** What the node answers a command with. */
export interface ExecAnswer {
  code?: number
  /** Never answer: the command hangs until the client gives up. */
  hang?: boolean
  stderr?: string
  stdout?: string
}

export type ExecHandler = (command: string) => ExecAnswer | Promise<ExecAnswer>

export interface ClusterAccount {
  /** How the node asks for the password: SSH `password` (the default), or one hidden `keyboard-interactive` prompt. */
  ask?: 'keyboard-interactive' | 'password'
  password: string
  /** After the right password, ask for a verification code (a partial success), as a node with MFA does. */
  secondFactor?: boolean
  username: string
}

export interface ClusterNodeOptions {
  /** A user who signs in with a password. Mutable: a test changes `password` to play a password change. */
  account?: ClusterAccount
  /** The public key (OpenSSH line) the node's `authorized_keys` holds. */
  authorizedKey?: string
  exec?: ExecHandler
  /** The node's host key (default: a fresh one). Two nodes given the same pair look like one host. */
  hostKey?: KeyPair
  /** Where a forward to `<host>:<port>` really goes on loopback (default: nowhere). */
  route?: (host: string, port: number) => null | number
}

export interface ClusterNode {
  /** Every authentication request received, in order. */
  auth: { method: string; username: string }[]
  close: () => Promise<void>
  /** Every command a signed-in client asked to run, in order. */
  commands: string[]
  /** TCP connections accepted so far. */
  connections: number
  /** Cut every open connection, as a network drop does. */
  drop: () => void
  hostKey: KeyPair
  /** How many commands had their input ended by the client (nothing more can be typed to them). */
  inputsEnded: number
  /** TCP connections open now. */
  open: () => number
  /** Every answer a client gave to a password question, right or wrong, in order. */
  passwords: string[]
  port: number
  /** How many times a client asked for a terminal (it never gets one). */
  ptys: number
}

export async function startClusterNode(options: ClusterNodeOptions = {}): Promise<ClusterNode> {
  const hostKey = options.hostKey ?? newKeyPair()
  const authorized = options.authorizedKey ? utils.parseKey(options.authorizedKey) : null
  const sockets = new Set<Socket>()

  if (authorized instanceof Error) {
    throw authorized
  }

  const ssh = new SshServer({ hostKeys: [hostKey.private] }, (client: Connection) => {
    client.on('error', () => {})
    client.on('authentication', context => {
      node.auth.push({ method: context.method, username: context.username })

      const account = options.account
      const ask = account?.ask ?? 'password'
      const offered: AuthenticationType[] = account ? ['publickey', ask] : ['publickey']

      const judge = (given: string) => {
        node.passwords.push(given)

        if (context.username !== account!.username || given !== account!.password) {
          context.reject(offered)
        } else if (account!.secondFactor) {
          context.reject(['keyboard-interactive'], true)
        } else {
          context.accept()
        }
      }

      if (account && context.method === 'password' && ask === 'password') {
        judge(context.password)
      } else if (account && context.method === 'keyboard-interactive' && ask === 'keyboard-interactive') {
        context.prompt([{ echo: false, prompt: 'Password: ' }], answers => judge(answers[0] ?? ''))
      } else if (
        authorized &&
        context.method === 'publickey' &&
        context.key.algo === authorized.type &&
        context.key.data.length === authorized.getPublicSSH().length &&
        timingSafeEqual(context.key.data, authorized.getPublicSSH()) &&
        (!context.signature || authorized.verify(context.blob!, context.signature, context.hashAlgo) === true)
      ) {
        context.accept()
      } else {
        context.reject(offered)
      }
    })
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        const port = options.route?.(info.destIP, info.destPort) ?? null

        if (port === null) {
          reject()

          return
        }

        const upstream = connect(port, '127.0.0.1')
        upstream.once('error', () => reject())
        upstream.once('connect', () => {
          upstream.removeAllListeners('error')
          upstream.on('error', () => {})
          const channel = accept()
          channel.on('error', () => {})
          channel.once('close', () => upstream.destroy())
          upstream.once('close', () => channel.end())
          channel.pipe(upstream).pipe(channel)
        })
      })
      client.on('session', accept => {
        const session = accept()

        session.on('pty', (_accept, reject) => {
          node.ptys += 1
          reject?.()
        })
        session.on('exec', (acceptExec, _reject, info) => {
          node.commands.push(info.command)
          const stream = acceptExec()
          stream.on('error', () => {})
          stream.on('end', () => {
            node.inputsEnded += 1
          })
          stream.resume()

          void Promise.resolve(options.exec?.(info.command) ?? { code: 127 }).then(answer => {
            if (answer.hang) {
              return
            }

            stream.stderr.write(answer.stderr ?? '')
            stream.write(answer.stdout ?? '')
            stream.exit(answer.code ?? 0)
            stream.end()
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

  const node: ClusterNode = {
    auth: [],
    close: async () => {
      node.drop()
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
    inputsEnded: 0,
    open: () => sockets.size,
    passwords: [],
    port: 0,
    ptys: 0
  }

  await new Promise<void>((resolve, reject) => {
    tcp.once('error', reject)
    tcp.listen(0, '127.0.0.1', () => resolve())
  })
  node.port = (tcp.address() as AddressInfo).port

  return node
}

// ── A login node that really runs the command ───────────────────────────────

/**
 * Answer a command by running it with this machine's `/bin/sh`, as a login node hands a command line to the user's
 * shell. `home` is the made-up home folder: a login shell reads its profile from there, not the developer's.
 * POSIX only.
 */
export function localShell(home: string): ExecHandler {
  return command =>
    new Promise(resolve => {
      execFile(
        '/bin/sh',
        ['-c', command],
        { cwd: home, env: { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin' } },
        (error, stdout, stderr) =>
          resolve({ code: typeof error?.code === 'number' ? error.code : error ? 1 : 0, stderr, stdout })
      )
    })
}

/** What a stand-in Slurm answers. `null`: the program is there and fails. Absent: the program is not installed. */
export interface FakeSlurm {
  /** The accounts `sacctmgr` lists for the user. */
  accounts?: null | readonly string[]
  /** The partitions `sinfo` lists. */
  partitions?: null | readonly string[]
}

/**
 * Put stand-in `sinfo` and `sacctmgr` programs on the path of login shells in `home`, the way a cluster's profile
 * puts Slurm there: a plain `sh -c` does not see them, a login `bash` does. Each call's arguments are appended to
 * `<home>/slurm-calls.log`.
 */
export function installFakeSlurm(home: string, slurm: FakeSlurm): void {
  const bin = path.join(home, 'slurm-bin')
  mkdirSync(bin, { recursive: true })

  const program = (name: string, lines: null | readonly string[] | undefined) => {
    if (lines === undefined) {
      return
    }

    const body =
      lines === null ? `echo "${name}: error: cluster not responding" >&2\nexit 1` : `printf '%s\\n' ${lines.join(' ')}`

    writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$HOME/slurm-calls.log"\n${body}\n`)
    chmodSync(path.join(bin, name), 0o755)
  }

  program('sinfo', slurm.partitions)
  program('sacctmgr', slurm.accounts)
  // A profile that also prints, as many do: the test reads its own marked lines only.
  writeFileSync(path.join(home, '.bash_profile'), `export PATH="${bin}:$PATH"\necho "Welcome to the cluster"\n`)
}

// ── A stand-in secret store ─────────────────────────────────────────────────

export interface TestCipher extends HpcCredentialCipher {
  /** How often the store was asked to encrypt, to decrypt, or whether it can. */
  asked: number
  /** What `isAvailable` answers (a locked keyring, an app that is not ready). */
  available: boolean
  /** What `backend` answers (`basic_text`: Linux with no secret service). */
  name: string
}

/**
 * A secret store for tests: AES-256-GCM under a key made for this cipher, as the real one encrypts under a key of
 * this computer and user. Another `testCipher()` is another computer: it cannot read what this one wrote.
 */
export function testCipher(): TestCipher {
  const key = randomBytes(32)

  const cipher: TestCipher = {
    asked: 0,
    available: true,
    backend: () => cipher.name,
    decrypt: data => {
      cipher.asked += 1
      const opener = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      opener.setAuthTag(data.subarray(12, 28))

      return Buffer.concat([opener.update(data.subarray(28)), opener.final()]).toString('utf8')
    },
    encrypt: text => {
      cipher.asked += 1
      const iv = randomBytes(12)
      const sealer = createCipheriv('aes-256-gcm', key, iv)
      const sealed = Buffer.concat([sealer.update(text, 'utf8'), sealer.final()])

      return Buffer.concat([iv, sealer.getAuthTag(), sealed])
    },
    isAvailable: () => {
      cipher.asked += 1

      return cipher.available
    },
    name: 'gnome_libsecret'
  }

  return cipher
}
