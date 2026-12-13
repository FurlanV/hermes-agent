// A stand-in Cloudera AI Workbench on loopback (F28 slice 09), for the Expedition tests and for a developer who has
// no VPN. An HTTPS server on 127.0.0.1 with a certificate made at start, which answers the workbench's API v2 calls
// that Athena uses and holds everything in memory: the user, projects, files, jobs, runs, CPU and GPU profiles,
// runtimes, the user's quota and the metadata of the user's keys.
//
// It follows the workbench's own specification, version 26.08.19 (`/api/v2/swagger.json`, read 2026-12-12): its
// paths, its field names (int64 fields are JSON strings, as the specification's gateway writes them) and its run
// states (`EngineStatus`). How the calls behave is not tried yet. Where the specification says nothing, the stand-in
// follows Cloudera's public API v2 documentation until the spike has tried the real workbench (slice 41 corrects
// it):
//
// - upload (`POST .../files`, multipart, the part's name is the path) makes the folders on the way and overwrites a
//   file that exists;
// - rename (`PATCH .../files/{path}` with a `FileInfo` whose `path` is the new one) also moves into another folder,
//   making the folders on the way, and refuses a target that exists (400);
// - refusals: no key, a wrong key or a refused key is 401, a call the project's permission does not allow is 403, a
//   missing item is 404, a bad request is 400, each with the gateway's error body `{error, code, message, details}`;
// - `validate_key` with a key that lacks the audience asked for answers `valid: false`; every other call with such a
//   key is 401;
// - stopping a run moves it to ENGINE_STOPPED at once; an execution's `status` is the run state in lower case
//   without `ENGINE_` (`succeeded`), as the specification's search filter example writes it.
//
// There is no call for a run's log or output: the workbench has none. A run moves through its states only when a
// test says so (`advanceRun`, `finishRun`), on the clock the test gives (`now`), so no test sleeps. When the job's
// script is an Athena wrapper (a path under `.athena/runs/`, slice 46), `finishRun` can write the text a test
// supplies to an output file beside it, as the wrapper will: `<run id>.log`, or the name the test gives.
//
// Test controls change every answer until they are reset: refuse the key, answer slowly (or never), answer a page
// that is not a workbench, redirect to another address, fail with a chosen status. Every request is recorded with
// its method, path, query, headers and body, but never the key: only whether one was sent and whether it matched.
//
// Never part of the app: the tests start it, and so does the stand-in a developer runs (dev/expedition-standin.ts).
// No app file imports it (expedition-standin.test.ts checks), and Electron main's bundle holds only what main.ts
// imports. It imports nothing but Node's own modules, so plain `node` runs it as it is. Nothing here leaves
// 127.0.0.1.

import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import path from 'node:path'

// ── The certificate ─────────────────────────────────────────────────────────

/** PEM texts of a throwaway authority and the server certificate it signed (ECDSA P-256), for 127.0.0.1. */
export interface StandinCertificates {
  /** The authority's certificate: what an HTTPS client must trust (`ca`). Its private key is not kept. */
  ca: string
  /** The server's certificate, for 127.0.0.1 and localhost. */
  cert: string
  /** The server's private key. */
  key: string
}

const der = (tag: number, content: Buffer): Buffer => {
  const length = content.length

  if (length < 0x80) {
    return Buffer.concat([Buffer.from([tag, length]), content])
  }

  const bytes: number[] = []

  for (let rest = length; rest > 0; rest >>= 8) {
    bytes.unshift(rest & 0xff)
  }

  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), content])
}

const sequence = (...parts: Buffer[]): Buffer => der(0x30, Buffer.concat(parts))
const derSet = (...parts: Buffer[]): Buffer => der(0x31, Buffer.concat(parts))
const derTrue = der(0x01, Buffer.from([0xff]))

const integer = (value: Buffer): Buffer =>
  der(0x02, (value[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value)

const oid = (dotted: string): Buffer => {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number)
  const bytes = [40 * first + second]

  for (const value of rest) {
    const chunk = [value & 0x7f]

    for (let high = value >> 7; high > 0; high >>= 7) {
      chunk.unshift((high & 0x7f) | 0x80)
    }

    bytes.push(...chunk)
  }

  return der(0x06, Buffer.from(bytes))
}

const utcTime = (date: Date): Buffer => {
  const two = (value: number) => String(value).padStart(2, '0')

  const text = `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(
    date.getUTCHours()
  )}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`

  return der(0x17, Buffer.from(text))
}

const commonName = (name: string): Buffer => sequence(derSet(sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(name)))))

const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
  sequence(oid(id), ...(critical ? [derTrue] : []), der(0x04, value))

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'))

const pem = (label: string, body: Buffer): string =>
  `-----BEGIN ${label}-----\n${body
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .replace(/\n$/, '')}\n-----END ${label}-----\n`

const publicKeyInfo = (key: KeyObject): Buffer => key.export({ format: 'der', type: 'spki' })

// The key identifier of RFC 5280 4.2.1.2 (1): the SHA-1 of the public key's bits.
const keyIdentifier = (spki: Buffer): Buffer => {
  // An EC P-256 SubjectPublicKeyInfo ends with the 65-byte uncompressed point.
  return createHash('sha1')
    .update(spki.subarray(spki.length - 65))
    .digest()
}

interface CertificateFields {
  extensions: Buffer[]
  issuer: string
  notAfter: Date
  notBefore: Date
  signer: KeyObject
  subject: string
  subjectKey: KeyObject
}

function certificate(fields: CertificateFields): Buffer {
  const tbs = sequence(
    der(0xa0, integer(Buffer.from([2]))),
    integer(Buffer.concat([Buffer.from([0x40]), randomBytes(15)])),
    ECDSA_SHA256,
    commonName(fields.issuer),
    sequence(utcTime(fields.notBefore), utcTime(fields.notAfter)),
    commonName(fields.subject),
    publicKeyInfo(fields.subjectKey),
    der(0xa3, sequence(...fields.extensions))
  )

  return sequence(tbs, ECDSA_SHA256, der(0x03, Buffer.concat([Buffer.from([0]), sign('sha256', tbs, fields.signer)])))
}

/**
 * A throwaway authority and a server certificate it signs for 127.0.0.1 and localhost, made with Node's own crypto
 * (no dependency, nothing checked in). Valid from an hour before `now` for `days` days (default 365).
 */
export function newCertificates(options: { days?: number; now?: Date } = {}): StandinCertificates {
  const now = options.now ?? new Date()
  const notBefore = new Date(now.getTime() - 3_600_000)
  const notAfter = new Date(now.getTime() + (options.days ?? 365) * 86_400_000)
  const authority = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const server = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const authorityId = keyIdentifier(publicKeyInfo(authority.publicKey))
  const issuer = 'Athena test Expedition stand-in authority'

  const ca = certificate({
    extensions: [
      extension('2.5.29.19', true, sequence(derTrue)),
      // keyCertSign and cRLSign.
      extension('2.5.29.15', true, der(0x03, Buffer.from([0x01, 0x06]))),
      extension('2.5.29.14', false, der(0x04, authorityId))
    ],
    issuer,
    notAfter,
    notBefore,
    signer: authority.privateKey,
    subject: issuer,
    subjectKey: authority.publicKey
  })

  const leaf = certificate({
    extensions: [
      extension('2.5.29.19', true, sequence()),
      // digitalSignature.
      extension('2.5.29.15', true, der(0x03, Buffer.from([0x07, 0x80]))),
      extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))),
      extension(
        '2.5.29.17',
        false,
        sequence(der(0x82, Buffer.from('localhost')), der(0x87, Buffer.from([127, 0, 0, 1])))
      ),
      extension('2.5.29.35', false, sequence(der(0x80, authorityId)))
    ],
    issuer,
    notAfter,
    notBefore,
    signer: authority.privateKey,
    subject: '127.0.0.1',
    subjectKey: server.publicKey
  })

  return {
    ca: pem('CERTIFICATE', ca),
    cert: pem('CERTIFICATE', leaf),
    key: server.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  }
}

