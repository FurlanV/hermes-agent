// Athena HPC: the password saved on this computer (F19 slice 15).
//
// The sign-in dialog offers "Save on this computer", off by default. Ticked, and once a login host has accepted the
// password, Electron main encrypts it with the system's secret store (Electron `safeStorage`: the login Keychain on
// macOS, DPAPI on Windows, the desktop's secret service on Linux) and keeps the result in the Profile:
//
//   $HERMES_HOME/athena/hpc-credential.bin, readable by the user only, written whole and renamed into place
//
//   bytes 0-7   "AHPCCRED"
//   byte  8     the format version (1)
//   bytes 9-    what the secret store made of the UTF-8 text {"username": "<name>", "password": "<password>"}
//
// - The user name is inside the encrypted part: a saved password is of one user name, and is not used for another.
// - A file that cannot be used (another format, another computer or user, damaged, another user name) is treated as
//   absent and removed. No log line says anything of what it held.
// - Nothing is saved where the secret store protects nothing: Linux without a secret service (`basic_text`, or a
//   backend Electron cannot name), and any system whose store says it cannot encrypt. The password then stays in
//   memory, as without the checkbox.
// - The secret store is asked only to save and to read a saved password, never to say what the dialog shows: on
//   macOS asking is itself a Keychain access, which makes the app's Keychain entry and can put a system dialog in
//   front of a user who never ticked the checkbox. So a store that cannot encrypt is known from the first save
//   that found it so (`unavailable`), where a Linux without a secret service is known at once (`no_secret_store`).
// - Saving belongs to feature row F19. With the row off, or in a stock build, nothing is offered, saved or read; a
//   file that is there is left alone. Forgetting removes it whatever the row says.
// - This is not upstream's "Encrypt saved secrets with the OS keychain" setting (row S87): that one covers
//   upstream's own tokens, and nothing here reads or changes it.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { HpcPasswordSaving, HpcSaveBlocked } from './hpc-bridge-types'
import { bridgePassword } from './hpc-bridge-user'

export const HPC_CREDENTIAL_FILE = 'hpc-credential.bin'

const MAGIC = Buffer.from('AHPCCRED', 'latin1')
const VERSION = 1

/** The backends of Electron's `safeStorage` on Linux that protect nothing: a fixed key, or one it cannot name. */
const NO_SECRET_STORE: ReadonlySet<string> = new Set(['basic_text', 'unknown'])

/** What encrypts the password: Electron's `safeStorage` in the app, a stand-in in tests. */
export interface HpcCredentialCipher {
  /** The name of the store behind it (`safeStorage.getSelectedStorageBackend()` on Linux). Costs nothing to ask. */
  backend: () => string
  decrypt: (data: Buffer) => string
  encrypt: (text: string) => Buffer
  /** Whether it can encrypt now. Asking may open the secret store, so it is asked only to save or to read. */
  isAvailable: () => boolean
}

export interface HpcCredentialStoreOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cipher: HpcCredentialCipher
  /** Whether saving is on now: feature row F19, in the Athena build. */
  enabled: () => boolean
  log?: (line: string) => void
}

/** A word for an error that cannot carry what was being encrypted or written. */
function errorWord(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown }

  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'error'
}

export class HpcCredentialStore {
  private readonly file: string
  private readonly log: (line: string) => void
  /** A save found that the secret store cannot encrypt: nothing more is offered in this run. */
  private unavailable = false

  constructor(private readonly options: HpcCredentialStoreOptions) {
    this.file = path.join(options.athenaDir, HPC_CREDENTIAL_FILE)
    this.log = options.log ?? (() => {})
  }

  /** What the dialog and the form are told; undefined while saving is not on (nothing of it shows then). */
  state(): HpcPasswordSaving | undefined {
    if (!this.options.enabled()) {
      return undefined
    }

    const reason = this.blocked()

    return { canSave: reason === null, ...(reason ? { reason } : {}), saved: existsSync(this.file) }
  }

