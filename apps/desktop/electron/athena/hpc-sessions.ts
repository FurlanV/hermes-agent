// Athena: the HPC sessions of the app (F19 slice 14).
//
// One owner, made once in Electron main, of everything the app signs in to the HPC with and over: the sign-in
// (`HpcSignIn`: the user name, and the password in memory) and one session per login host and port
// (`HpcSession`). Those who work over a connection ask the owner for it: the model forwards of the HPC bridge
// (hpc-bridge.ts) for `local_models.login_host`, the HPC cluster (hpc-cluster.ts) for `hpc.login_host`.
//
// - The same host and port give the same session: both work over one connection. Other hosts give two sessions on
//   the one sign-in, so the user is asked once: when a login host accepts the sign-in, a session that was waiting
//   for one is opened with it. It is opened only then, so a wrong password is sent to one login host, once.
// - A holder says when it wants the connection (`open`) and when it no longer does (`release`). The session is
//   closed when no holder wants it. A holder that leaves does not cut what another is doing: the bridge restarting,
//   or local models going off, leaves the cluster's channels alone. A holder that comes while the connection is up
//   is handed it as it is, with nothing dialed anew.
// - While a holder wants a session the password is kept, whoever else left (`forgetPasswordUnlessHeld`).
// - Signing out is of the HPC as a whole (`signOut`, `forgetUser`, and `rememberUser` with another name): the
//   password is forgotten, every connection made with it is closed, and each holder is told
//   (`onSignedOut`). A connection on a configured key is not touched.
// - A password the user asked to save on this computer (F19 slice 15, hpc-credential.ts) is the sign-in's to write,
//   read and remove. The owner only makes the store, for row F19, and opens the sessions that waited for a sign-in
//   once the app is ready and the saved password can be read (`openWithSaved`).
// - A holder may ask for its connection at that moment (F20 slice 03: `onSavedReadable`, then `openLater` on its
//   hold), as the HPC cluster does. The saved password is then tried on one login host: the other sessions that
//   wait are opened when that host accepts it, as after any sign-in.

import type { Client } from 'ssh2'

import { type AthenaClientConfig, devOverridesFromEnv } from './client-config'
import { featureStates } from './feature-registry'
import { type BridgeKeyProvider, devBridgeKeyProvider, type HostKeyPins, hostKeyTable } from './hpc-bridge-keys'
import { HPC_CLUSTER_FEATURE } from './hpc-cluster-types'
import { type HpcCredentialCipher, HpcCredentialStore } from './hpc-credential'
import { HpcSession, type HpcSessionTimings, type HpcSessionUser, HpcSignIn } from './hpc-session'

/**
 * A dead link is noticed after `keepaliveIntervalMs` × `keepaliveCountMax` (10 s). After a failure the next attempt
 * is at most 15 s away and gives up after 10 s, so a session is back within 30 s of the login host being reachable.
 */
export const HPC_SESSION_TIMINGS: HpcSessionTimings = Object.freeze({
  backoffMs: Object.freeze([500, 1000, 2000, 4000, 8000, 15_000]),
  hostKeyRetryMs: 60_000,
  keepaliveCountMax: 2,
  keepaliveIntervalMs: 5000,
  readyTimeoutMs: 10_000
})

export interface HpcSessionsOptions {
  /** `$HERMES_HOME/athena`: the remembered user name lives here. */
  athenaDir: string
  /** The pinned host keys (hpc-bridge-keys.ts `hostKeyTable`). */
  hostKeys: HostKeyPins
  keyProvider: BridgeKeyProvider
  log?: (line: string) => void
  /** Where a password the user asked to save is kept (hpc-credential.ts). Without it nothing is saved or read. */
  saved?: HpcCredentialStore
  timings?: Partial<HpcSessionTimings>
}

/** One holder's claim on a session. */
export interface HpcSessionHold {
  /** The live ssh2 client, while this holder wants the session and it is signed in (else null). */
  readonly client: Client | null
  readonly host: string
  /**
   * Want the connection, and keep wanting it. Alone on the session: connect, anew when a connection is open (as
   * `HpcSession.open`). Beside another holder whose connection is up: be handed that connection. Resolves once
   * the attempt is dialing or the holder was told why not.
   */
  open: () => Promise<void>
  /**
   * Want the connection, without sending the sign-in from here (F20 slice 03): for a holder that asks when the app
   * is ready. Nothing is dialed now. A session nobody else holds waits for `openWithSaved`, or for another login
   * host to accept the sign-in; a session another holder has is left as it is, and this holder is told with it.
   */
  openLater: () => void
  readonly port: number
  /** No longer want it. The session closes when no holder is left. */
  release: () => void
}