// ── What the workbench holds (the specification's shapes) ───────────────────

/** `ShortUser`. */
export interface StandinUser {
  email: string
  name: string
  username: string
}

/** `ProjectPermissions`. */
export interface StandinPermissions {
  admin: boolean
  business_user: boolean
  inherit: boolean
  operator: boolean
  read: boolean
  write: boolean
}

/** `Project`, as the workbench answers it. */
export interface StandinProject {
  created_at: string
  creation_status: string
  creator: StandinUser
  default_engine_type: string
  description: string
  environment: string
  id: string
  name: string
  owner: StandinUser
  permissions: StandinPermissions
  slug: string
  updated_at: string
  visibility: string
}

export interface StandinProjectSeed {
  description?: string
  /** Files by path relative to the project's root (/home/cdsw). */
  files?: Record<string, string>
  id?: string
  name: string
  /** Default: read and write. */
  permissions?: Partial<StandinPermissions>
}

/** `JobRecipient`. */
export interface StandinRecipient {
  email?: string
  notify_on_failure?: boolean
  notify_on_stop?: boolean
  notify_on_success?: boolean
  notify_on_timeout?: boolean
}

/** `Job`, as the workbench answers it (int64 fields as strings). */
export interface StandinJob {
  accelerator_label_id: string
  arguments: string
  attachments: string[]
  cpu: number
  created_at: string
  creator: StandinUser
  engine_image_id: string
  english_schedule: string
  environment: string
  id: string
  kernel: string
  kill_on_timeout: boolean
  max_retry: number
  memory: number
  name: string
  nvidia_gpu: number
  owner: StandinUser
  parent_id: string
  paused: boolean
  project: { default_project_engine: string; name: string; public_identifier: string; slug: string }
  recipients: StandinRecipient[]
  resource_group_id: number
  resource_profile_id: number
  retry_delay: number
  retry_enabled: boolean
  run_as: number
  runtime_addon_identifiers: string[]
  runtime_identifier: string
  schedule: string
  script: string
  timeout: string
  timezone: string
  type: string
  updated_at: string
}

/** `EngineStatus`. */
export const ENGINE_STATUSES = [
  'ENGINE_SCHEDULING',
  'ENGINE_STARTING',
  'ENGINE_RUNNING',
  'ENGINE_STOPPING',
  'ENGINE_STOPPED',
  'ENGINE_UNKNOWN',
  'ENGINE_SUCCEEDED',
  'ENGINE_FAILED',
  'ENGINE_TIMEDOUT',
  'ENGINE_SKIPPED'
] as const

export type EngineStatus = (typeof ENGINE_STATUSES)[number]

/** The states a run does not leave. */
export const FINISHED_STATUSES: readonly EngineStatus[] = [
  'ENGINE_STOPPED',
  'ENGINE_SUCCEEDED',
  'ENGINE_FAILED',
  'ENGINE_TIMEDOUT',
  'ENGINE_SKIPPED'
]

/** `JobRun`, as the workbench answers it. Times not reached yet are left out. */
export interface StandinRun {
  arguments: string
  cpu: number
  created_at: string
  creator: StandinUser
  environment: string
  finished_at?: string
  id: string
  job_id: string
  kernel: string
  memory: number
  nvidia_gpu: number
  project_id: string
  resource_group_id: number
  running_at?: string
  runtime_identifier: string
  scheduling_at?: string
  starting_at?: string
  status: EngineStatus
}

/** `CpuProfile`. */
export interface StandinCpuProfile {
  cpu: number
  id: number
  memory: number
  resource_group_id: number
}

/** `AcceleratorNodeLabel` (a GPU profile; int64 fields as strings). */
export interface StandinNodeLabel {
  availability: boolean
  cpu: number
  current_gpu_count: string
  gpu_memory: number
  id: string
  label_key: string
  label_value: string
  max_gpu_count: string
  max_gpu_per_workload: string
  memory: number
}

/** `Runtime`. */
export interface StandinRuntime {
  description: string
  edition: string
  editor: string
  full_version: string
  image_identifier: string
  kernel: string
  status: string
}

/** `Quota`. */
export interface StandinQuota {
  cpu: string
  memory: string
  nvidia_gpu: string
}

/** `V2KeyDetails`: a key's metadata, never the key. */
export interface StandinKeyDetails {
  audiences: string[]
  comments: string
  created_at: string
  expiry_date: string
  key_id: string
}

// ── What was asked ──────────────────────────────────────────────────────────

/** One request as it reached the stand-in. The key is never kept: only whether one was sent and whether it matched. */
export interface StandinRequest {
  /** The body as text (JSON and the like), cut to 64 KiB. Left out for multipart uploads, which have `parts`. */
  body?: string
  /** Every header but `authorization`. */
  headers: Record<string, string>
  keyMatched: boolean
  keySent: boolean
  method: string
  /** The multipart parts of an upload: their names (the paths) and sizes. */
  parts?: { name: string; size: number }[]
  /** The path as sent, percent-encoding kept. */
  path: string
  query: Record<string, string>
  /** The status it was answered with (0 while it waits for an answer). */
  status: number
}

// ── Options ─────────────────────────────────────────────────────────────────

export interface ExpeditionStandinOptions {
  /** The audiences of the key (default `['API']`). */
  audiences?: string[]
  cpuProfiles?: StandinCpuProfile[]
  /** The one key it accepts as `authorization: Bearer <key>` (default: a made-up one, `standin.key`). */
  key?: string
  /** The user's keys as `GET /api/v2/users/{username}/v2_keys` lists them (default: one, for the API). */
  keys?: StandinKeyDetails[]
  nodeLabels?: StandinNodeLabel[]
  /** The clock every time it writes comes from (default: `Date.now`). */
  now?: () => number
  /** The page size when a list call gives none (default 10). */
  pageSize?: number
  /** The port on 127.0.0.1 (default: one the system picks). */
  port?: number
  /** Default: one project the user may write ("Pipelines", with a script) and one it may only read ("Shared results"). */
  projects?: StandinProjectSeed[]
  quota?: { configured: StandinQuota; usage: StandinQuota }
  runtimes?: StandinRuntime[]
  /** The certificate it serves (default: made at start, `newCertificates`). */
  tls?: StandinCertificates
  /** The key's owner (default: researcher1). */
  user?: StandinUser
}

export const DEFAULT_STANDIN_USER: StandinUser = Object.freeze({
  email: 'researcher1@example.invalid',
  name: 'Research Er One',
  username: 'researcher1'
})

