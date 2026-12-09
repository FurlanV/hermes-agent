/**
 * The HPC cluster settings and the connection test in the renderer (F19 slices 13, 14, 15 and 36).
 *
 * - `$hpcCluster` is the renderer's copy of what main holds (`window.athenaDesktop.hpcCluster`,
 *   electron/athena/hpc-cluster-types.ts): the saved settings and the login host. Main is the authority; nothing
 *   here saves or decides anything. It stays null while feature row F19 is off, in a stock build and outside
 *   Electron.
 * - The HPC user name is the one the local-models sign-in remembers. When that sign-in changes it (`$hpcBridge`),
 *   the settings are read again, so the form shows the same name.
 * - "Test connection" asks main to run the test (`testHpcCluster`). When main holds nothing to sign in with, the
 *   sign-in dialog opens (local-models-dialog.tsx) and the test runs again with the password typed there. The
 *   password is handed to main once and kept nowhere in the renderer: no store here ever holds it.
 * - Saving the password on this computer (slice 15) is main's: `passwordSaving` of the state says whether the dialog
 *   may offer it and whether one is saved. "Forget" in the form is the sign-out, which removes it.
 * - The trash of the agent's deletes (slice 23) is on the cluster: `hpcClusterTrash` asks main for its size, or to
 *   empty it. Nothing of it is kept here.
 * - "Cancel all Athena jobs" (slice 30) is main's: `hpcClusterJobs` asks it how many of the jobs Athena submitted
 *   are queued, or to cancel them. Nothing of them is kept here.
 * - "Pause cluster access" (slice 36) is main's too: `pauseHpcCluster` asks main to turn the switch, and the state's
 *   `paused` is what main says. Nothing here stops the agent.
 */

import { atom, computed } from 'nanostores'

import { featureStates } from '../../../electron/athena/feature-registry'
import {
  type AthenaHpcClusterApi,
  HPC_CLUSTER_FEATURE,
  type HpcAthenaJobsResult,
  type HpcClusterSaveResult,
  type HpcClusterState,
  type HpcSettingsField,
  type HpcTestFailure,
  type HpcTestResult,
  type HpcTrashListResult,
  type HpcTrashRestoreResult,
  type HpcTrashResult
} from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig } from './client-config'
import { $hpcBridge, openHpcClusterSignIn } from './local-models'

export type { HpcClusterState }

/** Main's cluster settings; null before the first answer and while row F19 is off. */
export const $hpcCluster = atom<HpcClusterState | null>(null)

/** Whether the current config turns the HPC cluster on (row F19, in the Athena build). */
export const $hpcClusterOn = computed($clientConfig, snapshot =>
  Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(HPC_CLUSTER_FEATURE))
)

/** The connection test as the section shows it: running, or how the last one ended (`error`: main did not answer). */
export interface HpcClusterTest {
  outcome?: 'error' | 'passed' | HpcTestFailure
  running: boolean
}

export const $hpcClusterTest = atom<HpcClusterTest>({ running: false })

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
      // What the last test said was about the settings as they were.
      $hpcClusterTest.set({ running: false })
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
    $hpcClusterTest.set({ running: false })
    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/**
 * Test the connection with the saved settings. Without a password main signs in with what it holds; when it holds
 * nothing the sign-in dialog opens, and its Connect runs the test again with the password, and with `save` when the
 * user ticked "Save on this computer". The password goes to main once and is not kept here. Answers what main said;
 * null when main did not answer.
 */
export async function testHpcCluster(password?: string, save = false): Promise<HpcTestResult | null> {
  const api = clusterApi()

  if (!api) {
    return null
  }

  $hpcClusterTest.set({ running: true })

  try {
    const result = await (password === undefined ? api.test() : api.test({ password, ...(save ? { save: true } : {}) }))
    const askFirst = result.failure === 'sign_in_needed' && password === undefined

    setState(result.state)
    $hpcClusterTest.set(askFirst ? { running: false } : { outcome: result.failure ?? 'passed', running: false })

    if (askFirst) {
      openHpcClusterSignIn()
    }

    return result
  } catch {
    $hpcClusterTest.set({ outcome: 'error', running: false })

    return null
  }
}

/** Sign out of the HPC: main forgets the password, for the local models too, and removes a saved one. */
export async function signOutHpcCluster(): Promise<void> {
  try {
    setState(await clusterApi()?.signOut())
    $hpcClusterTest.set({ running: false })
  } catch {
    // main said nothing: the state is as it was
  }
}

/**
 * Turn the "Pause cluster access" switch. Main stops the agent's cluster access, or lets it go on, and answers the
 * state. Answers whether main did.
 */
export async function pauseHpcCluster(paused: boolean): Promise<boolean> {
  try {
    const state = await clusterApi()?.pause(paused)

    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/**
 * The trash of the agent's deletes on the cluster (slice 23): ask main for its size, or to empty it. Answers what
 * main said; null when main did not answer.
 */
export async function hpcClusterTrash(action: 'empty' | 'size'): Promise<HpcTrashResult | null> {
  try {
    return (await clusterApi()?.trash(action)) ?? null
  } catch {
    return null
  }
}

/**
 * The items of that trash, newest first (F20 slice 11). Answers what main said; null when main did not answer.
 */
export async function hpcClusterTrashList(): Promise<HpcTrashListResult | null> {
  try {
    return (await clusterApi()?.trashList()) ?? null
  } catch {
    return null
  }
}

/**
 * Put one item of that list back where it was deleted from (F20 slice 11): `item` is what the list named it by.
 * Answers what main said; null when main did not answer.
 */
export async function hpcClusterTrashRestore(item: string): Promise<HpcTrashRestoreResult | null> {
  try {
    return (await clusterApi()?.trashRestore(item)) ?? null
  } catch {
    return null
  }
}

/**
 * The jobs Athena submitted that are in the user's queue (slice 30): ask main how many, or to cancel them all.
 * Answers what main said; null when main did not answer.
 */
export async function hpcClusterJobs(action: 'cancel' | 'count'): Promise<HpcAthenaJobsResult | null> {
  try {
    return (await clusterApi()?.jobs(action)) ?? null
  } catch {
    return null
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

  // The local-models sign-in remembered another user name, or forgot it: it is this form's too. So is a password it
  // saved on this computer, or removed.
  const offBridge = $hpcBridge.listen(status => {
    const shown = $hpcCluster.get()

    if (
      shown &&
      status &&
      ((status.username ?? null) !== shown.settings.username ||
        (status.passwordSaving?.saved ?? false) !== (shown.passwordSaving?.saved ?? false))
    ) {
      refresh(api)
    }
  })

  return () => {
    offChanged()
    offOn()
    offBridge()
  }
}
