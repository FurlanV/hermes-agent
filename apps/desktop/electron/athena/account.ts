// Athena: what the Athena desktop plugin asks about the user's account (F36 slice 07).
//
// The plugin used to call `/api/plugins/athena/*` on the local gateway, which nothing serves. Main answers instead,
// through the `athena` CLI, as for the tool switches (tool-prefs.ts) and the user's own keys (user-key.ts):
// - `athena:account:status` (invoke): `athena status --json`. It reads local files only.
// A further command (the data requests, F36 slice 09) is a method that calls `ask` with fixed arguments, a function
// that picks the fields of its answer, a channel here and in preload-bridge.ts.
//
// The CLI's answer never goes to the window as it is: known fields only, each checked. Its output is not logged
// either, standard error included: only the exit code and the failure's code are.

import { execFile } from 'node:child_process'

import type { IpcMain } from 'electron'

import type { AccountFailure, AccountStatus, AccountStatusResult } from './account-types'

export type { AccountFailure, AccountStatus, AccountStatusResult } from './account-types'

export const ACCOUNT_CHANNELS = Object.freeze({
  status: 'athena:account:status'
} as const)

/** A role id: athena's `ROLE_ID` (athena_schemas/roles.py). */
const ROLE = /^[a-z][a-z0-9_]{0,31}$/
/** Above the CLI's own limit for a call to the server (15 s), with room for a slow start. */
const TIMEOUT_MS = 30_000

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

const runAccountCli: RunAccountCli = (file, args, env) =>
  new Promise(resolve => {
    execFile(file, args, { env, maxBuffer: 1024 * 1024, timeout: TIMEOUT_MS }, (error, stdout) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: String(stdout ?? ''),
        timedOut: error?.killed === true
      })
    })
  })

const FAILURES: Readonly<Record<AccountFailure['code'], string>> = Object.freeze({
  failed: 'Athena could not read your account.',
  no_cli: 'This needs the Athena command-line tool, which this app cannot find.',
  timeout: 'Athena took too long to answer.'
})

const failure = (code: AccountFailure['code']): AccountFailure => ({ code, message: FAILURES[code], ok: false })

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

export interface AthenaAccountOptions {
  /** The athena CLI, or null when there is none. */
  cli: () => null | string
  env: () => Record<string, string | undefined>
  log: (line: string) => void
  run?: RunAccountCli
}

export class AthenaAccount {
  private reading: null | Promise<AccountStatusResult> = null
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

    return this.ask('status', ['status', '--json'], data => {
      const status = accountStatus(data)

      return status && { ok: true, status }
    }, log)
  }

  /** Run one CLI command that prints one JSON object. `pick` takes what the window may have, or null for a wrong answer. */
  private async ask<T>(
    what: string,
    args: string[],
    pick: (data: Record<string, unknown>) => null | T,
    log: (line: string) => void = this.options.log
  ): Promise<AccountFailure | T> {
    const cli = this.options.cli()

    if (!cli) {
      log(`[athena] account ${what}: no athena CLI (ATHENA_CLI or PATH)`)

      return failure('no_cli')
    }

    const { code, stdout, timedOut } = await (this.options.run ?? runAccountCli)(cli, args, this.options.env())
    let data: unknown = null

    if (code === 0) {
      try {
        data = JSON.parse(stdout)
      } catch {
        data = null
      }
    }

    const picked = isRecord(data) ? pick(data) : null
    const failed = picked === null ? (timedOut ? 'timeout' : 'failed') : null
    log(`[athena] account ${what}: exit ${code}${failed ? ` (${failed})` : ''}`)

    return picked ?? failure(failed ?? 'failed')
  }
}

export function installAthenaAccount(
  options: AthenaAccountOptions & { ipcMain: Pick<IpcMain, 'handle'> }
): AthenaAccount {
  const account = new AthenaAccount(options)
  options.ipcMain.handle(ACCOUNT_CHANNELS.status, () => account.status())

  return account
}
