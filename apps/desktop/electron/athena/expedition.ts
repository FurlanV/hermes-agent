// Athena Expedition in Electron main (F28 slices 10 to 13 and 47): what Settings › Expedition shows, the user's key,
// Test connection, the connection the status bar shows, and a warning before a key expires.
//
// - The workbench's address is the signed client config's (`expedition.base_url`, expedition-config.ts), read each
//   time it is asked for, so a config sync takes effect with no restart. The user cannot change it: a typed address
//   could collect keys. A section Athena refuses reads as not configured (`baseUrl: null`).
// - The key (slice 11, expedition-credential.ts) is saved when it is entered (`athena:expedition:save`), with no tick
//   box, and removed with `athena:expedition:remove`. The window is told `{saved, canSave, reason, refused}`, never
//   the key nor any part of it: no answer and no push carries it, and no log line names it.
// - Test connection (slice 12, `athena:expedition:test`): one call, `POST /api/v2/auth/validate_key`
//   (expedition-connection.ts, sent by expedition-http.ts, the one place that adds the key to a request), with the
//   saved key or one the user typed. A typed key is saved only when the workbench takes it: a failed test saves
//   nothing. A test of the saved key that the workbench refuses (`key_refused`, `no_audience`) keeps the key and
//   marks it refused (F28 decision 11), so Athena does not send it by itself again; one that passes clears the mark.
//   A timeout, a name that does not resolve or any other failure never marks it. The answer is a stable word with a
//   fixed text on the page (`EXPEDITION_TEST_FAILURES`), or the user name the workbench answered; no answer and no
//   log line carries the key.
// - The connection (slice 13, expedition-status.ts): once the app is ready, main makes one status read with the saved
//   key (`readAtLaunch`); with none, or one marked refused, nothing is sent. A refused read marks the key; an
//   unreachable workbench is read again on a backoff. A Test connection of the saved key stands for a read; saving or
//   removing a key forgets what was known. The state carries it as `connection` (never the key). Whoever keeps what
//   was read with a key (slice 29's overview) is told when a key is saved or replaced (`onSaved`, slice 31) and when
//   it is removed (`onRemoved`).
// - Before a key expires (slice 47, expedition-key-expiry.ts): once a day while connected, main reads the user's key
//   list and tells the window, as `expiring`, the comment and expiry date of each key that expires within 14 days.
//   Nothing else of the list leaves main, and it is for the window only: never for the agent.
// - "Pause Expedition access" (slice 16, `setPaused`): one switch that stops the agent's Expedition tools at once.
//   Main keeps whether it is on (`paused`, in `expedition.json`, so it is still on after a restart) and tells whoever
//   asked to be told (`onPause`): the Expedition socket (expedition-socket.ts) then refuses every request of the
//   agent's tools and answers the ones under way, and the agent's Expedition dialogs close (later slices subscribe).
//   Runs on the workbench go on. Test connection, the status read and the window's own calls are the user's, so
//   they still work. Removing the key keeps the pause: only the switch ends it.
// - The agent's tools (slice 20 on) make their calls through `call`: the closed list, the configured workbench and
//   the key Athena may send by itself (never one the workbench refused); a 401 marks the key refused
//   (expedition-call.ts). A file's content comes through `download` (slice 23), cut at a cap, and goes through
//   `scrubber()`, the HPC's filter over the saved key, before the agent is given it. A transfer's file (slice 27)
//   comes through `downloadTo`, written into a file while it arrives, never held in memory and never given the agent.
// - The workbench is trusted as the system trusts it. Tests reach the stand-in (expedition-standin.ts) through
//   `workbench` (its address, which has a port the config refuses, and its authority); main never sets it.
//   Slice 38: a Desktop started for development reaches the stand-in through its dev overrides instead
//   (expedition-dev.ts): with them active, the config may name a loopback address with a port, and for that address
//   only the authority of `ATHENA_EXPEDITION_CA_FILE` is trusted in place of the system's. A managed release ignores
//   both (`devOverridesFromEnv`), so there the config's rule and the system's trust are the only ones.
// - Over guarded IPC (`athena:expedition:status|save|remove|test|pause`, pushed on `athena:expedition:changed`). The
//   channels are feature row F28's: they are not registered while the row is off, and each call asks the row again.
//   Only the main frame of
//   one of the app's own windows may call them, and never in a stock build (`expeditionWindowChannel`, the twin of
//   the HPC's `hpcWindowChannel`). Each channel also declares the level of the role it needs
//   (`EXPEDITION_CHANNEL_LEVELS`, slice 15, expedition-level.ts): a call the verified config's level does not allow is
//   refused with a fixed text and recorded in `policy-decisions.jsonl` with surface `expedition`.