const DEFAULT_PROJECTS: StandinProjectSeed[] = [
  {
    description: 'A made-up project on the stand-in workbench.',
    files: {
      'README.md': 'A made-up project on the stand-in workbench. Nothing here is real data.\n',
      'scripts/hello.py': 'print("hello from the stand-in")\n'
    },
    name: 'Pipelines',
    permissions: { admin: true, read: true, write: true }
  },
  {
    description: 'A project the user may only read.',
    files: { 'results/summary.csv': 'month,runs\n2026-11,12\n' },
    name: 'Shared results',
    permissions: { read: true, write: false }
  }
]

const DEFAULT_CPU_PROFILES: StandinCpuProfile[] = [
  { cpu: 1, id: 1, memory: 2, resource_group_id: 0 },
  { cpu: 2, id: 2, memory: 8, resource_group_id: 0 },
  { cpu: 4, id: 3, memory: 16, resource_group_id: 0 }
]

const DEFAULT_NODE_LABELS: StandinNodeLabel[] = [
  {
    availability: true,
    cpu: 8,
    current_gpu_count: '0',
    gpu_memory: 24,
    id: '1',
    label_key: 'nvidia.com/gpu.product',
    label_value: 'NVIDIA-A10',
    max_gpu_count: '4',
    max_gpu_per_workload: '1',
    memory: 32
  }
]

const DEFAULT_RUNTIMES: StandinRuntime[] = [
  {
    description: 'Standard edition Python runtime',
    edition: 'Standard',
    editor: 'PBJ Workbench',
    full_version: '2025.09.1-b5',
    image_identifier: 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-python3.11-standard:2025.09.1-b5',
    kernel: 'Python 3.11',
    status: 'ENABLED'
  },
  {
    description: 'Standard edition R runtime',
    edition: 'Standard',
    editor: 'PBJ Workbench',
    full_version: '2025.09.1-b5',
    image_identifier: 'docker.repository.example.invalid/cml/ml-runtime-pbj-workbench-r4.4-standard:2025.09.1-b5',
    kernel: 'R 4.4',
    status: 'ENABLED'
  }
]

const RUNS_FOLDER = '.athena/runs/'
const BODY_CAP = 128 * 1024 * 1024
const RECORDED_BODY_CAP = 64 * 1024

// ── Small helpers ───────────────────────────────────────────────────────────

/** gRPC codes the specification's gateway puts in its error body, by HTTP status. */
const GRPC_CODES: Record<number, number> = {
  400: 3,
  401: 16,
  403: 7,
  404: 5,
  405: 12,
  409: 6,
  413: 8,
  500: 13,
  503: 14
}

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Payload Too Large',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
}

class StandinError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const id4 = (): string =>
  randomBytes(10)
    .toString('base64url')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
    .slice(0, 4)
    .padEnd(4, '0')

