// A stand-in Cloudera AI Workbench for trying Expedition (F28) on this computer, without the VPN. Never part of the
// app: a developer runs it in a terminal, from apps/desktop:
//
//   node electron/athena/dev/expedition-standin.ts [--dir <folder>] [--port <port>] [--key <text>] [--runs-end <seconds>]
//
// It is the workbench of the tests (../expedition-standin.ts): an HTTPS server on 127.0.0.1 only, which takes one
// made-up key and holds two made-up projects in memory. Nothing it holds is kept when it stops.
//
// A run never starts by itself. With `--runs-end` each run is running half that time after it was made and ends after
// all of it, well, or as failed when its arguments hold the word `fail` (F39). No code runs either way.
//
// Everything it writes is in one folder (`--dir`, default /tmp/athena-f28-expedition), which must be inside a
// temporary directory:
//
//   key                    the key, made on the first run and kept (or the one `--key` gave)
//   ca.pem                 the throwaway authority that signed its certificate: what an HTTPS client must trust,
//                          for ATHENA_EXPEDITION_CA_FILE (../expedition-dev.ts)
//   server.pem, server-key.pem   its certificate and private key, made on the first run and kept
//   dev-overrides.json     `expedition.base_url`, for ATHENA_DEV_OVERRIDES_FILE (../client-config.ts)
//
// A Desktop build that is not a managed release reads the overrides file when it is started with
// ATHENA_DEV_OVERRIDES=1 and ATHENA_DEV_OVERRIDES_FILE, and then takes its loopback address with a port; with
// ATHENA_EXPEDITION_CA_FILE naming ca.pem it trusts that authority for that address only (slice 38,
// ../expedition-dev.ts). A managed release ignores all three. athena's docs/f28/try-it has the steps. Ctrl-C stops it.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { FINISHED_STATUSES, newCertificates, type StandinCertificates, startExpeditionStandin } from '../expedition-standin.ts'

const DEFAULT_DIR = '/tmp/athena-f28-expedition'
const DEFAULT_PORT = 9443

const say = (line = ''): void => void process.stdout.write(`${line}\n`)

function fail(message: string): never {
  process.stderr.write(`expedition-standin: ${message}\n`)
  process.exit(1)
}

function jsonFile(file: string, data: unknown): void {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

const { values } = parseArgs({
  options: {
    dir: { default: DEFAULT_DIR, type: 'string' },
    help: { short: 'h', type: 'boolean' },
    key: { type: 'string' },
    port: { default: String(DEFAULT_PORT), type: 'string' },
    'runs-end': { type: 'string' }
  }
})

if (values.help) {
  say('node electron/athena/dev/expedition-standin.ts [--dir <folder>] [--port <port>] [--key <text>] [--runs-end <seconds>]')
  say(`defaults: --dir ${DEFAULT_DIR} --port ${DEFAULT_PORT}; the key is made and printed; a run never ends`)
  process.exit(0)
}

const port = Number(values.port)

if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  fail(`--port must be a number from 1024 to 65535, not ${values.port}`)
}

const runsEnd = values['runs-end'] === undefined ? null : Number(values['runs-end'])

if (runsEnd !== null && !(runsEnd >= 1 && runsEnd <= 3600)) {
  fail(`--runs-end must be a number of seconds from 1 to 3600, not ${values['runs-end']}`)
}

if (values.key !== undefined && !/^\S{8,}$/.test(values.key)) {
  fail('--key must be at least 8 characters, with no spaces')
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
const keyFile = path.join(dir, 'key')
const caFile = path.join(dir, 'ca.pem')
const certFile = path.join(dir, 'server.pem')
const certKeyFile = path.join(dir, 'server-key.pem')
const overridesFile = path.join(dir, 'dev-overrides.json')

if (values.key !== undefined) {
  writeFileSync(keyFile, values.key, { mode: 0o600 })
}

if (!existsSync(keyFile)) {
  writeFileSync(keyFile, `standin-expedition-key-${randomBytes(9).toString('base64url')}`, { mode: 0o600 })
}

const key = readFileSync(keyFile, 'utf8').trim()
const freshCertificate = ![caFile, certFile, certKeyFile].every(file => existsSync(file))

if (freshCertificate) {
  const made = newCertificates()

  writeFileSync(caFile, made.ca)
  writeFileSync(certFile, made.cert)
  writeFileSync(certKeyFile, made.key, { mode: 0o600 })
}

const tls: StandinCertificates = {
  ca: readFileSync(caFile, 'utf8'),
  cert: readFileSync(certFile, 'utf8'),
  key: readFileSync(certKeyFile, 'utf8')
}

const standin = await startExpeditionStandin({ key, port, tls }).catch((error: unknown) => {
  const code = (error as { code?: string }).code

  return fail(
    code === 'EADDRINUSE'
      ? `port ${port} on 127.0.0.1 is taken: is the stand-in already running? Or give another one with --port`
      : `could not start: ${error instanceof Error ? error.message : String(error)}`
  )
})

// Written once it listens, so the file never names a port it did not get.
jsonFile(overridesFile, { expedition: { base_url: standin.url } })

say(`Stand-in workbench: ${standin.url} (this computer only). API v2 only; nothing is kept when it stops.`)
say()
say(`  Address          ${standin.url}`)
say(`  Key              ${key}`)
say(`  User             ${standin.user.username}`)
say(
  `  Projects         ${standin
    .projectList()
    .map(project => project.name)
    .join(', ')}`
)
say()
say(`  CA certificate   ${caFile} (${freshCertificate ? 'made now' : 'kept from an earlier run'})`)
say(`  Dev overrides    ${overridesFile}`)
say()
say('A Desktop build that is not a managed release reaches it when started with:')
say(`  ATHENA_DEV_OVERRIDES=1`)
say(`  ATHENA_DEV_OVERRIDES_FILE=${overridesFile}`)
say(`  ATHENA_EXPEDITION_CA_FILE=${caFile}`)
say()
say('Ctrl-C stops it. Requests are listed below.')

let seen = 0

function moveRuns(seconds: number): void {
  for (const run of standin.runList().filter(({ status }) => !FINISHED_STATUSES.includes(status))) {
    const age = (Date.now() - Date.parse(run.created_at)) / 1000

    if (age >= seconds) {
      standin.advanceRun(run.id, 'ENGINE_RUNNING')
      standin.finishRun(run.id, /\bfail\b/.test(run.arguments) ? 'ENGINE_FAILED' : 'ENGINE_SUCCEEDED', {
        output: 'The stand-in workbench ran nothing. This line is all there is.\n'
      })
    } else if (age >= seconds / 2) {
      standin.advanceRun(run.id, 'ENGINE_RUNNING')
    }
  }
}

const report = setInterval(() => {
  if (runsEnd !== null) {
    moveRuns(runsEnd)
  }

  for (const request of standin.requests.slice(seen)) {
    if (request.status === 0) {
      break
    }

    const sent = request.keyMatched ? 'key' : request.keySent ? 'wrong key' : 'no key'

    say(`[${new Date().toLocaleTimeString()}] ${request.method} ${request.path} → ${request.status} (${sent})`)
    seen += 1
  }
}, 500)

let stopping = false

const stop = (): void => {
  if (stopping) {
    return
  }

  stopping = true
  clearInterval(report)
  void standin.close().then(() => {
    say('Stand-in workbench stopped.')
    process.exit(0)
  })
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)
