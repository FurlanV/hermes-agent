// Athena: the HPC cluster in Electron main (F19 slices 13, 14, 15 and 36).
//
// The user's cluster settings, entered on the Settings page "HPC cluster": the HPC user name, the
// preferred project folder, and optionally a default Slurm account and partition. And "Test connection", which
// signs in to the cluster and says the first thing that is wrong.
//
// - Main is the authority on what may be saved (hpc-cluster-types.ts `checkHpcSettings`): the form checks with the
//   same rules, and main checks again.
// - The folder, the account and the partition are in `$HERMES_HOME/athena/hpc.json` (hpc-settings.ts). The user
//   name is not: it is the one the HPC sign-in remembers (hpc-sessions.ts), so saving it here is what the
//   local-models dialog offers, and a sign-in there is what this form shows.
// - The login host is not a setting: the signed client config names it (hpc-cluster-config.ts).
// - The connection is an HPC session's (hpc-session.ts), held through the app's sessions (hpc-sessions.ts). When
//   the local-models bridge names the same login host, both work over one connection; else each has its own and
//   one sign-in serves both. The cluster holds its session from a test that signed in until the user signs out,
//   so what comes next needs no second sign-in.
// - The test (`test`), in order, stopping at the first failure: the login host has a pinned key and answers with
//   it; the sign-in works (a configured key, else the password: asked in the Desktop's dialog, handed to main once,
//   kept in memory, sent once and never again when refused); the project folder exists and can be written
//   to; Slurm answers and knows the default account and partition (hpc-cluster-checks.ts). The answer is a stable
//   word (`HpcTestFailure`); no answer, log line or state ever carries what was signed in with.
// - The password is saved on this computer only when the user ticks that in the dialog (slice 15,
//   hpc-credential.ts): the test hands `save` to the sign-in with the password, and a later test signs in with the
//   saved one without asking. `state().passwordSaving` says whether saving is possible and whether one is saved.
// - The agent's tools (slice 16, hpc-status.ts) sign in with `signInQuietly`: the same sign-in and the same hold as
//   the test's, with only what main already holds, so the user is never asked anything from there.
// - At launch (F20 slice 03, `connectAtLaunch`): once the app is ready, with rows F19 and F20 on, the settings saved
//   and a password saved on this computer, the cluster asks for its connection as a holder. Nobody is asked
//   anything: with no saved password nothing is dialed, and a saved one the login host refuses is sent once,
//   removed, and the cluster lets go. It asks once, at launch: after a sign-out nothing connects by itself.
// - Sign out and Delete are of the HPC as a whole: the password is forgotten for the local models too, a saved one
//   with it (the form's "Forget" is that sign-out), and Delete also removes the file and forgets the user name.
// - "Pause cluster access" (slice 36, `setPaused`): one switch that stops the agent's cluster access at once. The
//   cluster keeps whether it is on (`paused`, in `hpc.json`, so it is still on after a restart) and tells whoever
//   asked to be told (`onPause`): the local socket (hpc-socket.ts) then refuses every request of the agent's tools,
//   hangs up its commands and closes its session dialogs. Nothing here changes with it: the sign-in and the
//   connection are kept, "Test connection" works, the user's jobs are not touched, and neither are the local
//   models. Sessions the user accepted are kept too, so turning the switch back goes on where it was. Delete
//   removes the settings and keeps the pause: only the switch turns it off.
// - The extra write folders (slice 22) are saved with the form: they are proposed in every new session
//   of the agent's (hpc-agent-session.ts), where the user accepts them. Saving them changes no session that is
//   accepted already.
// - The trash of the agent's deletes (slice 23): its size, and "Empty trash", are hpc-trash.ts, over
//   `athena:hpc:trash`.
// - "Cancel all Athena jobs" (slice 30) is hpc-job-list.ts, over `athena:hpc:jobs`.
// - Over guarded IPC (`athena:hpc:status|save|delete|test|sign-out|pause|trash|jobs`, pushed on `athena:hpc:changed`). The channels
//   are feature row F19's: they are not registered while the row is off, and each call asks the row again. Only the
//   main frame of one of the app's own windows may call them (`hpcWindowChannel`).

