// Athena Expedition: the user's workbench key on this computer (F28 slice 11).
//
// The key is saved when it is entered, with no tick box (F28 decision 14). Electron main encrypts it with the
// system's secret store, through the HPC's store (hpc-credential.ts, `HpcSecretStore`, F28 slice 06), and keeps the
// result in the Profile:
//
//   $HERMES_HOME/athena/expedition-credential.bin, readable by the user only, written whole and renamed into place
//
//   bytes 0-7   "AEXPCRED"
//   byte  8     the format version (1)
//   bytes 9-    what the secret store made of the UTF-8 text {"key": "<key>"}
//
// - Main holds the key in memory once it was entered or read, and hands it only to the one place that sends it
//   (expedition-http.ts, slice 12). The window is told `{saved, canSave, reason, refused}` and never the key, nor any
//   part of it. No log line says anything of it.
// - Where the system has no secret store (Linux without a secret service, or a store that says it cannot encrypt),
//   nothing is written: the key is held in memory until Athena quits, and the window is told why (`canSave: false`,
//   `reason`). A key that could not be written for another reason is held in memory too, and a key saved before is
//   removed then, so it can never come back in place of the new one after a restart.
// - Saving another key overwrites the file. Remove deletes it and forgets the key in memory.
// - A key the workbench refused is kept and marked refused (F28 decision 11): `refused`, kept in `expedition.json`
//   (expedition-settings.ts) so it holds after a restart. A refused key is not sent by itself (`usableKey`) until the
//   user tests it (`key`) or saves another. Saving or removing a key forgets the mark.
// - A file that cannot be used (another format, another computer or user, damaged) is treated as absent and removed,
//   as the HPC's is.
// - Saving belongs to feature row F28, in the Athena build: with the row off nothing is saved or read; a file that is
//   there is left alone.

import { readExpeditionKeyRefused, writeExpeditionKeyRefused } from './expedition-settings'
import { checkExpeditionKey, type ExpeditionKeyState } from './expedition-types'
import { type HpcCredentialCipher, type HpcCredentialFormat, HpcSecretStore } from './hpc-credential'

export const EXPEDITION_CREDENTIAL_FILE = 'expedition-credential.bin'

/** What Expedition saves: the key alone. */
export interface ExpeditionSavedKey {
  key: string
}

/** The key's format: `expedition-credential.bin`, `AEXPCRED`, and the UTF-8 text `{"key": "<key>"}`. */
export const EXPEDITION_KEY_FORMAT: HpcCredentialFormat<ExpeditionSavedKey> = Object.freeze({
  decode: (held: Record<string, unknown>) => {
    const checked = checkExpeditionKey(held.key)

    return 'key' in checked && checked.key === held.key
      ? { secret: { key: checked.key } }
      : { unusable: 'not a saved key' }
  },
  encode: ({ key }: ExpeditionSavedKey) => ({ key }),
  file: EXPEDITION_CREDENTIAL_FILE,
  label: 'expedition',
  magic: 'AEXPCRED',
  noun: 'key'
})

export interface ExpeditionCredentialOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cipher: HpcCredentialCipher
  /** Whether saving is on now: feature row F28, in the Athena build. */
  enabled: () => boolean
  log?: (line: string) => void
}

/** Where a key that was entered is kept now. */
export type ExpeditionKeyKept = 'file' | 'memory'

export class ExpeditionCredential {
  private readonly store: HpcSecretStore<ExpeditionSavedKey>
  private readonly log: (line: string) => void
  /** The key in memory: entered, or read from the file once. */
  private held: null | string = null
  private refusedNow: boolean

  constructor(private readonly options: ExpeditionCredentialOptions) {
    this.log = options.log ?? (() => {})
    this.store = new HpcSecretStore({ ...options, format: EXPEDITION_KEY_FORMAT })
    this.refusedNow = readExpeditionKeyRefused(options.athenaDir)
  }

  /** What the window is told: never the key. With the row off nothing is saved, and nothing is said to be. */
  state(): ExpeditionKeyState {
    const saving = this.store.state()

    if (!saving) {
      return { canSave: false, saved: false }
    }

    const saved = this.held !== null || saving.saved

    return {
      canSave: saving.canSave,
      ...(saving.reason ? { reason: saving.reason } : {}),
      ...(saved && this.refusedNow ? { refused: true as const } : {}),
      saved
    }
  }

  /** Whether the workbench refused the saved key. */
  get refused(): boolean {
    return this.refusedNow
  }

  /**
   * Keep a key the user entered (checked already: `checkExpeditionKey`). Answers where it is kept: in the file, or in
   * memory until Athena quits. With the row off it is not kept at all (null).
   */
  save(key: string): ExpeditionKeyKept | null {
    if (!this.options.enabled()) {
      return null
    }

    this.held = key
    this.setRefused(false)

    if (this.store.saveSecret({ key })) {
      this.log('[athena] expedition: a key was saved on this computer')

      return 'file'
    }

    // An older key must not come back in place of this one after a restart.
    this.store.forget()
    this.log('[athena] expedition: a key is held in memory until Athena quits; none is saved on this computer')

    return 'memory'
  }

  /**
   * The key, refused or not: the one in memory, else the saved one (read once). Null when there is none, or while
   * the row is off. Only for what sends it because the user asked (Test connection).
   */
  key(): null | string {
    if (!this.options.enabled()) {
      return null
    }

    this.held ??= this.store.loadSecret(undefined)?.key ?? null

    return this.held
  }

  /** The key, unless the workbench refused it: what Athena may send by itself. */
  usableKey(): null | string {
    return this.refusedNow ? null : this.key()
  }

  /** The workbench refused the key: keep it, and do not send it by itself again. */
  markRefused(): void {
    this.setRefused(true)
  }

  /** The workbench took the key again. */
  clearRefused(): void {
    this.setRefused(false)
  }

  /** Remove the key: the file, the key in memory, and the refused mark. */
  remove(): void {
    this.held = null
    this.store.forget()
    this.setRefused(false)
    this.log('[athena] expedition: the key was removed')
  }

  private setRefused(refused: boolean): void {
    if (refused === this.refusedNow) {
      return
    }

    this.refusedNow = refused

    try {
      writeExpeditionKeyRefused(this.options.athenaDir, refused)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      this.log(
        `[athena] expedition: the key's refused mark was not saved (${typeof code === 'string' ? code : 'error'})`
      )
    }
  }
}
