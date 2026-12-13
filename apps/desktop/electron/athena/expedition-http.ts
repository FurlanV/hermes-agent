// Athena Expedition: the one place that sends the user's key to the workbench (F28 slices 12 and 45, design D).
//
// - It adds `authorization: Bearer <key>` and nothing else does. Main holds the key (expedition-credential.ts) and
//   hands it here for one request at a time; it is never logged, never put in an answer, and never in an error.
// - It sends only to the workbench's address (`baseUrl`: the signed client config's `expedition.base_url`), over
//   https, and only a call on the closed list (slice 45).
// - It follows no redirect at all, so the key can never be sent to another host: a 3xx answers `redirected`.
// - Each request has a limit of 30 s in all (`EXPEDITION_HTTP_LIMITS.timeoutMs`), and an answer is read up to a size
//   cap (`maxBytes`, 1 MiB): a longer one is cut off and answers `too_large`.
// - The trust is the system's: Node's default authorities, to which main adds the system's own store at start
//   (`installSystemCaTrust`, electron/system-ca.ts). The hospital's authority signs the workbench's certificate (open
//   question 8). Only a test gives another authority (`ca`: the stand-in's, expedition-standin.ts); main never does.
// - No proxy (F28 decision 10): the workbench is reached directly, on the hospital network or its VPN.
//
// The closed list (slice 45). The same key could delete a project, make and delete keys, add collaborators or change
// quotas. `EXPEDITION_CALLS` is every call Athena makes: its method, its path with a `{name}` for each value, and the
// query names it may carry. A caller names a call and gives the values; it never gives an address, a path, a method
// or a header. Anything else is refused here before a connection is opened (`ExpeditionCallRefused`): a call that is
// not on the list, a value that does not pass its parameter's pattern (`EXPEDITION_PARAMETERS`), a value the path
// does not name, a missing one, or a query name the call does not take. A value is put into the path only after its
// pattern passed, each path segment percent-encoded, so an id or a path the agent supplied cannot reach another call:
// no `/..`, `?`, `#` or `%`, and no `:` (a colon is only ever the call's own verb, `:download` or `:stop`, which is in
// the fixed path, never in a value). expedition-http.test.ts pins the whole list, so a call is added only with that
// test, and it checks the list never holds a call that makes or deletes a key, a delete outside a project's
// `.athena/trash/`, or any path of collaborators, teams, quotas, site settings, runtimes (but reading them),
// credentials, applications, models or experiments. Each later slice adds its own call here, in its own commit.
//
// What comes back is the status and the JSON body, or one word for why there is none: `unreachable` (a name that
// does not resolve, a refused or cut connection), `certificate` (the certificate is not trusted, or not the host's),
// `no_answer` (the limit passed), `redirected`, `not_json` (the answer is not JSON: a sign-in page, another site) or
// `too_large`.
//
// A call whose answer is a file's content (`answer: 'bytes'`, F28 slice 23: a download) is made with
// `expeditionDownload`, never `expeditionRequest`: its answer is read up to the cap and cut there while it arrives
// (`truncated`), never refused for its size and never parsed.
//
// A call whose JSON body is a record of plain values (`fields`, F28 slice 30: a job's creation) takes only the names
// it lists, each a string, a number or a boolean.
//
// An upload (`upload`, F28 slice 24) sends one file as `multipart/form-data`, the part's name being the place in the
// project: that name is a value like a path's, checked against its parameter's pattern before anything is sent, and
// a call that is not an upload takes no file (`bad_body`). Its answer may be empty (`answer: 'empty'`). A call whose
// body names a place (`body`, F28 slice 25: a rename's new path) takes exactly those fields, each checked the same
// way.
//
// F28 slice 27 (`expedition_transfer`, up to 100 MB): an upload's file may be streamed (`file.open`, a stream of exactly
// `file.size` bytes), so a large file is never held in memory; and a download may be written while it arrives into a
// sink (`expeditionDownloadTo`), cut at the cap, never kept here.

import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Readable, Writable } from 'node:stream'

export type ExpeditionMethod = 'DELETE' | 'GET' | 'PATCH' | 'POST'

