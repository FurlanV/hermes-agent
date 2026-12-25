/**
 * The connection to the HPC as a whole, for the places that show it at a glance (F20 slice 01): the item in the
 * status bar first, later the home page, the composer and the HPC page.
 *
 * - Nothing here asks the cluster anything. `$hpcConnection` is worked out from what main already sends: the
 *   bridge's status (`$hpcBridge`, local models) and the cluster's state (`$hpcCluster`, row F19).
 * - It is one sign-in. Connected means main is connected for either of them; the agent's pause is the cluster's.
 * - `shown` is false while row F20 is off, in a stock build, outside Electron, and while neither local models nor
 *   the HPC cluster are set up for the user. Every surface of F20 asks it before it shows anything.
 * - `connectToHpc` and `disconnectFromHpc` are the one way in and out for those surfaces. The password is typed
 *   in the sign-in dialog (local-models-dialog.tsx) and goes to main once; nothing here sees it.
 */

import { atom, computed } from 'nanostores'

import { persistBoolean, storedBoolean } from '@/lib/storage'

import { featureStates } from '../../../electron/athena/feature-registry'
import type { AthenaHpcBridgeApi, HpcBridgeStatus } from '../../../electron/athena/hpc-bridge-types'
import type { HpcClusterState } from '../../../electron/athena/hpc-cluster-types'
import { HPC_VIEW_FEATURE } from '../../../electron/athena/hpc-view-types'
import { findModelEntry } from '../../../electron/athena/model-policy'

import { $clientConfig } from './client-config'
import {
  $hpcCluster,
  $hpcClusterOn,
  $hpcClusterTest,
  connectHpcCluster,
  pauseHpcCluster,
  signOutHpcCluster,
  testHpcCluster
} from './hpc-cluster'
import { $hpcBridge, disconnectLocalModels, offerConnect } from './local-models'
import { bridgeStatus, type LocalModelStatus, localModelStatus } from './local-models-status'
import { $managedModels } from './model-policy'

/** Whether the current config turns "HPC see and steer" on (row F20, in the Athena build). */
export const $hpcViewOn = computed($clientConfig, snapshot =>
  Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(HPC_VIEW_FEATURE))
)

/**
 * - `not_connected`: main is not signed in and is not trying (nothing to sign in with, the user disconnected, or
 *   the HPC refused the password);
 * - `connecting`: main is signing in;
 * - `connected`: main is connected to the HPC;
 * - `paused`: connected, and the user paused the agent's cluster access;
 * - `lost`: the connection is down for a reason that is not the sign-in (`reason` says it); main retries where it can.
 */
export type HpcConnectionState = 'connected' | 'connecting' | 'lost' | 'not_connected' | 'paused'

/** One local model of the role, with its state in words (local-models-status.ts). */
export interface HpcConnectionModel {
  id: string
  label: string
  status: LocalModelStatus
}

export interface HpcConnection {
  /** Whether the HPC cluster is set up for the user (row F19, and the settings are saved): the pause is offered. */
  cluster: boolean
  /** Whether the role has local models (the switch, row F05, and at least one model). */
  localModels: boolean
  /** The role's local models; empty when it has none. */
  models: readonly HpcConnectionModel[]
  /** Whether the agent's cluster access is paused, connected or not. */
  paused: boolean
  /** Why the connection is down, in a few plain words; null when there is nothing to add. */
  reason: null | string
  /** Whether any F20 surface may show: row F20 on, the Athena build, and local models or the cluster set up. */
  shown: boolean
  state: HpcConnectionState
  /** The HPC user name in use, else the remembered one; null when there is none. */
  username: null | string
}

export interface HpcConnectionInput {
  /** Main's bridge status; pass null when the role has no local models. */
  bridge: HpcBridgeStatus | null
  /** Main's cluster state; pass null when the cluster is not set up. */
  cluster: HpcClusterState | null
  /** A cluster connection test (the cluster's sign-in) is running. */
  testing?: boolean
}

const REFUSED: readonly string[] = ['auth_failed', 'auth_unsupported']

/** The state of the connection, from main's two answers. Pure. */
export function hpcConnectionState(
  input: HpcConnectionInput
): Pick<HpcConnection, 'paused' | 'reason' | 'state' | 'username'> {
  const { bridge, cluster } = input
  const paused = cluster?.paused === true
  const username = bridge?.username ?? cluster?.settings.username ?? null
  const answer = (state: HpcConnectionState, reason: null | string = null) => ({ paused, reason, state, username })

  if (cluster?.signedIn || bridge?.state === 'connected') {
    return answer(paused ? 'paused' : 'connected')
  }

  if (bridge?.state === 'connecting' || input.testing) {
    return answer('connecting')
  }

  // A refused sign-in is not a lost connection: main forgot the password, and the user is asked again.
  if (
    bridge &&
    (bridge.state === 'host_key_unknown' || (bridge.state === 'down' && !REFUSED.includes(bridge.reason ?? '')))
  ) {
    return answer('lost', bridgeStatus(bridge).reason)
  }

  return answer('not_connected')
}

