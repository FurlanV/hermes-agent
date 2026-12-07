// A stand-in HPC login node for trying the HPC cluster tools (F19) on this computer, without the cluster. Never
// part of the app: a developer runs it in a terminal, from apps/desktop:
//
//   node electron/athena/dev/hpc-standin.ts [--dir <folder>] [--port <port>] [--user <name>] [--password <text>]
//
// It is the login node of the tests (../hpc-standin-node.ts): an SSH server on 127.0.0.1 only, which takes one
// user's password and runs each command with this machine's /bin/bash in a made-up home. No Slurm, no modules.
//
// Everything it makes is in one folder (`--dir`, default /tmp/athena-f19-hpc), which must be inside a temporary
// directory and is never the real home of whoever runs it:
//
//   host-key, host-key.pub   the node's host key, made on the first run and kept
//   password                 the password, made on the first run and kept (or the one `--password` gave)
//   host-keys.json           the pin of that host key, for ATHENA_HPC_BRIDGE_HOST_KEYS_FILE (../hpc-bridge-keys.ts)
//   dev-overrides.json       `hpc.login_host` and `hpc.login_port`, for ATHENA_DEV_OVERRIDES_FILE (../client-config.ts)
//   home/<user>              the user's home on the "cluster"
//   projects/<user>          a project folder, with a small file to read
//   scratch/<user>           a scratch folder
//
// A Desktop build that is not a managed release reads the two JSON files when it is started with
// ATHENA_DEV_OVERRIDES=1. Ctrl-C stops the node and the commands it is running.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { keyLine, type KeyPair, newKeyPair, startShellNode, throwawayHome } from '../hpc-standin-node.ts'

const DEFAULT_DIR = '/tmp/athena-f19-hpc'
const DEFAULT_PORT = 2222
const DEFAULT_USER = 'researcher1'
/** A user name as the settings form takes one (hpc-bridge-types.ts `hpcUsername`). */
const USERNAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/

const say = (line = ''): void => void process.stdout.write(`${line}\n`)

function fail(message: string): never {
  process.stderr.write(`hpc-standin: ${message}\n`)
  process.exit(1)
}

function jsonFile(file: string, data: unknown): void {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

const { values } = parseArgs({
  options: {
    dir: { default: DEFAULT_DIR, type: 'string' },
    help: { short: 'h', type: 'boolean' },
    password: { type: 'string' },
    port: { default: String(DEFAULT_PORT), type: 'string' },
    user: { default: DEFAULT_USER, type: 'string' }
  }
})

if (values.help) {
  say('node electron/athena/dev/hpc-standin.ts [--dir <folder>] [--port <port>] [--user <name>] [--password <text>]')
  say(`defaults: --dir ${DEFAULT_DIR} --port ${DEFAULT_PORT} --user ${DEFAULT_USER}; the password is made and printed`)
  process.exit(0)
}

if (process.platform === 'win32') {
  fail('the stand-in runs commands with /bin/bash: macOS or Linux only')
}

const port = Number(values.port)
const username = values.user

if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  fail(`--port must be a number from 1024 to 65535, not ${values.port}`)
}

if (!USERNAME.test(username)) {
  fail(`--user must be a user name (letters, digits and . _ -), not ${username}`)
}

if (values.password !== undefined && values.password.trim() === '') {
  fail('--password must not be empty')
}

// Where the folder will be, with the links above it followed, before anything is made: inside a temporary
// directory, or nothing is made at all.
let existing = path.resolve(values.dir)
let rest = ''

while (!existsSync(existing)) {
  rest = path.join(path.basename(existing), rest)
  existing = path.dirname(existing)
}

const wanted = path.join(realpathSync(existing), rest)
const temporary = [tmpdir(), '/tmp'].map(folder => realpathSync(folder))

if (!temporary.some(root => wanted.startsWith(`${root}${path.sep}`))) {
  fail(`--dir must be a folder inside a temporary directory (/tmp), never in your own home: ${values.dir}`)
}

mkdirSync(wanted, { mode: 0o700, recursive: true })

const dir = realpathSync(wanted)
const home = path.join(dir, 'home', username)
const project = path.join(dir, 'projects', username)
const scratch = path.join(dir, 'scratch', username)

