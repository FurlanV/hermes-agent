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
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { BrowserWindow, IpcMain } from 'electron'

import {
  cachedPayload,
  type DownloadDone,
  type DownloadFailure,
  type DownloadHandle,
  makeVersionDir,
  pruneCache,
  removePartials,
  type StartDownload,
  startDownload,
  updateCacheDir
} from './app-update-download'
import { type StartLauncher, startLauncher } from './app-update-restart'
import {
  APP_UPDATE_CHANNELS,
  APP_UPDATE_FEATURE,
  type AppUpdateCheckStatus,
  type AppUpdatePlatform,
  type AppUpdateState,
  offeredVersion
} from './app-update-types'
import type { AthenaClientConfig } from './client-config'
import { featureStates } from './feature-registry'
import { type HandoffCommand, updateLauncherCommand } from './launcher-handoff'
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
  /** Runs the CLI's payload download (default: a child process). */
  startDownload?: StartDownload
  /** Starts the launcher's update mode, detached (default: a child process). */
  startLauncher?: StartLauncher
  /** The launcher's update-mode command (default: `updateLauncherCommand`, launcher-handoff.ts). */
  launcherCommand?: (root: string, payload: null | string) => HandoffCommand | null
  /** Quits the app for the launcher to take over (main: the hand-off quit, with no "still working" dialog). */
  quitForUpdate?: () => void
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
  private readonly cache: null | string
  private running: DownloadHandle | null = null

  constructor(private readonly options: AppUpdateOptions) {
    this.run = options.run ?? runCli
    this.timers = options.timers ?? realTimers
    this.now = options.now ?? Date.now
    this.root = text(options.env.ATHENA_INSTALL_ROOT)
    this.cache = this.root ? updateCacheDir(this.root) : null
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
      checkError: null,
      download: { phase: 'idle' },
      restarting: false,
      restartError: null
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

    // A download the app did not see to the end (a quit, a crash) left a partial file: never resumed.
    if (this.cache) {
      removePartials(this.cache)
    }

    this.schedule(FIRST_CHECK_MS)
  }

  /** Ends the schedule, and a download that runs (the app is quitting). */
  stop(): void {
    this.started = false
    this.endDownload()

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
      this.reconcileDownload()
    } else {
      this.options.log(`[athena] update check: ${status ?? 'no answer'} (${message}); keeping the last answer`)
      this.update({ checking: false, checkError: asked ? message : this.current.checkError })
    }

    return this.state()
  }

  /** "Download update": the offered build's payload, into `<cache>/<version>/`. Answers at once; progress follows. */
  download(): AppUpdateState {
    const version = offeredVersion(this.current)
    const { phase } = this.current.download

    if (
      !this.current.supported ||
      !this.cache ||
      !version ||
      this.current.platform === 'linux' ||
      (phase !== 'idle' && phase !== 'failed')
    ) {
      return this.state()
    }

    let dir: string

    try {
      pruneCache(this.cache, version)
      dir = makeVersionDir(this.cache, version)
    } catch (error) {
      this.update({ download: { message: `cannot write the update folder (${String(error)})`, phase: 'failed', version } })

      return this.state()
    }

    this.options.log(`[athena] update download: ${version} into ${dir}`)
    this.update({ download: { bytes: 0, phase: 'downloading', total: null, version } })

    const handle = (this.options.startDownload ?? startDownload)(
      this.cli as string,
      ['update', 'fetch', '--payload', '--to', dir, '--json', '--progress'],
      this.options.env,
      progress => {
        if (this.running === handle) {
          this.update({ download: { ...progress, phase: 'downloading', version } })
        }
      }
    )

    this.running = handle
    void handle.done.then(result => {
      if (this.running !== handle) {
        return
      }

      this.running = null

      if (result.ok === true) {
        const done = result as DownloadDone

        this.options.log(`[athena] update download: ${done.version ?? version} is ready (${done.path})`)
        this.update({ download: { payload: done.path, phase: 'ready', version: done.version ?? version } })

        return
      }

      const failure = result as DownloadFailure

      if (failure.error === 'no_payload') {
        // Nothing to download first: the installer builds the install with the app closed, as before F27.
        this.options.log(`[athena] update download: release ${version} has no payload for this system`)
        this.update({ download: { payload: null, phase: 'ready', version } })
      } else {
        this.options.log(`[athena] update download: ${failure.error} (${failure.message})`)
        this.removePartials()
        this.update({ download: { message: failure.message, phase: 'failed', version } })
      }
    })

    return this.state()
  }

  /**
   * "Restart to update". With a download ready: a check first (a newer build, or a server that does not answer,
   * stops here and says so), then the launcher's update mode is started detached, then the app quits. Anything that
   * goes wrong before the quit leaves the app as it was, with `restartError` saying why.
   */
  async restart(): Promise<AppUpdateState> {
    const ready = this.current.download

    if (!this.root || ready.phase !== 'ready' || this.current.restarting) {
      return this.state()
    }

    this.update({ restartError: null })

    const checked = await this.check({ asked: true })

    if (checked.checkError) {
      return this.refuseRestart(`Athena could not reach the update server (${checked.checkError}). Try again.`)
    }

    if (offeredVersion(checked) !== ready.version || checked.download.phase !== 'ready') {
      // A newer build, or none: the state is already "available" for what is offered now.
      this.options.log(`[athena] restart to update: ${ready.version} is no longer the offered build; not restarted`)

      return this.state()
    }

    const run = (this.options.launcherCommand ?? this.defaultLauncherCommand())(this.root, checked.download.payload)

    if (!run) {
      return this.refuseRestart('This system cannot update Athena from the app. Open Athena again to update.')
    }

    try {
      await (this.options.startLauncher ?? startLauncher)(run)
    } catch (error) {
      return this.refuseRestart(`The Athena launcher did not start (${error instanceof Error ? error.message : String(error)}).`)
    }

    this.options.log(`[athena] restart to update: launcher started for ${ready.version}; quitting`)
    this.update({ restarting: true })
    this.endDownload()
    this.options.quitForUpdate?.()

    return this.state()
  }

  private defaultLauncherCommand() {
    return (root: string, payload: null | string) =>
      updateLauncherCommand(root, this.options.platform, this.options.env, payload, existsSync)
  }

  private refuseRestart(message: string): AppUpdateState {
    this.options.log(`[athena] restart to update: ${message}`)
    this.update({ restartError: message })

    return this.state()
  }

  /** Ends a download that runs and removes its partial file. */
  cancel(): AppUpdateState {
    if (this.current.download.phase === 'downloading') {
      this.options.log('[athena] update download: cancelled')
      this.endDownload()
      this.update({ download: { phase: 'idle' } })
    }

    return this.state()
  }

  private endDownload(): void {
    const handle = this.running

    this.running = null
    handle?.cancel()
    // The partial file is removed once the CLI has ended (it may still write it until then).
    void handle?.done.then(() => this.removePartials())
  }

  private removePartials(): void {
    if (this.cache) {
      try {
        removePartials(this.cache)
      } catch {
        // Removed at the next start.
      }
    }
  }

  /**
   * After a check that reached the server: a download for another build than the one offered is dropped (a newer
   * build appeared, or none is offered any more), and only the offered build's folder stays. A payload a finished
   * download left for the offered build is ready at once.
   */
  private reconcileDownload(): void {
    if (!this.cache) {
      return
    }

    const version = offeredVersion(this.current)
    const download = this.current.download

    if (download.phase !== 'idle' && download.version !== version) {
      this.options.log(`[athena] update download: ${download.version} is no longer the offered build; dropped`)
      this.endDownload()
      this.update({ download: { phase: 'idle' } })
    }

    try {
      pruneCache(this.cache, version)
    } catch {
      // Tried again after the next check.
    }

    const payload = version && this.current.download.phase === 'idle' ? cachedPayload(this.cache, version) : null

    if (version && payload) {
      this.update({ download: { payload, phase: 'ready', version } })
    }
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
  /** Calls the listener when the app quits: a download that runs ends with it. */
  onQuit?: (listener: () => void) => void
  /** Quits the app for the launcher's update mode (main sets its hand-off flag, then quits). */
  quitForUpdate?: () => void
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
    platform: options.platform ?? process.platform,
    quitForUpdate: options.quitForUpdate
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
  options.ipcMain.handle(
    APP_UPDATE_CHANNELS.download,
    guarded(APP_UPDATE_CHANNELS.download, () => updates.download())
  )
  options.ipcMain.handle(
    APP_UPDATE_CHANNELS.cancel,
    guarded(APP_UPDATE_CHANNELS.cancel, () => updates.cancel())
  )
  options.ipcMain.handle(
    APP_UPDATE_CHANNELS.apply,
    guarded(APP_UPDATE_CHANNELS.apply, () => updates.restart())
  )

  options.onResume?.(() => updates.resumed())
  options.onQuit?.(() => updates.stop())
  updates.start()

  return updates
}