interface Held {
  holders: Set<HpcSessionUser>
  session: HpcSession
  /**
   * Opened, and not stopped since: connected, dialing, or about to dial again after a failure. Not while it has
   * nothing to sign in with, after a refused sign-in, or closed.
   */
  trying: boolean
  /** Not connected for want of a sign-in the login host takes: opened when another login host accepts one. */
  waiting: boolean
}

export class HpcSessions {
  /** What every session signs in with. The one place the password is. */
  readonly signIn: HpcSignIn

  private readonly log: (line: string) => void
  private readonly timings: HpcSessionTimings
  private readonly sessions = new Map<string, Held>()
  private readonly signedOut = new Set<() => void>()
  private readonly savedReadable = new Set<() => void>()

  constructor(private readonly options: HpcSessionsOptions) {
    this.log = options.log ?? (() => {})
    this.timings = { ...HPC_SESSION_TIMINGS, ...options.timings }
    this.signIn = new HpcSignIn({
      athenaDir: options.athenaDir,
      keyProvider: options.keyProvider,
      log: this.log,
      saved: options.saved
    })
  }

  /** A claim on the session of a login host, for one user of it. Nothing connects until `open`. */
  hold(host: string, port: number, user: HpcSessionUser): HpcSessionHold {
    const held = this.heldFor(host, port)
    let detach: (() => void) | null = null
    let opens = 0

    const hold: HpcSessionHold = {
      get client() {
        return detach ? held.session.client : null
      },
      host,
      open: () => {
        const mine = (opens += 1)
        const shared = [...held.holders].some(holder => holder !== user) && held.session.client !== null

        if (!detach) {
          detach = held.session.attach(user)
          held.holders.add(user)
        }

        return shared ? this.join(held.session, user, () => detach !== null && opens === mine) : this.open(held)
      },
      openLater: () => {
        if (detach) {
          return
        }

        if (held.session.client !== null) {
          // Another holder is connected: its connection is handed over.
          void hold.open()

          return
        }

        // Alone, the session has not been opened: it waits. Beside another holder, the session already waits or
        // tries, and says how it went to both.
        held.waiting ||= held.holders.size === 0
        detach = held.session.attach(user)
        held.holders.add(user)
      },
      port,
      release: () => {
        opens += 1

        if (!detach) {
          return
        }

        detach()
        detach = null
        held.holders.delete(user)

        if (held.holders.size === 0) {
          held.trying = false
          held.session.close()
        }
      }
    }

    return hold
  }

  /**
   * Forget the password, unless a holder (other than `leaving`) still wants a session: called by a holder that
   * needs the sign-in no longer.
   */
  forgetPasswordUnlessHeld(leaving?: HpcSessionUser): void {
    for (const held of this.sessions.values()) {
      if ([...held.holders].some(holder => holder !== leaving)) {
        return
      }
    }

    this.signIn.forgetPassword()
  }

  /** Be told when the user was signed out of the HPC. Returns the unsubscribe. */
  onSignedOut(listener: () => void): () => void {
    this.signedOut.add(listener)

    return () => {
      this.signedOut.delete(listener)
    }
  }

  /**
   * The user signs out of the HPC: the password is forgotten, a saved one too. `by` is the listener of whoever
   * asked (not told).
   */
  signOut(by?: () => void): void {
    this.endSignIn(() => this.signIn.signOut(), by)
  }

  /**
   * Be told when the saved password can be read (`openWithSaved`), before the waiting sessions are opened: the
   * moment a holder may ask for its connection with `openLater`. Returns the unsubscribe.
   */
  onSavedReadable(listener: () => void): () => void {
    this.savedReadable.add(listener)

    return () => {
      this.savedReadable.delete(listener)
    }
  }

  /**
   * The saved password can be read now (the app is ready: the secret store answers from then on). A session that
   * found nothing to sign in with before that is opened with it. Only one is: a saved password a login host
   * refuses is sent to one login host, once. The others are opened when that host accepts it.
   */
  openWithSaved(): void {
    for (const listener of [...this.savedReadable]) {
      listener()
    }

    if (!this.signIn.saving()?.saved) {
      return
    }

    const held = [...this.sessions.values()].filter(one => one.holders.size > 0)

    if (held.some(one => one.session.client !== null)) {
      // A login host has accepted the sign-in already.
      this.openWaiting()
    } else if (!held.some(one => one.trying)) {
      const first = held.find(one => one.waiting)

      if (first) {
        void this.open(first)
      }
    }
    // Else a session is being opened: the ones that wait follow it when its login host accepts the sign-in.
  }

  /** Forget the remembered user name, and sign out with it. */
  forgetUser(by?: () => void): void {
    this.endSignIn(() => this.signIn.forgetUser(), by)
  }

  /**
   * The user saved this name in the HPC cluster settings: it is the one user name of every sign-in from now on.
   * Another name than the one in use signs out (the password belonged to the old name); answers whether it did.
   */
  rememberUser(username: string, by?: () => void): boolean {
    if (this.signIn.username === username) {
      this.signIn.remember(username)

      return false
    }

    this.endSignIn(() => this.signIn.remember(username), by)

    return true
  }

