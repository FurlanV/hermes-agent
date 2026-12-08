// The stand-in login node a developer runs to try the HPC cluster tools (dev/hpc-standin.ts): started the way its
// header says, by plain `node`, in a folder of its own under /tmp. What it writes is what the app reads: the pin
// file through `hostKeyTable`, the dev overrides through `hpcClusterLogin`.

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { type AddressInfo, createServer } from 'node:net'
import path from 'node:path'

import { Client } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'

import { hostKeyFingerprint, hostKeyTable, pinnedHostKeys } from './hpc-bridge-keys'
import { hpcClusterLogin } from './hpc-cluster-config'
import { projectFolder } from './hpc-cluster-types'

const SCRIPT = path.join(import.meta.dirname, 'dev', 'hpc-standin.ts')

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer()

    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo

      probe.close(() => resolve(port))
    })
  })

interface Standin {
  child: ChildProcess
  /** What it has printed so far. */
  output: () => string
}

const started: ChildProcess[] = []
const folders: string[] = []

/** Start the script and wait until it says it listens, or until it exits. */
async function standin(args: string[]): Promise<Standin> {
  // ELECTRON_RUN_AS_NODE and the like are not this script's business; a clean, small environment.
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let text = ''

  started.push(child)
  child.stdout.on('data', chunk => (text += String(chunk)))
  child.stderr.on('data', chunk => (text += String(chunk)))

  await new Promise<void>(resolve => {
    const timer = setInterval(() => {
      if (text.includes('Ctrl-C stops it') || child.exitCode !== null) {
        clearInterval(timer)
        resolve()
      }
    }, 20)
  })

  return { child, output: () => text }
}

const printed = (text: string, label: string): string =>
  new RegExp(`^\\s*${label}\\s+(\\S+)`, 'm').exec(text)?.[1] ?? ''

interface Answer {
  code: null | number
  /** The fingerprint of the host key the node showed. */
  fingerprint: string
  stdout: string
}

/** Sign in with a password and run one command, as the app does: nothing of the user's own SSH setup is read. */
const run = (port: number, username: string, password: string, command: string): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const client = new Client()
    let fingerprint = ''

    client.on('error', reject)
    client.on('ready', () => {
      client.exec(command, (error, channel) => {
        if (error) {
          reject(error)

          return
        }

        let stdout = ''
        let code: null | number = null

        channel.on('data', (chunk: Buffer) => (stdout += String(chunk)))
        channel.stderr.resume()
        channel.on('exit', (status: null | number) => (code = status))
        channel.on('close', () => {
          client.end()
          resolve({ code, fingerprint, stdout })
        })
      })
    })
    client.connect({
      host: '127.0.0.1',
      hostVerifier: (key: Buffer) => {
        fingerprint = hostKeyFingerprint(key)

        return true
      },
      password,
      port,
      readyTimeout: 5000,
      username
    })
  })

afterEach(async () => {
  for (const child of started.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        child.once('exit', () => resolve())
        child.kill('SIGTERM')
      })
    }
  }

  for (const folder of folders.splice(0)) {
    rmSync(folder, { force: true, recursive: true })
  }
})

describe.skipIf(process.platform === 'win32')('the stand-in login node a developer runs', () => {
  it('takes the password it printed, runs a command with bash, and writes the files the app reads', async () => {
    const dir = mkdtempSync('/tmp/ahsi-')
    const port = await freePort()

    folders.push(dir)

    const first = await standin(['--dir', dir, '--port', String(port)])
    const text = first.output()
    const real = realpathSync(dir)
    const password = printed(text, 'Password')
    const project = printed(text, 'Project folder')
    const scratch = printed(text, 'Scratch folder')

    expect(text).toContain(`ssh on 127.0.0.1:${port}`)
    expect(printed(text, 'HPC username')).toBe('researcher1')
    expect(password).toMatch(/^[A-Za-z0-9_-]{12}$/)
    // The folders are named as the node resolves them (/tmp is a link on macOS), and pass the form's rules.
    expect(project).toBe(path.join(real, 'projects', 'researcher1'))
    expect(scratch).toBe(path.join(real, 'scratch', 'researcher1'))
    expect(projectFolder(project)).toEqual({ folder: project })
    expect(projectFolder(scratch)).toEqual({ folder: scratch })

    // The app's own readers take the two files: the pin, and the login host.
    const env = { ATHENA_HPC_BRIDGE_HOST_KEYS_FILE: path.join(real, 'host-keys.json') }
    const pins = pinnedHostKeys(hostKeyTable(env, { allowed: true }), '127.0.0.1', port)
    const overrides = JSON.parse(readFileSync(path.join(real, 'dev-overrides.json'), 'utf8'))

    expect(pins.fingerprints.size).toBe(1)
    expect(pins.algorithms).toEqual(['ssh-ed25519'])
    expect(hpcClusterLogin({ config: overrides })).toEqual({ host: '127.0.0.1', port })
    expect(text).toContain(`ATHENA_HPC_BRIDGE_HOST_KEYS_FILE=${path.join(real, 'host-keys.json')}`)
    expect(text).toContain(`ATHENA_DEV_OVERRIDES_FILE=${path.join(real, 'dev-overrides.json')}`)
    expect(statSync(path.join(real, 'host-key')).mode & 0o077).toBe(0)
    expect(statSync(path.join(real, 'password')).mode & 0o077).toBe(0)

    // A password sign-in, and a command run by a real bash in the made-up home.
    const answer = await run(port, 'researcher1', password, `cd ${project} && cat README.txt && echo "home=$HOME"`)

    expect(answer.code).toBe(0)
    expect(answer.stdout).toContain('A made-up project folder')
    expect(answer.stdout).toContain(`home=${path.join(real, 'home', 'researcher1')}`)
    expect(pins.fingerprints.has(answer.fingerprint)).toBe(true)
    await expect(run(port, 'researcher1', 'not the password', 'true')).rejects.toThrow(/authentication/i)

    // Stopped and started again: the same host key and password, so the pin and what the user typed still hold.
    first.child.kill('SIGINT')
    await new Promise<void>(resolve => first.child.once('exit', () => resolve()))
    expect(first.output()).toContain('Stand-in HPC login node stopped.')

    const second = await standin(['--dir', dir, '--port', String(port)])

    expect(second.output()).toContain('kept from an earlier run')
    expect(printed(second.output(), 'Password')).toBe(password)
    expect((await run(port, 'researcher1', password, 'true')).fingerprint).toBe(answer.fingerprint)
  }, 30_000)

  it('makes nothing outside a temporary directory, and says when its port is taken', async () => {
    const outside = `/athena-standin-${process.pid}/node`
    const refused = await standin(['--dir', outside])

    expect(refused.child.exitCode).toBe(1)
    expect(refused.output()).toContain('must be a folder inside a temporary directory')
    expect(existsSync(path.dirname(outside))).toBe(false)

    const dir = mkdtempSync('/tmp/ahsi-')
    const port = await freePort()

    folders.push(dir)
    await standin(['--dir', dir, '--port', String(port)])

    const again = await standin(['--dir', dir, '--port', String(port)])

    expect(again.child.exitCode).toBe(1)
    expect(again.output()).toContain(`port ${port} on 127.0.0.1 is taken`)
  }, 30_000)
})