/** One call on the closed list. */
export interface ExpeditionCallSpec {
  readonly method: ExpeditionMethod
  /** The path, with `{name}` for each value: a parameter of `EXPEDITION_PARAMETERS`. */
  readonly path: string
  /** The query names the call may carry. None when left out. */
  readonly query?: readonly string[]
  /**
   * What the answer is. Left out: JSON, refused as `too_large` past the cap. `bytes` (F28 slice 23): a file's
   * content, made with `expeditionDownload` only, read up to the cap and cut there. `empty` (F28 slice 24): JSON, or
   * nothing at all (`body: null`): the specification gives an upload's answer no body.
   */
  readonly answer?: 'bytes' | 'empty'
  /**
   * F28 slice 25: the JSON body names a place: an object with exactly these fields, each a value of this parameter,
   * checked against its pattern as a value in the path is (a rename's new `path`). Anything else is `bad_body`.
   */
  readonly body?: Readonly<Record<string, ExpeditionParameter>>
  /**
   * F28 slice 30: the JSON body is an object that holds only these names, any of them left out, each a string, a
   * number or a boolean: never an object or a list, so nothing the list does not name rides inside one (a job's
   * `environment`, its `recipients`). Such a call takes a body; anything else is `bad_body`.
   */
  readonly fields?: readonly string[]
  /**
   * F28 slice 24: the body is one file, sent as `multipart/form-data`, whose part's name is a value of this
   * parameter (the place in the project), checked against its pattern as a value in the path is. Such a call takes
   * `file` and no `body`; every other call takes no `file`.
   */
  readonly upload?: ExpeditionParameter
}

/**
 * The closed list: every call Athena makes to the workbench (the workbench's specification, 26.08.19). Nothing else is
 * ever sent. Pinned by expedition-http.test.ts: a call is added here with that test, by the slice that makes it.
 */
