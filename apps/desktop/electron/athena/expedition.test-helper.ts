// Expedition in main for the tests (F28 slices 10 to 12): `installAthenaExpedition` with a stand-in `ipcMain` behind
// the real IPC policy guard, a client config built from the bundled default, one app window whose main frame calls
// the channels, and a test cipher in place of Electron's `safeStorage`.
import { isPolicyIpcChannel } from './backend-policy'
import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig, type DevOverrides } from './client-config'
import type { ClientConfigSnapshot } from './client-config-types'
import { type Expedition, installAthenaExpedition, type InstallExpeditionOptions } from './expedition'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { testCipher } from './hpc-cluster.test-helper'
import type { HpcCredentialCipher } from './hpc-credential'
import { applyMainPolicies } from './main-policy'
import { installIpcPolicyGuard } from './policy-seams'
import type { DesktopVariant } from './variant'

const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** The channels the window calls (every one but the push). */
export const EXPEDITION_CALLED = Object.values(EXPEDITION_CHANNELS).filter(
  channel => channel !== EXPEDITION_CHANNELS.changed
)

export interface ExpeditionTestApp {
  /** The app's windows, as main lists them (one). */
  allWindows: () => never[]
  /** The client config main reads, with what `configure` laid over it (slice 14: the socket reads it too). */
  clientConfig: Pick<AthenaClientConfig, 'snapshot'>
  /**
   * Lay `patch` over the verified config from now on, as a config sync would (its `features` merged with the
   * config's). Tells nobody: call `applyMainPolicies` to tell what follows the policies.
   */
  configure: (patch: Record<string, unknown>) => void
  expedition: Expedition
  handlers: Map<string, (...args: unknown[]) => unknown>
  /** The stand-in `ipcMain`, behind the real IPC policy guard: what a later install (the sessions, slice 21) takes. */
  ipcMain: never
  /** Call a channel from the window's main frame. */
  invoke: (channel: string, payload?: unknown) => unknown
  /** Every log line. */
  log: string[]
  /** Every push to the window: `[channel, payload]`. */
  sent: unknown[][]
  webContents: { isDestroyed: () => boolean; mainFrame: object; send: (...args: unknown[]) => void }
}

export interface ExpeditionTestOptions {
  athenaDir: string
  cipher?: HpcCredentialCipher
  /** Merged over the bundled default (an `expedition` section, say). */
  config?: Record<string, unknown>
  /** Slice 38: the client config's dev overrides (default: not allowed), as `devOverridesFromEnv` gives them. */
  devOverrides?: DevOverrides
  features?: Record<string, string>
  /** The rest of what main is installed with (the workbench's test trust, timings). */
  install?: Partial<InstallExpeditionOptions>
  variant?: DesktopVariant
}

export function installExpeditionForTest(options: ExpeditionTestOptions): ExpeditionTestApp {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const sent: unknown[][] = []
  const log: string[] = []

  const ipc = {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener),
    on: () => ipc,
    removeHandler: (channel: string) => void handlers.delete(channel),
    removeListener: () => ipc
  }

  installIpcPolicyGuard(ipc as never, isPolicyIpcChannel)

  const source = new AthenaClientConfig({
    athenaDir: options.athenaDir,
    bundledDefault: {
      ...bundled,
      ...options.config,
      features: { ...(bundled.features as object), ...options.features },
      managed: { ...(bundled.managed as object), features: 'enforce' }
    },
    devOverrides: options.devOverrides,
    onChange: snapshot => applyMainPolicies(snapshot),
    variant: options.variant ?? 'athena'
  })

  applyMainPolicies(source.snapshot())

  let patch: Record<string, unknown> = {}

  const clientConfig = {
    snapshot: (): ClientConfigSnapshot => {
      const snapshot = source.snapshot()
      const config = snapshot.config as Record<string, unknown>

      return {
        ...snapshot,
        config: {
          ...config,
          ...patch,
          features: { ...(config.features as object), ...(patch.features as object | undefined) }
        } as ClientConfigSnapshot['config']
      }
    }
  }

  // One window of the app: the channels answer its main frame only.
  const mainFrame = { name: 'main frame' }
  const webContents = { isDestroyed: () => false, mainFrame, send: (...args: unknown[]) => sent.push(args) }
  const event = { sender: webContents, senderFrame: mainFrame }

  const allWindows = () => [{ isDestroyed: () => false, webContents } as never]

  const expedition = installAthenaExpedition({
    allWindows,
    athenaDir: options.athenaDir,
    clientConfig: () => clientConfig,
    credentialCipher: options.cipher ?? testCipher(),
    env: {},
    installStamp: null,
    ipcMain: ipc as never,
    log: line => log.push(line),
    ...options.install
  })

  const invoke = (channel: string, payload?: unknown) => {
    const handler = handlers.get(channel)

    if (!handler) {
      throw new Error(`No handler registered for '${channel}'`)
    }

    return payload === undefined ? handler(event) : handler(event, payload)
  }

  const configure = (next: Record<string, unknown>) => {
    patch = { ...next }
  }

  return {
    allWindows,
    clientConfig,
    configure,
    expedition,
    handlers,
    invoke,
    ipcMain: ipc as never,
    log,
    sent,
    webContents
  }
}