  /**
   * Save a password a login host has just accepted. Answers whether it was saved; when it was not, nothing was
   * written and the password is where it was, in memory.
   */
  save(username: string, password: string): boolean {
    if (!this.options.enabled() || this.blocked()) {
      return false
    }

    try {
      if (!this.options.cipher.isAvailable()) {
        this.unavailable = true
        this.log("[athena] hpc: this computer's secret store cannot encrypt; the password was not saved")

        return false
      }

      const sealed = this.options.cipher.encrypt(JSON.stringify({ password, username }))
      const tmp = `${this.file}.${process.pid}.tmp`

      mkdirSync(this.options.athenaDir, { recursive: true })
      writeFileSync(tmp, Buffer.concat([MAGIC, Buffer.from([VERSION]), sealed]), { mode: 0o600 })

      try {
        chmodSync(tmp, 0o600)
      } catch {
        // Windows: the Profile folder's own access list applies
      }

      renameSync(tmp, this.file)

      return true
    } catch (error) {
      this.log(`[athena] hpc: the password could not be saved (${errorWord(error)})`)

      return false
    }
  }

  /**
   * The saved password of this user name; null when there is none to use. A file that cannot be used is removed. One
   * the secret store cannot open yet (the app is still starting, a keyring is locked) is left for later.
   */
  load(username: string): null | string {
    if (!this.options.enabled()) {
      return null
    }

    let data: Buffer

    try {
      data = readFileSync(this.file)
    } catch {
      return null
    }

    try {
      if (!this.options.cipher.isAvailable()) {
        return null
      }
    } catch {
      return null
    }

    const opened = this.open(data, username)

    if ('unusable' in opened) {
      this.log(`[athena] hpc: the saved password cannot be used (${opened.unusable}); removed`)
      this.forget()

      return null
    }

    return opened.password
  }

  /** Remove the saved password. */
  forget(): void {
    try {
      rmSync(this.file, { force: true })
    } catch (error) {
      this.log(`[athena] hpc: the saved password could not be removed (${errorWord(error)})`)
    }
  }

  private blocked(): HpcSaveBlocked | null {
    if (NO_SECRET_STORE.has(this.options.cipher.backend())) {
      return 'no_secret_store'
    }

    return this.unavailable ? 'unavailable' : null
  }

  private open(data: Buffer, username: string): { password: string } | { unusable: string } {
    if (data.length <= MAGIC.length + 1 || !data.subarray(0, MAGIC.length).equals(MAGIC)) {
      return { unusable: 'not a saved password' }
    }

    if (data[MAGIC.length] !== VERSION) {
      return { unusable: 'another format version' }
    }

    let held: unknown

    try {
      held = JSON.parse(this.options.cipher.decrypt(data.subarray(MAGIC.length + 1)))
    } catch {
      // Saved on another computer or by another user of this one, or damaged.
      return { unusable: 'not readable on this computer' }
    }

    const { password, username: owner } = (held && typeof held === 'object' ? held : {}) as Record<string, unknown>
    const usable = bridgePassword(password)

    if (usable === null) {
      return { unusable: 'not a saved password' }
    }

    return owner === username ? { password: usable } : { unusable: 'saved for another user name' }
  }
}

// ── Electron's secret store ─────────────────────────────────────────────────

/** The part of Electron's `safeStorage` the store needs. */
export interface ElectronSafeStorage {
  decryptString: (encrypted: Buffer) => string
  encryptString: (plainText: string) => Buffer
  /** Linux only. */
  getSelectedStorageBackend?: () => string
  isEncryptionAvailable: () => boolean
}

/**
 * `safeStorage` as the store's cipher. It does nothing before the app is ready: on Windows and Linux it cannot, and
 * a password saved or read that early would be one nobody asked for yet.
 */
export function electronCredentialCipher(
  app: { isReady: () => boolean },
  safeStorage: ElectronSafeStorage,
  platform: string = process.platform
): HpcCredentialCipher {
  return {
    backend: () => {
      if (platform !== 'linux') {
        // The login Keychain, or DPAPI: always a store of the user's own.
        return platform
      }

      try {
        return safeStorage.getSelectedStorageBackend?.() ?? 'unknown'
      } catch {
        return 'unknown'
      }
    },
    decrypt: data => safeStorage.decryptString(data),
    encrypt: text => safeStorage.encryptString(text),
    isAvailable: () => app.isReady() && safeStorage.isEncryptionAvailable()
  }
}