export const EXPEDITION_CALLS = Object.freeze({
  /** Test connection (slice 12): is the key good for the API, and whose is it. Answers `{valid, username, message}`. */
  validateKey: Object.freeze({ method: 'POST', path: '/api/v2/auth/validate_key' }),
  /**
   * The user's keys (slice 47), read once a day while connected for their expiry dates: `{keys: [{key_id,
   * created_at, expiry_date, comments, audiences}]}`, never a key itself. Only the dates and comments are kept.
   */
  listKeys: Object.freeze({ method: 'GET', path: '/api/v2/users/{username}/v2_keys' }),
  /**
   * The projects the key's user can see (slice 20, `expedition_projects`), a page at a time, optionally those whose
   * name holds a text (`search_filter` `{"name": …}`): `{projects: [Project], next_page_token}`. Main passes on only
   * the id, the name, the owner, the last change and the user's permission.
   */
  listProjects: Object.freeze({
    method: 'GET',
    path: '/api/v2/projects',
    query: Object.freeze(['page_size', 'page_token', 'search_filter'])
  }),
  /**
   * One project (slice 21): the session dialog's project when the agent names one the cut list did not hold, and
   * the user's permission in it. Only the id, the name and the permission are kept.
   */
  getProject: Object.freeze({ method: 'GET', path: '/api/v2/projects/{project_id}' }),
  /** The workbench's CPU and memory profiles (slice 21), offered in the session dialog: `{cpu_resource_profiles}`. */
  listCpuProfiles: Object.freeze({
    method: 'GET',
    path: '/api/v2/cpuprofiles',
    query: Object.freeze(['page_size', 'page_token'])
  }),
  /** The workbench's GPU profiles (slice 21, node labels), offered in the session dialog: `{accelerator_node_label}`. */
  listGpuProfiles: Object.freeze({
    method: 'GET',
    path: '/api/v2/nodelabels',
    query: Object.freeze(['page_size', 'page_token'])
  }),
  /** The workbench's runtimes (slice 21), offered in the session dialog: `{runtimes}`. Only read, never changed. */
  listRuntimes: Object.freeze({
    method: 'GET',
    path: '/api/v2/runtimes',
    query: Object.freeze(['page_size', 'page_token'])
  }),
  /**
   * The user's own quota (slice 21), shown beside the sizes in the session dialog: `{user_quota: [{user,
   * quota_configured, quota_usage}]}`. The one quota path on the list, and only read.
   */
  listUsersQuota: Object.freeze({
    method: 'GET',
    path: '/api/v2/usersquota',
    query: Object.freeze(['page_size', 'page_token'])
  }),
  /**
   * One folder of a project, not walked (slice 23, `expedition_files` list): `{files: [FileInfo {path, is_dir,
   * file_size}]}`. A file's path answers that file. Main passes on each item's name, kind and size.
   */
  listFiles: Object.freeze({ method: 'GET', path: '/api/v2/projects/{project_id}/files/{path}' }),
  /**
   * The project's own folder, `/home/cdsw` (slice 23): `listFiles` with an empty path, which no `path` value can be.
   * The specification gives no other way to name the root; the spike tries this one (slice 41).
   */
  listRootFiles: Object.freeze({ method: 'GET', path: '/api/v2/projects/{project_id}/files/' }),
  /**
   * A project file's content (slice 23, `expedition_files` read), made with `expeditionDownload`: read up to the cap
   * and cut there. Main passes on text only, with the key taken out.
   */
  downloadFile: Object.freeze({
    answer: 'bytes',
    method: 'POST',
    path: '/api/v2/projects/{project_id}/files/{path}:download'
  }),
  /**
   * One file into a project (slice 24, `expedition_files` write): multipart, the part's name the file's `path` in the
   * project. The workbench makes the folders on the way; whether it replaces a file that is there the specification
   * does not say, so main lists the folder first. Its answer may be empty.
   */
  uploadFile: Object.freeze({
    answer: 'empty',
    method: 'POST',
    path: '/api/v2/projects/{project_id}/files',
    upload: 'path'
  }),
  /**
   * Move a file or a folder inside a project (slice 25): "update file metadata, such as renaming", with a `FileInfo`
   * whose `path` is the new place, a value checked like a path's. The agent's delete is this move into
   * `.athena/trash/`, and a restore the move back; neither ever sends a `DELETE`. Whether it moves into another folder
   * is the spike's to try (slice 41); the stand-in does.
   */
  renameFile: Object.freeze({
    body: Object.freeze({ path: 'path' }),
    method: 'PATCH',
    path: '/api/v2/projects/{project_id}/files/{path}'
  }),
  /**
   * A project's jobs (slice 28, `expedition_jobs`), a page at a time, the newest change first: `{jobs: [Job],
   * next_page_token}`. Main passes on only the job's id, name, script, schedule, time zone, the job it runs after and
   * its environment variables' names, never their values.
   */
  listJobs: Object.freeze({
    method: 'GET',
    path: '/api/v2/projects/{project_id}/jobs',
    query: Object.freeze(['page_size', 'page_token', 'search_filter', 'sort'])
  }),
  /**
   * Every job the user can see, across their projects (slice 29, the overview of `expedition_jobs` with no project):
   * `{jobs: [Job], next_page_token}`, each job with its `project` (`ShortProject`). The one call of the overview;
   * main passes on what `listJobs` does, with the project's id and name. The specification gives it no sort.
   */
  listAllJobs: Object.freeze({
    method: 'GET',
    path: '/api/v2/jobs',
    query: Object.freeze(['page_size', 'page_token', 'search_filter'])
  }),
  /**
   * Create a job in a project (slice 30, `expedition_submit`), only after the user pressed Submit in the Athena
   * window: a `CreateJobRequest` with these fields and no other (expedition-submit.ts `expeditionJobRequestBody`).
   * Never `run_as`, `recipients`, `attachments`, `environment` or any other field: the body is refused here before
   * anything is sent. Slice 31 adds the schedule, its time zone (always sent) and the job it runs after (`parent_id`).
   * Answers the `Job`, whose id main keeps.
   */
  createJob: Object.freeze({
    fields: Object.freeze([
      'name',
      'script',
      'cpu',
      'memory',
      'nvidia_gpu',
      'runtime_identifier',
      'arguments',
      'timeout',
      'schedule',
      'timezone',
      'parent_id'
    ]),
    method: 'POST',
    path: '/api/v2/projects/{project_id}/jobs'
  }),
  /**
   * Start a run of a job (slice 30): the first run of a job the user's Submit created. Its `CreateJobRunRequest` body
   * is empty: never `environment`, and the arguments are the job's. Answers the `JobRun`.
   */
  createJobRun: Object.freeze({
    fields: Object.freeze([]),
    method: 'POST',
    path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs'
  }),
  /**
   * Change a job of a project (slices 32 and 33), only after the user pressed Submit in the Athena window: the
   * specification's `UpdateJob`, `PATCH .../jobs/{job.id}` with a `Job` holding the fields to change, from the same
   * short list as a new job (expedition-submit.ts `expeditionJobChangeBody`, `EXPEDITION_JOB_REQUEST_FIELDS`). Slice 32
   * sends a job's sizes the user changed for a new run of it (the workbench's `CreateJobRunRequest` takes none: a run
   * takes its job's); slice 33 the fields of a change. Never `run_as`, `recipients`, `attachments`, `environment` or
   * any other field. Never a delete: Athena never deletes a job.
   */
  updateJob: Object.freeze({
    fields: Object.freeze([
      'name',
      'script',
      'cpu',
      'memory',
      'nvidia_gpu',
      'runtime_identifier',
      'arguments',
      'timeout',
      'schedule',
      'timezone',
      'parent_id'
    ]),
    method: 'PATCH',
    path: '/api/v2/projects/{project_id}/jobs/{job_id}'
  }),
  /** One job of a project (slice 28): a `Job`, of which main passes on what `listJobs` does. */
  getJob: Object.freeze({ method: 'GET', path: '/api/v2/projects/{project_id}/jobs/{job_id}' }),
  /**
   * A job's runs (slice 28), a page at a time, the newest first: `{job_runs: [JobRun], next_page_token}`. Main
   * passes on each run's id, state (`EngineStatus`), start and end.
   */
  listJobRuns: Object.freeze({
    method: 'GET',
    path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs',
    query: Object.freeze(['page_size', 'page_token', 'search_filter', 'sort'])
  }),
  /**
   * Stop a run of a job (slice 34, `expedition_cancel`): the specification's `StopJobRun`, after main confirmed on the
   * workbench that the run is the user's. Its body is empty. Answers the `JobRun`. Athena never deletes a run or a job.
   */
  stopJobRun: Object.freeze({
    fields: Object.freeze([]),
    method: 'POST',
    path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs/{run_id}:stop'
  }),
  /** One run of a job (slice 28): a `JobRun`, of which main passes on what `listJobRuns` does. */
  getJobRun: Object.freeze({ method: 'GET', path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs/{run_id}' }),
  /**
   * The user's workload executions (slice 28): `{workloads, executions: [ExecutionDetails], next_page_token}`. The one
   * place the workbench gives a run's failure reason; main reads only the reason of the failed runs it answers about,
   * found by the run's id in the execution's CRN (which the spike checks, slice 41).
   */
  listWorkloadExecutions: Object.freeze({
    method: 'GET',
    path: '/api/v2/workloads/executions',
    query: Object.freeze(['page_size', 'page_token', 'search_filter', 'sort'])
  }),
  /**
   * The one delete Athena sends (slice 26, decision 8): "Empty trash", the user's own act in the window, which removes
   * one delete's folder of a project's trash for good. Its value is a `trash_path`, which must start with
   * `.athena/trash/` and name something below it; no other call may take one, and no operation of the agent's socket
   * sends this. Main builds the path itself from the trash's own listing (expedition-trash.ts). The specification's
   * answer is an empty object.
   */
  deleteTrashItem: Object.freeze({
    answer: 'empty',
    method: 'DELETE',
    path: '/api/v2/projects/{project_id}/files/{trash_path}'
  })
} as const satisfies Record<string, ExpeditionCallSpec>)

export type ExpeditionCall = keyof typeof EXPEDITION_CALLS

/** An id the workbench made: a project's (`abcd-efgh-ijkl-mnop`), a job's or a run's. One path segment. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** A path segment of a project file: no separator, no `?`, `#`, `%` or `:`, no control character. */
// eslint-disable-next-line no-control-regex -- the point: a control character is refused.
const SEGMENT = /^[^/\\?#%:\u0000-\u001f\u007f]+$/

const MAX_PATH_LENGTH = 4096

/** A file path in a project: relative, one or more segments, none of them empty, `.` or `..`. */
const isProjectPath = (value: string): boolean =>
  value.length <= MAX_PATH_LENGTH &&
  value.split('/').every(segment => segment !== '.' && segment !== '..' && SEGMENT.test(segment))

/** Where a project's trash is: the only place a delete may reach (F28 decision 8). */
export const EXPEDITION_TRASH_PREFIX = '.athena/trash/'

/**
 * The values a path may hold, each with the pattern it must pass before it is put into a path. `path` and
 * `trash_path` are several segments, each percent-encoded; the others are one segment.
 */
export const EXPEDITION_PARAMETERS = Object.freeze({
  job_id: (value: string) => ID.test(value),
  /** A file or folder in the project. */
  path: isProjectPath,
  project_id: (value: string) => ID.test(value),
  run_id: (value: string) => ID.test(value),
  /** An item in the project's trash, under `.athena/trash/`: what the one delete Athena sends may name. */
  trash_path: (value: string) =>
    value.startsWith(EXPEDITION_TRASH_PREFIX) && value.length > EXPEDITION_TRASH_PREFIX.length && isProjectPath(value),
  /** A workbench user name, as `validate_key` answers it. */
  username: (value: string) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(value)
} as const satisfies Record<string, (value: string) => boolean>)

export type ExpeditionParameter = keyof typeof EXPEDITION_PARAMETERS

/** The names of the values a path holds: `'project_id' | 'job_id'` for `/projects/{project_id}/jobs/{job_id}`. */
export type ExpeditionParamNames<P extends string> = P extends `${string}{${infer Name}}${infer Rest}`
  ? ExpeditionParamNames<Rest> | Name
  : never

/** The values a call's path holds, by name. */
export type ExpeditionParams<C extends ExpeditionCall> = Readonly<
  Record<ExpeditionParamNames<(typeof EXPEDITION_CALLS)[C]['path']>, string>
>

/** A query value: put into the address encoded, after it passed its checks. */
export type ExpeditionQueryValue = boolean | number | string

/** Why a request was refused before anything was sent. */
export type ExpeditionRefusal = 'bad_body' | 'bad_parameter' | 'bad_query' | 'unknown_call'

/**
 * A request Athena refused to build, so nothing was sent: a call that is not on the closed list, a value that does not
 * pass its pattern, or a query the call does not take. Its message names no value.
 */
export class ExpeditionCallRefused extends Error {
  constructor(readonly reason: ExpeditionRefusal) {
    super(`expedition: the request was refused before it was sent (${reason})`)
    this.name = 'ExpeditionCallRefused'
  }
}

/** The call of that name on the closed list; refused when there is none (also for `__proto__` and the like). */
export function expeditionCallSpec(call: string): ExpeditionCallSpec {
  if (!Object.hasOwn(EXPEDITION_CALLS, call)) {
    throw new ExpeditionCallRefused('unknown_call')
  }

  return EXPEDITION_CALLS[call as ExpeditionCall]
}

/**
 * A path with each `{name}` replaced by its value, percent-encoded, after the value passed its parameter's pattern.
 * Refused for a name that is no parameter, a value that does not pass, a missing value, or a value the path does not
 * name.
 */
export function expeditionPath(template: string, params: Readonly<Record<string, unknown>> = {}): string {
  const used = new Set<string>()

  const path = template.replace(/\{([^{}]*)\}/g, (_whole, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined

    if (
      !Object.hasOwn(EXPEDITION_PARAMETERS, name) ||
      typeof value !== 'string' ||
      !EXPEDITION_PARAMETERS[name as ExpeditionParameter](value)
    ) {
      throw new ExpeditionCallRefused('bad_parameter')
    }

    used.add(name)

    return value.split('/').map(encodeURIComponent).join('/')
  })

  if (Object.keys(params).some(name => !used.has(name))) {
    throw new ExpeditionCallRefused('bad_parameter')
  }

  return path
}

const MAX_QUERY_LENGTH = 1024

// eslint-disable-next-line no-control-regex -- the point: a control character is refused.
const CONTROL = /[\u0000-\u001f\u007f]/

export interface ExpeditionHttpLimits {
  /** The most bytes of an answer that are read. */
  maxBytes: number
  /** How long a request may take in all, from the connection to the last byte. */
  timeoutMs: number
}

export const EXPEDITION_HTTP_LIMITS: ExpeditionHttpLimits = Object.freeze({ maxBytes: 1024 * 1024, timeoutMs: 30_000 })

/** Where a request goes. */
export interface ExpeditionTarget {
  /** The workbench's address: `https://` and a host (a port only in tests: the stand-in's). */
  baseUrl: string
  /** Tests only: the one authority to trust in place of the system's (the stand-in's `ca`). Main never sets it. */
  ca?: string
}

export type ExpeditionHttpFailure =
  'certificate' | 'no_answer' | 'not_json' | 'redirected' | 'too_large' | 'unreachable'

export type ExpeditionHttpAnswer = { body: unknown; status: number } | { failure: ExpeditionHttpFailure }

/**
 * The end of a download (slice 23): the bytes read, at most the cap, and whether there were more (`truncated`); the
 * size the workbench announced (`content-length`), when it did. Never `too_large` or `not_json`: a file is cut, not
 * refused, and is whatever it is.
 */
export type ExpeditionDownloadAnswer =
  | { bytes: Buffer; size: null | number; status: number; truncated: boolean }
  | { failure: Exclude<ExpeditionHttpFailure, 'not_json' | 'too_large'> }

/**
 * The end of a download into a sink (slice 27): how many bytes of a 2xx answer were written, at most the cap, and
 * whether there were more (`truncated`: the rest was not read); the size the workbench announced, when it did; or the
 * status of another answer (nothing written). The sink is the caller's to end.
 */
export type ExpeditionSinkAnswer =
  | { size: null | number; status: number; truncated: boolean; written: number }
  | { failure: Exclude<ExpeditionHttpFailure, 'not_json' | 'too_large'> }

/** An upload's file read from a stream (slice 27): `open` makes a stream of exactly `size` bytes, read once. */
export interface ExpeditionStreamedFile {
  open: () => Readable
  path: string
  size: number
}

/** Node's words for a certificate that is not trusted, or not the host's. */
const CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  'CERT_CHAIN_TOO_LONG',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
  'INVALID_CA',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
])

/** Why a request got no answer, in one word, from Node's error. Nothing of the error itself is kept. */
export function expeditionNetworkFailure(error: unknown): 'certificate' | 'unreachable' {
  const code = (error as { code?: unknown } | null)?.code

  if (typeof code === 'string' && (CERTIFICATE_CODES.has(code) || /^ERR_(SSL|TLS)_/.test(code))) {
    return 'certificate'
  }

  return 'unreachable'
}

/**
 * The address a call goes to: the workbench's origin, the call's own path with its values, and its query. Anything
 * but https is refused, and so is anything off the closed list (`ExpeditionCallRefused`).
 */
export function expeditionUrl(
  baseUrl: string,
  call: ExpeditionCall,
  params: Readonly<Record<string, unknown>> = {},
  query: Readonly<Record<string, unknown>> = {}
): URL {
  const spec = expeditionCallSpec(call)
  const path = expeditionPath(spec.path, params)
  const base = new URL(baseUrl)

  if (base.protocol !== 'https:' || base.username !== '' || base.password !== '') {
    throw new Error('expedition: the workbench address must be https:// and a host')
  }

  const url = new URL(path, base.origin)

  // The parser would take a `..` out, or a `?` or `#` in: the path must reach it as it was built.
  if (url.origin !== base.origin || url.pathname !== path) {
    throw new Error('expedition: a call may not leave the workbench')
  }

  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) {
      continue
    }

    const text =
      typeof value === 'string'
        ? value
        : (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean'
          ? String(value)
          : null

    if (text === null || !spec.query?.includes(name) || text.length > MAX_QUERY_LENGTH || CONTROL.test(text)) {
      throw new ExpeditionCallRefused('bad_query')
    }

    url.searchParams.set(name, text)
  }

  return url
}