import type { BrowserWindow, IpcMain } from 'electron'
import type { Client } from 'ssh2'

import type { AthenaClientConfig } from './client-config'
import type { ClientConfigSnapshot } from './client-config-types'
import { featureStates } from './feature-registry'
import { hpcWindowChannel } from './hpc-agent-session'
import { bridgePassword } from './hpc-bridge-user'
import { checkCluster } from './hpc-cluster-checks'
import { hpcClusterLogin, hpcDeniedPaths } from './hpc-cluster-config'
import {
  checkHpcSettings,
  HPC_CLUSTER_CHANNELS,
  HPC_CLUSTER_FEATURE,
  type HpcClusterSaveResult,
  type HpcClusterState,
  type HpcTestFailure,
  type HpcTestResult
} from './hpc-cluster-types'
import { hpcAthenaJobs } from './hpc-job-list'
import { removeHpcSavedSessions } from './hpc-saved-sessions'
import type { HpcScrubber } from './hpc-scrub'
import type { HpcSessionUser } from './hpc-session'
import { HPC_SESSION_TIMINGS, type HpcSessionHold, type HpcSessions } from './hpc-sessions'
import {
  readHpcPaused,
  readHpcSettingsFile,
  removeHpcSettingsFile,
  writeHpcPaused,
  writeHpcSettingsFile
} from './hpc-settings'
import { hpcTrash } from './hpc-trash'
import { HPC_VIEW_FEATURE } from './hpc-view-types'

export interface HpcClusterTimings {
  /** How long each command of the connection test may take on the login host. */
  commandTimeoutMs: number
  /** How long the connection test waits for the sign-in to end, one way or the other. */
  signInTimeoutMs: number
}

export const HPC_CLUSTER_TIMINGS: HpcClusterTimings = Object.freeze({
  commandTimeoutMs: 20_000,
  signInTimeoutMs: HPC_SESSION_TIMINGS.readyTimeoutMs + 5000
})

export interface HpcClusterOptions {
  /** `$HERMES_HOME/athena`: the settings file lives here. */
  athenaDir: string
  /**
   * Whether the cluster connects by itself once the app is ready (F20 slice 03): the Athena build with rows F19 and
   * F20 on. Without it, it never does.
   */
  connectsAtLaunch?: () => boolean
  log?: (line: string) => void
  /** Called with the state after each change. */
  onChange?: (state: HpcClusterState) => void
  /** The app's HPC sessions: the sign-in and the connections, shared with the local-models bridge. */
  sessions: HpcSessions
  /** The current client-config snapshot (null before there is one). */
  snapshot: () => null | Pick<ClientConfigSnapshot, 'config'>
  timings?: Partial<HpcClusterTimings>
}

type Connection = { client: Client } | { failure: HpcTestFailure }

/** Why the session could not connect, in the test's words. */
function connectFailure(reason: string, auth: 'key' | 'password' | null): HpcTestFailure {
  switch (reason) {
    case 'auth_failed':
      return auth === 'key' ? 'key_refused' : 'wrong_password'

    case 'auth_unsupported':
      return 'second_factor'

    case 'host_key_mismatch':
      return 'host_key_mismatch'

    case 'ssh_unavailable':
      return 'ssh_unavailable'

    default:
      return 'unreachable'
  }
}

export class HpcCluster {
  private readonly log: (line: string) => void
  private readonly sessions: HpcSessions
  private readonly timings: HpcClusterTimings

