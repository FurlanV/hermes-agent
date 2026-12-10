// Athena: the HPC session (F19 slice 02).
//
// One SSH connection from Electron main to one HPC login host, as the user, and everything that keeps it: the
// host-key check, the sign-in, the keepalives and the reconnect. What is done over the connection belongs to the
// session's users. The first one is the model forwards of the HPC bridge (hpc-bridge.ts); the cluster's command
// runner is the next. A user is told when the connection comes, goes and comes back, and opens its own channels on
// the live ssh2 client.
//
// - A session is for one host and port. Two users that name the same login host share one session; a user of
//   another login host has a session of its own.
// - What a session signs in with is not its own: the sign-in (`HpcSignIn`) is one object that every session of the
//   app is given, so the user is asked once whatever the number of login hosts.
// - The login host's key is checked against the pinned ones (hpc-bridge-host-keys.ts) before any authentication is
//   sent. A host without a pin is never contacted; another key ends the connection there (`host_key_mismatch`).
//   Nothing is ever trusted on first use.
// - Signing in: with a configured key (hpc-bridge-keys.ts), public-key authentication only. Without one, the user's
//   HPC user name and password, entered once in the Desktop's dialog. The password is held in main's memory for the
//   app's run (`BridgePassword`, in the sign-in and nowhere else), so a reconnect after a drop, a sleep or a network
//   change asks nothing. A refused password is sent once, forgotten at once and never sent again. It is sent only
//   after the host key matched a pin, as `password` authentication, or as the answer to a `keyboard-interactive`
//   request with exactly one hidden prompt that asks for a password. Anything else the login host asks for (a
//   second factor, a new password) ends the sign-in with `auth_unsupported`. Nothing is written on the HPC.
// - A lost connection is retried with a capped backoff; keepalives notice a dead link. A refused sign-in is not
//   retried: asking again and again would only look like an attack, and locks an account.
//
// The SSH client is `ssh2` (MIT): plain JavaScript on node:crypto, bundled into main, no native addon. It is loaded
// on the first connection attempt, never at startup (`loadSsh2` says why).

import path from 'node:path'

import type * as Ssh2Module from 'ssh2'
import type { Client, ConnectConfig } from 'ssh2'

import {
  type BridgeKey,
  type BridgeKeyProvider,
  hostKeyFingerprint,
  type HostKeyPins,
  pinnedHostKeys
} from './hpc-bridge-keys'
import type { HpcBridgeCredential, HpcPasswordSaving } from './hpc-bridge-types'
import { BridgePassword, forgetBridgeUser, readBridgeUser, writeBridgeUser } from './hpc-bridge-user'
import type { HpcCredentialStore } from './hpc-credential'
import { HpcScrubber } from './hpc-scrub'

// ── The SSH library ─────────────────────────────────────────────────────────

type Ssh2 = typeof Ssh2Module

let ssh2: null | Promise<Ssh2> = null

/**
 * Load ssh2 when a session first needs it. Main is bundled as one ES module, where CommonJS's `__dirname` does
 * not exist, and ssh2's Pageant agent (never used here) reads it while the module loads: imported at the top, it
 * would stop main at startup with a ReferenceError. An undeclared name is looked up on the global object, so the
 * name exists there for the moment of the load and is taken away again. `hpc-bridge-bundle.test.ts` loads a
 * bundle built like main's.
 */
export function loadSsh2(): Promise<Ssh2> {
  ssh2 ??= (async () => {
    const scope = globalThis as { __dirname?: string }
    const missing = !('__dirname' in scope)

    if (missing) {
      scope.__dirname = path.dirname(process.execPath)
    }

    try {
      const loaded = (await import('ssh2')) as Ssh2 & { default?: Ssh2 }

      // CommonJS seen through an ES import: the names are on the namespace, or only on its default.
      return typeof loaded.Client === 'function' ? loaded : (loaded.default ?? loaded)
    } finally {
      if (missing) {
        delete scope.__dirname
      }
    }
  })()

  return ssh2
}

// ── The sign-in ─────────────────────────────────────────────────────────────

