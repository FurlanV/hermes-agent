/**
 * The HPC cluster settings in the renderer (F19 slice 13).
 *
 * - `$hpcCluster` is the renderer's copy of what main holds (`window.athenaDesktop.hpcCluster`,
 *   electron/athena/hpc-cluster-types.ts): the saved settings and the login host. Main is the authority; nothing
 *   here saves or decides anything. It stays null while feature row F19 is off, in a stock build and outside
 *   Electron.
 * - The HPC user name is the one the local-models sign-in remembers. When that sign-in changes it (`$hpcBridge`),
 *   the settings are read again, so the form shows the same name.
 */

import { atom, computed } from 'nanostores'

import { featureStates } from '../../../electron/athena/feature-registry'
import {
  type AthenaHpcClusterApi,
  HPC_CLUSTER_FEATURE,
  type HpcClusterSaveResult,
  type HpcClusterState,
  type HpcSettingsField
} from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig } from './client-config'
import { $hpcBridge } from './local-models'

export type { HpcClusterState }

/** Main's cluster settings; null before the first answer and while row F19 is off. */
export const $hpcCluster = atom<HpcClusterState | null>(null)

/** Whether the current config turns the HPC cluster on (row F19, in the Athena build). */
export const $hpcClusterOn = computed($clientConfig, snapshot =>
  Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(HPC_CLUSTER_FEATURE))
)

const clusterApi = (): AthenaHpcClusterApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcCluster?: AthenaHpcClusterApi } }).athenaDesktop?.hpcCluster

const isState = (value: unknown): value is HpcClusterState =>
  Boolean(value) && typeof value === 'object' && typeof (value as HpcClusterState).settings === 'object'

function setState(value: unknown): void {
  if (isState(value)) {
    $hpcCluster.set(value)
  }
}

function refresh(api: AthenaHpcClusterApi): void {
  void Promise.resolve()
    .then(() => api.status())
    .then(setState, () => $hpcCluster.set(null))
}

/** Save the form. Answers what main said (the new state, or what is wrong with each field); null when it could not. */
export async function saveHpcCluster(settings: Record<HpcSettingsField, string>): Promise<HpcClusterSaveResult | null> {
  try {
    const result = await clusterApi()?.save(settings)

    if (result?.ok) {
      setState(result.state)
    }

    return result ?? null
  } catch {
    return null
  }
}

/** Delete the saved settings. Answers whether main did. */
export async function deleteHpcCluster(): Promise<boolean> {
  try {
    const state = await clusterApi()?.delete()
    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/** Follow main's cluster settings. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectHpcCluster(): () => void {
  const api = clusterApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setState)

  // The channels exist only while the row is on: ask each time it comes on, forget when it goes.
  const offOn = $hpcClusterOn.subscribe(on => {
    if (on) {
      refresh(api)
    } else {
      $hpcCluster.set(null)
    }
  })

  // The local-models sign-in remembered another user name, or forgot it: it is this form's too.
  const offBridge = $hpcBridge.listen(status => {
    const shown = $hpcCluster.get()

    if (shown && status && (status.username ?? null) !== shown.settings.username) {
      refresh(api)
    }
  })

  return () => {
    offChanged()
    offOn()
    offBridge()
  }
}
