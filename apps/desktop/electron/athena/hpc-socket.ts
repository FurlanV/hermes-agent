// Athena HPC cluster (F19 slice 16): the local socket of Electron main.
//
// The `athena_hpc` hermes plugin runs in the hermes daemon and holds no credential and no connection. To act on the
// cluster it sends a request here, and main, which holds the SSH session (hpc-cluster.ts), does it and answers. This
// is the one way from the agent to the cluster, so every limit on what the agent may do there is enforced here in
// main: the plugin is not a boundary, since any program of the user can read the pointer file and speak the protocol.
//
// - Where it listens and how the plugin finds it: hpc-socket-endpoint.ts. The protocol: hpc-socket-types.ts.
// - Other users of the computer are kept out twice. The Unix socket is made with mode 0600 (the umask is narrowed
//   while it is bound, so it is never wider), and the pointer file is 0600. And both sides prove, with an HMAC,
//   that they read the launch's token from the pointer file, before either acts.
// - A connection that has not sent a request that proves itself within `handshakeMs` is dropped. A request has a
//   deadline (its operation's, at most `HPC_SOCKET_MAX_DEADLINE_MS`); main pings while it works, so the plugin can
//   tell a long request from a frozen main. The plugin closing the connection tells the operation that nobody
//   waits for its answer any more (its signal aborts).
// - Every request passes `admit` before its operation runs: the one place for the checks every operation gets.
// - "Pause cluster access" (slice 36) is one of them. While the user has the switch on (`HpcSocketOptions.paused`,
//   which is `HpcCluster.paused`), every request is answered `paused`, whatever it asks for: `status` too. When
//   the switch is turned on, the requests being worked on are answered `paused` (`pause`), the agent's running
//   commands are hung up and its session dialogs closed. The check is here in main, so a request written straight
//   to the socket is refused the same. The sign-in, the accepted sessions and the shells' state on the cluster
//   are kept: with the switch off again the next request goes on where it was.
// - The socket is feature row F19's: main listens only while the row is on in an Athena build
//   (`installAthenaHpcSocket`), and stops, removing the pointer file, when the row goes off and when the app quits.
// - The log names the listen path, a refused request and errors; never the token, a proof, or a request's arguments.
// - The server is not the HPC's alone (F28 slice 05): its files (`HpcSocketOptions.files`), its error texts
//   (`errors`) and its name in the log (`label`) are options, with the HPC's as the defaults, and its operations and
//   checks were options already. A second server with its own pointer file can listen beside the HPC's. The
//   Expedition server also checks the role's level (`levelAllowed`, F28 slice 15), after the operation is found; the
//   HPC's passes none.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { type HpcAgentSessionTimings, hpcToldEnded, installAthenaHpcAgentSessions } from './hpc-agent-session'
import { hpcAskFirstOp } from './hpc-ask-first'
import type { HpcCluster } from './hpc-cluster'
import { HpcClusterChats } from './hpc-cluster-chats'
import { hpcAskFirstCommands, hpcDeniedCommands, hpcDeniedPaths, hpcSlurmSite, hpcSmallJobLimits } from './hpc-cluster-config'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import type { HpcCredentialCipher } from './hpc-credential'
import { checkHpcCommand, hpcCommandCheck } from './hpc-deny-list'
import { hpcFactsOn } from './hpc-facts'
import { hpcFilesOp } from './hpc-files'
import { hpcCancelAskOp, hpcCancelOp, hpcJobsOp } from './hpc-job-list'
import { installHpcJobNotices } from './hpc-job-notice'
import { HpcJobWatch, type HpcJobWatchOptions } from './hpc-job-watch'
import { type HpcJobsTimings, installAthenaHpcJobs } from './hpc-jobs'
import { hpcRouteModel, profileGatewayUrl, readModelRoute } from './hpc-model-route'
import { type HpcRefusalRecorder, hpcRefusalRecorder, type HpcRefusedTool } from './hpc-refusal-record'
import { hpcChatKey, hpcRunOp } from './hpc-run'
import { HpcShell } from './hpc-shell'
import { HpcSlurmPrograms, type HpcSlurmTrust } from './hpc-slurm-programs'
import {
  chooseHpcSocketEndpoint,
  clearStaleSocket,
  type HpcSocketEndpoint,
  removeHpcSocketPointer,
  writeHpcSocketPointer
} from './hpc-socket-endpoint'
import {
  HPC_SOCKET_ERRORS,
  HPC_SOCKET_FILES,
  HPC_SOCKET_MAX_DEADLINE_MS,
  HPC_SOCKET_MAX_LINE_BYTES,
  HPC_SOCKET_VERSION,
  hpcDeadlineOf,
  HpcSocketError,
  type HpcSocketErrorCode,
  type HpcSocketErrorTexts,
  type HpcSocketFiles,
  type HpcSocketOp,
  type HpcSocketOps,
  type HpcSocketRequest
} from './hpc-socket-types'
import { hpcStatusOp } from './hpc-status'
import { HpcTierReader } from './hpc-tiers'
import { hpcTransferOp } from './hpc-transfer'
import { hpcViewChannel, hpcViewOn, installAthenaHpcView } from './hpc-view'
import { HPC_CLUSTER_CHATS_CHANNELS, HPC_MODEL_REFUSED_CHANNEL } from './hpc-view-types'
import { onMainPoliciesChanged } from './main-policy'
import { ProjectApprovals } from './project-approvals'
import { installAthenaProjectAsks, projectAsks } from './project-asks'
import { installAthenaProjectBring } from './project-bring'
import { allProjects } from './project-chats'
import { installHpcProjectFiles } from './project-files'
import { installProjectFolderJobs } from './project-folder-jobs'
import { installAthenaForeignJobs, projectLevelBack } from './project-foreign-jobs'
import { installHpcLocationCheck } from './project-locations'
import { sealProjectNote } from './project-note'
import { projectProposer } from './project-proposals'
import { hpcProjectReads, PROJECT_PRINTS_OP } from './project-reads'
import { projectRules } from './project-rules'
import { installAthenaProjectRules } from './project-rules-ipc'
import { type RunStop, runStopFromEnv } from './project-run-dev'
import { installAthenaProjectRuns, type ProjectRunTimings } from './project-runs'
import { ProjectSlices } from './project-slices'
import { SmallJobs } from './project-small-jobs'
import { installAthenaSmallJobs } from './project-small-jobs-ipc'
import { SmallJobRecord } from './project-small-record'
import { ProjectStops } from './project-stops'