export interface ExpeditionRequestOptions<C extends ExpeditionCall> {
  /** Sent as JSON. */
  body?: unknown
  /**
   * F28 slice 24, for an upload only: the file, its place in the project (the part's name) and its content; or
   * (slice 27) a stream of its bytes, read while it is sent.
   */
  file?: { content: Buffer; path: string } | ExpeditionStreamedFile
  limits?: Partial<ExpeditionHttpLimits>
  /** The values the call's path holds, each checked against its parameter's pattern. */
  params?: ExpeditionParams<C>
  /** Query values, by a name the call takes. One left undefined is not sent. */
  query?: Readonly<Record<string, ExpeditionQueryValue | undefined>>
}

/**
 * Make one call of the closed list to the workbench with the key. Answers the status and the JSON body, or why there
 * is none. Never throws for what the network or the workbench does. Throws, before anything is sent, for an address
 * that is not https and for a request off the closed list (`ExpeditionCallRefused`).
 */
export function expeditionRequest<C extends ExpeditionCall>(
  target: ExpeditionTarget,
  call: C,
  key: string,
  options: ExpeditionRequestOptions<C> = {}
): Promise<ExpeditionHttpAnswer> {
  const spec = expeditionCallSpec(call)

  if (spec.answer === 'bytes') {
    throw new Error('expedition: a download is made with expeditionDownload')
  }

  return send(target, call, key, options, 'json') as Promise<ExpeditionHttpAnswer>
}

