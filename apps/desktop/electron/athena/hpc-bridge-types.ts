// Athena HPC bridge: what main tells the renderer about it (F05 slices 06 and 07). No runtime imports, so the
// renderer and the sandboxed preload can use these. The rule for an HPC user name is here for the same reason: the
// HPC cluster settings form checks with it (F19 slice 13).

/**
 * - `off`: the bridge is not wanted. `reason`: `feature_off` (row F05), `switch_off` (`local_models.enabled`),
 *   `not_configured` (the config names no login host or model server), `disconnected` (the user disconnected).
 * - `no_key`: main holds nothing to sign in with: no SSH key is configured for this laptop and no password was
 *   entered since the app started (`reason: key_unreadable` when a key is configured but cannot be used). Nothing
 *   connects until the user signs in (`connect` with a username and password).
 * - `host_key_unknown`: the build pins no host key for the login host, so it is never contacted.
 * - `connecting`: the first attempt after a start, a wake or a request to connect.
 * - `connected`: the connection to the login host is up. `servers` says which model servers answer through it; the
 *   Profile's bridge record lists those, and `port` is the default server's forward while that one is up.
 * - `down`: not connected; retried by itself except after `auth_failed`. `reason`: `host_key_mismatch` (the host
 *   answered with a key that is not pinned; nothing was sent to it), `auth_failed` (the login host refused the key
 *   or the password; a refused password is forgotten at once), `auth_unsupported` (the login host asks for something
 *   other than one password, a second factor for example: not retried, the password is forgotten), `unreachable`,
 *   `timeout`, `connection_lost`, `local_port_unavailable`, `ssh_unavailable` (a broken build: not retried).
 */
export type HpcBridgeState = 'connected' | 'connecting' | 'down' | 'host_key_unknown' | 'no_key' | 'off'

/**
 * One model server behind the bridge (F05 slice 12):
 * - `checking`: just connected, the login host has not said yet whether it reaches the server;
 * - `up`: its forward works, on `port`; its models are offered;
 * - `down`: its models are not offered. `reason`: `target_unreachable` (the login host does not reach it; asked
 *   again by itself) or `local_port_unavailable` (no loopback port could be opened for it).
 */
export type HpcBridgeServerState = 'checking' | 'down' | 'up'

export interface HpcBridgeServerStatus {
  /** The forward's loopback port, while the server is up. */
  port?: number
  reason?: string
  state: HpcBridgeServerState
}

/**
 * What main holds to sign in with now (F05 slice 07): a configured SSH key (it wins), the password the user entered
 * since the app started (memory only), or nothing. With `none` a connection needs the sign-in dialog.
 */
export type HpcBridgeCredential = 'key' | 'none' | 'password'

/** A POSIX-style account name, as an HPC login is: letters, digits, `.`, `_`, `-`; never starting with `-`. */
const USERNAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/

/** The user name as the login host takes it, or null when it is not one. */
export function hpcUsername(value: unknown): null | string {
  const name = typeof value === 'string' ? value.trim() : ''

  return USERNAME.test(name) ? name : null
}

/**
 * Why "Save on this computer" is not offered (F19 slice 15): `no_secret_store` (Linux with no secret service: what
 * would encrypt the password protects nothing), `unavailable` (the system's secret store could not encrypt when a
 * password was to be saved).
 */
export type HpcSaveBlocked = 'no_secret_store' | 'unavailable'

/** Saving the password on this computer (F19 slice 15, hpc-credential.ts), as main says it. Never the password. */
export interface HpcPasswordSaving {
  /** Whether the sign-in dialog may offer "Save on this computer". */
  canSave: boolean
  /** Why not, when it may not. */
  reason?: HpcSaveBlocked
  /**
   * Present, and true, when the login host refused the password saved on this computer and it was removed, and no
   * password was entered since (F23 slice 12): the sign-in dialog says why it asks again. Never the password.
   */
  refused?: true
  /** Whether a password is saved on this computer now. */
  saved: boolean
}

/**
 * What the sign-in dialog sends, once: the HPC user name and password. Main keeps the password in memory only,
 * unless `save` is true: then it also saves it on this computer once a login host has accepted it.
 */
export interface HpcBridgeSignIn {
  password: string
  save?: boolean
  username: string
}

export interface HpcBridgeStatus {
  /** What main holds to sign in with (absent from builds before slice 07: read as `none` unless connected). */
  credential?: HpcBridgeCredential
  /**
   * Whether the password can be, and is, saved on this computer. Absent while that is not offered: feature row F19
   * is off, or the build is from before F19 slice 15.
   */
  passwordSaving?: HpcPasswordSaving
  /** The default model server's forward (its loopback port), while connected and that server is up. */
  port?: number
  /** A stable word for why (see `HpcBridgeState`); absent when the state says it all. */
  reason?: string
  /**
   * Each model server of the config by id (`default`: the one `local_models.target_host` names), while connected.
   * One server being down leaves the others up.
   */
  servers?: Record<string, HpcBridgeServerStatus>
  /** When the state (or its reason) last changed, ISO 8601. */
  since: string
  state: HpcBridgeState
  /**
   * The HPC user name of the password sign-in: the one in use, else the one remembered from the last sign-in
   * (`$HERMES_HOME/athena/hpc-bridge-user.json`). Not a secret. Absent when none is remembered.
   */
  username?: string
}

/** `window.athenaDesktop.hpcBridge` (preload-bridge.ts). Every call is refused while feature row F05 is off. */
export interface AthenaHpcBridgeApi {
  /**
   * Without an argument: connect with what main holds (answers once the attempt is under way). With a sign-in:
   * main keeps the password in memory, remembers the user name, and answers once the attempt has settled
   * (`connected`, or why not).
   */
  connect: (signIn?: HpcBridgeSignIn) => Promise<HpcBridgeStatus>
  /** Close the bridge and forget the password, a saved one too. */
  disconnect: () => Promise<HpcBridgeStatus>
  /** Forget the remembered user name (and so the sign-in: the bridge closes and the password is forgotten). */
  forgetUser: () => Promise<HpcBridgeStatus>
  onChanged: (callback: (status: HpcBridgeStatus) => void) => () => void
  status: () => Promise<HpcBridgeStatus>
}

export const HPC_BRIDGE_CHANNELS = Object.freeze({
  /** main → every window: each new status. */
  changed: 'athena:hpc-bridge:changed',
  connect: 'athena:hpc-bridge:connect',
  disconnect: 'athena:hpc-bridge:disconnect',
  forgetUser: 'athena:hpc-bridge:forget-user',
  status: 'athena:hpc-bridge:status'
} as const)