import type { Writable } from 'node:stream'

import type { BrowserWindow, IpcMain } from 'electron'

import { type AthenaClientConfig, devOverridesFromEnv } from './client-config'
import {
  type ExpeditionCallAnswer,
  type ExpeditionCallFailed,
  type ExpeditionDownloadCallAnswer,
  expeditionLeavesOpen,
  type ExpeditionSinkCallAnswer,
  expeditionStatusFailure
} from './expedition-call'
import { expeditionConfig, type ExpeditionConfigSnapshot } from './expedition-config'
import { validateExpeditionKey } from './expedition-connection'
import { ExpeditionCredential } from './expedition-credential'
import { type ExpeditionDevAuthority, expeditionDevAuthority, isExpeditionDevAddress } from './expedition-dev'
import {
  type ExpeditionCall,
  expeditionDownload,
  expeditionDownloadTo,
  type ExpeditionHttpLimits,
  expeditionRequest,
  type ExpeditionRequestOptions,
  type ExpeditionTarget
} from './expedition-http'
import { ExpeditionKeyExpiry, type ExpeditionKeyExpiryTimings, readExpeditionKeyList } from './expedition-key-expiry'
import {
  EXPEDITION_CHANNEL_LEVELS,
  type ExpeditionLevel,
  expeditionLevelAllows,
  expeditionLevelOf,
  ExpeditionLevelRefused,
  expeditionRefusalRecorder,
  type ExpeditionRefusedId
} from './expedition-level'
import { readExpeditionPaused, writeExpeditionPaused } from './expedition-settings'
import { EXPEDITION_REFUSING, ExpeditionStatus, type ExpeditionStatusTimings } from './expedition-status'
import {
  checkExpeditionKey,
  EXPEDITION_CHANNELS,
  EXPEDITION_FEATURE,
  type ExpeditionSaveResult,
  type ExpeditionState,
  type ExpeditionTestFailure,
  type ExpeditionTestResult
} from './expedition-types'
import { featureStates } from './feature-registry'
import type { HpcCredentialCipher } from './hpc-credential'
import { HpcScrubber } from './hpc-scrub'
import { policyRefusalMessage } from './policy-seams'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface ExpeditionOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  /** The user's key on this computer. */
  credential: ExpeditionCredential
  log?: (line: string) => void
  /** Called with the state after each change. */
  onChange?: (state: ExpeditionState) => void
  /**
   * The current client-config snapshot (null before there is one: the bundled default's section is read then), and
   * whether dev overrides are merged into it (slice 38).
   */
  snapshot: () => ExpeditionConfigSnapshot | null
  /**
   * Slice 38, dev overrides only: the stand-in's authority, trusted for a loopback address while the snapshot's dev
   * overrides are active (expedition-dev.ts). Main makes it from `ATHENA_EXPEDITION_CA_FILE`, which a managed release
   * ignores.
   */
  devAuthority?: ExpeditionDevAuthority
  /** Tests only: the limits of a request to the workbench (expedition-http.ts), shorter than 30 s. */
  httpLimits?: Partial<ExpeditionHttpLimits>
  /** Tests only: the backoff of the status read (expedition-status.ts), shorter than half a minute. */
  statusTimings?: Partial<ExpeditionStatusTimings>
  /** Tests only: how often the key list is read while connected (expedition-key-expiry.ts), shorter than a day. */
  expiryTimings?: Partial<ExpeditionKeyExpiryTimings>
  /**
   * Tests only: the stand-in workbench in place of the config's address (its own has a port, which the config refuses),
   * and its authority in place of the system's. Main never sets it: there the config's address and the system's trust
   * are the only ones. The config must still name a workbench: with none Expedition is not configured.
   */
  workbench?: ExpeditionTarget
}

