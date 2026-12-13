/**
 * Expedition in the renderer (F28 slices 10 and 11).
 *
 * - `$expedition` is the renderer's copy of what main holds (`window.athenaDesktop.expedition`,
 *   electron/athena/expedition-types.ts): the workbench's address from the signed client config, and whether a key
 *   is saved. Main is the authority; nothing here saves or decides anything. It stays null while feature row F28 is
 *   off, in a stock build and outside Electron. No store here ever holds the key.
 * - The key (slice 11) goes from the form to main once (`saveExpeditionKey`) and is kept nowhere here. Main answers
 *   only whether one is saved, whether it can be saved on this computer, and whether the workbench refused it.
 */

import { atom, computed } from 'nanostores'

import {
  type AthenaExpeditionApi,
  EXPEDITION_FEATURE,
  type ExpeditionSaveResult,
  type ExpeditionState
} from '../../../electron/athena/expedition-types'
import { featureStates } from '../../../electron/athena/feature-registry'

import { $clientConfig } from './client-config'

export type { ExpeditionState }

/** Main's Expedition state; null before the first answer and while row F28 is off. */
export const $expedition = atom<ExpeditionState | null>(null)

/** Whether the current config turns Expedition on (row F28, in the Athena build). */
export const $expeditionOn = computed($clientConfig, snapshot =>
  Boolean(snapshot && snapshot.variant !== 'stock' && featureStates(snapshot.config).flag(EXPEDITION_FEATURE))
)

const expeditionApi = (): AthenaExpeditionApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expedition?: AthenaExpeditionApi } }).athenaDesktop?.expedition

const isState = (value: unknown): value is ExpeditionState =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ExpeditionState).key === 'object' &&
  (value as ExpeditionState).key !== null

function setState(value: unknown): void {
  if (isState(value) && $expeditionOn.get()) {
    $expedition.set(value)
  }
}

function refresh(api: AthenaExpeditionApi): void {
  void Promise.resolve()
    .then(() => api.status())
    .then(setState, () => $expedition.set(null))
}

/**
 * Save the key the user entered. It is handed to main once and not kept here. Answers what main said (the new state,
 * or what is wrong with the key); null when main did not answer.
 */
export async function saveExpeditionKey(key: string): Promise<ExpeditionSaveResult | null> {
  try {
    const result = await expeditionApi()?.save(key)

    if (result?.ok) {
      setState(result.state)
    }

    return result ?? null
  } catch {
    return null
  }
}

/** Remove the saved key. Answers whether main did. */
export async function removeExpeditionKey(): Promise<boolean> {
  try {
    const state = await expeditionApi()?.remove()
    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/** Follow main's Expedition state. Returns the unsubscribe; a no-op without the bridge (outside Electron). */
export function connectExpedition(): () => void {
  const api = expeditionApi()

  if (!api) {
    return () => {}
  }

  const offChanged = api.onChanged(setState)

  // The channels exist only while the row is on. The address is the config's: ask again after each config change
  // while the row is on, forget when it goes off.
  const offConfig = $clientConfig.subscribe(() => {
    if ($expeditionOn.get()) {
      refresh(api)
    } else {
      $expedition.set(null)
    }
  })

  return () => {
    offChanged()
    offConfig()
  }
}