export interface HpcSignInOptions {
  /** `$HERMES_HOME/athena`: the remembered user name lives here. */
  athenaDir: string
  keyProvider: BridgeKeyProvider
  log?: (line: string) => void
  /** Where a password the user asked to save is kept (F19 slice 15). Without it nothing is ever saved or read. */
  saved?: HpcCredentialStore
}

/** What one connection attempt signs in with: a configured key, or the user name and password. */
export interface HpcSignInHeld {
  key: BridgeKey | null
  /** Null with a key. */
  password: null | string
  username: string
}

/**
 * What main holds to sign in to the HPC with, for every session: a configured key (it wins), else the user name and
 * the password the user entered since the app started. The password is in this object's memory and nowhere else;
 * nothing but a session's connection attempt reads it (`take`).
 *
 * A password the user asked to save on this computer (F19 slice 15) is also in the saved-password file
 * (hpc-credential.ts), encrypted: written when a login host accepts it, read when an attempt has no password in
 * memory, and removed when a login host refuses it, when the user signs out, and when the user name changes.
 */
export class HpcSignIn {
  private readonly log: (line: string) => void
  /** The password of the sign-in, in memory only (F05 slice 07). */
  private readonly password = new BridgePassword()
  /** The user name of the password sign-in: entered now, or remembered from an earlier launch. Not a secret. */
  private name: null | string
  /** Whether the last look found a configured key (a key wins over the password). */
  private keyHeld = false
  /** The user ticked "Save on this computer" for the password in memory, and no login host has accepted it yet. */
  private saveAsked = false
  /** The password in memory was read from this computer's saved one, not entered in this run (F23 slice 12). */
  private fromSaved = false
  /**
   * A login host refused the password saved on this computer, and it was removed; nothing was entered since
   * (F23 slice 12). The dialog that asks again says why. In memory only: it is about this run.
   */
  private savedRefused = false

  constructor(private readonly options: HpcSignInOptions) {
    this.log = options.log ?? (() => {})
    this.name = readBridgeUser(options.athenaDir)
  }

  get username(): null | string {
    return this.name
  }

  /** What main holds to sign in with: a configured key wins, else the password entered since the app started. */
  credential(): HpcBridgeCredential {
    return this.keyHeld ? 'key' : this.password.held ? 'password' : 'none'
  }

  /**
   * Whether the password can be, and is, saved on this computer; undefined while that is not offered. `refused`
   * when the saved one was refused and removed, until a password is entered or accepted, or the user signs out.
   */
  saving(): HpcPasswordSaving | undefined {
    const state = this.options.saved?.state()

    return state && this.savedRefused ? { ...state, refused: true } : state
  }

  /**
   * The user signed in from the dialog. The user name is written down only once a login host has accepted it, and
   * so is the password when the user asked to save it (`save`). Without `save` a password saved before is removed:
   * the user has just chosen that this one is not kept.
   */
  enter(username: string, password: string, save = false): void {
    this.name = username
    this.password.set(password)
    this.saveAsked = save
    this.fromSaved = false
    this.savedRefused = false

    if (!save && this.saving()?.saved) {
      this.options.saved?.forget()
    }
  }

  /**
   * A filter that takes the password out of what a command printed on the cluster (F19 slice 17, hpc-scrub.ts),
   * for one command's output. The password itself is not handed out: the scrubber asks for it here, each time it
   * is given output. With none in memory (a sign-in with a configured key) a password saved on this computer is
   * looked for instead, read once, now.
   */
  scrubber(): HpcScrubber {
    const saved = !this.password.held && this.name && this.saving()?.saved ? this.options.saved!.load(this.name) : null

    return new HpcScrubber(() => this.password.use() ?? saved)
  }

  /** Forget the password in memory. A saved one stays: it is what the next sign-in uses. */
  forgetPassword(): void {
    this.password.forget()
    this.saveAsked = false
    this.fromSaved = false
  }

  /** The user signs out: the password is forgotten, in memory and on this computer. */
  signOut(): void {
    this.forgetPassword()
    this.savedRefused = false
    this.options.saved?.forget()
  }

