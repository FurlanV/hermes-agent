// Athena: what the Athena desktop plugin asks about the user's account (F36 slices 07 and 09).
//
// The plugin used to call `/api/plugins/athena/*` on the local gateway, which nothing serves. Main answers instead,
// through the `athena` CLI, as for the tool switches (tool-prefs.ts) and the user's own keys (user-key.ts):
// - `athena:account:status` (invoke): `athena status --json`. It reads local files only;
// - `athena:account:data-requests` (invoke): `athena data-requests --json`, the user's own requests about their data;
// - `athena:account:request-data` (invoke, `{kind}`): `athena request-data <kind> --json`. The kind is one of three
//   words, checked here. It sends one request for a data steward to act on; it exports, deletes and pauses nothing.
//
// Sending twice makes two requests. So a second call for a kind that is being sent shares the first, and a send whose
// answer is lost says `unknown`, not that it failed.
//
// The CLI's answer never goes to the window as it is: known fields only, each checked. Its output is not logged
// either, standard error included: only the exit code and the failure's code are.

import { execFile, type ExecFileException } from 'node:child_process'

import type { IpcMain } from 'electron'

import type {
  AccountFailure,
  AccountFailureCode,
  AccountStatus,
  AccountStatusResult,
  DataRequestKind,
  DataRequestResult,
  DataRequestsResult,
  DataRequestStatus,
  DataRequestView
} from './account-types'

export type {
  AccountFailure,
  AccountStatus,
  AccountStatusResult,
  DataRequestResult,
  DataRequestsResult,
  DataRequestView
} from './account-types'

export const ACCOUNT_CHANNELS = Object.freeze({
  dataRequests: 'athena:account:data-requests',
  requestData: 'athena:account:request-data',
  status: 'athena:account:status'
} as const)

/** A role id: athena's `ROLE_ID` (athena_schemas/roles.py). */
const ROLE = /^[a-z][a-z0-9_]{0,31}$/
const REQUEST_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const KINDS: ReadonlySet<unknown> = new Set<DataRequestKind>(['delete', 'export', 'pause'])
const STATUSES: ReadonlySet<unknown> = new Set<DataRequestStatus>(['completed', 'in_review', 'received', 'rejected'])
const MAX_REQUESTS = 100
/** Above the CLI's own limits for a call to the server (5 s to connect, 15 s to send, 15 s to answer) and a slow start. */
const TIMEOUT_MS = 60_000
/** Exit codes of a CLI that did nothing: it could not be started, or it did not know the arguments. */
const NOT_STARTED = 127
const BAD_USAGE = 2

export interface AccountCliResult {
  code: number
  stdout: string
  timedOut: boolean
}

export type RunAccountCli = (
  file: string,
  args: string[],
  env: Record<string, string | undefined>
) => Promise<AccountCliResult>

function exitCode(error: ExecFileException | null): number {
  if (!error) {
    return 0
  }

  const code: unknown = error.code

  return typeof code === 'number' ? code : code === 'ENOENT' || code === 'EACCES' ? NOT_STARTED : 1
}

const runAccountCli: RunAccountCli = (file, args, env) =>
  new Promise(resolve => {
    execFile(file, args, { env, maxBuffer: 1024 * 1024, timeout: TIMEOUT_MS }, (error, stdout) => {
      resolve({
        code: exitCode(error),
        stdout: String(stdout ?? ''),
        timedOut: error?.killed === true
      })
    })
  })

const FAILURES: Readonly<Record<AccountFailureCode, string>> = Object.freeze({
  failed: 'Something went wrong. Try again later.',
  no_cli: 'This needs the Athena command-line tool, which this app cannot find.',
  not_signed_in: 'You are not signed in to Athena.',
  refused: 'The Athena server refused this.',
  timeout: 'Athena took too long to answer.',
  unavailable: 'The Athena server cannot do this now. Try again later.',
  unknown: 'The Athena server did not confirm it.',
  unreachable: 'The Athena server cannot be reached. Check your connection.'
})

/** The `error` codes of athena_cli/data_requests.py. */
const CLI_ERRORS: ReadonlyMap<unknown, AccountFailureCode> = new Map<unknown, AccountFailureCode>([
  ['no_answer', 'unknown'],
  ['not_signed_in', 'not_signed_in'],
  ['refused', 'refused'],
  ['unavailable', 'unavailable'],
  ['unreachable', 'unreachable']
])

const failure = (code: AccountFailureCode): AccountFailure => ({ code, message: FAILURES[code], ok: false })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function isoTime(value: unknown): null | string {
  const time = typeof value === 'string' ? new Date(value) : null

  return time && !Number.isNaN(time.getTime()) ? time.toISOString() : null
}

/** The fields of `athena status --json` the window may have; null when it is not that answer. */
export function accountStatus(data: Record<string, unknown>): AccountStatus | null {
  if (typeof data.signed_in !== 'boolean') {
    return null
  }

  const tier = data.tier === 'full' || data.tier === 'metadata' ? data.tier : null

  return {
    captureOn: tier !== null && data.capture_enabled === true,
    policyExpiresAt: isoTime(data.policy_expires_at),
    role: typeof data.role === 'string' && ROLE.test(data.role) ? data.role : null,
    signedIn: data.signed_in,
    tier
  }
}

