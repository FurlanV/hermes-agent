// Athena update while running (F27). Electron main asks the athena CLI whether a newer build is served, about a
// minute after start, then every hour, and after a wake that follows an hour without a check. It keeps one state and
// sends it to every window.
//
// - The decision stays in the CLI (`athena update check --json`, athena `client/athena_cli/src/athena_cli/update.py`,
//   2 s at most), the same check the launchers make at start. Main only keeps and passes on its answer.
// - The CLI is the one the launcher names in `ATHENA_CLI` (`resolveAthenaCli`, tool-prefs.ts). The install root is
//   `ATHENA_INSTALL_ROOT`, which the launcher sets in install mode; without it (a dev checkout) there is nothing to
//   compare and no check runs.
// - A check that does not reach the server (unreachable, a bad release.json, no releases URL) keeps the last state
//   and writes one log line. Only a check the user asked for says why, in `checkError`.
// - Feature row F27 gates it all: the channels (the IPC guard registers `athena:update:*` only while the row lets it,
//   and each call asks the row again) and every scheduled check.

import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'

import {
  APP_UPDATE_CHANNELS,
  APP_UPDATE_FEATURE,
  type AppUpdateCheckStatus,
  type AppUpdatePlatform,
  type AppUpdateState
} from './app-update-types'
import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { policyRefusalMessage } from './policy-seams'
import { resolveAthenaCli } from './tool-prefs'

/** The first check, after start: the launcher has just made one, and the app is busy starting. */
export const FIRST_CHECK_MS = 60_000
/** Then one an hour. */
export const CHECK_EVERY_MS = 60 * 60_000
/** The CLI answers within 2 s; this bounds a Python that is slow to start. */
const CHECK_TIMEOUT_MS = 30_000

const STATUSES: ReadonlySet<string> = new Set([
  'available',
  'invalid',
  'no_releases_url',
  'not_installed',
  'required',
  'unreachable',
  'up_to_date'
])

/** The answers that say something about the server. Any other keeps the last state. */
const REACHED: ReadonlySet<AppUpdateCheckStatus> = new Set(['available', 'required', 'up_to_date'])

export interface CliResult {
  code: number
  stderr: string
  stdout: string
}

export type RunUpdateCli = (
  file: string,
  args: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number
) => Promise<CliResult>

const runCli: RunUpdateCli = (file, args, env, timeoutMs) =>
  new Promise(resolve => {
    execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({ code, stderr: String(stderr ?? '') || (error ? error.message : ''), stdout: String(stdout ?? '') })
    })
  })

export interface Timers {
  clearTimeout: (handle: unknown) => void
  setTimeout: (run: () => void, ms: number) => unknown
}

const realTimers: Timers = {
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setTimeout: (run, ms) => {
    const handle = setTimeout(run, ms)
    handle.unref?.()

    return handle
  }
}

export interface AppUpdateOptions {
  /** The app's environment: `ATHENA_INSTALL_ROOT`, `ATHENA_CLI` and what the CLI needs (`HERMES_HOME`, …). */
  env: Record<string, string | undefined>
  /** The PATH the app was launched with (default: `env.PATH`). */
  launchPath?: string
  platform: NodeJS.Platform
  /** Whether row F27 lets a scheduled check run (default: always). */
  enabled?: () => boolean
  log: (line: string) => void
  onChange?: (state: AppUpdateState) => void
  run?: RunUpdateCli
  readText?: (file: string) => null | string
  isExecutable?: (file: string) => boolean
  now?: () => number
  timers?: Timers
}

function readText(file: string): null | string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown): null | string => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** The system's name in `release.json`, or null where Athena is not built. */
export function releasePlatform(platform: NodeJS.Platform): AppUpdatePlatform | null {
  return platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : null
}

/** The CLI's JSON answer: the last line of its output that is an object with a known `status`. */
export function parseCheck(stdout: string): null | Record<string, unknown> {
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean).reverse()

  for (const line of lines) {
    try {
      const doc: unknown = JSON.parse(line)

      if (isRecord(doc) && typeof doc.status === 'string' && STATUSES.has(doc.status)) {
        return doc
      }
    } catch {
      // Not the answer: a warning the CLI printed first.
    }
  }

  return null
}

export class AthenaAppUpdate {
  private current: AppUpdateState
  private readonly cli: null | string
  private readonly root: null | string
  private readonly run: RunUpdateCli
  private readonly timers: Timers
  private readonly now: () => number
  private inFlight: null | Promise<AppUpdateState> = null
  private timer: unknown = null
  private started = false

  constructor(private readonly options: AppUpdateOptions) {
    this.run = options.run ?? runCli
    this.timers = options.timers ?? realTimers
    this.now = options.now ?? Date.now
    this.root = text(options.env.ATHENA_INSTALL_ROOT)
    this.cli = this.root
      ? resolveAthenaCli(options.env, options.launchPath ?? options.env.PATH, options.isExecutable)
      : null

    const version = this.root ? text((options.readText ?? readText)(path.join(this.root, 'VERSION'))?.split(/\r?\n/)[0]) : null

    this.current = {
      supported: Boolean(this.root && this.cli),
      platform: releasePlatform(options.platform),
      installed: version,
      status: this.root ? null : 'not_installed',
      version: null,
      minVersion: null,
      notes: '',
      checkedAt: null,
      checking: false,
      checkError: null
    }
  }