  /** The cluster's claim on the session of the login host: from a test that signed in, until the user signs out. */
  private hold: HpcSessionHold | null = null
  /** The connection test that is waiting for its sign-in to end. */
  private waiting: ((connection: Connection) => void) | null = null
  /** The connection test that is running (a second request gets its answer). */
  private testing: null | Promise<HpcTestResult> = null
  /** The quiet sign-in that is running (a second request gets its answer). */
  private quiet: null | Promise<HpcTestFailure | null> = null
  /** The sign-in that is waiting for its end. The next one starts after it: there is one `waiting`. */
  private attempt: null | Promise<Connection> = null
  /** Who is told when the settings are deleted (`onReset`). */
  private readonly resetListeners = new Set<() => void>()
  /** Whether the user has paused the agent's cluster access. Read from the file once: main is its only writer. */
  private pausedNow: boolean
  /** Who is told when the pause switch is turned (`onPause`). */
  private readonly pauseListeners = new Set<(paused: boolean) => void>()
  /** Who is told when the connection is up (`onConnected`). */
  private readonly connectedListeners = new Set<() => void>()

  constructor(private readonly options: HpcClusterOptions) {
    this.log = options.log ?? (() => {})
    this.sessions = options.sessions
    this.timings = { ...HPC_CLUSTER_TIMINGS, ...options.timings }
    this.sessions.onSignedOut(this.signedOut)
    this.sessions.onSavedReadable(() => this.connectAtLaunch())
    this.pausedNow = readHpcPaused(options.athenaDir)
  }

  /** Whether the user has paused the agent's cluster access: asked for every request of the agent's tools. */
  get paused(): boolean {
    return this.pausedNow
  }

  /** The live connection to the cluster's login host (null while not signed in): where commands are run. */
  get client(): Client | null {
    return this.hold?.client ?? null
  }

  /** A filter that takes the HPC password out of one command's output (`HpcSignIn.scrubber`). */
  scrubber(): HpcScrubber {
    return this.sessions.signIn.scrubber()
  }

  state(): HpcClusterState {
    const saved = readHpcSettingsFile(this.options.athenaDir)
    const passwordSaving = this.sessions.signIn.saving()

    return {
      host: hpcClusterLogin(this.options.snapshot()).host,
      ...(this.pausedNow ? { paused: true as const } : {}),
      ...(passwordSaving ? { passwordSaving } : {}),
      saved: saved !== null,
      settings: {
        account: saved?.account ?? null,
        partition: saved?.partition ?? null,
        projectFolder: saved?.projectFolder ?? null,
        username: this.sessions.signIn.username,
        ...(saved?.writeFolders.length ? { writeFolders: saved.writeFolders.join('\n') } : {})
      },
      signedIn: this.client !== null
    }
  }

  /**
   * Be told when the settings are deleted: whatever was agreed for the cluster as it was set up (the sessions the
   * user accepted for the agent, hpc-agent-session.ts) is over. A sign-out does not tell: the settings stand.
   * Returns the unsubscribe.
   */
  onReset(listener: () => void): () => void {
    this.resetListeners.add(listener)

    return () => {
      this.resetListeners.delete(listener)
    }
  }

  /** Be told each time the pause switch is turned, with what it now says. Returns the unsubscribe. */
  onPause(listener: (paused: boolean) => void): () => void {
    this.pauseListeners.add(listener)

    return () => {
      this.pauseListeners.delete(listener)
    }
  }

  /** Be told each time the connection is up: after a sign-in, and after one that was lost. Returns the unsubscribe. */
  onConnected(listener: () => void): () => void {
    this.connectedListeners.add(listener)

    return () => {
      this.connectedListeners.delete(listener)
    }
  }