export const $hpcConnection = computed(
  [$hpcViewOn, $managedModels, $hpcBridge, $hpcClusterOn, $hpcCluster, $hpcClusterTest],
  (on, managed, bridge, clusterOn, clusterState, test): HpcConnection => {
    const configured = managed?.localModels.on ? managed.localModels.configured : []
    const localModels = configured.length > 0
    const cluster = clusterOn && clusterState?.saved === true

    return {
      ...hpcConnectionState({
        bridge: localModels ? bridge : null,
        cluster: cluster ? clusterState : null,
        testing: cluster && test.running
      }),
      cluster,
      localModels,
      models: configured.map(entry => ({
        id: entry.configId,
        label: entry.label,
        status: localModelStatus(entry, bridge, Boolean(managed && findModelEntry(managed, entry.id)))
      })),
      shown: on && (localModels || cluster)
    }
  }
)

const CONNECTED_BEFORE_KEY = 'athena.hpc.connected-before'

/**
 * Whether the HPC was connected, or was lost, since the cluster was set up. Main does not keep this, and without it a
 * user who has not signed in today looks like one who never did. Forgotten when the settings are deleted.
 */
const $connectedBefore = atom(storedBoolean(CONNECTED_BEFORE_KEY, false))

const pastSetup = (state: HpcConnectionState): boolean => state !== 'connecting' && state !== 'not_connected'

/** Whether both setup steps are done (F37 slice 08): the project folder is saved, and Athena has connected once. */
export const $hpcSetUp = computed(
  [$hpcConnection, $connectedBefore],
  (connection, before) => connection.cluster && (before || pastSetup(connection.state))
)

function followConnectedBefore(): () => void {
  const remember = () => {
    const { cluster, state } = $hpcConnection.get()
    // Null until main answers, and while row F19 is off: neither says that the settings are gone.
    const deleted = $hpcCluster.get()?.saved === false
    const next = !deleted && ($connectedBefore.get() || (cluster && pastSetup(state)))

    if (next !== $connectedBefore.get()) {
      $connectedBefore.set(next)
      persistBoolean(CONNECTED_BEFORE_KEY, next)
    }
  }

  const offs = [$hpcConnection.subscribe(remember), $hpcCluster.listen(remember)]

  return () => offs.forEach(off => off())
}

/**
 * Connect to the HPC, from wherever the need shows. With local models: the sign-in dialog when main holds nothing
 * to sign in with, else main connects with what it holds (`offerConnect`). With the HPC cluster alone: main signs
 * in with what it holds, and the dialog opens when it holds nothing (`testHpcCluster`). Either way it is the one
 * sign-in dialog, and the one sign-in.
 */
export function connectToHpc(): void {
  const { cluster, localModels } = $hpcConnection.get()

  if (cluster && !(localModels && $hpcBridge.get())) {
    void testHpcCluster()

    return
  }

  offerConnect()
}

/**
 * Disconnect: sign out of the HPC as a whole, local models included. Main forgets the password, and removes a saved
 * one. It asks what the two existing buttons ask (Disconnect of Local models, Sign out of HPC cluster).
 */
export async function disconnectFromHpc(): Promise<void> {
  const { localModels } = $hpcConnection.get()

  if (localModels) {
    await disconnectLocalModels()
  }

  if ($hpcClusterOn.get() && $hpcCluster.get()) {
    await signOutHpcCluster()
  }
}

/**
 * Forget the HPC user name the sign-in remembers: what "Forget" of Settings › Model › Local models asks. Main signs
 * out with it. Only the local-models sign-in remembers a name outside the saved cluster settings, so it is asked of
 * the bridge.
 */
export async function forgetHpcUser(): Promise<void> {
  const api =
    typeof window === 'undefined'
      ? undefined
      : (window as { athenaDesktop?: { hpcBridge?: AthenaHpcBridgeApi } }).athenaDesktop?.hpcBridge

  try {
    const status = await api?.forgetUser()

    if (status && typeof status.state === 'string') {
      $hpcBridge.set(status)
    }
  } catch {
    // main said nothing: the status is as it was
  }
}

/** "Pause agent" and "Resume agent": the switch of Settings › HPC cluster. Answers whether main did. */
export const pauseHpcAgent = (paused: boolean): Promise<boolean> => pauseHpcCluster(paused)

/**
 * Follow main's cluster state while row F20 is on, whatever page is open: the Settings page follows it only while
 * it is mounted, and the status item needs it everywhere. Returns the removal.
 */
export function followHpcConnection(): () => void {
  let offCluster: (() => void) | null = null
  const offBefore = followConnectedBefore()

  const offOn = $hpcViewOn.subscribe(on => {
    if (on && !offCluster) {
      offCluster = connectHpcCluster()
    } else if (!on && offCluster) {
      offCluster()
      offCluster = null
    }
  })

  return () => {
    offOn()
    offBefore()
    offCluster?.()
    offCluster = null
  }
}