export interface HpcSocketTimings {
  /** How long a connection has to send a request that proves itself. */
  handshakeMs: number
  /** The pause between two pings while a request is worked on. The plugin gives up after three missed ones. */
  pingMs: number
  /** How long a socket file found at start is given to answer the probe. */
  probeMs: number
}

export const HPC_SOCKET_TIMINGS: HpcSocketTimings = Object.freeze({
  handshakeMs: 5000,
  pingMs: 15_000,
  probeMs: 1000
})

/** More open connections than any agent needs; past it a new one is refused, so a loop cannot fill main. */
const MAX_CONNECTIONS = 64

/** The longest nonce and request id read: both are short random hex. */
const MAX_WORD_LENGTH = 128

export interface HpcSocketOptions {
  /** `$HERMES_HOME/athena`: the pointer file lives here, and the socket when the path is short enough. */
  athenaDir: string
  /** Whether feature row F19 lets a request run now. Asked for every request. */
  enabled: () => boolean
  /** What a refused request is told, by its word (default: the HPC's texts, `HPC_SOCKET_ERRORS`). */
  errors?: HpcSocketErrorTexts
  /** The names of the socket and its pointer file (default: the HPC's, `hpc.sock` and `hpc-socket.json`). */
  files?: HpcSocketFiles
  /** The server's name in the log, after `[athena] ` (default: `hpc socket`). */
  label?: string
  log?: (line: string) => void
  /** The operations, by the name a request gives (`op`). */
  ops: HpcSocketOps
  /**
   * Whether the model that asked for a request may use the HPC tools (F26, hpc-model-route.ts). Asked for every
   * request after the pause; a refusal is answered `model_not_allowed` and handed to `onModelRefused`. Absent: every
   * model may (tests of other rules).
   */
  modelAllowed?: (request: HpcSocketRequest) => boolean
  /** Told of every request refused `model_not_allowed`: main records it and tells the window. */
  onModelRefused?: (request: HpcSocketRequest) => void
  /**
   * Whether the user's role may run the request's operation (F28 slice 15: the Expedition socket's level). Asked for
   * every request after its operation is found; a refusal is answered `level_not_allowed` and handed to
   * `onLevelRefused`. A check that throws refuses too. Absent: every operation may (the HPC's server).
   */
  levelAllowed?: (request: HpcSocketRequest) => boolean
  /** Told of every request refused `level_not_allowed`: main records it. */
  onLevelRefused?: (request: HpcSocketRequest) => void
  /** Told of every request admitted (F26 slice 16: the chat that used the cluster is marked). Never throws out. */
  onAdmitted?: (request: HpcSocketRequest) => void
  /** Whether the user has paused the agent's cluster access. Asked for every request (default: never). */
  paused?: () => boolean
  /** Tests (default: this computer's). */
  platform?: NodeJS.Platform
  /** Tests: where the folder of the short socket path is made. */
  runtimeDir?: string
  timings?: Partial<HpcSocketTimings>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** A short string of a message, or null. */
const word = (value: unknown): null | string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_WORD_LENGTH ? value : null

function parseLine(line: string): null | Record<string, unknown> {
  try {
    const message: unknown = JSON.parse(line)

    return isRecord(message) ? message : null
  } catch {
    return null
  }
}

/** The proof that the sender read this launch's token: see hpc-socket-types.ts. */
const proofOf = (token: string, label: 'client' | 'server', nonce: string): string =>
  createHmac('sha256', token).update(`${label}:${nonce}`).digest('hex')

function sameProof(given: unknown, expected: string): boolean {
  const mine = Buffer.from(expected)
  const theirs = Buffer.from(typeof given === 'string' ? given : '')

  return mine.length === theirs.length && timingSafeEqual(mine, theirs)
}

/** The request of a line that proved itself, or null when it is not one. */
function readRequest(message: Record<string, unknown>): HpcSocketRequest | null {
  const id = word(message.id)
  const op = word(message.op)
  const args = message.args ?? {}

  return message.type === 'request' && id && op && isRecord(args)
    ? { args, id, op, route: readModelRoute(message.route) }
    : null
}

/** Rejects when the signal aborts, with its reason. */
const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

/** A Unix socket bound with mode 0600 from the start, or a named pipe; resolves once it listens. */
function listen(server: Server, endpoint: HpcSocketEndpoint): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', () => {
      server.removeListener('error', reject)
      resolve()
    })

    if (endpoint.transport === 'pipe') {
      // Never `readableAll` or `writableAll`: they open the pipe to every user of the computer.
      server.listen({ exclusive: true, path: endpoint.path })

      return
    }

    // The path is bound inside `listen`, under this umask: there is no moment in which the socket is wider.
    const umask = process.umask(0o177)

    try {
      server.listen(endpoint.path)
    } finally {
      process.umask(umask)
    }
  })
}