/**
 * Make one download of the closed list (a call whose answer is `bytes`, slice 23) with the key: the bytes of a 2xx
 * answer up to `limits.maxBytes`, cut there while they arrive (`truncated`), or the status of another answer, or why
 * there is none. The same rules as `expeditionRequest`: the closed list, https only, no redirect, the time limit.
 */
export function expeditionDownload<C extends ExpeditionCall>(
  target: ExpeditionTarget,
  call: C,
  key: string,
  options: ExpeditionRequestOptions<C> = {}
): Promise<ExpeditionDownloadAnswer> {
  const spec = expeditionCallSpec(call)

  if (spec.answer !== 'bytes') {
    throw new Error('expedition: only a download is made with expeditionDownload')
  }

  return send(target, call, key, options, 'bytes') as Promise<ExpeditionDownloadAnswer>
}

/**
 * Make one download of the closed list (slice 27) with the key, writing the bytes of a 2xx answer into `sink` while
 * they arrive, up to `limits.maxBytes`: past it the request is cut (`truncated`) and the rest is never read. Nothing
 * is written for another answer. The same rules as `expeditionRequest`. The sink is the caller's: it is not ended here.
 */
export function expeditionDownloadTo<C extends ExpeditionCall>(
  target: ExpeditionTarget,
  call: C,
  key: string,
  options: ExpeditionRequestOptions<C> & { sink: Writable }
): Promise<ExpeditionSinkAnswer> {
  const spec = expeditionCallSpec(call)

  if (spec.answer !== 'bytes') {
    throw new Error('expedition: only a download is made with expeditionDownloadTo')
  }

  return send(target, call, key, options, { sink: options.sink }) as Promise<ExpeditionSinkAnswer>
}

