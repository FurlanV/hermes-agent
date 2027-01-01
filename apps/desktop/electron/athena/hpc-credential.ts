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
// - The store is not the HPC password's alone (F28 slice 06): `HpcSecretStore` takes the file name, the marker
//   and what is held (`HpcCredentialFormat`: how a secret becomes the JSON text that is encrypted, and how that text
//   is checked when it is read) as arguments. `HpcCredentialStore` is it with the HPC's format
//   (`HPC_PASSWORD_FORMAT`: `hpc-credential.bin`, `AHPCCRED`, `{"username", "password"}`), so a file saved before
//   is read as it was. The cipher, the envelope's version byte, the file mode, the write through a temporary file
//   and the answer when there is no secret store are the same for every format.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { HpcPasswordSaving, HpcSaveBlocked } from './hpc-bridge-types'
import { bridgePassword } from './hpc-bridge-user'

export const HPC_CREDENTIAL_FILE = 'hpc-credential.bin'

/** The version byte after the marker, the same for every format: the envelope's, not what it holds. */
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

/**
 * One kind of secret saved on this computer (F28 slice 06): its file, its marker, and what it holds. `Secret` is what
 * is saved; `Query` is what reading it is given to check that the saved one is the one asked for (the HPC's: the user
 * name), `void` when there is nothing to check.
 */
export interface HpcCredentialFormat<Secret, Query = void> {
  /** In `$HERMES_HOME/athena` (`hpc-credential.bin`). */
  file: string
  /** The first bytes of the file, in latin1 (`AHPCCRED`). A file that does not start with them is not one of these. */
  magic: string
  /** The name in the log, after `[athena] ` (`hpc`). */
  label: string
  /** What the log calls the secret (`password`): "the saved password cannot be used". Never the secret itself. */
  noun: string
  /** What is encrypted: an object, written as JSON text. */
  encode: (secret: Secret) => Record<string, unknown>
  /**
   * The secret in what was decrypted (`{}` when that was not an object), or why it cannot be used: a short reason for
   * the log that says nothing of what the file held. An unusable file is removed.
   */
  decode: (held: Record<string, unknown>, query: Query) => { secret: Secret } | { unusable: string }
  /** A file that cannot be used stays where it is. */
  keeps?: true
}

export interface HpcCredentialStoreOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cipher: HpcCredentialCipher
  /** Whether saving is on now: feature row F19, in the Athena build. */
  enabled: () => boolean
  log?: (line: string) => void
}

export interface HpcSecretStoreOptions<Secret, Query = void> extends HpcCredentialStoreOptions {
  format: HpcCredentialFormat<Secret, Query>
}

/** A word for an error that cannot carry what was being encrypted or written. */
function errorWord(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown }

  return typeof code === 'string' ? code : typeof name === 'string' ? name : 'error'
}

/** A secret saved on this computer, in its own file, encrypted by the system's secret store. */
export class HpcSecretStore<Secret, Query = void> {
  private readonly file: string
  private readonly format: HpcCredentialFormat<Secret, Query>
  private readonly label: string
  private readonly log: (line: string) => void
  private readonly magic: Buffer
  /** A save found that the secret store cannot encrypt: nothing more is offered in this run. */
  private unavailable = false

  constructor(private readonly options: HpcSecretStoreOptions<Secret, Query>) {
    this.format = options.format
    this.file = path.join(options.athenaDir, options.format.file)
    this.label = `[athena] ${options.format.label}`
    this.log = options.log ?? (() => {})
    this.magic = Buffer.from(options.format.magic, 'latin1')
  }

  /** What the dialog and the form are told; undefined while saving is not on (nothing of it shows then). */
  state(): HpcPasswordSaving | undefined {
    if (!this.options.enabled()) {
      return undefined
    }

    const reason = this.blocked()

    return { canSave: reason === null, ...(reason ? { reason } : {}), saved: existsSync(this.file) }
  }

  /** Save a secret. Answers whether it was saved; when it was not, nothing was written. */
  saveSecret(secret: Secret): boolean {
    if (!this.options.enabled() || this.blocked()) {
      return false
    }

    const { noun } = this.format

    try {
      if (!this.options.cipher.isAvailable()) {
        this.unavailable = true
        this.log(`${this.label}: this computer's secret store cannot encrypt; the ${noun} was not saved`)

        return false
      }

      const sealed = this.options.cipher.encrypt(JSON.stringify(this.format.encode(secret)))
      const tmp = `${this.file}.${process.pid}.tmp`

      mkdirSync(this.options.athenaDir, { recursive: true })
      writeFileSync(tmp, Buffer.concat([this.magic, Buffer.from([VERSION]), sealed]), { mode: 0o600 })

      try {
        chmodSync(tmp, 0o600)
      } catch {
        // Windows: the Profile folder's own access list applies
      }

      renameSync(tmp, this.file)

      return true
    } catch (error) {
      this.log(`${this.label}: the ${noun} could not be saved (${errorWord(error)})`)

      return false
    }
  }

