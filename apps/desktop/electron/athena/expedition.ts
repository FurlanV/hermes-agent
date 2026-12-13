// Athena Expedition in Electron main (F28 slices 10 and 11): what Settings › Expedition shows, and the user's key.
//
// - The workbench's address is the signed client config's (`expedition.base_url`, expedition-config.ts), read each
//   time it is asked for, so a config sync takes effect with no restart. The user cannot change it: a typed address
//   could collect keys. A section Athena refuses reads as not configured (`baseUrl: null`).
// - The key (slice 11, expedition-credential.ts) is saved when it is entered (`athena:expedition:save`), with no tick
//   box, and removed with `athena:expedition:remove`. The window is told `{saved, canSave, reason, refused}`, never
//   the key nor any part of it: no answer and no push carries it, and no log line names it.
// - Over guarded IPC (`athena:expedition:status|save|remove`, pushed on `athena:expedition:changed`). The channels are feature row
//   F28's: they are not registered while the row is off, and each call asks the row again. Only the main frame of
//   one of the app's own windows may call them, and never in a stock build (`expeditionWindowChannel`, the twin of
//   the HPC's `hpcWindowChannel`).

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import type { ClientConfigSnapshot } from './client-config-types'
import { expeditionConfig } from './expedition-config'
import { ExpeditionCredential } from './expedition-credential'
import {
  checkExpeditionKey,
  EXPEDITION_CHANNELS,
  EXPEDITION_FEATURE,
  type ExpeditionSaveResult,
  type ExpeditionState
} from './expedition-types'
import { featureStates } from './feature-registry'
import type { HpcCredentialCipher } from './hpc-credential'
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
  /** The current client-config snapshot (null before there is one: the bundled default's section is read then). */
  snapshot: () => null | Pick<ClientConfigSnapshot, 'config'>
}

export class Expedition {
  /** Who is told when the key is removed (`onRemoved`). */
  private readonly removedListeners = new Set<() => void>()

  constructor(private readonly options: ExpeditionOptions) {}

  /** The user's key on this computer. Only main reads it. */
  get credential(): ExpeditionCredential {
    return this.options.credential
  }

  /** The workbench's address under the current config; null when Expedition is not configured. */
  baseUrl(): null | string {
    return expeditionConfig(this.options.snapshot())?.baseUrl ?? null
  }

  state(): ExpeditionState {
    return { baseUrl: this.baseUrl(), key: this.options.credential.state() }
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

    return { ok: true, state: this.changed() }
  }

  /** Remove the key: the file and the key in memory. Whatever was agreed with the key is over (`onRemoved`). */
  remove(): ExpeditionState {
    this.options.credential.remove()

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

  /** Tell the windows what is now so. */
  changed(): ExpeditionState {
    const state = this.state()
    this.options.onChange?.(state)

    return state
  }
}

/**
 * A handler for one of the window's channels of Expedition. The channels are row F28's (`ipc:athena:expedition:*`):
 * the IPC guard registers them only while the row lets it, and each call asks the row again, in an Athena build.
 * And each call must come from the main frame of one of the app's own windows.
 */
export function expeditionWindowChannel(
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>,
  live: () => readonly Window[]
) {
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

      return run(payload)
    }
}

// ── Installing it in main ───────────────────────────────────────────────────

export interface InstallExpeditionOptions {
  allWindows: () => readonly Window[]
  athenaDir: string
  /** The running client-config source: its snapshot says whether row F28 is on, and names the workbench. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  /** What encrypts the key on this computer: Electron's `safeStorage` (`electronCredentialCipher`). */
  credentialCipher: HpcCredentialCipher
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
}

export function installAthenaExpedition(options: InstallExpeditionOptions): Expedition {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const rowOn = (): boolean => {
    const current = options.clientConfig()?.snapshot() ?? null

    return Boolean(current && current.variant !== 'stock' && featureStates(current.config).flag(EXPEDITION_FEATURE))
  }

  const expedition = new Expedition({
    athenaDir: options.athenaDir,
    // Saving and reading the key are row F28's, in the Athena build: with the row off a saved file is left alone.
    credential: new ExpeditionCredential({
      athenaDir: options.athenaDir,
      cipher: options.credentialCipher,
      enabled: rowOn,
      log: options.log
    }),
    log: options.log,
    onChange: state => {
      for (const win of live()) {
        win.webContents.send(EXPEDITION_CHANNELS.changed, state)
      }
    },
    snapshot: () => options.clientConfig()?.snapshot() ?? null
  })

  // The channels are row F28's, so the IPC guard registers them only while the row lets it (policy-seams.ts).
  // Under `managed.features: report` it registers them whatever the row says: each call asks the row again.
  const guarded = expeditionWindowChannel(options.clientConfig, live)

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

  return expedition
}