/** One request: the JSON of the answer (`json`), its bytes up to the cap (`bytes`), or its bytes into a sink. */
function send<C extends ExpeditionCall>(
  target: ExpeditionTarget,
  call: C,
  key: string,
  options: ExpeditionRequestOptions<C>,
  read: 'bytes' | 'json' | { sink: Writable }
): Promise<ExpeditionDownloadAnswer | ExpeditionHttpAnswer | ExpeditionSinkAnswer> {
  const spec = expeditionCallSpec(call)
  const url = expeditionUrl(target.baseUrl, call, options.params, options.query)
  const limits = { ...EXPEDITION_HTTP_LIMITS, ...options.limits }
  const sent = requestBody(spec, options)

  return new Promise(resolve => {
    let settled = false
    /** Why Athena cut the request off itself, said before the cut: what the errors that follow it then answer. */
    let cut: 'no_answer' | 'too_large' | null = null

    const cutOff = (why: 'no_answer' | 'too_large'): void => {
      cut = why
      req.destroy()
      finish({ failure: why })
    }

    const finish = (answer: ExpeditionDownloadAnswer | ExpeditionHttpAnswer | ExpeditionSinkAnswer): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(answer)
      }
    }

    const req = httpsRequest(
      url,
      {
        // A new connection each time: nothing of one request outlives it.
        agent: false,
        ...(target.ca === undefined ? {} : { ca: target.ca }),
        headers: {
          // A file's content is whatever the file is.
          accept: read === 'json' ? 'application/json' : '*/*',
          authorization: `Bearer ${key}`,
          ...(sent ? { 'content-length': String(sent.length), 'content-type': sent.type } : {}),
          'user-agent': 'Athena'
        },
        method: spec.method
      },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0

        if (status >= 300 && status < 400) {
          // Never followed: the key is not sent anywhere else.
          res.resume()
          finish({ failure: 'redirected' })
          req.destroy()

          return
        }

        const chunks: Buffer[] = []
        let size = 0

        if (typeof read === 'object') {
          const announced = Number(res.headers['content-length'])
          const told = Number.isSafeInteger(announced) && announced >= 0 ? announced : null

          if (status < 200 || status >= 300) {
            // Nothing of another answer is written.
            res.resume()
            res.on('error', () => finish({ failure: cut === 'no_answer' ? 'no_answer' : 'unreachable' }))
            res.on('end', () => finish({ size: told, status, truncated: false, written: 0 }))

            return
          }

          const { sink } = read

          sink.once('error', () => {
            // The caller's sink failed (a full disk): the request is cut, and the caller knows why.
            finish({ failure: 'unreachable' })
            req.destroy()
          })

          res.on('data', (chunk: Buffer) => {
            if (settled) {
              return
            }

            const room = limits.maxBytes - size
            const part = chunk.length > room ? chunk.subarray(0, room) : chunk

            size += part.length

            const flowing = part.length === 0 || sink.write(part)

            // Cut while it arrives: no more than the cap is written, and the rest is not read.
            if (chunk.length > room) {
              finish({ size: told, status, truncated: true, written: size })
              req.destroy()

              return
            }

            if (!flowing) {
              res.pause()
              sink.once('drain', () => res.resume())
            }
          })
          res.on('error', () => finish({ failure: cut === 'no_answer' ? 'no_answer' : 'unreachable' }))
          res.on('end', () => finish({ size: told, status, truncated: false, written: size }))

          return
        }

        if (read === 'bytes') {
          const announced = Number(res.headers['content-length'])
          const told = Number.isSafeInteger(announced) && announced >= 0 ? announced : null

          const bytes = (truncated: boolean) => ({
            bytes: Buffer.concat(chunks).subarray(0, limits.maxBytes),
            size: told,
            status,
            truncated
          })

          res.on('data', (chunk: Buffer) => {
            if (settled) {
              return
            }

            size += chunk.length
            chunks.push(chunk)

            // Cut while it arrives: no more than the cap is kept, and the rest is not read. The errors of the cut
            // come after the answer, which is settled.
            if (size > limits.maxBytes) {
              finish(bytes(true))
              req.destroy()
            }
          })
          res.on('error', () => finish({ failure: cut === 'no_answer' ? 'no_answer' : 'unreachable' }))
          res.on('end', () => finish(bytes(false)))

          return
        }

        res.on('data', (chunk: Buffer) => {
          size += chunk.length

          if (size > limits.maxBytes) {
            cutOff('too_large')

            return
          }

          chunks.push(chunk)
        })
        res.on('error', () => finish({ failure: cut ?? 'unreachable' }))
        res.on('end', () => {
          const type = String(res.headers['content-type'] ?? '').toLowerCase()

          // An answer the call allows to be empty (an upload's), and that is.
          if (spec.answer === 'empty' && size === 0) {
            finish({ body: null, status })

            return
          }

          if (!type.startsWith('application/json')) {
            finish({ failure: 'not_json' })

            return
          }

          try {
            finish({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown, status })
          } catch {
            finish({ failure: 'not_json' })
          }
        })
      }
    )

    const timer = setTimeout(() => cutOff('no_answer'), limits.timeoutMs)

    timer.unref?.()

    req.on('error', error => finish({ failure: cut ?? expeditionNetworkFailure(error) }))

    if (!sent) {
      req.end()

      return
    }

    if (!sent.streamed) {
      req.end(Buffer.concat([sent.head, sent.tail]))

      return
    }

    // Slice 27: the file's bytes go out as they are read, between the part's head and the body's end. The stream must
    // give exactly the size announced: a file that changed meanwhile cuts the request.
    const { file } = sent
    let source: Readable

    try {
      source = file.open()
    } catch {
      req.destroy()
      finish({ failure: 'unreachable' })

      return
    }

    let streamed = 0

    req.write(sent.head)
    source.on('data', (chunk: Buffer) => {
      streamed += chunk.length

      if (streamed > file.size) {
        source.destroy()
        req.destroy()
        finish({ failure: 'unreachable' })
      }
    })
    source.on('error', () => {
      req.destroy()
      finish({ failure: 'unreachable' })
    })
    source.on('end', () => {
      if (streamed !== file.size) {
        req.destroy()
        finish({ failure: 'unreachable' })

        return
      }

      req.end(sent.tail)
    })
    req.on('close', () => source.destroy())
    source.pipe(req, { end: false })
  })
}