  /**
   * The user saved this name in the HPC cluster settings (F19 slice 13). It is the one user name of every sign-in,
   * so it is written down at once, where a name typed into the dialog waits for a login host to accept it. A
   * password entered under another name goes with that name.
   */
  remember(username: string): void {
    if (this.name !== username) {
      this.signOut()
    }

    this.name = username

    if (readBridgeUser(this.options.athenaDir) === username) {
      return
    }

    try {
      writeBridgeUser(this.options.athenaDir, username)
    } catch (error) {
      this.log(`[athena] hpc bridge: could not remember the user name: ${String(error)}`)
    }
  }

  /** Forget the remembered user name, and the password with it, a saved one too. */
  forgetUser(): void {
    this.name = null
    this.signOut()

    try {
      forgetBridgeUser(this.options.athenaDir)
    } catch (error) {
      this.log(`[athena] hpc bridge: could not forget the user name: ${String(error)}`)
    }
  }

  /** The configured key, or null when this laptop has none (or it could not be read). */
  async key(): Promise<BridgeKey | null> {
    try {
      return await this.options.keyProvider()
    } catch (error) {
      this.log(
        `[athena] hpc bridge: the key could not be read: ${error instanceof Error ? error.message : String(error)}`
      )

      return null
    }
  }

  /**
   * What a connection attempt signs in with, given the key it just looked for; null when nothing is held (the
   * Desktop's dialog must ask). The one place the password is given out: to the attempt that sends it.
   */
  take(key: BridgeKey | null): HpcSignInHeld | null {
    this.keyHeld = Boolean(key)

    if (key) {
      // A configured key wins (F05 slice 06's path, unchanged): a password entered beside it is dropped unused.
      this.forgetPassword()

      return { key, password: null, username: key.username }
    }

    if (!this.password.held && this.name) {
      // Nothing was entered in this run: the password saved on this computer for this user name, if there is one.
      const saved = this.options.saved?.load(this.name) ?? null

      if (saved !== null) {
        this.password.set(saved)
        this.fromSaved = true
      }
    }

    const password = this.password.use()

    return password !== null && this.name ? { key: null, password, username: this.name } : null
  }

  /**
   * A login host accepted the sign-in: the user name of a password sign-in is remembered for the next launch, and
   * the password is saved on this computer when the user asked for that. Only an accepted password is ever saved.
   */
  accepted(held: HpcSignInHeld): void {
    if (held.key) {
      return
    }

    this.savedRefused = false

    if (this.saveAsked && held.password !== null && held.password === this.password.use()) {
      this.saveAsked = false
      this.options.saved?.save(held.username, held.password)
    }

    if (readBridgeUser(this.options.athenaDir) === held.username) {
      return
    }

    try {
      writeBridgeUser(this.options.athenaDir, held.username)
    } catch (error) {
      this.log(`[athena] hpc bridge: could not remember the user name: ${String(error)}`)
    }
  }

  /**
   * A login host refused the password: it is not kept, and so cannot be sent again, by this session or another.
   * A saved password goes too: it is the one that was refused, or one the user has just replaced. The user name
   * falls back to the one an accepted sign-in left (if any). When the refused one was the saved one, `saving()`
   * says so (`refused`) until the next password, so the dialog that asks again can say why (F23 slice 12).
   */
  refused(): void {
    const saved = this.fromSaved

    this.forgetPassword()

    if (this.saving()) {
      this.options.saved?.forget()
    }

    this.savedRefused = saved

    this.name = readBridgeUser(this.options.athenaDir)
  }
}

// ── The session ─────────────────────────────────────────────────────────────

export interface HpcSessionTimings {
  /** The wait before each retry after a failure; the last one repeats. */
  backoffMs: readonly number[]
  /** The wait before asking a host again after it answered with a key that is not pinned. */
  hostKeyRetryMs: number
  keepaliveCountMax: number
  keepaliveIntervalMs: number
  /** How long the TCP connect, the handshake and the sign-in may take together. */
  readyTimeoutMs: number
}

/**
 * Something that works over a session's connection. Every method is optional; they are called in the order the
 * users were attached.
 */