export class Expedition {
  /** Who is told when the key is removed (`onRemoved`). */
  private readonly removedListeners = new Set<() => void>()
  /** Who is told when a key is saved, a first one or one that replaces another (`onSaved`, slice 31). */
  private readonly savedListeners = new Set<() => void>()
  /** Who is told when the pause switch is turned (`onPause`). */
  private readonly pauseListeners = new Set<(paused: boolean) => void>()
  /** Whether the user has paused Athena's access to Expedition. Read from the file once: main is its only writer. */
  private pausedNow: boolean
  private readonly log: (line: string) => void
  /** The connection test that is running (a second request gets its answer). */
  private testing: null | Promise<ExpeditionTestResult> = null
  /** The connection with the saved key, read at launch and on a backoff (slice 13). */
  private readonly status: ExpeditionStatus
  /** The user's keys that expire soon, read once a day while connected (slice 47). */
  private readonly expiry: ExpeditionKeyExpiry

  constructor(private readonly options: ExpeditionOptions) {
    this.log = options.log ?? (() => {})
    this.pausedNow = readExpeditionPaused(options.athenaDir)
    this.expiry = new ExpeditionKeyExpiry({
      key: () => options.credential.usableKey(),
      list: (target, key, username) => readExpeditionKeyList(target, key, username, options.httpLimits),
      log: this.log,
      onChange: () => void this.changed(),
      target: () => this.target(),
      timings: options.expiryTimings
    })
    this.status = new ExpeditionStatus({
      check: (target, key) => validateExpeditionKey(target, key, options.httpLimits),
      key: () => options.credential.usableKey(),
      log: this.log,
      markRefused: () => options.credential.markRefused(),
      onChange: () => void this.changed(),
      onConnection: connection => {
        if (connection?.state === 'connected') {
          this.expiry.whileConnected(connection.username)
        } else {
          this.expiry.pause()
        }
      },
      target: () => this.target(),
      timings: options.statusTimings
    })
  }

  /** The user's key on this computer. Only main reads it. */
  get credential(): ExpeditionCredential {
    return this.options.credential
  }

  /** Whether the user has paused Athena's access to Expedition: asked for every request of the agent's tools. */
  get paused(): boolean {
    return this.pausedNow
  }

  /**
   * Be told each time the pause switch is turned, with what it now says (slice 16). The Expedition socket answers the
   * requests under way; a dialog of the agent's (a session, a job) closes when it is told `true`. Returns the
   * unsubscribe.
   */
  onPause(listener: (paused: boolean) => void): () => void {
    this.pauseListeners.add(listener)

    return () => {
      this.pauseListeners.delete(listener)
    }
  }