export class HpcSocketServer {
  private readonly errors: HpcSocketErrorTexts
  private readonly files: HpcSocketFiles
  private readonly label: string
  private readonly log: (line: string) => void
  private readonly timings: HpcSocketTimings
  private readonly connections = new Set<Socket>()
  /** The requests being worked on: each one's way to stop waiting for its operation. */
  private readonly calls = new Set<AbortController>()

  /** Whether main should be listening, as `start` and `stop` last said. A start that is under way looks again. */
  private wanted = false
  /** One start at a time, each after the one before. */
  private settling: Promise<void> = Promise.resolve()
  private server: null | Server = null
  /** This launch's token (the pointer file names it); null while not listening. */
  private token: null | string = null

  constructor(private readonly options: HpcSocketOptions) {
    this.errors = options.errors ?? HPC_SOCKET_ERRORS
    this.files = options.files ?? HPC_SOCKET_FILES
    this.label = `[athena] ${options.label ?? 'hpc socket'}`
    this.log = options.log ?? (() => {})
    this.timings = { ...HPC_SOCKET_TIMINGS, ...options.timings }
  }

  get listening(): boolean {
    return this.server !== null
  }

  /** Listen, and write the pointer file once listening. Resolves when that is done, or was found impossible. */
  start(): Promise<void> {
    this.wanted = true
    this.settling = this.settling.then(() => (this.wanted && !this.server ? this.open() : undefined))

    return this.settling
  }

  /** Stop listening: the pointer file is removed, open connections are cut and their operations aborted. */
  stop(): void {
    this.wanted = false
    this.close()
  }

  /**
   * The user paused the agent's cluster access: every request being worked on is answered `paused` now. What its
   * operation still does is nobody's answer any more; whoever runs the commands stops them.
   */
  pause(): void {
    for (const calling of this.calls) {
      calling.abort(new HpcSocketError('paused'))
    }
  }