export interface HpcSessionUser {
  /**
   * Before each attempt dials, once there is something to sign in with: get ready for a connection, and answer
   * whether this user has a use for one now. When no user has, the session does not dial and tries again later.
   */
  prepare?: () => Promise<boolean>
  /**
   * The session cannot dial until something changes: the build pins no key for the host (`host_key_unknown`), or
   * main holds nothing to sign in with (`no_key`; `reason: key_unreadable` when a configured key cannot be used).
   */
  blocked?: (state: 'host_key_unknown' | 'no_key', reason?: string) => void
  /** The first attempt after `open` is dialing. Retries are not announced. */
  connecting?: () => void
  /** Signed in. `client` is live until `disconnected` or `closed`: open `forwardOut`, `exec`, `shell`, `sftp` on it. */
  connected?: (client: Client) => void
  /**
   * The connection went, or an attempt failed, and why (a stable word: `connection_lost`, `unreachable`,
   * `timeout`, `host_key_mismatch`, `auth_failed`, `auth_unsupported`, `ssh_unavailable`). `auth` is what the
   * attempt signed in with (null when it never dialed). Retried by itself, except after a refused sign-in and
   * `ssh_unavailable`.
   */
  disconnected?: (reason: string, auth: 'key' | 'password' | null) => void
  /** `close` ended a connection this user was told of. */
  closed?: () => void
}

export interface HpcSessionOptions {
  host: string
  /** The pinned host keys (hpc-bridge-keys.ts `hostKeyTable`). */
  hostKeys: HostKeyPins
  log?: (line: string) => void
  port: number
  /** Shared by every session of the app. */
  signIn: HpcSignIn
  timings: HpcSessionTimings
}

/** A stable word for why a connection ended, from ssh2's error. */
function failureReason(error: unknown): string {
  const { code, level } = (error ?? {}) as { code?: unknown; level?: unknown }

  if (level === 'client-authentication') {
    return 'auth_failed'
  }

  if (level === 'client-timeout') {
    return 'timeout'
  }

  if (level === 'client-socket' || level === 'client-dns' || typeof code === 'string') {
    return 'unreachable'
  }

  return 'connection_lost'
}

/** How a sign-in step ends its connection attempt. */
interface AttemptEnd {
  /** Say why the attempt fails, unless something said so before; ssh2 ends it. */
  blame: (reason: string) => void
  /** End the attempt now, for this reason. */
  end: (reason: string) => void
}

/**
 * The password sign-in (F05 slice 07), as ssh2's `authHandler`. ssh2 calls it only after the host key passed
 * `hostVerifier`, so nothing here runs for a host whose key is not pinned. One step at a time:
 *   1. `none`: asks the login host which methods it takes (as OpenSSH does); sends the user name only;
 *   2. the password, once: as `password` when the host takes that, else as the answer to `keyboard-interactive`;
 *   3. whatever comes back that is not success ends the sign-in. The password is never sent a second time, so
 *      a wrong one costs one failed attempt on the account, not two.
 */
function passwordAuth(username: string, password: string, attempt: AttemptEnd, log: (line: string) => void) {
  let step = 0
  let prompted = false

  const answerPrompt = (
    _name: string,
    _instructions: string,
    _language: string,
    prompts: readonly { echo?: boolean; prompt: string }[],
    finish: (answers: string[]) => void
  ) => {
    const only = prompts.length === 1 ? prompts[0] : null

    // Exactly one hidden prompt that asks for a password, once. A second round, a visible prompt, several
    // prompts or another question (a verification code) is not answered.
    if (prompted || !only || only.echo === true || !/password/i.test(only.prompt)) {
      log('[athena] hpc bridge: the login host asked for more than one password; sign-in stopped')
      attempt.end('auth_unsupported')

      return
    }

    prompted = true
    finish([password])
  }

  return (methodsLeft: null | readonly string[], partial: boolean | null, next: (auth: unknown) => void) => {
    step += 1

    if (step === 1) {
      next({ type: 'none', username })

      return
    }

    const methods = methodsLeft ?? []

    if (step === 2 && methods.includes('password')) {
      next({ password, type: 'password', username })
    } else if (step === 2 && methods.includes('keyboard-interactive')) {
      next({ prompt: answerPrompt, type: 'keyboard-interactive', username })
    } else {
      // No method takes a password, or the password was accepted and more is asked for (`partial`): not
      // supported. Otherwise the login host refused the password.
      attempt.blame(step === 2 || partial ? 'auth_unsupported' : 'auth_failed')
      next(false)
    }
  }
}