  state(): AppUpdateState {
    return { ...this.current }
  }

  /** Starts the schedule: the first check after `FIRST_CHECK_MS`, then one every `CHECK_EVERY_MS`. */
  start(): void {
    if (this.started || !this.current.supported) {
      return
    }

    this.started = true
    this.schedule(FIRST_CHECK_MS)
  }

  stop(): void {
    this.started = false

    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** After a wake: a check now when the last one is an hour old (timers do not count the sleep). */
  resumed(): void {
    if (!this.started) {
      return
    }

    const last = this.current.checkedAt

    if (last === null || this.now() - last >= CHECK_EVERY_MS) {
      void this.scheduled()
    }
  }

  /** One check. `asked`: the user asked for it, so a failure is told. A check already running is joined. */
  check({ asked = false }: { asked?: boolean } = {}): Promise<AppUpdateState> {
    if (!this.current.supported) {
      return Promise.resolve(this.state())
    }

    if (this.inFlight) {
      return asked ? this.inFlight.then(() => this.check({ asked })) : this.inFlight
    }

    this.update({ checking: true })
    this.inFlight = this.ask(asked).finally(() => {
      this.inFlight = null
    })

    return this.inFlight
  }

  private async ask(asked: boolean): Promise<AppUpdateState> {
    const args = ['update', 'check', '--json']

    const result = await this.run(this.cli as string, args, this.options.env, CHECK_TIMEOUT_MS).catch(
      (error: unknown): CliResult => ({ code: 1, stderr: String(error), stdout: '' })
    )

    const doc = parseCheck(result.stdout)
    const status = (doc?.status ?? null) as AppUpdateCheckStatus | null
    const message = text(doc?.message) ?? text(result.stderr.split('\n')[0]) ?? 'the athena CLI gave no answer'

    if (status && REACHED.has(status)) {
      this.options.log(`[athena] update check: ${status} (${message})`)
      this.update({
        checking: false,
        checkError: null,
        checkedAt: this.now(),
        installed: text(doc?.installed) ?? this.current.installed,
        minVersion: text(doc?.min_version),
        notes: typeof doc?.notes === 'string' ? doc.notes : '',
        status,
        version: text(doc?.version)
      })
    } else {
      this.options.log(`[athena] update check: ${status ?? 'no answer'} (${message}); keeping the last answer`)
      this.update({ checking: false, checkError: asked ? message : this.current.checkError })
    }

    return this.state()
  }

  private schedule(ms: number): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer)
    }

    this.timer = this.timers.setTimeout(() => {
      this.timer = null
      void this.scheduled()
    }, ms)
  }

  private async scheduled(): Promise<void> {
    if (!this.started) {
      return
    }

    try {
      if (this.options.enabled?.() ?? true) {
        await this.check()
      }
    } finally {
      if (this.started) {
        this.schedule(CHECK_EVERY_MS)
      }
    }
  }

  private update(patch: Partial<AppUpdateState>): void {
    this.current = { ...this.current, ...patch }
    this.options.onChange?.(this.state())
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface InstallAppUpdateOptions {
  allWindows: () => readonly Window[]
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  env?: Record<string, string | undefined>
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
  platform?: NodeJS.Platform
  /** Calls the listener after each wake (Electron's `powerMonitor` 'resume', once the app is ready). */
  onResume?: (listener: () => void) => void
}

/** Whether row F27 is on in the Athena build (never in a stock build, nor before the client config is read). */
export function appUpdateAllowed(clientConfig: InstallAppUpdateOptions['clientConfig']): boolean {
  const current = clientConfig()?.snapshot() ?? null

  return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(APP_UPDATE_FEATURE))
}

/**
 * A handler of row F27: refused while the row is off, and from anything but the main frame of one of the app's own
 * windows.
 */
function guardedChannel(options: InstallAppUpdateOptions) {
  return <T>(channel: string, run: (payload: unknown) => T) =>
    (event?: unknown, payload?: unknown): T => {
      const from = event as { sender?: { mainFrame?: unknown }; senderFrame?: unknown } | undefined
      const window = from?.sender ? options.allWindows().find(win => win.webContents === from.sender) : undefined

      if (
        !appUpdateAllowed(options.clientConfig) ||
        !window ||
        !from?.senderFrame ||
        from.senderFrame !== from.sender?.mainFrame
      ) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    }
}

export function installAthenaAppUpdate(options: InstallAppUpdateOptions): AthenaAppUpdate {
  const updates = new AthenaAppUpdate({
    enabled: () => appUpdateAllowed(options.clientConfig),
    env: options.env ?? process.env,
    log: options.log,
    onChange: state => {
      for (const win of options.allWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(APP_UPDATE_CHANNELS.changed, state)
        }
      }
    },
    platform: options.platform ?? process.platform
  })

  const guarded = guardedChannel(options)

  options.ipcMain.handle(
    APP_UPDATE_CHANNELS.status,
    guarded(APP_UPDATE_CHANNELS.status, () => updates.state())
  )
  options.ipcMain.handle(
    APP_UPDATE_CHANNELS.check,
    guarded(APP_UPDATE_CHANNELS.check, () => updates.check({ asked: true }))
  )

  options.onResume?.(() => updates.resumed())
  updates.start()

  return updates
}
