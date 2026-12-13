// Athena Expedition in Electron main (F28 slice 10): what Settings › Expedition shows.
//
// - The workbench's address is the signed client config's (`expedition.base_url`, expedition-config.ts), read each
//   time it is asked for, so a config sync takes effect with no restart. The user cannot change it: a typed address
//   could collect keys. A section Athena refuses reads as not configured (`baseUrl: null`).
// - The window is told only whether a key is saved, never the key nor any part of it.
// - Over guarded IPC (`athena:expedition:status`, pushed on `athena:expedition:changed`). The channels are feature row
//   F28's: they are not registered while the row is off, and each call asks the row again. Only the main frame of
//   one of the app's own windows may call them, and never in a stock build (`expeditionWindowChannel`, the twin of
//   the HPC's `hpcWindowChannel`).

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import type { ClientConfigSnapshot } from './client-config-types'
import { expeditionConfig } from './expedition-config'
import { EXPEDITION_CHANNELS, EXPEDITION_FEATURE, type ExpeditionState } from './expedition-types'
import { featureStates } from './feature-registry'
import { policyRefusalMessage } from './policy-seams'

type Window = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>

export interface ExpeditionOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  log?: (line: string) => void
  /** Called with the state after each change. */
  onChange?: (state: ExpeditionState) => void
  /** The current client-config snapshot (null before there is one: the bundled default's section is read then). */
  snapshot: () => null | Pick<ClientConfigSnapshot, 'config'>
}

export class Expedition {
  constructor(private readonly options: ExpeditionOptions) {}

  /** The workbench's address under the current config; null when Expedition is not configured. */
  baseUrl(): null | string {
    return expeditionConfig(this.options.snapshot())?.baseUrl ?? null
  }

  state(): ExpeditionState {
    return { baseUrl: this.baseUrl(), key: { saved: false } }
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
  ipcMain: Pick<IpcMain, 'handle'>
  log: (line: string) => void
}

export function installAthenaExpedition(options: InstallExpeditionOptions): Expedition {
  const live = () => options.allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())

  const expedition = new Expedition({
    athenaDir: options.athenaDir,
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

  return expedition
}