/**
 * What a request sends, checked before anything is: a file as `multipart/form-data` for an upload (its place passes
 * the call's `upload` parameter's pattern, and holds no `"`, which the part's header cannot carry), the JSON body
 * otherwise (for a call that declares `body`, exactly its fields, each passing its parameter's pattern), or nothing.
 * Refused (`bad_body`) for an upload without its file or with a JSON body, for a file given to a call that is not an
 * upload, and for a body its call's `body` does not describe.
 */
type RequestBody =
  | { head: Buffer; length: number; streamed: false; tail: Buffer; type: string }
  | { file: ExpeditionStreamedFile; head: Buffer; length: number; streamed: true; tail: Buffer; type: string }

function requestBody(
  spec: ExpeditionCallSpec,
  options: Pick<ExpeditionRequestOptions<ExpeditionCall>, 'body' | 'file'>
): null | RequestBody {
  const { file } = options

  if (spec.upload === undefined) {
    if (file !== undefined) {
      throw new ExpeditionCallRefused('bad_body')
    }

    if (spec.fields !== undefined) {
      const allowed = spec.fields
      const body = options.body as Record<string, unknown> | undefined

      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.entries(body).some(
          ([name, value]) =>
            !allowed.includes(name) ||
            !(
              typeof value === 'string' ||
              typeof value === 'boolean' ||
              (typeof value === 'number' && Number.isFinite(value))
            )
        )
      ) {
        throw new ExpeditionCallRefused('bad_body')
      }
    }

    if (spec.body !== undefined) {
      const fields = spec.body
      const body = options.body as Record<string, unknown> | undefined
      const names = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null

      if (
        names === null ||
        names.length !== Object.keys(fields).length ||
        names.some(name => {
          const value = Object.hasOwn(fields, name) ? body![name] : undefined

          return typeof value !== 'string' || !EXPEDITION_PARAMETERS[fields[name]!](value)
        })
      ) {
        throw new ExpeditionCallRefused('bad_body')
      }
    }

    if (options.body === undefined) {
      return null
    }

    const json = Buffer.from(JSON.stringify(options.body), 'utf8')

    return { head: json, length: json.length, streamed: false, tail: Buffer.alloc(0), type: 'application/json' }
  }

  const streamedFile =
    file !== undefined &&
    'open' in file &&
    typeof file.open === 'function' &&
    Number.isSafeInteger(file.size) &&
    file.size >= 0
      ? file
      : null

  if (
    options.body !== undefined ||
    !file ||
    (!streamedFile && !Buffer.isBuffer((file as { content?: unknown }).content)) ||
    typeof file.path !== 'string' ||
    file.path.includes('"') ||
    !EXPEDITION_PARAMETERS[spec.upload](file.path)
  ) {
    throw new ExpeditionCallRefused('bad_body')
  }

  // A boundary the content does not hold. A streamed file's bytes are not known beforehand: 128 random bits are a
  // boundary no file holds by chance.
  let boundary = ''

  do {
    boundary = `athena-${randomBytes(16).toString('hex')}`
  } while (!streamedFile && (file as { content: Buffer }).content.includes(boundary))

  const name = file.path.slice(file.path.lastIndexOf('/') + 1)

  const head =
    `--${boundary}\r\n` +
    `content-disposition: form-data; name="${file.path}"; filename="${name}"\r\n` +
    'content-type: application/octet-stream\r\n\r\n'

  const headBytes = Buffer.from(head, 'utf8')
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  const type = `multipart/form-data; boundary=${boundary}`

  if (streamedFile) {
    return {
      file: streamedFile,
      head: headBytes,
      length: headBytes.length + streamedFile.size + tail.length,
      streamed: true,
      tail,
      type
    }
  }

  const content = (file as { content: Buffer }).content
  const whole = Buffer.concat([headBytes, content])

  return { head: whole, length: whole.length + tail.length, streamed: false, tail, type }
}