  /**
   * Turn the pause switch (`{ paused: true | false }`; anything else changes nothing). Paused takes effect at once
   * and whatever the disk says: a file that cannot be written only means the pause is not kept over a restart.
   */
  setPaused(input: unknown): HpcClusterState {
    const paused = (input as { paused?: unknown } | null | undefined)?.paused

    if (typeof paused !== 'boolean' || paused === this.pausedNow) {
      return this.state()
    }

    this.pausedNow = paused

    try {
      writeHpcPaused(this.options.athenaDir, paused)
    } catch (error) {
      this.log(
        `[athena] hpc cluster: the pause was not saved: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    this.log(`[athena] hpc cluster: the agent's cluster access is ${paused ? 'paused' : 'on again'}`)

    for (const listener of this.pauseListeners) {
      listener(paused)
    }

    return this.changed()
  }

  /** Save what the form sent, or answer what is wrong with it. Nothing is saved unless every field passes. */
  save(input: unknown): HpcClusterSaveResult {
    // The folders the signed client config keeps the agent out of (slice 25) cannot be saved as a folder of its.
    const checked = checkHpcSettings(input, hpcDeniedPaths(this.options.snapshot()))

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    const { username, ...file } = checked.settings
    writeHpcSettingsFile(this.options.athenaDir, file)

    // Another name than the one signed in with signs out.
    if (this.sessions.rememberUser(username, this.signedOut)) {
      this.dropSignIn()
    }

    return { ok: true, state: this.changed() }
  }

  /**
   * Remove the saved settings, forget the user name and sign out. A saved password goes with the user name, and so
   * do the sessions saved for each working directory (hpc-saved-sessions.ts). A pause stays.
   */
  delete(): HpcClusterState {
    removeHpcSettingsFile(this.options.athenaDir)

    if (this.pausedNow) {
      // Only the switch ends a pause.
      writeHpcPaused(this.options.athenaDir, true)
    }

    removeHpcSavedSessions(this.options.athenaDir)
    this.sessions.forgetUser(this.signedOut)
    this.dropSignIn()
    this.reset()

    return this.changed()
  }

  /**
   * Sign out of the HPC as a whole: the password is forgotten, in memory and on this computer, and the local
   * models' connection closes with ours.
   */
  signOut(): HpcClusterState {
    this.sessions.signOut(this.signedOut)
    this.dropSignIn()

    return this.changed()
  }

  /**
   * Test the connection with the saved settings. `input` may carry the dialog's password (`{ password }`): it is
   * kept in main's memory and signed in with, once; with `save: true` it is saved on this computer once the
   * cluster has accepted it. Answers the first thing that is wrong (`sign_in_needed` when the dialog has to ask:
   * nothing is held and no password is saved), or that nothing is. After a sign-in that worked the cluster stays
   * signed in.
   */
  test(input?: unknown): Promise<HpcTestResult> {
    this.testing ??= this.runTest(input).finally(() => {
      this.testing = null
    })

    return this.testing
  }

  /**
   * Sign in with what main already holds: the connection that is up, else a configured key, the password in
   * memory or the one saved on this computer. For the agent's tools: the user is never asked for anything, so with
   * nothing held the answer is `sign_in_needed` and nothing is dialed. Answers why the cluster is not signed in, or
   * null when it is; it then keeps its hold, as after a test. The project folder and Slurm are not checked.
   */
  signInQuietly(): Promise<HpcTestFailure | null> {
    this.quiet ??= this.runQuiet().finally(() => {
      this.quiet = null
    })

    return this.quiet
  }

  /**
   * The app is ready and a saved password can be read (F20 slice 03): with the settings saved and a password saved
   * on this computer, ask for the connection, as a holder. The sessions send the saved password, to one login host;
   * the session says how it went, as after a connection that was lost. With no saved password nothing is asked
   * for, so nothing is dialed. The agent's pause does not matter here: it stops the agent's tools, not the sign-in.
   */
  connectAtLaunch(): void {
    if (
      this.hold ||
      !this.options.connectsAtLaunch?.() ||
      !readHpcSettingsFile(this.options.athenaDir) ||
      !this.sessions.signIn.username ||
      !this.sessions.signIn.saving()?.saved
    ) {
      return
    }

    const login = hpcClusterLogin(this.options.snapshot())

    this.log('[athena] hpc cluster: connecting at launch with the saved password')
    this.hold = this.sessions.hold(login.host, login.port, this.sessionUser)
    this.hold.openLater()
  }

  /** The app quits: let go of the session, and of the password unless someone else is still signed in with it. */
  stop(): void {
    this.leave()
  }

  private async runTest(input: unknown): Promise<HpcTestResult> {
    const failure = await this.firstFailure(input)
    this.log(`[athena] hpc cluster: connection test: ${failure ?? 'passed'}`)
    const state = this.changed()

    return failure ? { failure, ok: false, state } : { ok: true, state }
  }

  private async runQuiet(): Promise<HpcTestFailure | null> {
    const username = this.sessions.signIn.username

    if (!readHpcSettingsFile(this.options.athenaDir) || !username) {
      return 'not_configured'
    }

    const up = this.client
    const connection = await this.connect(username, null, false)

    if ('client' in connection && connection.client === up) {
      return null
    }

    const failure = 'failure' in connection ? connection.failure : null
    this.log(`[athena] hpc cluster: sign-in for the agent's tools: ${failure ?? 'signed in'}`)
    this.changed()

    return failure
  }

  private async firstFailure(input: unknown): Promise<HpcTestFailure | null> {
    const settings = readHpcSettingsFile(this.options.athenaDir)
    const username = this.sessions.signIn.username

    if (!settings || !username) {
      return 'not_configured'
    }

    const signIn = (input ?? {}) as { password?: unknown; save?: unknown }
    const connection = await this.connect(username, bridgePassword(signIn.password), signIn.save === true)

    return 'failure' in connection
      ? connection.failure
      : checkCluster(connection.client, settings, { commandTimeoutMs: this.timings.commandTimeoutMs })
  }

  /** The signed-in connection to the login host: the one that is up, else a new sign-in. One at a time. */
  private async connect(username: string, password: null | string, save: boolean): Promise<Connection> {
    while (this.attempt) {
      await this.attempt
    }

    const attempt = this.signIn(username, password, save)
    this.attempt = attempt

    try {
      return await attempt
    } finally {
      this.attempt = null
    }
  }

  private signIn(username: string, password: null | string, save: boolean): Promise<Connection> {
    const login = hpcClusterLogin(this.options.snapshot())

    if (this.hold && (this.hold.host !== login.host || this.hold.port !== login.port)) {
      // The config names another login host now.
      this.hold.release()
      this.hold = null
    }

    if (this.client) {
      return Promise.resolve({ client: this.client })
    }

    if (password !== null) {
      this.sessions.signIn.enter(username, password, save)
    }

    return new Promise(resolve => {
      const timer = setTimeout(() => this.ended('unreachable'), this.timings.signInTimeoutMs)

      timer.unref?.()

      this.waiting = connection => {
        clearTimeout(timer)
        resolve(connection)
      }

      this.hold ??= this.sessions.hold(login.host, login.port, this.sessionUser)
      void this.hold.open()
    })
  }

  /** Let go of the session. The password is not kept for a sign-in that is over, unless someone else uses it. */
  private leave(): void {
    this.hold?.release()
    this.hold = null
    this.sessions.forgetPasswordUnlessHeld()
  }

  /** The session did not connect, or cannot stay connected. */
  private ended(failure: HpcTestFailure): void {
    const waiting = this.waiting
    this.waiting = null
    this.leave()

    if (waiting) {
      waiting({ failure })
    } else {
      this.changed()
    }
  }

  /** What the cluster does when its session says the connection came, went, or cannot be made. */
  private readonly sessionUser: HpcSessionUser = {
    blocked: (state, reason) =>
      this.ended(
        state === 'host_key_unknown'
          ? 'host_key_unknown'
          : reason === 'key_unreadable'
            ? 'key_unreadable'
            : 'sign_in_needed'
      ),
    connected: client => {
      const waiting = this.waiting
      this.waiting = null

      if (waiting) {
        waiting({ client })
      } else {
        this.changed()
      }

      for (const listener of this.connectedListeners) {
        listener()
      }
    },
    disconnected: (reason, auth) => {
      const refused = reason === 'auth_failed' || reason === 'auth_unsupported'

      // A test is told at once. With none, the session reconnects by itself, except after a refused sign-in.
      if (this.waiting || refused) {
        this.ended(connectFailure(reason, auth))
      } else {
        this.changed()
      }
    }
  }

  /** The user was signed out of the HPC in the local models (Disconnect, Forget). */
  private readonly signedOut = (): void => {
    this.dropSignIn()
    this.changed()
  }

  /** The user is signed out of the HPC: the cluster lets go of its session. A connection on a configured key stays. */
  private dropSignIn(): void {
    if (this.sessions.signIn.credential() === 'key') {
      return
    }

    const waiting = this.waiting
    this.waiting = null
    this.leave()
    waiting?.({ failure: 'sign_in_needed' })
  }

  private reset(): void {
    for (const listener of this.resetListeners) {
      listener()
    }
  }

  private changed(): HpcClusterState {
    const state = this.state()
    this.options.onChange?.(state)

    return state
  }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallHpcClusterOptions {
  allWindows: () => readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[]
  /** `on('will-quit')`: the connection goes with the app. */
  app: { on: (event: 'will-quit', listener: () => void) => unknown }
  athenaDir: string
  /** The running client-config source: its snapshot says whether row F19 is on, and names the login host. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
  /** The app's HPC sessions (`installAthenaHpcSessions`), shared with the HPC bridge. */
  sessions: HpcSessions
  timings?: Partial<HpcClusterTimings>
}

export function installAthenaHpcCluster(options: InstallHpcClusterOptions): HpcCluster {
  const snapshot = () => options.clientConfig()?.snapshot() ?? null

  const cluster = new HpcCluster({
    athenaDir: options.athenaDir,
    // Row F20's: with the row off, or in a stock build, nothing connects at launch, as before.
    connectsAtLaunch: () => {
      const current = snapshot()

      return Boolean(
        current &&
        current.variant !== 'stock' &&
        featureStates(current.config).flag(HPC_CLUSTER_FEATURE) &&
        featureStates(current.config).flag(HPC_VIEW_FEATURE)
      )
    },
    log: options.log,
    onChange: state => {
      for (const win of options.allWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(HPC_CLUSTER_CHANNELS.changed, state)
        }
      }
    },
    sessions: options.sessions,
    snapshot,
    timings: options.timings
  })

  // The channels are row F19's, so the IPC guard registers them only while the row lets it (policy-seams.ts).
  // Under `managed.features: report` it registers them whatever the row says: each call asks the row again.
  // And each call must come from the main frame of one of the app's own windows, as for the dialogs' channels.
  const guarded = hpcWindowChannel(options.clientConfig, () =>
    options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  )

  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.status,
    guarded(HPC_CLUSTER_CHANNELS.status, () => cluster.state())
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.save,
    guarded(HPC_CLUSTER_CHANNELS.save, payload => cluster.save(payload))
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.delete,
    guarded(HPC_CLUSTER_CHANNELS.delete, () => cluster.delete())
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.test,
    // With a sign-in (the dialog's password, sent once): kept in main's memory, never echoed back.
    guarded(HPC_CLUSTER_CHANNELS.test, payload => cluster.test(payload))
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.pause,
    guarded(HPC_CLUSTER_CHANNELS.pause, payload => cluster.setPaused(payload))
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.trash,
    // The user's own act: it is not the agent's, so the pause switch does not stop it.
    // Its items and the restore of one are the HPC page's (F20 slice 11): answered only while row F20 is on.
    guarded(HPC_CLUSTER_CHANNELS.trash, payload =>
      hpcTrash(cluster, payload, {
        athenaDir: options.athenaDir,
        deniedPaths: () => hpcDeniedPaths(snapshot()),
        viewOn: () => {
          const current = snapshot()

          return current !== null && featureStates(current.config).flag(HPC_VIEW_FEATURE)
        }
      })
    )
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.jobs,
    // "Cancel all Athena jobs" (slice 30): the user's own act, so the pause switch does not stop it either.
    guarded(HPC_CLUSTER_CHANNELS.jobs, payload =>
      hpcAthenaJobs(cluster, payload, { athenaDir: options.athenaDir, log: options.log })
    )
  )
  options.ipcMain.handle(
    HPC_CLUSTER_CHANNELS.signOut,
    guarded(HPC_CLUSTER_CHANNELS.signOut, () => cluster.signOut())
  )

  options.app.on('will-quit', () => cluster.stop())

  return cluster
}
