// Athena: the user's own key for a package that asks for one (F34 slice 08).
//
// The Athena server keeps the key, encrypted; this computer stores nothing. Main runs `athena config key <id>`, which
// holds the user's token and talks to the server:
// - `athena:user-key:get` (invoke, `{id}`): whether a key is set, its last characters and its state;
// - `athena:user-key:set` (invoke, `{id, key}`): `--stdin`, with the key on the CLI's standard input. The server
//   checks it with the service first; one that is refused is not saved and the earlier one stays;
// - `athena:user-key:check` (invoke, `{id}`): `--check`, whether the service still accepts the key, and today's use;
// - `athena:user-key:remove` (invoke, `{id}`): `--remove`.
//
// The key is never an argument, in no log line, in no answer and kept in no field here. The CLI's output is not
// logged either: only the exit code and the error's code are.

import { execFile } from 'node:child_process'

import type { IpcMain } from 'electron'

import type { UserKeyAccount, UserKeyResult, UserKeyState } from './user-key-types'

export type { UserKeyResult, UserKeyState, UserKeyView } from './user-key-types'

export const USER_KEY_CHANNELS = Object.freeze({
  check: 'athena:user-key:check',
  get: 'athena:user-key:get',
  remove: 'athena:user-key:remove',
  set: 'athena:user-key:set'
} as const)

const ENTRY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const CODE = /^[a-z_]{1,40}$/
const STATES: ReadonlySet<string> = new Set(['none', 'ok', 'reenter', 'refused'])
const MAX_KEY = 2048
/** Above the CLI's own limit (100 s): saving waits for the service's check. */
const TIMEOUT_MS = 110_000

export type RunKeyCli = (
  file: string,
  args: string[],
  env: Record<string, string | undefined>,
  input: string
) => Promise<{ code: number; stdout: string }>

const runKeyCli: RunKeyCli = (file, args, env, input) =>
  new Promise(resolve => {
    const child = execFile(file, args, { env, maxBuffer: 64 * 1024, timeout: TIMEOUT_MS }, (error, stdout) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout ?? '') })
    })

    // A CLI that ended before it read its input: its exit code says so.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function accountOf(value: unknown): undefined | UserKeyAccount {
  if (!isRecord(value)) {
    return undefined
  }

  const { daily_budget_usd: budget, left_today_usd: left, used_today_usd: used } = value

  return Number.isFinite(budget) && Number.isFinite(left) && Number.isFinite(used)
    ? { budget: budget as number, left: left as number, used: used as number }
    : undefined
}

/** The CLI's `--json` line as an answer for the window: known fields only, and nothing that contains `key`. */
export function userKeyResult(stdout: string, key = ''): UserKeyResult {
  const failed: UserKeyResult = { code: 'failed', message: 'This did not work. Try again shortly.', ok: false }
  let data: unknown

  try {
    data = JSON.parse(stdout)
  } catch {
    return failed
  }

  if (!isRecord(data)) {
    return failed
  }

  if (typeof data.error === 'string' && typeof data.message === 'string' && CODE.test(data.error)) {
    return key && data.message.includes(key) ? failed : { code: data.error, message: data.message.slice(0, 500), ok: false }
  }

  if (typeof data.state !== 'string' || !STATES.has(data.state)) {
    return failed
  }

  const account = accountOf(data.account)

  return {
    key: {
      ...(account ? { account } : {}),
      hint: typeof data.hint === 'string' ? data.hint.slice(0, 4) : '',
      set: data.set === true,
      state: data.state as UserKeyState
    },
    ok: true
  }
}

export interface UserKeyOptions {
  /** The athena CLI, or null when there is none. */
  cli: () => null | string
  env: () => Record<string, string | undefined>
  log: (line: string) => void
  run?: RunKeyCli
}

export class AthenaUserKeys {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: UserKeyOptions) {}

  get(id: unknown): Promise<UserKeyResult> {
    return this.ask(id, 'get', [])
  }

  check(id: unknown): Promise<UserKeyResult> {
    return this.ask(id, 'check', ['--check'])
  }

  remove(id: unknown): Promise<UserKeyResult> {
    return this.ask(id, 'remove', ['--remove'])
  }

  set(id: unknown, key: unknown): Promise<UserKeyResult> {
    const text = typeof key === 'string' ? key.trim() : ''

    if (!text || text.length > MAX_KEY) {
      return Promise.resolve({ code: 'bad_key', message: 'That does not look like a key.', ok: false })
    }

    return this.ask(id, 'set', ['--stdin'], text)
  }

  /** One at a time, so the last one asked for is the one that holds. Not queued with the tool switches: a check can
   *  take a while. */
  private ask(id: unknown, what: string, flags: string[], key = ''): Promise<UserKeyResult> {
    const next = this.queue.then(() => this.askNow(id, what, flags, key))
    this.queue = next.catch(() => undefined)

    return next
  }

  private async askNow(id: unknown, what: string, flags: string[], key: string): Promise<UserKeyResult> {
    if (typeof id !== 'string' || !ENTRY_ID.test(id)) {
      return { code: 'failed', message: 'Not a catalog package.', ok: false }
    }

    const cli = this.options.cli()

    if (!cli) {
      this.options.log(`[athena] key of ${id} ${what}: no athena CLI (ATHENA_CLI or PATH); refused`)

      return { code: 'no_cli', message: 'This needs the Athena command-line tool, which this app cannot find.', ok: false }
    }

    const { code, stdout } = await (this.options.run ?? runKeyCli)(
      cli,
      ['config', 'key', id, ...flags, '--json'],
      this.options.env(),
      key
    )

    const result = userKeyResult(stdout, key)
    this.options.log(`[athena] key of ${id} ${what}: exit ${code}${'code' in result ? ` (${result.code})` : ''}`)

    return result
  }
}

export function installAthenaUserKeys(options: UserKeyOptions & { ipcMain: Pick<IpcMain, 'handle'> }): AthenaUserKeys {
  const keys = new AthenaUserKeys(options)
  const field = (request: unknown, name: string) => (isRecord(request) ? request[name] : undefined)
  options.ipcMain.handle(USER_KEY_CHANNELS.get, (_event, request: unknown) => keys.get(field(request, 'id')))
  options.ipcMain.handle(USER_KEY_CHANNELS.check, (_event, request: unknown) => keys.check(field(request, 'id')))
  options.ipcMain.handle(USER_KEY_CHANNELS.remove, (_event, request: unknown) => keys.remove(field(request, 'id')))
  options.ipcMain.handle(USER_KEY_CHANNELS.set, (_event, request: unknown) =>
    keys.set(field(request, 'id'), field(request, 'key'))
  )

  return keys
}