  private endSignIn(forget: () => void, by?: () => void): void {
    const withKey = this.signIn.credential() === 'key'
    forget()

    if (!withKey) {
      for (const held of this.sessions.values()) {
        held.trying = false
        held.session.close()
      }
    }

    for (const listener of [...this.signedOut]) {
      if (listener !== by) {
        listener()
      }
    }
  }

  private heldFor(host: string, port: number): Held {
    const key = `${host.trim().toLowerCase()}:${port}`
    const known = this.sessions.get(key)

    if (known) {
      return known
    }

    const held: Held = {
      holders: new Set(),
      session: new HpcSession({
        host,
        hostKeys: this.options.hostKeys,
        log: this.log,
        port,
        signIn: this.signIn,
        timings: this.timings
      }),
      trying: false,
      waiting: false
    }

    // The owner's own look at the session. It never asks for a connection (`prepare` answers no).
    held.session.attach({
      blocked: (state, reason) => {
        held.trying = false
        held.waiting = state === 'no_key' && reason === undefined
      },
      connected: () => {
        held.waiting = false
        this.openWaiting()
      },
      disconnected: (reason, auth) => {
        const refused = reason === 'auth_failed' || reason === 'auth_unsupported'

        // After anything else the session dials again by itself.
        held.trying &&= !refused && reason !== 'ssh_unavailable'
        held.waiting = auth === 'password' && refused
      },
      prepare: async () => {
        held.waiting = false

        return false
      }
    })
    this.sessions.set(key, held)

    return held
  }

  /** A login host accepted the sign-in: the sessions that had nothing to sign in with are opened with it. */
  private openWaiting(): void {
    for (const held of this.sessions.values()) {
      if (held.waiting && held.holders.size > 0) {
        void this.open(held)
      }
    }
  }

  private open(held: Held): Promise<void> {
    held.waiting = false
    held.trying = true

    return held.session.open()
  }

  /** Hand a holder the connection another holder has up, as the session would have: prepare, connecting, connected. */
  private async join(session: HpcSession, user: HpcSessionUser, current: () => boolean): Promise<void> {
    const client = session.client
    const wanted = (await user.prepare?.()) ?? true

    // Overtaken (released, or opened again), or the connection went meanwhile: the session tells the holder of the
    // next one. A holder with no use for a connection said why itself.
    if (!wanted || !client || !current() || session.client !== client) {
      return
    }

    user.connecting?.()
    user.connected?.(client)
  }
}

// ── Installing them in main ─────────────────────────────────────────────────

export interface InstallHpcSessionsOptions {
  athenaDir: string
  /** `whenReady()`: from then on the secret store can be asked for a saved password. */
  app?: { whenReady: () => Promise<unknown> }
  /** The running client-config source: its snapshot says whether row F19 is on, and so whether saving is. */
  clientConfig?: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /**
   * What encrypts a password the user asked to save on this computer (`electronCredentialCipher`). Without it, as
   * in a bridge that makes its own sessions, nothing is ever saved.
   */
  credentialCipher?: HpcCredentialCipher
  env?: Record<string, string | undefined>
  /** Tests: the pinned host keys (default: the build's table, plus the development file). */
  hostKeys?: HostKeyPins
  installStamp: unknown
  /** Tests, and the key setup of a later slice (default: the development key source). */
  keyProvider?: BridgeKeyProvider
  log: (line: string) => void
  timings?: Partial<HpcSessionTimings>
}

/** The app's HPC sessions: made once, and handed to the HPC bridge and the HPC cluster. */
export function installAthenaHpcSessions(options: InstallHpcSessionsOptions): HpcSessions {
  const env = options.env ?? process.env
  const devOverrides = devOverridesFromEnv(env, options.installStamp)

  // Saving is row F19's: with the row off, or in a stock build, the store offers, saves and reads nothing.
  const savingOn = () => {
    const snapshot = options.clientConfig?.()?.snapshot() ?? null

    return Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(HPC_CLUSTER_FEATURE))
  }

  const sessions = new HpcSessions({
    athenaDir: options.athenaDir,
    hostKeys: options.hostKeys ?? hostKeyTable(env, devOverrides, options.log),
    keyProvider: options.keyProvider ?? devBridgeKeyProvider(env, devOverrides, options.log),
    log: options.log,
    saved: options.credentialCipher
      ? new HpcCredentialStore({
          athenaDir: options.athenaDir,
          cipher: options.credentialCipher,
          enabled: savingOn,
          log: options.log
        })
      : undefined,
    timings: options.timings
  })

  // The bridge may have asked for its connection while the app was starting, before the secret store answers.
  void options.app?.whenReady().then(() => sessions.openWithSaved())

  return sessions
}