  /**
   * Turn the pause switch (`{ paused: true | false }`; anything else changes nothing). Paused takes effect at once and
   * whatever the disk says: a file that cannot be written only means the pause is not kept over a restart.
   */
  setPaused(input: unknown): ExpeditionState {
    const paused = (input as { paused?: unknown } | null | undefined)?.paused

    if (typeof paused !== 'boolean' || paused === this.pausedNow) {
      return this.state()
    }

    this.pausedNow = paused

    try {
      writeExpeditionPaused(this.options.athenaDir, paused)
    } catch (error) {
      this.log(
        `[athena] expedition: the pause was not saved: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    this.log(`[athena] expedition: the agent's Expedition access is ${paused ? 'paused' : 'on again'}`)

    for (const listener of this.pauseListeners) {
      listener(paused)
    }

    return this.changed()
  }

  /** The workbench's address under the current config; null when Expedition is not configured. */
  baseUrl(): null | string {
    return expeditionConfig(this.options.snapshot())?.baseUrl ?? null
  }

  state(): ExpeditionState {
    const key = this.options.credential.state()
    const connection = key.saved && !key.refused ? this.status.current() : null
    const expiring = key.saved ? this.expiry.current() : []

    return {
      baseUrl: this.baseUrl(),
      ...(connection ? { connection } : {}),
      ...(expiring.length > 0 ? { expiring: expiring.map(item => ({ ...item })) } : {}),
      key,
      ...(this.pausedNow ? { paused: true as const } : {})
    }
  }

  /**
   * The status read at launch (slice 13): one, with the saved key, once the app is ready. Nothing is sent with no key,
   * one marked refused, row F28 off or no workbench. Answers when the first read ended.
   */
  readAtLaunch(): Promise<void> {
    return this.status.atLaunch()
  }

  /**
   * A status read now, for the agent's `expedition_status` (slice 14): the read that is running is waited for, and
   * one that waits for its backoff is made at once. Nothing is sent with no usable key or no workbench. Answers when
   * it ended; `state().connection` says what it found.
   */
  readConnection(): Promise<void> {
    return this.status.readNow()
  }

  /**
   * Save the key the window sent (`{ key }`), or answer what is wrong with it. Saved when it is entered: nothing is
   * sent to the workbench. Another key overwrites the one saved. The answer never carries the key.
   */
  save(input: unknown): ExpeditionSaveResult {
    const checked = checkExpeditionKey((input as { key?: unknown } | null | undefined)?.key)

    if ('problem' in checked) {
      return { ok: false, problem: checked.problem }
    }

    this.options.credential.save(checked.key)
    // A new key: nothing is known of it until it is read or tested.
    this.status.forget()
    this.expiry.forget()
    this.saved()

    return { ok: true, state: this.changed() }
  }

  /**
   * Test connection with the saved key, or with `{ key }`, one the user typed. Answers the user the workbench named,
   * why the test failed, or what is wrong with the typed key. A second request while one runs gets its answer.
   */
  test(input?: unknown): Promise<ExpeditionTestResult> {
    this.testing ??= this.runTest(input).finally(() => {
      this.testing = null
    })

    return this.testing
  }

  /**
   * One call of the closed list for the agent's tools (slice 20, expedition-call.ts): with the key Athena may send by
   * itself, to the configured workbench, within main's limits. Nothing is sent with no workbench, no key or a key
   * the workbench refused; a 401 marks the key refused. Throws `ExpeditionCallRefused` for a request off the closed
   * list, before anything is sent. Never answers or logs the key.
   */
  async call<C extends ExpeditionCall>(
    call: C,
    options: ExpeditionRequestOptions<C> = {}
  ): Promise<ExpeditionCallAnswer> {
    return this.send<Exclude<ExpeditionCallAnswer, { failure: unknown }>, C>(options, (target, key, limits) =>
      expeditionRequest(target, call, key, { ...options, limits })
    )
  }

  /**
   * One download of the closed list for the agent's tools (slice 23): `call`'s rules, and the bytes of the answer
   * read up to `limits.maxBytes` and cut there (`truncated`). What comes back still holds the key wherever the file
   * did: the caller passes it through `scrubber()` before it leaves main.
   */
  async download<C extends ExpeditionCall>(
    call: C,
    options: ExpeditionRequestOptions<C> = {}
  ): Promise<ExpeditionDownloadCallAnswer> {
    return this.send<Exclude<ExpeditionDownloadCallAnswer, { failure: unknown }>, C>(options, (target, key, limits) =>
      expeditionDownload(target, call, key, { ...options, limits })
    )
  }

  /**
   * One download of the closed list written into `sink` while it arrives (slice 27, `expedition_transfer`): `call`'s
   * rules, and the bytes of a 2xx answer written up to `limits.maxBytes`, cut there (`truncated`). Nothing is kept in
   * memory. The sink is the caller's to end; what it holds is the file's own bytes, not scrubbed, never given the agent.
   */
  async downloadTo<C extends ExpeditionCall>(
    call: C,
    options: ExpeditionRequestOptions<C> & { sink: Writable }
  ): Promise<ExpeditionSinkCallAnswer> {
    return this.send<Exclude<ExpeditionSinkCallAnswer, { failure: unknown }>, C>(options, (target, key, limits) =>
      expeditionDownloadTo(target, call, key, { ...options, limits })
    )
  }

  /**
   * A filter that takes the key out of what the agent is given (slice 23, design G: a file it reads, a run's output),
   * the HPC's (hpc-scrub.ts) over the key saved now. It asks for the key each time and keeps no copy: a refused key is
   * still taken out, and with no key there is nothing to take out.
   */
  scrubber(): HpcScrubber {
    return new HpcScrubber(() => this.options.credential.key())
  }

  /** What `call` and `download` share: the workbench, the key Athena may send, main's limits and the 401. */
  private async send<A extends { status: number }, C extends ExpeditionCall>(
    options: ExpeditionRequestOptions<C>,
    request: (
      target: ExpeditionTarget,
      key: string,
      limits: Partial<ExpeditionHttpLimits>
    ) => Promise<A | { failure: string }>
  ): Promise<A | ExpeditionCallFailed> {
    const target = this.target()

    if (target === null) {
      return { failure: 'not_configured' }
    }

    if (!this.options.credential.state().saved) {
      return { failure: 'no_key' }
    }

    const key = this.options.credential.usableKey()

    if (key === null) {
      return { failure: 'key_refused' }
    }

    // A request off the closed list throws here, before anything is sent.
    const answer = await request(target, key, { ...this.options.httpLimits, ...options.limits })

    if ('failure' in answer) {
      return { failure: 'unreachable' }
    }

    if (answer.status >= 200 && answer.status < 300) {
      return answer
    }

    const failure = expeditionStatusFailure(answer.status)

    if (failure === 'key_refused') {
      this.markKeyRefused()
    }

    return expeditionLeavesOpen(answer.status) ? { failure, open: true } : { failure }
  }

  /**
   * The workbench refused the saved key in a call of the agent's tools (a 401): keep it, mark it refused (F28 decision
   * 11) so it is not sent by itself again, and tell the windows, as a refused status read does.
   */
  markKeyRefused(): void {
    if (this.options.credential.state().refused) {
      return
    }

    this.options.credential.markRefused()
    this.status.record({ failure: 'key_refused' })
    this.log('[athena] expedition: the workbench refused the key')
    this.changed()
  }

  /**
   * Where a request goes under the current config: null when Expedition is not configured. The system's authorities
   * are trusted, but for the stand-in's address while dev overrides are active (slice 38): then its own authority.
   */
  target(): ExpeditionTarget | null {
    const snapshot = this.options.snapshot()
    const baseUrl = expeditionConfig(snapshot)?.baseUrl ?? null

    if (baseUrl === null) {
      return null
    }

    if (this.options.workbench) {
      return this.options.workbench
    }

    if (snapshot?.devOverridesActive === true && isExpeditionDevAddress(baseUrl)) {
      const ca = this.options.devAuthority?.() ?? null

      return ca === null ? { baseUrl } : { baseUrl, ca }
    }

    return { baseUrl }
  }

  private async runTest(input: unknown): Promise<ExpeditionTestResult> {
    const raw = (input as { key?: unknown } | null | undefined)?.key
    let typed: null | string = null

    if (typeof raw === 'string' && raw.trim() !== '') {
      const checked = checkExpeditionKey(raw)

      if ('problem' in checked) {
        return { ok: false, problem: checked.problem, state: this.state() }
      }

      typed = checked.key
    }

    const outcome = await this.check(typed)

    if ('username' in outcome) {
      // A typed key is saved now that the workbench took it; the saved one is good again.
      if (typed === null) {
        this.options.credential.clearRefused()
      } else {
        this.options.credential.save(typed)
        this.saved()
      }

      this.status.record(outcome)
    } else if (typed === null) {
      if (EXPEDITION_REFUSING.has(outcome.failure)) {
        this.options.credential.markRefused()
      }

      // What the test of the saved key found stands for a status read.
      this.status.record(outcome)
    }

    this.log(`[athena] expedition: connection test: ${'failure' in outcome ? outcome.failure : 'passed'}`)
    const state = this.changed()

    return 'failure' in outcome
      ? { failure: outcome.failure, ok: false, state }
      : { ok: true, state, username: outcome.username }
  }

  private async check(typed: null | string): Promise<{ failure: ExpeditionTestFailure } | { username: string }> {
    const target = this.target()

    if (target === null) {
      return { failure: 'not_configured' }
    }

    // The user asked for this test, so a key marked refused is sent too: it is how the mark is cleared.
    const key = typed ?? this.options.credential.key()

    if (key === null) {
      return { failure: 'no_key' }
    }

    try {
      return await validateExpeditionKey(target, key, this.options.httpLimits)
    } catch {
      // An address that is not https: the config's never is.
      return { failure: 'not_configured' }
    }
  }

  /** Remove the key: the file and the key in memory. Whatever was agreed with the key is over (`onRemoved`). */
  remove(): ExpeditionState {
    this.options.credential.remove()
    this.status.forget()
    this.expiry.forget()

    for (const listener of this.removedListeners) {
      listener()
    }

    return this.changed()
  }

  /**
   * Be told when the user removes the key: the agent's Expedition sessions end with it (a later slice). Returns the
   * unsubscribe.
   */
  onRemoved(listener: () => void): () => void {
    this.removedListeners.add(listener)

    return () => {
      this.removedListeners.delete(listener)
    }
  }

  /**
   * Be told when a key is saved: a first one, or one that replaces another (slice 31). What was read with the old key
   * must not be served as the new one's (the overview, expedition-overview.ts). Returns the unsubscribe.
   */
  onSaved(listener: () => void): () => void {
    this.savedListeners.add(listener)

    return () => {
      this.savedListeners.delete(listener)
    }
  }

  private saved(): void {
    for (const listener of this.savedListeners) {
      listener()
    }
  }

  /** Tell the windows what is now so. */
  changed(): ExpeditionState {
    const state = this.state()
    this.options.onChange?.(state)

    return state
  }
}

/** How the window's channels check the role's level (slice 15). */
export interface ExpeditionChannelLevels {
  /** The level each channel needs (default `EXPEDITION_CHANNEL_LEVELS`; a channel not listed needs `full`). */
  levels?: Readonly<Record<string, ExpeditionLevel>>
  /** Told of every call the level refused (main records it). */
  onRefused?: (channel: string) => void
}

/**
 * A handler for one of the window's channels of Expedition. The channels are row F28's (`ipc:athena:expedition:*`):
 * the IPC guard registers them only while the row lets it, and each call asks the row again, in an Athena build.
 * And each call must come from the main frame of one of the app's own windows. Then the role's level, from the
 * verified config at each call, must allow what the channel declares it needs (slice 15).
 */
export function expeditionWindowChannel(
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>,
  live: () => readonly Window[],
  level: ExpeditionChannelLevels = {}
) {
  const levels = level.levels ?? EXPEDITION_CHANNEL_LEVELS

  return <T>(channel: string, run: (payload: unknown) => T) =>
    (event?: unknown, payload?: unknown): T => {
      const current = clientConfig()?.snapshot() ?? null
      const from = event as { sender?: { mainFrame?: unknown }; senderFrame?: unknown } | undefined
      const window = from?.sender ? live().find(win => win.webContents === from.sender) : undefined

      if (
        !current ||
        current.variant === 'stock' ||
        !featureStates(current.config).flag(EXPEDITION_FEATURE) ||
        !window ||
        !from?.senderFrame ||
        from.senderFrame !== from.sender?.mainFrame
      ) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      // Slice 15: a channel that declares no level needs `full`.
      const needs = Object.hasOwn(levels, channel) ? levels[channel] : undefined

      if (!expeditionLevelAllows(expeditionLevelOf(current), needs)) {
        level.onRefused?.(channel)
        throw new ExpeditionLevelRefused()
      }

      return run(payload)
    }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallExpeditionOptions {
  allWindows: () => readonly Window[]
  /** `whenReady()`: from then on the secret store can be asked for the saved key, and the status read is made. */
  app?: { whenReady: () => Promise<unknown> }
  athenaDir: string
  /** The running client-config source: its snapshot says whether row F28 is on, and names the workbench. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /** What encrypts the key on this computer: Electron's `safeStorage` (`electronCredentialCipher`). */
  credentialCipher: HpcCredentialCipher
  /** Slice 38: where `ATHENA_DEV_OVERRIDES` and `ATHENA_EXPEDITION_CA_FILE` are read (default `process.env`). */
  env?: Record<string, string | undefined>
  /** Slice 38: the build's install stamp: a managed release ignores the dev overrides (`devOverridesFromEnv`). */
  installStamp: unknown
  /** Tests only (see `ExpeditionOptions.httpLimits`). */
  httpLimits?: Partial<ExpeditionHttpLimits>
  /** Tests only (see `ExpeditionOptions.statusTimings`). */
  statusTimings?: Partial<ExpeditionStatusTimings>
  /** Tests only (see `ExpeditionOptions.expiryTimings`). */
  expiryTimings?: Partial<ExpeditionKeyExpiryTimings>
  /** Tests only: the stand-in workbench and its authority (see `ExpeditionOptions.workbench`). Main never sets it. */
  workbench?: ExpeditionTarget
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
}

export function installAthenaExpedition(options: InstallExpeditionOptions): Expedition {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const rowOn = (): boolean => {
    const current = options.clientConfig()?.snapshot() ?? null

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(EXPEDITION_FEATURE))
  }

  // Slice 38: the stand-in's authority, only where dev overrides are allowed (expedition-dev.ts).
  const devAuthority = expeditionDevAuthority(
    options.env ?? process.env,
    devOverridesFromEnv(options.env ?? process.env, options.installStamp),
    options.log
  )

  const expedition = new Expedition({
    athenaDir: options.athenaDir,
    // Saving and reading the key are row F28's, in the Athena build: with the row off a saved file is left alone.
    credential: new ExpeditionCredential({
      athenaDir: options.athenaDir,
      cipher: options.credentialCipher,
      enabled: rowOn,
      log: options.log
    }),
    devAuthority,
    expiryTimings: options.expiryTimings,
    httpLimits: options.httpLimits,
    log: options.log,
    onChange: state => {
      for (const win of live()) {
        win.webContents.send(EXPEDITION_CHANNELS.changed, state)
      }
    },
    snapshot: () => options.clientConfig()?.snapshot() ?? null,
    statusTimings: options.statusTimings,
    workbench: options.workbench
  })

  // Slice 13: one status read with the saved key once the app is ready (the secret store answers only then).
  void options.app?.whenReady().then(() => expedition.readAtLaunch())

  // The channels are row F28's, so the IPC guard registers them only while the row lets it (policy-seams.ts).
  // Under `managed.features: report` it registers them whatever the row says: each call asks the row again.
  // Slice 15: and the role's level must allow what each declares; a refusal is a policy decision.
  const recordRefusal = expeditionRefusalRecorder({ athenaDir: options.athenaDir, log: options.log })

  const guarded = expeditionWindowChannel(options.clientConfig, live, {
    onRefused: channel => recordRefusal(channel as ExpeditionRefusedId, { code: 'level_not_allowed', subject: 'ipc' })
  })

  options.ipcMain.handle(
    EXPEDITION_CHANNELS.status,
    guarded(EXPEDITION_CHANNELS.status, () => expedition.state())
  )
  options.ipcMain.handle(
    EXPEDITION_CHANNELS.save,
    // The key, handed to main once: kept here, never echoed back.
    guarded(EXPEDITION_CHANNELS.save, payload => expedition.save(payload))
  )
  options.ipcMain.handle(
    EXPEDITION_CHANNELS.remove,
    guarded(EXPEDITION_CHANNELS.remove, () => expedition.remove())
  )
  options.ipcMain.handle(
    EXPEDITION_CHANNELS.pause,
    // The user's own switch: it stops the agent's tools, never the window's calls.
    guarded(EXPEDITION_CHANNELS.pause, payload => expedition.setPaused(payload))
  )
  options.ipcMain.handle(
    EXPEDITION_CHANNELS.test,
    // With a typed key (`{ key }`), handed to main once: saved only when the workbench takes it, never echoed back.
    guarded(EXPEDITION_CHANNELS.test, payload => expedition.test(payload))
  )

  return expedition
}
