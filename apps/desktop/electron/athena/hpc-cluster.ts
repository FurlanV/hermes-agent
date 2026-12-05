// Athena: the HPC cluster in Electron main (F19 slice 13).
//
// The user's cluster settings, entered in the "HPC cluster" section of Settings › Model: the HPC user name, the
// preferred project folder, and optionally a default Slurm account and partition.
//
// - Main is the authority on what may be saved (hpc-cluster-types.ts `checkHpcSettings`): the form checks with the
//   same rules, and main checks again.
// - The folder, the account and the partition are in `$HERMES_HOME/athena/hpc.json` (hpc-settings.ts). The user
//   name is not: it is the one the HPC sign-in remembers, so saving it here is what the local-models dialog offers,
//   and a sign-in there is what this form shows.
// - Delete removes the file and forgets the user name, and the sign-in with it.
// - Over guarded IPC (`athena:hpc:status|save|delete`, pushed on `athena:hpc:changed`). The channels are feature
//   row F19's: they are not registered while the row is off, and each call asks the row again.
// - The login host is not a setting: the signed client config names it (hpc-cluster-config.ts).

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import type { ClientConfigSnapshot } from './client-config-types'
import { featureStates } from './feature-registry'
import { hpcClusterLogin } from './hpc-cluster-config'
import {
  checkHpcSettings,
  HPC_CLUSTER_CHANNELS,
  HPC_CLUSTER_FEATURE,
  type HpcClusterSaveResult,
  type HpcClusterState
} from './hpc-cluster-types'
import { readHpcSettingsFile, removeHpcSettingsFile, writeHpcSettingsFile } from './hpc-settings'
import { policyRefusalMessage } from './policy-seams'

/** The HPC user name every sign-in shares (the HPC bridge holds it: hpc-bridge.ts). */
export interface HpcClusterUser {
  /** Forget the user name, and the sign-in with it. */
  forget: () => void
  /** Remember this name as the one to sign in with. */
  remember: (username: string) => void
  username: () => null | string
}

export interface HpcClusterOptions {
  /** `$HERMES_HOME/athena`: the settings file lives here. */
  athenaDir: string
  /** Called with the state after each change. */
  onChange?: (state: HpcClusterState) => void
  /** The current client-config snapshot (null before there is one). */
  snapshot: () => null | Pick<ClientConfigSnapshot, 'config'>
  user: HpcClusterUser
}

export class HpcCluster {
  constructor(private readonly options: HpcClusterOptions) {}

  state(): HpcClusterState {
    const saved = readHpcSettingsFile(this.options.athenaDir)

    return {
      host: hpcClusterLogin(this.options.snapshot()).host,
      saved: saved !== null,
      settings: {
        account: saved?.account ?? null,
        partition: saved?.partition ?? null,
        projectFolder: saved?.projectFolder ?? null,
        username: this.options.user.username()
      }
    }
  }

  /** Save what the form sent, or answer what is wrong with it. Nothing is saved unless every field passes. */
  save(input: unknown): HpcClusterSaveResult {
    const checked = checkHpcSettings(input)

    if ('problems' in checked) {
      return { ok: false, problems: checked.problems }
    }

    const { username, ...file } = checked.settings
    writeHpcSettingsFile(this.options.athenaDir, file)
    this.options.user.remember(username)

    return { ok: true, state: this.changed() }
  }

  /** Remove the saved settings. A saved password is forgotten here too, once there is one (slice 15). */
  delete(): HpcClusterState {
    removeHpcSettingsFile(this.options.athenaDir)
    this.options.user.forget()

    return this.changed()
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
  athenaDir: string
  /** The running client-config source: its snapshot says whether row F19 is on, and names the login host. */
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  user: HpcClusterUser
}

export function installAthenaHpcCluster(options: InstallHpcClusterOptions): HpcCluster {
  const snapshot = () => options.clientConfig()?.snapshot() ?? null

  const cluster = new HpcCluster({
    athenaDir: options.athenaDir,
    onChange: state => {
      for (const win of options.allWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(HPC_CLUSTER_CHANNELS.changed, state)
        }
      }
    },
    snapshot,
    user: options.user
  })

  // The channels are row F19's, so the IPC guard registers them only while the row lets it (policy-seams.ts).
  // Under `managed.features: report` it registers them whatever the row says: each call asks the row again.
  const guarded =
    <T>(channel: string, run: (payload: unknown) => T) =>
    (_event?: unknown, payload?: unknown): T => {
      const current = snapshot()

      if (!current || current.variant === 'stock' || !featureStates(current.config).flag(HPC_CLUSTER_FEATURE)) {
        throw new Error(policyRefusalMessage('ipc', channel))
      }

      return run(payload)
    }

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

  return cluster
}