  private async open(): Promise<void> {
    const server = createServer(socket => this.accept(socket))

    try {
      // A Profile nothing of Athena's was saved in yet.
      mkdirSync(this.options.athenaDir, { recursive: true })

      const endpoint = chooseHpcSocketEndpoint({ ...this.options, files: this.files })

      if (endpoint.transport === 'unix' && !(await clearStaleSocket(endpoint.path, this.timings.probeMs))) {
        this.log(`${this.label}: not listening: ${endpoint.path} is in use (another Athena is running?)`)

        return
      }

      server.maxConnections = MAX_CONNECTIONS
      await listen(server, endpoint)

      if (endpoint.transport === 'unix') {
        chmodSync(endpoint.path, 0o600)
      }

      if (!this.wanted) {
        server.close()

        return
      }

      const token = randomBytes(32).toString('hex')

      this.server = server
      this.token = token
      server.on('error', error => this.log(`${this.label}: ${error.message}`))
      // Written last: a plugin that finds the file finds a listener.
      writeHpcSocketPointer(
        this.options.athenaDir,
        {
          path: endpoint.path,
          pid: process.pid,
          token,
          transport: endpoint.transport,
          v: HPC_SOCKET_VERSION
        },
        this.files.pointer
      )
      this.log(`${this.label}: listening on ${endpoint.path}`)
    } catch (error) {
      this.close()
      server.close()
      this.log(`${this.label}: not listening: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private close(): void {
    if (this.token) {
      removeHpcSocketPointer(this.options.athenaDir, this.token, this.files.pointer)
    }

    // Closing the server removes the socket file.
    this.server?.close()
    this.server = null
    this.token = null

    for (const socket of this.connections) {
      socket.destroy()
    }
  }

  /** One connection: the two hellos, then one request, which is handed to `serve`. */
  private accept(socket: Socket): void {
    const token = this.token
    let nonce: null | string = null
    let reading = true
    let buffer = ''

    const handshake = setTimeout(() => socket.destroy(), this.timings.handshakeMs)

    this.connections.add(socket)
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(handshake)
      this.connections.delete(socket)
    })

    const next = (message: null | Record<string, unknown>): void => {
      if (!token || !message) {
        socket.destroy()
      } else if (nonce === null) {
        const theirs = message.type === 'hello' && message.v === HPC_SOCKET_VERSION ? word(message.nonce) : null

        if (!theirs) {
          socket.destroy()

          return
        }

        nonce = randomBytes(16).toString('hex')
        socket.write(
          `${JSON.stringify({ nonce, proof: proofOf(token, 'server', theirs), type: 'hello', v: HPC_SOCKET_VERSION })}\n`
        )
      } else {
        // One request per connection: nothing after it is read.
        reading = false
        clearTimeout(handshake)
        void this.serve(socket, message, proofOf(token, 'client', nonce))
      }
    }

    socket.on('data', (chunk: string) => {
      buffer = reading ? buffer + chunk : ''

      if (buffer.length > HPC_SOCKET_MAX_LINE_BYTES) {
        socket.destroy()

        return
      }

      for (let end = buffer.indexOf('\n'); reading && end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end)

        buffer = buffer.slice(end + 1)
        next(parseLine(line))
      }
    })
  }

  private modelAllowed(request: HpcSocketRequest): boolean {
    try {
      return this.options.modelAllowed?.(request) ?? true
    } catch {
      return false
    }
  }

  private levelAllowed(request: HpcSocketRequest): boolean {
    try {
      return this.options.levelAllowed?.(request) ?? true
    } catch {
      return false
    }
  }

  /**
   * Every request passes here before its operation runs, whatever it asks for: the one place for what main checks
   * of all of them. Answers the operation, or throws the fixed error the request gets instead.
   */
  private admit(request: HpcSocketRequest): HpcSocketOp {
    if (!this.options.enabled()) {
      throw new HpcSocketError('unavailable')
    }

    // Before the operation is even looked up: paused, every request gets the same answer.
    if (this.options.paused?.()) {
      throw new HpcSocketError('paused')
    }

    // F26: only a model the client config allows may use the cluster. A check that throws refuses too.
    if (this.options.modelAllowed && !this.modelAllowed(request)) {
      this.options.onModelRefused?.(request)
      throw new HpcSocketError('model_not_allowed')
    }

    if (!Object.hasOwn(this.options.ops, request.op)) {
      throw new HpcSocketError('unknown_op')
    }

    // F28 slice 15: an operation the role's level does not allow, once it is known which one it is.
    if (this.options.levelAllowed && !this.levelAllowed(request)) {
      this.options.onLevelRefused?.(request)
      throw new HpcSocketError('level_not_allowed')
    }

    try {
      this.options.onAdmitted?.(request)
    } catch (error) {
      this.log(`${this.label}: could not mark a chat that used the cluster (${String(error)})`)
    }

    return this.options.ops[request.op]!
  }

  /** Answer the one request of a connection, and close. */
  private async serve(socket: Socket, message: Record<string, unknown>, proof: string): Promise<void> {
    const id = word(message.id) ?? ''

    const refuse = (code: HpcSocketErrorCode) =>
      socket.end(
        `${JSON.stringify({ error: code, id, message: this.errors[code], ok: false, type: 'result' })}\n`
      )

    if (!sameProof(message.proof, proof)) {
      this.log(`${this.label}: refused a request that did not prove it read the pointer file`)
      refuse('unauthorized')

      return
    }

    const request = readRequest(message)

    if (!request) {
      refuse('bad_request')

      return
    }

    const calling = new AbortController()
    // The plugin left (its tool call was cancelled), or main stops: nobody waits for the answer any more.
    const left = () => calling.abort()
    const ping = setInterval(() => socket.write('{"type":"ping"}\n'), this.timings.pingMs)
    let deadline: ReturnType<typeof setTimeout> | undefined

    socket.once('close', left)
    this.calls.add(calling)

    try {
      const op = this.admit(request)

      deadline = setTimeout(
        () => calling.abort(new HpcSocketError('timeout')),
        Math.min(hpcDeadlineOf(op), HPC_SOCKET_MAX_DEADLINE_MS)
      )

      const running = op.run(request.args, { signal: calling.signal })

      // The operation may end after the abort has answered: nobody is left to hear how.
      running.catch(() => {})

      const result = await Promise.race([running, aborted(calling.signal)])
      const line = `${JSON.stringify({ id: request.id, ok: true, result, type: 'result' })}\n`

      if (Buffer.byteLength(line) > HPC_SOCKET_MAX_LINE_BYTES) {
        throw new HpcSocketError('too_large')
      }

      socket.end(line)
    } catch (error) {
      if (socket.destroyed) {
        // The plugin left: there is nobody to answer.
        return
      }

      if (!(error instanceof HpcSocketError)) {
        this.log(`${this.label}: ${request.op} failed: ${error instanceof Error ? error.message : String(error)}`)
      }

      refuse(error instanceof HpcSocketError ? error.code : 'failed')
    } finally {
      this.calls.delete(calling)
      socket.removeListener('close', left)
      clearInterval(ping)
      clearTimeout(deadline)
    }
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallHpcSocketOptions {
  /**
   * Whether the model that asked for a request may use the HPC tools (F26). Default: the route the request carries
   * is a model the verified client config allows (hpc-model-route.ts). Tests of other rules stand it aside with
   * `everyModel` (hpc-socket.test-helper.ts); nothing in the app passes it.
   */
  modelAllowed?: (request: HpcSocketRequest) => boolean
  /** The app's windows: a proposed session is shown in them, and only they can accept it (hpc-agent-session.ts). */
  allWindows: () => readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[]
  /** `on('will-quit')`: the socket and its pointer file go with the app. */
  app: { on: (event: 'will-quit', listener: () => void) => unknown }
  athenaDir: string
  /** Draw the user's eye to the Athena window without taking the focus: a session waits for an answer there. */
  attention?: () => void
  /** The running client-config source: its snapshot says whether row F19 is on. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /** The HPC cluster (`installAthenaHpcCluster`): the operations work over its session. */
  cluster: HpcCluster
  /** The session and job dialogs' channels (`athena:hpc:session:*`, `athena:hpc:job:*`) are registered here. */
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
  platform?: NodeJS.Platform
  runtimeDir?: string
  sessionTimings?: Partial<HpcAgentSessionTimings>
  /** The clock the projects' jobs are counted by (tests). */
  now?: () => number
  /** The job dialog's waits (tests). */
  jobTimings?: Partial<HpcJobsTimings>
  /** A notification of the system's when a job Athena submitted ends (slice 31). */
  notify?: HpcJobWatchOptions['notify']
  /**
   * The primary window, which puts a job-end notice into the chat that submitted the job (slice 31,
   * hpc-job-notice.ts). Without it no chat is told; the end is in the next `hpc_jobs`.
   */
  primaryWindow?: () => null | Pick<BrowserWindow, 'isDestroyed' | 'webContents'>
  /** The watch of Athena's jobs: its pace and waits (tests). */
  watchTimings?: Pick<HpcJobWatchOptions, 'paceMs' | 'readTimeoutMs'>
  /** The waits of the look for runs whose answer was lost (tests). */
  runTimings?: Partial<ProjectRunTimings>
  /** Where a submission waits (tests; default: where the development switch says, project-run-dev.ts). */
  runStop?: RunStop
  /** What seals the key of main's note of the projects' levels (F39 slice 05). Without it the note has no signature. */
  credentialCipher?: HpcCredentialCipher
  /** How long a question before a cancel waits for the user (tests). */
  askWaitMs?: number
  /** Which programs of the cluster are Slurm's own (tests; default: those only root may change). */
  slurmTrust?: HpcSlurmTrust
  /** How long a notice's delivery may take (tests). */
  noticeTimeoutMs?: number
  timings?: Partial<HpcSocketTimings>
}

/** The agent's tool behind each operation of the socket, for the record of a refusal. */
const HPC_OP_TOOLS: Readonly<Record<string, HpcRefusedTool>> = {
  ask_first: 'hpc_run',
  cancel: 'hpc_cancel',
  cancel_ask: 'hpc_cancel',
  files: 'hpc_files',
  jobs: 'hpc_jobs',
  project_names: 'hpc_files',
  project_read: 'hpc_files',
  project_runs: 'hpc_jobs',
  run: 'hpc_run',
  session: 'hpc_session',
  status: 'hpc_status',
  submit: 'hpc_submit',
  transfer: 'hpc_transfer'
}

/** The agent's eight tools, as the plugin names them. */
const HPC_TOOLS: ReadonlySet<string> = new Set(Object.values(HPC_OP_TOOLS))

/**
 * What main does with a request refused `model_not_allowed` (F26 slices 05 and 07): record it (the agent's tool, the
 * operation; never the model or the address), and tell the windows which chat it was, so that chat's composer says
 * why. The plugin's own refusals reach here too: its hook sends a `model_refused` notice, naming the tool and with
 * the refused route, which the check refuses in turn.
 */
export function hpcModelRefusedHandler(options: {
  allWindows: InstallHpcSocketOptions['allWindows']
  clientConfig: InstallHpcSocketOptions['clientConfig']
  record: HpcRefusalRecorder
}): (request: HpcSocketRequest) => void {
  return request => {
    const named = request.op === 'model_refused' ? String(request.args.tool ?? '') : ''
    const tool = HPC_TOOLS.has(named) ? (named as HpcRefusedTool) : (HPC_OP_TOOLS[request.op] ?? 'hpc_status')

    options.record(tool, { code: 'model_not_allowed', subject: request.op === 'model_refused' ? 'call' : request.op })

    if (!hpcViewOn(options.clientConfig)) {
      return
    }

    const chat = typeof request.args.chat === 'string' && request.args.chat ? request.args.chat : null

    for (const win of options.allWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(HPC_MODEL_REFUSED_CHANNEL, { chat })
      }
    }
  }
}

export function installAthenaHpcSocket(options: InstallHpcSocketOptions): HpcSocketServer {
  // The socket is row F19's: with the row off, or in a stock build, main does not listen and writes no pointer file.
  const enabled = () => {
    const snapshot = options.clientConfig()?.snapshot() ?? null

    return Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(HPC_CLUSTER_FEATURE))
  }

  // The agent's shell on the cluster (slice 17): its commands run on the cluster's connection.
  const paused = () => options.cluster.paused
  const shell = new HpcShell({ paused, scrubber: () => options.cluster.scrubber() })

  // What main refuses to run on the cluster (slice 21): the list in the Desktop's code, and the programs the signed
  // client config adds, read from the snapshot each time so a config sync takes effect at once. A refusal is
  // recorded as a policy decision.
  const denied = () => hpcDeniedCommands(options.clientConfig()?.snapshot() ?? null)
  // The folders the signed client config keeps the agent out of (slice 25), read the same way.
  const deniedPaths = () => hpcDeniedPaths(options.clientConfig()?.snapshot() ?? null)
  const username = () => options.cluster.state().settings.username
  const recordRefusal = hpcRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  // The cluster's wall-time tiers (F23 slices 06 and 07): read once per connection, the first time `hpc_status` or a
  // job proposal asks, while row F23 is on.
  const tiers = new HpcTierReader({ on: () => hpcFactsOn(options.clientConfig()?.snapshot() ?? null) })

  // How far Athena may go in a chat's project, and which project that is (F39 slice 05): main's own answer to both.
  sealProjectNote(options.athenaDir, options.credentialCipher)

  const rules = projectRules(options)

  // What the user approved of the plans' slices: the plugin's database alone does not say it (F39 slice 11).
  const approvals = new ProjectApprovals({ athenaDir: options.athenaDir, log: options.log, sign: text => rules.sign(text) })

  // The slices of the projects' plans (F39 slice 11): what a chat's or a ticket's job is held to.
  const slices = new ProjectSlices({
    approvals,
    athenaDir: options.athenaDir,
    // A script that is on this computer goes there by slice 13's copy, which asks nobody: ProjectSlices compares its
    // SHA-256 with the approved one before and after.
    bring: ask => bring.sendTo(ask),
    deniedPaths,
    now: options.now,
    on: () => rules.pauses(),
    paused: project => rules.paused(project),
    pausedIn: chat => rules.pausedIn(chat)
  })

  // The small jobs of slices, which go without asking in a project at "Runs small jobs" (F39 slice 17).
  const small = new SmallJobs({
    limits: () => hpcSmallJobLimits(options.clientConfig()?.snapshot() ?? null),
    named: project => allProjects(path.dirname(options.athenaDir))?.find(({ id }) => id === project) ?? null,
    now: options.now,
    on: () => rules.hasSmall(),
    onRan: notice => tellSmall(notice),
    record: new SmallJobRecord(options.athenaDir, text => rules.sign(text), options.log),
    rules,
    runs: () => runs.whole(),
    slices
  })

  const level = installAthenaProjectRules({
    allWindows: options.allWindows,
    clientConfig: options.clientConfig,
    ipcMain: options.ipcMain,
    onChosen: () => small.changed(),
    onSmall: before => small.renew(before),
    rules
  })

  // What main asks the user itself in a project: here before a job is cancelled, on Expedition before a write too.
  const asks = projectAsks(options.athenaDir)
  const stops = new ProjectStops({ asks, athenaDir: options.athenaDir, rules })

  const asked = installAthenaProjectAsks({
    allWindows: options.allWindows,
    asks,
    attention: options.attention,
    clientConfig: options.clientConfig,
    ipcMain: options.ipcMain,
    rules,
    waitMs: options.askWaitMs
  })

  // The sessions the user accepts for the agent (slice 19): proposed over the socket, accepted only in a window.
  const sessions = installAthenaHpcAgentSessions({
    allWindows: options.allWindows,
    athenaDir: options.athenaDir,
    attention: options.attention,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    deniedPaths,
    ipcMain: options.ipcMain,
    log: options.log,
    // A session's environment setup is commands: it passes the same check.
    refuses: (commands, writeFolders) => {
      const refusal = checkHpcCommand(commands, {
        denied: denied(),
        deniedPaths: deniedPaths(),
        username: username(),
        writeFolders
      })

      if (refusal) {
        recordRefusal('hpc_session', refusal)
      }

      return refusal !== null
    },
    rules,
    shell,
    timings: options.sessionTimings
  })

  // Slurm's own programs on each connection, for main's own commands (F39 slice 05), while row F39 is on.
  const slurm = new HpcSlurmPrograms({
    log: options.log,
    on: () => runs.on(),
    site: () => hpcSlurmSite(options.clientConfig()?.snapshot() ?? null),
    trust: options.slurmTrust
  })

  // The jobs the agent submits (slice 27): proposed over the socket with their resources, approved only in a window,
  // and submitted by main with the approved numbers.
  const jobs = installAthenaHpcJobs({
    allWindows: options.allWindows,
    athenaDir: options.athenaDir,
    attention: options.attention,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    deniedPaths,
    ipcMain: options.ipcMain,
    log: options.log,
    rules: {
      any: () => rules.any(),
      forbids: (chat, action) => rules.forbids(chat, action),
      forChat: chat => rules.forChat(chat),
      propose: projectProposer({
        athenaDir: options.athenaDir,
        log: options.log,
        projectOf: chat => rules.forChat(chat)?.project?.id ?? null,
        told: () => runs.proposed()
      }),
      shown: chat => rules.shown(chat),
      small,
      ticket: run => slices.ticket(run),
      work: (chat, workflow) => slices.work(chat, workflow),
      workflow: (folder, key) => foreign.workflow(folder, key)
    },
    // Every job is in the record of the projects' runs too, while row F39 is on (project-runs.ts), and is written down
    // there before it reaches the cluster.
    runs: {
      begin: start => runs.begin(start),
      keeps: ticket => runs.keeps(ticket),
      lost: (token, ms) => runs.lost(token, ms),
      notSubmitted: token => runs.notSubmitted(token),
      over: token => runs.over(token),
      repeated: job => runs.repeated(job),
      submitted: submitted => runs.submitted(submitted),
      unsettled: () => runs.unsettled()
    },
    runStop:
      options.runStop ?? runStopFromEnv(process.env, () => options.clientConfig()?.snapshot() ?? null, options.log),
    sessions,
    // A workflow run's command (slice 28) passes the deny list as an hpc_run command does, with the workflow
    // managers let through; a refusal is recorded the same way.
    workflowCheck: hpcCommandCheck({
      denied,
      deniedPaths,
      onRefused: refusal => recordRefusal('hpc_submit', refusal),
      username,
      workflow: true,
      writeFolders: chat => sessions.folders(hpcChatKey(options.athenaDir, chat))?.write ?? null
    }),
    shell,
    slurm,
    // With row F23 on, the dialog says which wall-time tier the job falls in (F23 slice 07).
    tiers,
    timings: options.jobTimings
  })

  /** The write folders of a chat's accepted session; null when it has none. */
  const writeFolders = (chat: null | string) => sessions.folders(hpcChatKey(options.athenaDir, chat))?.write ?? null

  // A second look at Athena's jobs (slice 31): main notices when one ends, and the primary window tells the chat.
  const deliver = options.primaryWindow
    ? installHpcJobNotices({
        allWindows: options.allWindows,
        clientConfig: options.clientConfig,
        ipcMain: options.ipcMain,
        log: options.log,
        primaryWindow: options.primaryWindow,
        timeoutMs: options.noticeTimeoutMs
      })
    : undefined

  const watch = new HpcJobWatch({
    active: () => runs.activeJobs(),
    athenaDir: options.athenaDir,
    cluster: options.cluster,
    deliver,
    enabled,
    foreign: { asks: () => foreign.asks(), seen: read => foreign.seen(read) },
    log: options.log,
    notify: options.notify,
    onRead: read => {
      runs.seen(read)
      // Its results may be there to copy (F39 slice 13).
      void bring.look()
    },
    ...options.watchTimings
  })

  // What the windows are shown of the cluster (F20, hpc-view.ts): the user's jobs, one job's output and its cancel,
  // and the agent's sessions with the user's acts on one (stop its command, end it, change it).
  // The user's own, so not behind the socket and not stopped by the pause; each call asks rows F19 and F20.
  const view = installAthenaHpcView({
    allWindows: options.allWindows,
    athenaDir: options.athenaDir,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    ipcMain: options.ipcMain,
    log: options.log,
    sessions,
    shell
  })

  // The runs of the projects' work (F39): their record, and the user's Submit, cancel and log on a ticket.
  const runs = installAthenaProjectRuns({
    allWindows: options.allWindows,
    athenaDir: options.athenaDir,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    deniedPaths,
    ipcMain: options.ipcMain,
    jobs,
    log: options.log,
    onQueueChanged: how => {
      // The HPC page's next list is read from the cluster.
      view.jobs.forget()

      if (how === 'cancelled') {
        void watch.tick()
      }
    },
    now: options.now,
    approvals,
    sessions,
    slices,
    small,
    timings: options.runTimings
  })

  const tellSmall = installAthenaSmallJobs({
    allWindows: options.allWindows,
    attention: options.attention,
    clientConfig: options.clientConfig,
    ipcMain: options.ipcMain,
    run: payload => runs.runSmall(payload),
    small
  })

  // The jobs in the projects' folders that were not started from here (F39 slice 22).
  const foreign = installAthenaForeignJobs({
    allWindows: options.allWindows,
    athenaDir: options.athenaDir,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    ipcMain: options.ipcMain,
    log: options.log,
    onChange: () => runs.proposed(),
    onQueueChanged: () => {
      view.jobs.forget()
      void watch.tick()
    },
    rules: {
      fallBack: (project, job) => {
        rules.fallBack(project, job)
        small.changed()
        level.tell()
      },
      on: () => rules.on()
    },
    running: key => shell.running(key),
    runs
  })

  // What a folder on the cluster is, before the user puts it in a project (F39 slice 04), and what is in it (slice 12).
  const place = {
    allWindows: options.allWindows,
    clientConfig: options.clientConfig,
    cluster: options.cluster,
    deniedPaths,
    ipcMain: options.ipcMain
  }

  installHpcLocationCheck(place)
  installHpcProjectFiles(place)
  installProjectFolderJobs(options)

  // Pull, clone, copies and moves: the user's own clicks, and the results of a run that ended (F39 slice 13).
  const bring = installAthenaProjectBring({ ...place, athenaDir: options.athenaDir, log: options.log })

  // Each time the connection is up (F39 slice 02): what became of a run whose answer was lost, and of the jobs that went
  // on while the laptop was closed. Nothing is asked while row F39 is off, or without the row the socket is behind.
  const connected = () => {
    if (options.cluster.client) {
      slurm.watch(options.cluster.client)
    }

    if (enabled() && runs.on()) {
      // First, so that what follows runs with Slurm's own programs (hpc-queue.ts waits for them).
      if (options.cluster.client) {
        void slurm.of(options.cluster.client)
      }

      void runs.look()
      void watch.tick()
      void bring.look()
    }
  }

  const disconnect = options.cluster.onConnected(connected)

  // A session the user ended in the window (F20 slice 08): the chat's next request that needs one says so, once.
  const toldEnded = (op: HpcSocketOp) => hpcToldEnded(op, sessions, options.athenaDir)

  // F26: only a model the signed client config allows may use the cluster. The plugin sends the route it admitted;
  // main checks it against the verified config and the forwards it holds itself, read anew for every request.
  // `forget_chat` only removes a deleted chat's mark: it reaches nothing, so any model's chat may send it. No model asks
  // for `project_prints`, and it answers no text of the cluster (F39 slice 10, project-reads.ts).
  const modelAllowed =
    options.modelAllowed ??
    ((request: HpcSocketRequest) =>
      request.op === 'forget_chat' ||
      request.op === PROJECT_PRINTS_OP ||
      hpcRouteModel(request.route, {
        gatewayUrl: profileGatewayUrl(options.athenaDir),
        snapshot: options.clientConfig()?.snapshot() ?? null
      }) !== null)

  const onModelRefused = hpcModelRefusedHandler({
    allWindows: options.allWindows,
    clientConfig: options.clientConfig,
    record: recordRefusal
  })

  // F26 slice 16: a chat whose request reached the cluster is a cluster chat from then on (hpc-cluster-chats.ts).
  const clusterChats = new HpcClusterChats(options.athenaDir)

  const liveWindows = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const tellClusterChats = () => {
    if (hpcViewOn(options.clientConfig)) {
      for (const win of liveWindows()) {
        // No ids: the window asks again which of its chats are cluster chats.
        win.webContents.send(HPC_CLUSTER_CHATS_CHANNELS.changed, null)
      }
    }
  }

  const onAdmitted = (request: HpcSocketRequest) => {
    if (HpcClusterChats.reachesCluster(request.op, options.cluster.state().signedIn)) {
      if (clusterChats.mark(request.args.chat)) {
        tellClusterChats()
      }
    }
  }

  // The window's picker asks for the list (slice 20), behind F20's checks.
  const viewChannel = hpcViewChannel(options.clientConfig, liveWindows)

  options.ipcMain.handle(
    HPC_CLUSTER_CHATS_CHANNELS.list,
    viewChannel(HPC_CLUSTER_CHATS_CHANNELS.list, payload =>
      clusterChats.which(payload && typeof payload === 'object' ? (payload as { chats?: unknown }).chats : null)
    )
  )

  const server = new HpcSocketServer({
    athenaDir: options.athenaDir,
    enabled,
    errors: HPC_SOCKET_ERRORS,
    files: HPC_SOCKET_FILES,
    label: 'hpc socket',
    log: options.log,
    modelAllowed,
    onAdmitted,
    onModelRefused,
    // A project whose level went back to asking (F39 slice 22): the next answer in each of its chats says so.
    ops: projectLevelBack(rules, {
      // Which commands ask the user first (slice 24): the plugin's hook asks before hermes runs an `hpc_run` call,
      // and shows the card. Main decides which; it never learns whether a card was shown.
      ask_first: hpcAskFirstOp({
        askFirst: () => hpcAskFirstCommands(options.clientConfig()?.snapshot() ?? null),
        // The deny list first, so a program on both admin lists is refused. Nothing is recorded here: `run` does.
        refuses: (command, chat) =>
          checkHpcCommand(command, {
            denied: denied(),
            deniedPaths: deniedPaths(),
            username: username(),
            writeFolders: writeFolders(chat)
          })?.code ?? null,
        writeFolders
      }),
      // The agent's file tool (slices 22 and 23): only inside the folders of the chat's accepted session.
      files: toldEnded(
        hpcFilesOp(options.cluster, {
          athenaDir: options.athenaDir,
          deniedPaths,
          onRefused: refusal => recordRefusal('hpc_files', refusal),
          sessions
        })
      ),
      run: hpcRunOp(options.cluster, shell, {
        athenaDir: options.athenaDir,
        check: hpcCommandCheck({
          denied,
          deniedPaths,
          onRefused: refusal => recordRefusal('hpc_run', refusal),
          username,
          // `chmod`, `chown` and `setfacl` are refused outside the write folders of the chat's session (slice 22).
          writeFolders
        }),
        sessions,
        // F39 slice 05: a script that calls `sbatch` fails in a chat of a project.
        slurmOff: chat => rules.forChat(chat) !== null
      }),
      session: sessions.op(),
      // A job with the resources the user approved (slice 27).
      submit: toldEnded(jobs.op()),
      // The user's jobs (slice 29): listed, and cancelled by id, never another user's.
      // With row F23 on, a waiting job's reason gets a plain sentence beside it (F23 slice 08).
      jobs: hpcJobsOp(options.cluster, {
        athenaDir: options.athenaDir,
        facts: () => hpcFactsOn(options.clientConfig()?.snapshot() ?? null),
        watch
      }),
      cancel: hpcCancelOp(options.cluster, {
        athenaDir: options.athenaDir,
        log: options.log,
        onRefused: (tool, refusal) => recordRefusal(tool, refusal),
        stops
      }),
      // Whether a job is one Athena submitted: the plugin's hook asks, to cancel it with no card (slice 29).
      cancel_ask: hpcCancelAskOp({ athenaDir: options.athenaDir, stops }),
      // A deleted chat is no cluster chat any more (F26 slice 16): the plugin tells main from hermes's
      // on_session_delete. It names the chat and nothing else.
      forget_chat: {
        deadlineMs: 5000,
        run: async args => {
          const forgotten = clusterChats.forget(args.chat)

          if (forgotten) {
            tellClusterChats()
          }

          return { forgotten }
        }
      },
      // What a plan may learn of the files of a project's folder (F39 slice 10).
      ...hpcProjectReads({
        athenaDir: options.athenaDir,
        clientConfig: options.clientConfig,
        cluster: options.cluster,
        deniedPaths
      }),
      // With row F23 on, the cluster's wall-time tiers too (F23 slice 06).
      status: hpcStatusOp(options.cluster, { session: chat => sessions.report(chat), tiers }),
      // One file between this computer and the cluster (slice 38): the cluster side inside the session's folders,
      // the side on this computer inside the chat's working folder and never in a protected place.
      transfer: toldEnded(
        hpcTransferOp(options.cluster, {
          athenaDir: options.athenaDir,
          deniedPaths,
          onRefused: refusal => recordRefusal('hpc_transfer', refusal),
          sessions
        })
      )
    }),
    paused,
    platform: options.platform,
    runtimeDir: options.runtimeDir,
    timings: options.timings
  })

  // "Pause cluster access" (slice 36). From here on `admit` refuses every request. What was under way stops now:
  // the requests being worked on are answered `paused`, the agent's commands are hung up, and its session dialogs
  // close. Jobs on the cluster, the sign-in, the accepted sessions and the local models are not touched.
  const unpause = options.cluster.onPause(now => {
    if (now) {
      server.pause()
      shell.stop()
      sessions.closeDialogs()
      jobs.closeDialogs()
    } else {
      connected()
    }
  })

  const reconcile = () => {
    if (enabled()) {
      void server.start()
      watch.start()
    } else {
      server.stop()
      watch.stop()
      // With the row off nobody can ask about a command any more, or stop it.
      shell.stop()
      // And what the user agreed to was for the tools that are now off.
      sessions.drop()
      jobs.drop()
    }
  }

  const unsubscribe = onMainPoliciesChanged(reconcile)

  // A config that arrives while the app is quitting must not open the socket again.
  const quit = () => {
    unsubscribe()
    disconnect()
    runs.close()
    level.close()
    asked.close()
    unpause()
    server.stop()
    watch.stop()
    // A command that is still running is hung up: nothing of the agent's outlives the app on the login node.
    shell.stop()
    // A tool call that waits for a dialog is answered, not left to its deadline.
    sessions.drop()
    jobs.drop()
  }

  reconcile()

  options.app.on('will-quit', quit)
  // `app.exit()` skips will-quit; the pointer file must not outlive the app either way.
  process.once('exit', quit)

  return server
}