for (const folder of [home, project, scratch]) {
  mkdirSync(folder, { recursive: true })
}

// The node checks the home again when it starts (`throwawayHome`): never the real home, nor anything in it.
throwawayHome(home)

const sample = path.join(project, 'README.txt')

if (!existsSync(sample)) {
  writeFileSync(sample, 'A made-up project folder on the stand-in login node. Nothing here is real data.\n')
}

const privateKeyFile = path.join(dir, 'host-key')
const publicKeyFile = path.join(dir, 'host-key.pub')
const freshHostKey = !existsSync(privateKeyFile)

if (freshHostKey) {
  const pair = newKeyPair()

  writeFileSync(privateKeyFile, pair.private, { mode: 0o600 })
  writeFileSync(publicKeyFile, `${pair.public.trim()}\n`)
}

if (!existsSync(publicKeyFile)) {
  fail(`${privateKeyFile} has no ${publicKeyFile} beside it: remove it, and a new host key is made`)
}

const hostKey: KeyPair = {
  private: readFileSync(privateKeyFile, 'utf8'),
  public: readFileSync(publicKeyFile, 'utf8').trim()
}

const passwordFile = path.join(dir, 'password')

if (values.password !== undefined) {
  writeFileSync(passwordFile, values.password, { mode: 0o600 })
}

if (!existsSync(passwordFile)) {
  writeFileSync(passwordFile, randomBytes(9).toString('base64url'), { mode: 0o600 })
}

const password = readFileSync(passwordFile, 'utf8')
const hostKeysFile = path.join(dir, 'host-keys.json')
const overridesFile = path.join(dir, 'dev-overrides.json')

const node = await startShellNode({ home, hostKey, password, port, username }).catch((error: unknown) => {
  const code = (error as { code?: string }).code

  return fail(
    code === 'EADDRINUSE'
      ? `port ${port} on 127.0.0.1 is taken: is the stand-in already running? Or give another one with --port`
      : `could not start: ${error instanceof Error ? error.message : String(error)}`
  )
})

// Written once the node listens, so the files never name a port it did not get.
jsonFile(hostKeysFile, { [`127.0.0.1:${node.port}`]: [keyLine(hostKey.public)] })
jsonFile(overridesFile, { hpc: { login_host: '127.0.0.1', login_port: node.port } })

say(`Stand-in HPC login node: ssh on 127.0.0.1:${node.port} (this computer only). No Slurm, no modules.`)
say()
say(`  HPC username     ${username}`)
say(`  Password         ${password}`)
say(`  Project folder   ${project}`)
say(`  Scratch folder   ${scratch}   (an extra write folder)`)
say(`  Home             ${home}`)
say()
say(`  Host key         ${privateKeyFile} (${freshHostKey ? 'made now' : 'kept from an earlier run'})`)
say(`  Host key pin     ${hostKeysFile}`)
say(`  Dev overrides    ${overridesFile}`)
say()
say('A Desktop build that is not a managed release uses it when started with:')
say(`  ATHENA_DEV_OVERRIDES=1`)
say(`  ATHENA_DEV_OVERRIDES_FILE=${overridesFile}`)
say(`  ATHENA_HPC_BRIDGE_HOST_KEYS_FILE=${hostKeysFile}`)
say()
say('Ctrl-C stops it. Sign-ins and commands are listed below.')

let passwordsSeen = 0
let commandsSeen = 0

const report = setInterval(() => {
  for (const answer of node.passwords.slice(passwordsSeen)) {
    say(`[${new Date().toLocaleTimeString()}] sign-in: ${answer === password ? 'password accepted' : 'wrong password'}`)
  }

  for (const command of node.commands.slice(commandsSeen)) {
    const line = command.replace(/\s+/g, ' ')

    say(`[${new Date().toLocaleTimeString()}] command: ${line.length > 100 ? `${line.slice(0, 100)}…` : line}`)
  }

  passwordsSeen = node.passwords.length
  commandsSeen = node.commands.length
}, 500)

let stopping = false

const stop = (): void => {
  if (stopping) {
    return
  }

  stopping = true
  clearInterval(report)
  void node.close().then(() => {
    say('Stand-in HPC login node stopped.')
    process.exit(0)
  })
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)