  /**
   * The saved secret, when `query` accepts it; null when there is none to use. A file that cannot be used is removed.
   * One the secret store cannot open yet (the app is still starting, a keyring is locked) is left for later.
   */
  loadSecret(query: Query): null | Secret {
    const opened = this.openSaved(query)

    return opened && 'secret' in opened ? opened.secret : null
  }

  /** As `loadSecret`, with why a file that is there cannot be used. Null: there is none, or it cannot be opened yet. */
  openSaved(query: Query): null | { secret: Secret } | { unusable: string } {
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

    const opened = this.open(data, query)

    if ('unusable' in opened) {
      this.log(
        `${this.label}: the saved ${this.format.noun} cannot be used (${opened.unusable}); ${this.format.keeps ? 'kept' : 'removed'}`
      )

      if (!this.format.keeps) {
        this.forget()
      }
    }

    return opened
  }

  /** Whether the system has a secret store: `later` while it cannot encrypt, before the app is ready or while it is locked. */
  usable(): 'later' | 'never' | 'now' {
    if (!this.options.enabled() || this.blocked() === 'no_secret_store') {
      return 'never'
    }

    try {
      return this.options.cipher.isAvailable() ? 'now' : 'later'
    } catch {
      return 'later'
    }
  }

  /** Remove the saved secret. */
  forget(): void {
    try {
      rmSync(this.file, { force: true })
    } catch (error) {
      this.log(`${this.label}: the saved ${this.format.noun} could not be removed (${errorWord(error)})`)
    }
  }

  private blocked(): HpcSaveBlocked | null {
    if (NO_SECRET_STORE.has(this.options.cipher.backend())) {
      return 'no_secret_store'
    }

    return this.unavailable ? 'unavailable' : null
  }

  private open(data: Buffer, query: Query): { secret: Secret } | { unusable: string } {
    const magic = this.magic

    if (data.length <= magic.length + 1 || !data.subarray(0, magic.length).equals(magic)) {
      return { unusable: `not a saved ${this.format.noun}` }
    }

    if (data[magic.length] !== VERSION) {
      return { unusable: 'another format version' }
    }

    let held: unknown

    try {
      held = JSON.parse(this.options.cipher.decrypt(data.subarray(magic.length + 1)))
    } catch {
      // Saved on another computer or by another user of this one, or damaged.
      return { unusable: 'not readable on this computer' }
    }

    return this.format.decode((held && typeof held === 'object' ? held : {}) as Record<string, unknown>, query)
  }
}

/** What the HPC saves: a user name and its password. */
export interface HpcSavedPassword {
  password: string
  username: string
}

/**
 * The HPC password's format, as F19 slice 15 wrote it: `hpc-credential.bin`, `AHPCCRED`, and the UTF-8 text
 * `{"password": "<password>", "username": "<name>"}`. Read only for the user name it was saved for.
 */
export const HPC_PASSWORD_FORMAT: HpcCredentialFormat<HpcSavedPassword, string> = Object.freeze({
  decode: (held: Record<string, unknown>, username: string) => {
    const { password, username: owner } = held
    const usable = bridgePassword(password)

    if (usable === null) {
      return { unusable: 'not a saved password' }
    }

    return owner === username ? { secret: { password: usable, username } } : { unusable: 'saved for another user name' }
  },
  encode: ({ password, username }: HpcSavedPassword) => ({ password, username }),
  file: HPC_CREDENTIAL_FILE,
  label: 'hpc',
  magic: 'AHPCCRED',
  noun: 'password'
})

/** The HPC password saved on this computer: `HpcSecretStore` with `HPC_PASSWORD_FORMAT`. */
export class HpcCredentialStore extends HpcSecretStore<HpcSavedPassword, string> {
  constructor(options: HpcCredentialStoreOptions) {
    super({ ...options, format: HPC_PASSWORD_FORMAT })
  }

  /**
   * Save a password a login host has just accepted. Answers whether it was saved; when it was not, nothing was
   * written and the password is where it was, in memory.
   */
  save(username: string, password: string): boolean {
    return this.saveSecret({ password, username })
  }

  /** The saved password of this user name; null when there is none to use (see `loadSecret`). */
  load(username: string): null | string {
    return this.loadSecret(username)?.password ?? null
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