export class HpcSession {
  readonly host: string
  readonly port: number

  private readonly log: (line: string) => void
  private readonly signIn: HpcSignIn
  private readonly timings: HpcSessionTimings
  private readonly users = new Set<HpcSessionUser>()

  /** Bumped by every open and close: what an older attempt started is then dropped where it lands. */
  private generation = 0
  private attempts = 0
  /** The client of the current attempt, from the moment it dials. */
  private dialed: Client | null = null
  private ready = false
  /** What the current attempt signs in with (null while there is none). */
  private auth: 'key' | 'password' | null = null
  private retryTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: HpcSessionOptions) {
    this.host = options.host
    this.port = options.port
    this.log = options.log ?? (() => {})
    this.signIn = options.signIn
    this.timings = options.timings
  }

  /** The live ssh2 client, while signed in (else null). A user opens its channels on it. */
  get client(): Client | null {
    return this.ready ? this.dialed : null
  }

  /** Add a user. It is told of what happens from now on; `client` says whether a connection is up already. */
  attach(user: HpcSessionUser): () => void {
    this.users.add(user)

    return () => {
      this.users.delete(user)
    }
  }

  /**
   * Connect, anew when a connection is open, and keep connected. Resolves once the first attempt is dialing, or
   * has found it cannot (the users were told why).
   */
  open(): Promise<void> {
    this.close()

    return this.attempt(this.generation, true)
  }

  /** End the connection and stop trying, until `open`. */
  close(): void {
    this.generation += 1
    this.attempts = 0

    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }

    const client = this.dialed
    const wasReady = this.ready
    this.dialed = null
    this.auth = null
    this.ready = false

    if (client) {
      try {
        client.destroy()
      } catch {
        // already gone
      }
    }

    if (wasReady) {
      this.tell(user => user.closed?.())
    }
  }

  private tell(event: (user: HpcSessionUser) => void): void {
    for (const user of [...this.users]) {
      event(user)
    }
  }

  private retryLater(generation: number, delayMs?: number): void {
    const backoff = this.timings.backoffMs
    const delay = delayMs ?? backoff[Math.min(this.attempts, backoff.length - 1)] ?? 15_000
    this.attempts += 1

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null

      if (generation === this.generation) {
        void this.attempt(generation, false)
      }
    }, delay)
    this.retryTimer.unref?.()
  }

  private async attempt(generation: number, announce: boolean): Promise<void> {
    // The pins first: a host this build does not pin is never contacted, whatever key the laptop has.
    const pins = pinnedHostKeys(this.options.hostKeys, this.host, this.port)

    if (pins.fingerprints.size === 0) {
      this.tell(user => user.blocked?.('host_key_unknown'))

      return
    }

    const key = await this.signIn.key()

    if (generation !== this.generation) {
      return
    }

    const held = this.signIn.take(key)

    if (!held) {
      // Nothing to sign in with: the Desktop's dialog asks for the user name and password.
      this.tell(user => user.blocked?.('no_key'))

      return
    }

    const wanted = await Promise.all([...this.users].map(user => user.prepare?.() ?? true))

    if (generation !== this.generation) {
      return
    }

    if (!wanted.includes(true)) {
      // There is nothing to connect for. Tried again like a failed connection.
      this.retryLater(generation)

      return
    }

    if (announce) {
      this.tell(user => user.connecting?.())
    }

    let client: Client

    try {
      client = new (await loadSsh2()).Client()
    } catch (error) {
      // The build is broken, not the network: say so once and stop.
      this.log(
        `[athena] hpc bridge: the SSH library did not load: ${error instanceof Error ? error.message : String(error)}`
      )

      if (generation === this.generation) {
        this.tell(user => user.disconnected?.('ssh_unavailable', null))
      }

      return
    }

    if (generation !== this.generation) {
      return
    }

    this.dial(generation, client, held, pins)
  }

  private dial(generation: number, client: Client, held: HpcSignInHeld, pins: ReturnType<typeof pinnedHostKeys>): void {
    let reason: null | string = null
    let gone = false

    const lost = (fallback: string) => {
      if (gone) {
        return
      }

      gone = true

      try {
        client.destroy()
      } catch {
        // already gone
      }

      this.clientGone(client, reason ?? fallback)
    }

    const attempt: AttemptEnd = {
      blame: why => {
        reason ??= why
      },
      end: why => {
        reason = why
        lost(why)
      }
    }

    client.on('ready', () => this.clientReady(generation, client, held))
    client.on('error', error => {
      attempt.blame(failureReason(error))
      this.log(`[athena] hpc bridge: ${this.host}:${this.port}: ${error.message}`)
      lost('connection_lost')
    })
    client.on('close', () => lost('connection_lost'))
    // The login host wants the password changed: not something a session does.
    client.on('change password', () => attempt.end('auth_unsupported'))
    this.dialed = client
    this.auth = held.key ? 'key' : 'password'

    const config: ConnectConfig = {
      // With a key: public key only (no `none` probe, no password, no agent, no keyboard prompts).
      authHandler: (held.key ? ['publickey'] : passwordAuth(held.username, held.password!, attempt, this.log)) as never,
      host: this.host,
      hostVerifier: (hostKey: Buffer) => {
        const trusted = pins.fingerprints.has(hostKeyFingerprint(hostKey))

        if (!trusted) {
          // Returning false ends the handshake here: the user's name and key have not been sent.
          reason = 'host_key_mismatch'
          this.log(
            `[athena] hpc bridge: ${this.host} answered with host key ${hostKeyFingerprint(hostKey)}, ` +
              'which is not pinned in this build; refused'
          )
        }

        return trusted
      },
      keepaliveCountMax: this.timings.keepaliveCountMax,
      keepaliveInterval: this.timings.keepaliveIntervalMs,
      port: this.port,
      readyTimeout: this.timings.readyTimeoutMs,
      username: held.username,
      ...(held.key ? { passphrase: held.key.passphrase, privateKey: held.key.privateKey } : {}),
      ...(pins.algorithms ? { algorithms: { serverHostKey: pins.algorithms as never } } : {})
    }

    try {
      client.connect(config)
    } catch (error) {
      // ssh2 throws at once for a key it cannot parse.
      this.log(`[athena] hpc bridge: the key cannot be used: ${error instanceof Error ? error.message : String(error)}`)
      attempt.end('key_unreadable')
    }
  }

  private clientReady(generation: number, client: Client, held: HpcSignInHeld): void {
    if (generation !== this.generation || client !== this.dialed) {
      client.destroy()

      return
    }

    this.ready = true
    this.attempts = 0
    this.signIn.accepted(held)
    this.tell(user => user.connected?.(client))
  }

  private clientGone(client: Client, reason: string): void {
    if (client !== this.dialed) {
      return
    }

    const generation = this.generation
    const wasReady = this.ready
    const auth = this.auth
    this.dialed = null
    this.auth = null
    this.ready = false

    if (wasReady && reason === 'unreachable') {
      // A socket error on a connection that was up (a reset, a broken pipe) is the connection going away.
      reason = 'connection_lost'
    }

    if (reason === 'key_unreadable') {
      this.tell(user => user.blocked?.('no_key', reason))

      return
    }

    const refused = reason === 'auth_failed' || reason === 'auth_unsupported'

    if (refused && auth === 'password') {
      this.signIn.refused()
    }

    this.tell(user => user.disconnected?.(reason, auth))

    // The login host refused the key or the password: wait for a new sign-in, a config change or the user. A user
    // that opened or closed the session while it was told has taken over.
    if (refused || generation !== this.generation) {
      return
    }

    this.retryLater(generation, reason === 'host_key_mismatch' ? this.timings.hostKeyRetryMs : undefined)
  }
}