/** A public identifier as the specification's example writes one: `a1b2-c3d4-e5f6-g7h8`. */
const publicId = (): string => [id4(), id4(), id4(), id4()].join('-')
const runId = (): string => `${id4()}${id4()}${id4()}${id4()}`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const dotted = (item: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((value, part) => (isRecord(value) ? value[part] : undefined), item)

/**
 * A project path, relative to its root: no leading slash, no `.` or `..` that leaves it. The root is ''. Throws a
 * 400 for a path that leaves the project.
 */
export function projectPath(raw: string): string {
  let depth = 0

  for (const part of raw.split('/')) {
    depth += part === '..' ? -1 : part && part !== '.' ? 1 : 0

    if (depth < 0) {
      throw new StandinError(400, `invalid path: ${raw}`)
    }
  }

  const normal = path.posix.normalize(`/${raw}`).replace(/^\/+/, '').replace(/\/+$/, '')

  return normal === '.' ? '' : normal
}

/** A path segment of the URL, percent-decoded (a malformed one is a 400). */
const decoded = (raw: string | undefined): string => {
  try {
    return decodeURIComponent(raw ?? '')
  } catch {
    throw new StandinError(400, `invalid path: ${raw ?? ''}`)
  }
}

const parentOf = (file: string): string => {
  const parent = path.posix.dirname(file)

  return parent === '.' ? '' : parent
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0

    req.on('data', (chunk: Buffer) => {
      size += chunk.length

      if (size > BODY_CAP) {
        reject(new StandinError(413, 'request body too large'))
        req.destroy()

        return
      }

      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

interface Part {
  content: Buffer
  name: string
}

/** The parts of a `multipart/form-data` body: each one's `name` and content. */
export function multipartParts(body: Buffer, contentType: string): Part[] {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
  const mark = boundary?.[1] ?? boundary?.[2]?.trim()

  if (!mark) {
    throw new StandinError(400, 'multipart body without a boundary')
  }

  const delimiter = Buffer.from(`--${mark}`)
  const parts: Part[] = []
  let at = body.indexOf(delimiter)

  while (at !== -1) {
    const start = at + delimiter.length

    if (body.subarray(start, start + 2).toString() === '--') {
      break
    }

    const next = body.indexOf(delimiter, start)

    if (next === -1) {
      break
    }

    // Each part: CRLF, headers, CRLF CRLF, content, CRLF, then the next delimiter.
    const block = body.subarray(start + 2, next - 2)
    const split = block.indexOf('\r\n\r\n')

    if (split !== -1) {
      const head = block.subarray(0, split).toString('utf8')
      const name = /content-disposition:[^\r\n]*?\bname="([^"]*)"/i.exec(head)?.[1]

      if (name !== undefined) {
        parts.push({ content: Buffer.from(block.subarray(split + 4)), name })
      }
    }

    at = next
  }

  return parts
}

function page<T>(items: readonly T[], query: URLSearchParams, defaultSize: number): { items: T[]; next: string } {
  const size = Number(query.get('page_size') || defaultSize)
  const offset = Number(query.get('page_token') || 0)

  if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new StandinError(400, 'invalid page_size or page_token')
  }

  const slice = items.slice(offset, offset + size)

  return { items: slice, next: offset + size < items.length ? String(offset + size) : '' }
}

function filtered<T>(items: readonly T[], query: URLSearchParams): T[] {
  const raw = query.get('search_filter')

  if (!raw) {
    return [...items]
  }

  let filter: unknown

  try {
    filter = JSON.parse(raw)
  } catch {
    throw new StandinError(400, 'search_filter is not JSON')
  }

  if (!isRecord(filter)) {
    throw new StandinError(400, 'search_filter is not an object')
  }

  return items.filter(item =>
    Object.entries(filter).every(([key, wanted]) => {
      const value = dotted(item, key)

      if (typeof value === 'string' && typeof wanted === 'string') {
        return value.toLowerCase().includes(wanted.toLowerCase())
      }

      return value === wanted || String(value) === String(wanted)
    })
  )
}

function sorted<T>(items: T[], query: URLSearchParams): T[] {
  const raw = query.get('sort')

  if (!raw) {
    return items
  }

  const keys = raw.split(',').map(part => {
    const trimmed = part.trim()

    return { desc: trimmed.startsWith('-'), key: trimmed.replace(/^[+-]/, '') }
  })

  return [...items].sort((a, b) => {
    for (const { desc, key } of keys) {
      const left = String(dotted(a, key) ?? '')
      const right = String(dotted(b, key) ?? '')

      if (left !== right) {
        return (left < right ? -1 : 1) * (desc ? -1 : 1)
      }
    }

    return 0
  })
}

const canRead = (project: StandinProject): boolean =>
  project.permissions.read || project.permissions.write || project.permissions.admin || project.permissions.operator

const executionStatus = (status: EngineStatus): string => status.replace(/^ENGINE_/, '').toLowerCase()

// ── The controls ────────────────────────────────────────────────────────────

/** Limits a control to the requests whose path starts with `only` (default: every request). */
export interface ControlScope {
  only?: string
}

interface Answer {
  body: Buffer | string
  headers?: Record<string, string>
  status: number
}

interface Route {
  handle: (match: RegExpExecArray, ctx: Context) => Answer
  method: string
  pattern: RegExp
}

interface Context {
  body: Buffer
  contentType: string
  query: URLSearchParams
  request: StandinRequest
}

interface Scoped<T> {
  only?: string
  value: T
}

const json = (status: number, value: unknown): Answer => ({
  body: JSON.stringify(value),
  headers: { 'content-type': 'application/json' },
  status
})

const runtimeError = (status: number, message: string): Answer =>
  json(status, { code: GRPC_CODES[status] ?? 2, details: [], error: message, message })

const NOT_A_WORKBENCH =
  '<!DOCTYPE html>\n<html><head><title>Sign in</title></head><body><h1>Sign in</h1><p>This is not a workbench.</p></body></html>\n'

// ── The stand-in ────────────────────────────────────────────────────────────

interface ProjectState {
  /** Folders, by path ('' is the root and is not listed). */
  dirs: Set<string>
  files: Map<string, Buffer>
  project: StandinProject
}

interface RunExtra {
  failureReason: string
}

export class ExpeditionStandin {
  /** The key's audiences. */
  readonly audiences: string[]
  /** The authority's certificate (PEM): give it to an HTTPS client as `ca`. */
  readonly ca: string
  readonly cpuProfiles: StandinCpuProfile[]
  /** The one key it accepts. A made-up value, never a real key. */
  readonly key: string
  readonly keys: StandinKeyDetails[]
  readonly nodeLabels: StandinNodeLabel[]
  /** The port it listens on, on 127.0.0.1. */
  port = 0
  readonly quota: { configured: StandinQuota; usage: StandinQuota }
  /** Every request so far, in order. */
  readonly requests: StandinRequest[] = []
  readonly runtimes: StandinRuntime[]
  readonly tls: StandinCertificates
  readonly user: StandinUser

  private failure: Scoped<{ message: string; status: number }> | null = null
  private readonly jobs = new Map<string, StandinJob>()
  private keyRefused = false
  private readonly now: () => number
  private notAWorkbench: Scoped<boolean> | null = null
  private readonly pageSize: number
  private readonly projects = new Map<string, ProjectState>()
  private redirect: Scoped<string> | null = null
  private readonly routes: Route[]
  private readonly runExtras = new Map<string, RunExtra>()
  private readonly runs = new Map<string, StandinRun>()
  private server: null | Server = null
  private slow: Scoped<number> | null = null
  private readonly sockets = new Set<Socket>()
  private readonly timers = new Set<NodeJS.Timeout>()

  constructor(options: ExpeditionStandinOptions = {}) {
    this.audiences = [...(options.audiences ?? ['API'])]
    this.key = options.key ?? `standin-expedition-key-${randomBytes(6).toString('hex')}`
    this.now = options.now ?? Date.now
    this.pageSize = options.pageSize ?? 10
    this.user = { ...(options.user ?? DEFAULT_STANDIN_USER) }
    this.tls = options.tls ?? newCertificates()
    this.ca = this.tls.ca
    this.cpuProfiles = (options.cpuProfiles ?? DEFAULT_CPU_PROFILES).map(profile => ({ ...profile }))
    this.nodeLabels = (options.nodeLabels ?? DEFAULT_NODE_LABELS).map(label => ({ ...label }))
    this.runtimes = (options.runtimes ?? DEFAULT_RUNTIMES).map(runtime => ({ ...runtime }))
    this.quota = options.quota ?? {
      configured: { cpu: '8', memory: '32', nvidia_gpu: '1' },
      usage: { cpu: '0', memory: '0', nvidia_gpu: '0' }
    }
    this.keys = (
      options.keys ?? [
        {
          audiences: [...this.audiences],
          comments: 'Athena',
          created_at: this.iso(),
          expiry_date: new Date(this.now() + 90 * 86_400_000).toISOString(),
          key_id: 'standin-key-1'
        }
      ]
    ).map(details => ({ ...details, audiences: [...details.audiences] }))

    for (const seed of options.projects ?? DEFAULT_PROJECTS) {
      this.addProject(seed)
    }

    this.routes = this.table()
  }

  /** `https://127.0.0.1:<port>`: the workbench's address, with no trailing slash. */
  get url(): string {
    return `https://127.0.0.1:${this.port}`
  }

  // ── Starting and stopping ──

  async listen(port = 0): Promise<this> {
    const server = createServer({ cert: this.tls.cert, key: this.tls.key }, (req, res) => void this.serve(req, res))

    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket)
      socket.once('close', () => this.sockets.delete(socket))
    })
    server.on('tlsClientError', () => {})
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve())
    })
    this.server = server
    this.port = (server.address() as AddressInfo).port

    return this
  }

  /** Stop listening and cut every connection, answers that wait included. */
  async close(): Promise<void> {
    for (const timer of this.timers) {
      clearTimeout(timer)
    }

    this.timers.clear()

    for (const socket of this.sockets) {
      socket.destroy()
    }

    const server = this.server

    this.server = null

    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }

  // ── Test controls ──

  /** Answer 401 to every call, the right key included, as for a key deleted on the workbench. */
  refuseKey(refused = true): void {
    this.keyRefused = refused
  }

  /** Wait `ms` before answering (`Infinity`: never answer, until `close`). `null` answers at once again. */
  answerSlowly(ms: null | number, scope: ControlScope = {}): void {
    this.slow = ms === null ? null : { only: scope.only, value: ms }
  }

  /** Answer a sign-in page (HTML, 200) to every call, as a proxy or a captive portal does. */
  answerNotAWorkbench(on = true, scope: ControlScope = {}): void {
    this.notAWorkbench = on ? { only: scope.only, value: true } : null
  }

  /** Answer 302 to `<location><the request's path and query>`. `null` stops it. */
  redirectTo(location: null | string, scope: ControlScope = {}): void {
    this.redirect = location === null ? null : { only: scope.only, value: location.replace(/\/+$/, '') }
  }

  /** Answer `status` with the gateway's error body. `null` stops it. */
  failWith(status: null | number, message?: string, scope: ControlScope = {}): void {
    this.failure =
      status === null
        ? null
        : { only: scope.only, value: { message: message ?? STATUS_TEXT[status] ?? 'error', status } }
  }

  /** Every control back to normal answers (the data and the recorded requests stay). */
  resetControls(): void {
    this.keyRefused = false
    this.slow = null
    this.notAWorkbench = null
    this.redirect = null
    this.failure = null
  }

  // ── The data, for tests ──

  addProject(seed: StandinProjectSeed): StandinProject {
    const at = this.iso()
    const id = seed.id ?? publicId()

    const permissions: StandinPermissions = {
      admin: false,
      business_user: false,
      inherit: false,
      operator: false,
      read: true,
      write: true,
      ...seed.permissions
    }

    const project: StandinProject = {
      created_at: at,
      creation_status: 'success',
      creator: { ...this.user },
      default_engine_type: 'ml_runtime',
      description: seed.description ?? '',
      environment: '{}',
      id,
      name: seed.name,
      owner: { ...this.user },
      permissions,
      slug: `${this.user.username}/${seed.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      updated_at: at,
      visibility: 'private'
    }

    this.projects.set(id, { dirs: new Set(), files: new Map(), project })

    for (const [file, content] of Object.entries(seed.files ?? {})) {
      this.writeFile(id, file, content)
    }

    return project
  }

  /** The projects, in the order they were added. */
  projectList(): StandinProject[] {
    return [...this.projects.values()].map(state => state.project)
  }

  /** A project by its name (tests know names, not the ids made at start). */
  projectNamed(name: string): StandinProject {
    const found = this.projectList().find(project => project.name === name)

    if (!found) {
      throw new Error(`no stand-in project named ${name}`)
    }

    return found
  }

  /** Write a file into a project, making the folders on the way. */
  writeFile(projectId: string, file: string, content: Buffer | string): void {
    const state = this.state(projectId)
    const where = projectPath(file)

    if (where === '' || state.dirs.has(where)) {
      throw new StandinError(400, `is a directory: ${file}`)
    }

    for (let parent = parentOf(where); parent !== ''; parent = parentOf(parent)) {
      state.dirs.add(parent)
    }

    state.files.set(where, Buffer.from(content))
  }

  /** A file's content, or undefined. */
  readFile(projectId: string, file: string): Buffer | undefined {
    return this.state(projectId).files.get(projectPath(file))
  }

  /** Every file and folder of a project, sorted (folders end with `/`). */
  paths(projectId: string): string[] {
    const state = this.state(projectId)

    return [...[...state.dirs].map(dir => `${dir}/`), ...state.files.keys()].sort()
  }

  /**
   * Add a job as someone did on the workbench (not through the API, nothing recorded). `by` (F28 slice 32): the user
   * who made it, its `creator` and `owner` (default: the key's user).
   */
  addJob(projectId: string, fields: Record<string, unknown>, by: StandinUser = this.user): StandinJob {
    return this.createJob(projectId, fields, by)
  }

  job(jobId: string): StandinJob | undefined {
    return this.jobs.get(jobId)
  }

  jobList(): StandinJob[] {
    return [...this.jobs.values()]
  }

  run(id: string): StandinRun | undefined {
    return this.runs.get(id)
  }

  /** The runs, of one job or of every job, in the order they were made. */
  runList(jobId?: string): StandinRun[] {
    return [...this.runs.values()].filter(run => jobId === undefined || run.job_id === jobId)
  }

  /**
   * Start a run as the workbench's own schedule or a person would (nothing recorded). `by` (F28 slice 32): the user who
   * started it, its `creator` (default: the key's user).
   */
  startRun(
    jobId: string,
    fields: { arguments?: string; environment?: Record<string, string> } = {},
    by: StandinUser = this.user
  ): StandinRun {
    const job = this.jobs.get(jobId)

    if (!job) {
      throw new Error(`no stand-in job ${jobId}`)
    }

    return this.createRun(job, fields, by)
  }

  /** Move a run to a state that is not its last (`ENGINE_STARTING`, `ENGINE_RUNNING`, …), with that state's time. */
  advanceRun(id: string, status: EngineStatus): StandinRun {
    const run = this.runs.get(id)

    if (!run) {
      throw new Error(`no stand-in run ${id}`)
    }

    const at = this.iso()

    run.status = status

    if (status === 'ENGINE_STARTING') {
      run.starting_at ??= at
    }

    if (status === 'ENGINE_RUNNING') {
      run.starting_at ??= at
      run.running_at ??= at
    }

    if (FINISHED_STATUSES.includes(status)) {
      run.finished_at ??= at
    }

    return run
  }

  /**
   * End a run with `status` (default ENGINE_SUCCEEDED) and, for an execution, `failureReason`. With `output`, and when
   * the job's script is under `.athena/runs/`, write `output` to a file beside the script, as Athena's wrapper will:
   * `outputName` (a bare file name), default `<run id>.log`. Answers the output file's path when one was written.
   */
  finishRun(
    id: string,
    status: EngineStatus = 'ENGINE_SUCCEEDED',
    options: { failureReason?: string; output?: string; outputName?: string } = {}
  ): { outputFile?: string; run: StandinRun } {
    const run = this.advanceRun(id, status)

    this.runExtras.set(id, { failureReason: options.failureReason ?? '' })

    const job = this.jobs.get(run.job_id)

    if (options.output === undefined || !job || !projectPath(job.script).startsWith(RUNS_FOLDER)) {
      return { run }
    }

    const name = options.outputName ?? `${id}.log`

    if (name.includes('/') || name === '.' || name === '..') {
      throw new Error(`outputName must be a bare file name: ${name}`)
    }

    const outputFile = path.posix.join(parentOf(projectPath(job.script)), name)

    this.writeFile(run.project_id, outputFile, options.output)

    return { outputFile, run }
  }

  // ── Serving ──

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'https://127.0.0.1')
    const auth = req.headers.authorization
    const headers: Record<string, string> = {}

    for (const [name, value] of Object.entries(req.headers)) {
      if (name !== 'authorization' && value !== undefined) {
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
    }

    const request: StandinRequest = {
      headers,
      keyMatched: auth === `Bearer ${this.key}`,
      keySent: auth !== undefined,
      method: req.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      status: 0
    }

    this.requests.push(request)

    let answer: Answer

    try {
      const body = await readBody(req)
      const contentType = req.headers['content-type'] ?? ''

      if (contentType.toLowerCase().startsWith('multipart/form-data')) {
        try {
          request.parts = multipartParts(body, contentType).map(part => ({
            name: part.name,
            size: part.content.length
          }))
        } catch {
          request.parts = []
        }
      } else if (body.length > 0) {
        request.body = body.subarray(0, RECORDED_BODY_CAP).toString('utf8')
      }

      answer = this.answer(request, { body, contentType, query: url.searchParams, request })
    } catch (error) {
      answer =
        error instanceof StandinError
          ? runtimeError(error.status, error.message)
          : runtimeError(500, error instanceof Error ? error.message : String(error))
    }

    const send = (): void => {
      request.status = answer.status

      if (!res.writableEnded && !res.destroyed) {
        res.writeHead(answer.status, answer.headers ?? {})
        res.end(answer.body)
      }
    }

    const slow = this.applies(this.slow, request)

    if (slow === undefined || slow <= 0) {
      send()

      return
    }

    // Longer than a timer can wait (about 24.8 days) is never.
    if (slow > 2_147_483_647) {
      return
    }

    const timer = setTimeout(() => {
      this.timers.delete(timer)
      send()
    }, slow)

    this.timers.add(timer)
  }

  private applies<T>(control: null | Scoped<T>, request: StandinRequest): T | undefined {
    return control && (control.only === undefined || request.path.startsWith(control.only)) ? control.value : undefined
  }

  private answer(request: StandinRequest, ctx: Context): Answer {
    const redirect = this.applies(this.redirect, request)

    if (redirect !== undefined) {
      const search = new URLSearchParams(request.query).toString()

      return { body: '', headers: { location: `${redirect}${request.path}${search ? `?${search}` : ''}` }, status: 302 }
    }

    if (this.applies(this.notAWorkbench, request)) {
      return { body: NOT_A_WORKBENCH, headers: { 'content-type': 'text/html; charset=utf-8' }, status: 200 }
    }

    const failure = this.applies(this.failure, request)

    if (failure) {
      return runtimeError(failure.status, failure.message)
    }

    if (!request.keySent) {
      return runtimeError(401, 'missing authorization header')
    }

    if (!request.keyMatched || this.keyRefused) {
      return runtimeError(401, 'invalid API key')
    }

    const validating = request.method === 'POST' && request.path === '/api/v2/auth/validate_key'

    if (!validating && !this.audiences.includes('API')) {
      return runtimeError(401, 'API key does not have the required audience')
    }

    let pathMatched = false

    for (const route of this.routes) {
      const match = route.pattern.exec(request.path)

      if (match) {
        pathMatched = true

        if (route.method === request.method) {
          return route.handle(match, ctx)
        }
      }
    }

    return pathMatched ? runtimeError(405, 'Method Not Allowed') : runtimeError(404, 'Not Found')
  }

  private table(): Route[] {
    const P = '/api/v2/projects/([^/]+)'

    const route = (method: string, pattern: string, handle: Route['handle']): Route => ({
      handle,
      method,
      pattern: new RegExp(`^${pattern}$`)
    })

    return [
      route('POST', '/api/v2/auth/validate_key', (_m, ctx) => this.validateKey(ctx)),
      route('GET', '/api/v2/projects', (_m, ctx) => this.listProjects(ctx)),
      route('GET', P, m => json(200, this.visible(m[1]).project)),
      // `:download` first: the path of the other file calls may hold a colon too.
      route('POST', `${P}/files/(.+):download`, m => this.download(m[1], m[2])),
      route('POST', `${P}/files`, (m, ctx) => this.upload(m[1], ctx)),
      route('GET', `${P}/files(?:/(.*))?`, m => this.listFiles(m[1], m[2] ?? '')),
      route('PATCH', `${P}/files/(.+)`, (m, ctx) => this.rename(m[1], m[2], ctx)),
      route('DELETE', `${P}/files/(.+)`, m => this.remove(m[1], m[2])),
      route('GET', `${P}/jobs`, (m, ctx) => this.listJobs(ctx, m[1])),
      route('POST', `${P}/jobs`, (m, ctx) => this.postJob(m[1], ctx)),
      route('GET', `${P}/jobs/([^/]+)`, m => json(200, this.jobIn(m[1], m[2]))),
      route('PATCH', `${P}/jobs/([^/]+)`, (m, ctx) => this.patchJob(m[1], m[2], ctx)),
      route('DELETE', `${P}/jobs/([^/]+)`, m => this.deleteJob(m[1], m[2])),
      route('GET', `${P}/jobs/([^/]+)/runs`, (m, ctx) => this.listRuns(m[1], m[2], ctx)),
      route('POST', `${P}/jobs/([^/]+)/runs`, (m, ctx) => this.postRun(m[1], m[2], ctx)),
      route('POST', `${P}/jobs/([^/]+)/runs/([^/]+):stop`, m => this.stopRun(m[1], m[2], m[3])),
      route('GET', `${P}/jobs/([^/]+)/runs/([^/:]+)`, m => json(200, this.runIn(m[1], m[2], m[3]))),
      route('GET', '/api/v2/jobs', (_m, ctx) => this.listJobs(ctx)),
      route('GET', '/api/v2/workloads/executions', (_m, ctx) => this.executions(ctx)),
      route('GET', '/api/v2/cpuprofiles', (_m, ctx) => this.listed('cpu_resource_profiles', this.cpuProfiles, ctx)),
      route('GET', '/api/v2/nodelabels', (_m, ctx) => this.listed('accelerator_node_label', this.nodeLabels, ctx)),
      route('GET', '/api/v2/runtimes', (_m, ctx) => this.listed('runtimes', this.runtimes, ctx)),
      route('GET', '/api/v2/usersquota', () => this.usersQuota()),
      route('GET', '/api/v2/users/([^/]+)/v2_keys', m => this.listKeys(decoded(m[1])))
    ]
  }

  // ── The calls ──

  private validateKey(ctx: Context): Answer {
    const body = this.jsonBody(ctx)
    const audience = typeof body.audience === 'string' ? body.audience : ''

    if (!this.audiences.includes(audience)) {
      return json(200, {
        message: `API key does not have the audience ${audience || '(none)'}`,
        username: '',
        valid: false
      })
    }

    return json(200, { message: '', username: this.user.username, valid: true })
  }

  private listProjects(ctx: Context): Answer {
    const projects = sorted(filtered(this.projectList(), ctx.query), ctx.query)
    const { items, next } = page(projects, ctx.query, this.pageSize)

    return json(200, { next_page_token: next, projects: items })
  }

  private listFiles(projectId: string | undefined, raw: string): Answer {
    const state = this.visible(projectId)
    const where = projectPath(decoded(raw))

    if (state.files.has(where)) {
      return json(200, { files: [this.fileInfo(state, where)] })
    }

    if (where !== '' && !state.dirs.has(where)) {
      throw new StandinError(404, `path not found: ${where}`)
    }

    const children = [...state.dirs, ...state.files.keys()].filter(item => parentOf(item) === where).sort()

    return json(200, { files: children.map(item => this.fileInfo(state, item)) })
  }

  private upload(projectId: string | undefined, ctx: Context): Answer {
    const state = this.writable(projectId)

    if (!ctx.contentType.toLowerCase().startsWith('multipart/form-data')) {
      throw new StandinError(400, 'expected a multipart/form-data body')
    }

    const parts = multipartParts(ctx.body, ctx.contentType)

    if (parts.length === 0) {
      throw new StandinError(400, 'no file in the upload')
    }

    for (const part of parts) {
      this.writeFile(state.project.id, part.name, part.content)
    }

    this.touch(state)

    return json(200, {})
  }

  private download(projectId: string | undefined, raw: string | undefined): Answer {
    const state = this.visible(projectId)
    const where = projectPath(decoded(raw))
    const content = state.files.get(where)

    if (content === undefined) {
      throw new StandinError(
        state.dirs.has(where) ? 400 : 404,
        `${state.dirs.has(where) ? 'is a directory' : 'file not found'}: ${where}`
      )
    }

    // The size is announced, as a file server does (F28 slice 23: a cut read says how large the file is).
    return {
      body: content,
      headers: { 'content-length': String(content.length), 'content-type': 'application/octet-stream' },
      status: 200
    }
  }

  private rename(projectId: string | undefined, raw: string | undefined, ctx: Context): Answer {
    const state = this.writable(projectId)
    const from = projectPath(decoded(raw))
    const body = this.jsonBody(ctx)

    if (typeof body.path !== 'string' || body.path === '') {
      throw new StandinError(400, 'FileInfo.path is required')
    }

    const to = projectPath(body.path)
    const isDir = state.dirs.has(from)

    if (from === '' || (!isDir && !state.files.has(from))) {
      throw new StandinError(404, `path not found: ${from}`)
    }

    if (to === '' || state.dirs.has(to) || state.files.has(to)) {
      throw new StandinError(400, `already exists: ${to}`)
    }

    if (isDir && (to === from || to.startsWith(`${from}/`))) {
      throw new StandinError(400, `cannot move a directory into itself: ${to}`)
    }

    const moved = (item: string) => (item === from ? to : `${to}${item.slice(from.length)}`)
    const under = (item: string) => item === from || item.startsWith(`${from}/`)

    for (const [item, content] of [...state.files]) {
      if (under(item)) {
        state.files.delete(item)
        state.files.set(moved(item), content)
      }
    }

    for (const dir of [...state.dirs]) {
      if (under(dir)) {
        state.dirs.delete(dir)
        state.dirs.add(moved(dir))
      }
    }

    for (let parent = parentOf(to); parent !== ''; parent = parentOf(parent)) {
      state.dirs.add(parent)
    }

    this.touch(state)

    return json(200, this.fileInfo(state, to))
  }

  private remove(projectId: string | undefined, raw: string | undefined): Answer {
    const state = this.writable(projectId)
    const where = projectPath(decoded(raw))

    if (where === '' || (!state.dirs.has(where) && !state.files.has(where))) {
      throw new StandinError(404, `path not found: ${where}`)
    }

    for (const item of [...state.files.keys()]) {
      if (item === where || item.startsWith(`${where}/`)) {
        state.files.delete(item)
      }
    }

    for (const dir of [...state.dirs]) {
      if (dir === where || dir.startsWith(`${where}/`)) {
        state.dirs.delete(dir)
      }
    }

    this.touch(state)

    return json(200, {})
  }

  private listJobs(ctx: Context, projectId?: string): Answer {
    const visible = new Set(
      this.projectList()
        .filter(canRead)
        .map(project => project.id)
    )

    if (projectId !== undefined) {
      this.visible(projectId)
    }

    const jobs = this.jobList().filter(job =>
      projectId === undefined ? visible.has(job.project.public_identifier) : job.project.public_identifier === projectId
    )

    const { items, next } = page(sorted(filtered(jobs, ctx.query), ctx.query), ctx.query, this.pageSize)

    return json(200, { jobs: items, next_page_token: next })
  }

  private postJob(projectId: string | undefined, ctx: Context): Answer {
    const state = this.writable(projectId)

    return json(200, this.createJob(state.project.id, this.jsonBody(ctx)))
  }

  private patchJob(projectId: string | undefined, jobId: string | undefined, ctx: Context): Answer {
    this.writable(projectId)

    const job = this.jobIn(projectId, jobId)
    const body = this.jsonBody(ctx)
    const strings = ['arguments', 'kernel', 'name', 'runtime_identifier', 'script', 'timezone'] as const

    const numbers = [
      'cpu',
      'max_retry',
      'memory',
      'nvidia_gpu',
      'resource_group_id',
      'resource_profile_id',
      'retry_delay',
      'run_as'
    ] as const

    for (const key of strings) {
      if (typeof body[key] === 'string') {
        job[key] = body[key]
      }
    }

    for (const key of numbers) {
      if (typeof body[key] === 'number') {
        job[key] = body[key]
      }
    }

    for (const key of ['kill_on_timeout', 'paused', 'retry_enabled'] as const) {
      if (typeof body[key] === 'boolean') {
        job[key] = body[key]
      }
    }

    if (typeof body.timeout === 'number' || typeof body.timeout === 'string') {
      job.timeout = String(body.timeout)
    }

    if (typeof body.environment === 'string') {
      job.environment = body.environment
    }

    if (Array.isArray(body.recipients)) {
      job.recipients = body.recipients as StandinRecipient[]
    }

    if (Array.isArray(body.attachments)) {
      job.attachments = body.attachments.map(String)
    }

    if (typeof body.schedule === 'string') {
      job.schedule = body.schedule
    }

    if (typeof body.parent_id === 'string') {
      job.parent_id = body.parent_id
    }

    if (job.schedule && job.parent_id) {
      throw new StandinError(400, 'a job cannot have both a schedule and a parent job')
    }

    this.settle(job)
    job.updated_at = this.iso()

    return json(200, job)
  }

  private deleteJob(projectId: string | undefined, jobId: string | undefined): Answer {
    this.writable(projectId)

    const job = this.jobIn(projectId, jobId)

    this.jobs.delete(job.id)

    for (const run of this.runList(job.id)) {
      this.runs.delete(run.id)
    }

    return json(200, {})
  }

  private listRuns(projectId: string | undefined, jobId: string | undefined, ctx: Context): Answer {
    const job = this.jobIn(projectId, jobId)
    // `{"status":"running"}` matches ENGINE_RUNNING: a string filter matches a part of the value, case ignored.
    const runs = filtered(this.runList(job.id), ctx.query)
    const { items, next } = page(sorted(runs, ctx.query), ctx.query, this.pageSize)

    return json(200, { job_runs: items, next_page_token: next })
  }

  private postRun(projectId: string | undefined, jobId: string | undefined, ctx: Context): Answer {
    this.operable(projectId)

    const job = this.jobIn(projectId, jobId)
    const body = this.jsonBody(ctx)

    return json(
      200,
      this.createRun(job, {
        arguments: typeof body.arguments === 'string' ? body.arguments : undefined,
        environment: isRecord(body.environment) ? (body.environment as Record<string, string>) : undefined
      })
    )
  }

  private stopRun(projectId: string | undefined, jobId: string | undefined, id: string | undefined): Answer {
    this.operable(projectId)

    const run = this.runIn(projectId, jobId, id)

    if (!FINISHED_STATUSES.includes(run.status)) {
      this.advanceRun(run.id, 'ENGINE_STOPPED')
    }

    return json(200, run)
  }

  private executions(ctx: Context): Answer {
    const workloads = this.jobList().map(job => ({
      create_time: job.created_at,
      creator_user_crn: this.userCrn(),
      creator_user_name: this.user.username,
      deleted: false,
      project: { name: job.project.name },
      workload_crn: this.workloadCrn(job.id),
      workload_name: job.name,
      workload_type: 'job'
    }))

    const executions = this.runList().map(run => ({
      allocated_cpu_cores: run.cpu,
      allocated_gpu_cores: run.nvidia_gpu,
      allocated_memory_gb: run.memory,
      ...(run.finished_at ? { end_time: run.finished_at } : {}),
      failure_reason: this.runExtras.get(run.id)?.failureReason ?? '',
      pod_name: `standin-${run.id}`,
      run_as_user_crn: this.userCrn(),
      run_as_user_name: this.user.username,
      ...(run.running_at ? { start_time: run.running_at } : {}),
      status: executionStatus(run.status),
      workload_crn: this.workloadCrn(run.job_id),
      workload_execution_crn: `${this.workloadCrn(run.job_id)}/execution:${run.id}`
    }))

    const { items, next } = page(sorted(filtered(executions, ctx.query), ctx.query), ctx.query, this.pageSize)
    const crns = new Set(items.map(item => item.workload_crn))

    return json(200, {
      executions: items,
      next_page_token: next,
      workloads: workloads.filter(w => crns.has(w.workload_crn))
    })
  }

  private listed(field: string, all: readonly object[], ctx: Context): Answer {
    const { items, next } = page(sorted(filtered(all, ctx.query), ctx.query), ctx.query, this.pageSize)

    return json(200, { [field]: items, next_page_token: next })
  }

  private usersQuota(): Answer {
    return json(200, {
      next_page_token: '',
      total_count: '1',
      user_quota: [
        {
          quota_configured: { ...this.quota.configured },
          quota_usage: { ...this.quota.usage },
          user: { id: '1', name: this.user.name, user_name: this.user.username }
        }
      ]
    })
  }

  private listKeys(username: string): Answer {
    if (username !== this.user.username) {
      throw new StandinError(403, 'not permitted to list the keys of another user')
    }

    return json(200, { keys: this.keys })
  }

  // ── Inner workings ──

  private iso(): string {
    return new Date(this.now()).toISOString()
  }

  private state(projectId: string | undefined): ProjectState {
    const state = projectId === undefined ? undefined : this.projects.get(decoded(projectId))

    if (!state) {
      throw new StandinError(404, `project not found: ${projectId ?? ''}`)
    }

    return state
  }

  private visible(projectId: string | undefined): ProjectState {
    const state = this.state(projectId)

    if (!canRead(state.project)) {
      throw new StandinError(403, 'not permitted to read this project')
    }

    return state
  }

  private writable(projectId: string | undefined): ProjectState {
    const state = this.visible(projectId)

    if (!(state.project.permissions.write || state.project.permissions.admin)) {
      throw new StandinError(403, 'not permitted to change this project')
    }

    return state
  }

  /** Start or stop runs: write, admin, or operator ("may start and stop jobs that exist"). */
  private operable(projectId: string | undefined): ProjectState {
    const state = this.visible(projectId)
    const can = state.project.permissions

    if (!(can.write || can.admin || can.operator)) {
      throw new StandinError(403, 'not permitted to start or stop jobs in this project')
    }

    return state
  }

  private touch(state: ProjectState): void {
    state.project.updated_at = this.iso()
  }

  private fileInfo(state: ProjectState, item: string): { file_size?: string; is_dir: boolean; path: string } {
    const content = state.files.get(item)

    return content === undefined
      ? { is_dir: true, path: item }
      : { file_size: String(content.length), is_dir: false, path: item }
  }

  private jsonBody(ctx: Context): Record<string, unknown> {
    if (ctx.body.length === 0) {
      return {}
    }

    let value: unknown

    try {
      value = JSON.parse(ctx.body.toString('utf8'))
    } catch {
      throw new StandinError(400, 'the body is not JSON')
    }

    if (!isRecord(value)) {
      throw new StandinError(400, 'the body is not a JSON object')
    }

    return value
  }

  private jobIn(projectId: string | undefined, jobId: string | undefined): StandinJob {
    const state = this.visible(projectId)
    const job = jobId === undefined ? undefined : this.jobs.get(decoded(jobId))

    if (!job || job.project.public_identifier !== state.project.id) {
      throw new StandinError(404, `job not found: ${jobId ?? ''}`)
    }

    return job
  }

  private runIn(projectId: string | undefined, jobId: string | undefined, id: string | undefined): StandinRun {
    const job = this.jobIn(projectId, jobId)
    const run = id === undefined ? undefined : this.runs.get(decoded(id))

    if (!run || run.job_id !== job.id) {
      throw new StandinError(404, `job run not found: ${id ?? ''}`)
    }

    return run
  }

  private createJob(projectId: string, body: Record<string, unknown>, by: StandinUser = this.user): StandinJob {
    const state = this.state(projectId)
    const text = (key: string, fallback = '') => (typeof body[key] === 'string' ? (body[key] as string) : fallback)
    const number = (key: string, fallback: number) => (typeof body[key] === 'number' ? (body[key] as number) : fallback)

    if (!text('name') || !text('script')) {
      throw new StandinError(400, 'name and script are required')
    }

    const parent = text('parent_job_id') || text('parent_id')

    if (text('schedule') && parent) {
      throw new StandinError(400, 'a job cannot have both a schedule and a parent job')
    }

    if (parent && !this.jobs.has(parent)) {
      throw new StandinError(400, `parent job not found: ${parent}`)
    }

    const at = this.iso()

    const job: StandinJob = {
      accelerator_label_id: String(body.accelerator_label_id ?? '0'),
      arguments: text('arguments'),
      attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : [],
      cpu: number('cpu', 1),
      created_at: at,
      creator: { ...by },
      engine_image_id: '0',
      english_schedule: '',
      environment: isRecord(body.environment) ? JSON.stringify(body.environment) : '{}',
      id: publicId(),
      kernel: text('kernel'),
      kill_on_timeout: body.kill_on_timeout === true,
      max_retry: number('max_retry', 0),
      memory: number('memory', 1),
      name: text('name'),
      nvidia_gpu: number('nvidia_gpu', 0),
      owner: { ...by },
      parent_id: parent,
      paused: body.paused === true,
      project: {
        default_project_engine: state.project.default_engine_type,
        name: state.project.name,
        public_identifier: state.project.id,
        slug: state.project.slug
      },
      recipients: Array.isArray(body.recipients) ? (body.recipients as StandinRecipient[]) : [],
      resource_group_id: number('resource_group_id', 0),
      resource_profile_id: number('resource_profile_id', 0),
      retry_delay: number('retry_delay', 0),
      retry_enabled: body.retry_enabled === true,
      run_as: number('run_as', 0),
      runtime_addon_identifiers: Array.isArray(body.runtime_addon_identifiers)
        ? body.runtime_addon_identifiers.map(String)
        : [],
      runtime_identifier: text('runtime_identifier'),
      schedule: text('schedule'),
      script: text('script'),
      timeout: String(number('timeout', 0)),
      // The specification: relevant only with a schedule, default America/Los_Angeles.
      timezone: text('timezone', text('schedule') ? 'America/Los_Angeles' : ''),
      type: 'manual',
      updated_at: at
    }

    this.settle(job)
    this.jobs.set(job.id, job)

    return job
  }

  /** The fields the workbench works out: the job's type and its schedule in words. */
  private settle(job: StandinJob): void {
    job.type = job.schedule ? 'cron' : job.parent_id ? 'dependent' : 'manual'
    job.english_schedule = job.schedule ? `cron "${job.schedule}" (${job.timezone || 'America/Los_Angeles'})` : ''

    if (job.schedule && !job.timezone) {
      job.timezone = 'America/Los_Angeles'
    }
  }

  private createRun(
    job: StandinJob,
    fields: { arguments?: string; environment?: Record<string, string> },
    by: StandinUser = this.user
  ): StandinRun {
    const at = this.iso()

    const run: StandinRun = {
      arguments: fields.arguments ?? job.arguments,
      cpu: job.cpu,
      created_at: at,
      creator: { ...by },
      environment: fields.environment ? JSON.stringify(fields.environment) : '{}',
      id: runId(),
      job_id: job.id,
      kernel: job.kernel,
      memory: job.memory,
      nvidia_gpu: job.nvidia_gpu,
      project_id: job.project.public_identifier,
      resource_group_id: job.resource_group_id,
      runtime_identifier: job.runtime_identifier,
      scheduling_at: at,
      status: 'ENGINE_SCHEDULING'
    }

    this.runs.set(run.id, run)

    return run
  }

  private userCrn(): string {
    return `crn:cdp:iam:us-west-1:standin:user:${this.user.username}`
  }

  private workloadCrn(jobId: string): string {
    return `crn:cdp:ml:us-west-1:standin:workspace:standin/job:${jobId}`
  }
}

/** Start a stand-in workbench on 127.0.0.1. Close it with `close()`. */
export async function startExpeditionStandin(options: ExpeditionStandinOptions = {}): Promise<ExpeditionStandin> {
  return new ExpeditionStandin(options).listen(options.port ?? 0)
}