/** One data request as the server records it. Not the note: the window has no use for it. */
function dataRequest(value: unknown): DataRequestView | null {
  if (!isRecord(value)) {
    return null
  }

  const { created_at: created, kind, request_id: id, status } = value
  const createdAt = isoTime(created)

  return createdAt && typeof id === 'string' && REQUEST_ID.test(id) && KINDS.has(kind) && STATUSES.has(status)
    ? { createdAt, id, kind: kind as DataRequestKind, status: status as DataRequestStatus }
    : null
}

interface CliQuestion<T> {
  args: string[]
  log?: (line: string) => void
  /** What the answer means when the CLI ran and gave none that can be read. */
  lost: AccountFailureCode
  /** What the window may have of the answer, or null for a wrong one. */
  pick: (data: Record<string, unknown>) => null | T
  what: string
}

export interface AthenaAccountOptions {
  /** The athena CLI, or null when there is none. */
  cli: () => null | string
  env: () => Record<string, string | undefined>
  log: (line: string) => void
  run?: RunAccountCli
}

export class AthenaAccount {
  private reading: null | Promise<AccountStatusResult> = null
  private readonly sending = new Map<unknown, Promise<DataRequestResult>>()
  private statusLine = ''

  constructor(private readonly options: AthenaAccountOptions) {}

  /** Every window asks, again and again: calls made during a run share it. */
  status(): Promise<AccountStatusResult> {
    this.reading ??= this.readStatus().finally(() => {
      this.reading = null
    })

    return this.reading
  }

  private async readStatus(): Promise<AccountStatusResult> {
    // Asked every few minutes: a line only when the outcome changes.
    const log = (line: string) => {
      if (line !== this.statusLine) {
        this.statusLine = line
        this.options.log(line)
      }
    }

    return this.ask({
      args: ['status', '--json'],
      log,
      lost: 'failed',
      pick: data => {
        const status = accountStatus(data)

        return status && { ok: true, status }
      },
      what: 'status'
    })
  }

  /** The user's own requests about their data, newest first. */
  dataRequests(): Promise<DataRequestsResult> {
    return this.ask({
      args: ['data-requests', '--json'],
      lost: 'failed',
      pick: ({ requests }) =>
        Array.isArray(requests)
          ? { ok: true, requests: requests.slice(0, MAX_REQUESTS).map(dataRequest).filter(request => request !== null) }
          : null,
      what: 'data requests'
    })
  }

  /** Send one request. A second call for the same kind during it, from any window, gets its answer. */
  requestData(kind: unknown): Promise<DataRequestResult> {
    if (!KINDS.has(kind)) {
      return Promise.resolve(failure('failed'))
    }

    const sent =
      this.sending.get(kind) ??
      this.ask<DataRequestResult>({
        args: ['request-data', String(kind), '--json'],
        lost: 'unknown',
        pick: data => {
          const request = dataRequest(data.request)

          return request && { ok: true, request }
        },
        what: `data request (${String(kind)})`
      }).finally(() => {
        this.sending.delete(kind)
      })

    this.sending.set(kind, sent)

    return sent
  }

  /** Run one CLI command that prints one JSON object: its answer, or `error` and `message`. */
  private async ask<T>({ args, log = this.options.log, lost, pick, what }: CliQuestion<T>): Promise<AccountFailure | T> {
    const cli = this.options.cli()

    if (!cli) {
      log(`[athena] account ${what}: no athena CLI (ATHENA_CLI or PATH)`)

      return failure('no_cli')
    }

    const { code, stdout, timedOut } = await (this.options.run ?? runAccountCli)(cli, args, this.options.env())
    let data: unknown = null

    try {
      data = JSON.parse(stdout)
    } catch {
      data = null
    }

    const picked = code === 0 && isRecord(data) ? pick(data) : null

    if (picked !== null) {
      log(`[athena] account ${what}: exit ${code}`)

      return picked
    }

    const said = isRecord(data) ? data.error : undefined

    const failed: AccountFailureCode =
      code === NOT_STARTED || code === BAD_USAGE || said === 'failed'
        ? 'failed'
        : (CLI_ERRORS.get(said) ?? (timedOut && lost === 'failed' ? 'timeout' : lost))

    log(`[athena] account ${what}: exit ${code} (${failed})`)

    return failure(failed)
  }
}

export function installAthenaAccount(
  options: AthenaAccountOptions & { ipcMain: Pick<IpcMain, 'handle'> }
): AthenaAccount {
  const account = new AthenaAccount(options)
  options.ipcMain.handle(ACCOUNT_CHANNELS.status, () => account.status())
  options.ipcMain.handle(ACCOUNT_CHANNELS.dataRequests, () => account.dataRequests())
  options.ipcMain.handle(ACCOUNT_CHANNELS.requestData, (_event, request: unknown) =>
    account.requestData(isRecord(request) ? request.kind : undefined)
  )

  return account
}
