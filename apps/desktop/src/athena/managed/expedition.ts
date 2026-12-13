/**
 * Expedition in the renderer (F28 slices 10, 11, 12 and 16).
 *
 * - `$expedition` is the renderer's copy of what main holds (`window.athenaDesktop.expedition`,
 *   electron/athena/expedition-types.ts): the workbench's address from the signed client config, and whether a key
 *   is saved. Main is the authority; nothing here saves or decides anything. It stays null while feature row F28 is
 *   off, in a stock build and outside Electron. No store here ever holds the key.
 * - The key (slice 11) goes from the form to main once (`saveExpeditionKey`) and is kept nowhere here. Main answers
 *   only whether one is saved, whether it can be saved on this computer, and whether the workbench refused it.
 * - "Test connection" (slice 12) asks main to make one call to the workbench (`testExpedition`), with the saved key or
 *   one the user typed, which main saves only when the workbench takes it. `$expeditionTest` says how the last test
 *   ended: a stable word and, when it passed, the user name the workbench answered. Never the key.
 * - "Pause Expedition access" (slice 16) is main's too: `pauseExpedition` asks main to turn the switch, and the
 *   state's `paused` is what main says. Nothing here stops the agent.
 */

import { atom, computed } from 'nanostores'

import {
  type AthenaExpeditionApi,
  EXPEDITION_FEATURE,
  type ExpeditionSaveResult,
  type ExpeditionState,
  type ExpeditionTestFailure,
  type ExpeditionTestResult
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

/** The connection test as the page shows it: running, or how the last one ended (`error`: main did not answer). */
export interface ExpeditionTest {
  outcome?: 'error' | 'passed' | ExpeditionTestFailure
  running: boolean
  /** The user name the workbench answered, when the test passed. */
  username?: string
}

export const $expeditionTest = atom<ExpeditionTest>({ running: false })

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
      // What the last test said was about the key as it was.
      $expeditionTest.set({ running: false })
      setState(result.state)
    }

    return result ?? null
  } catch {
    return null
  }
}

/**
 * Turn the "Pause Expedition access" switch. Main stops the agent's Expedition tools, or lets them go on, and answers
 * the state. Answers whether main did.
 */
export async function pauseExpedition(paused: boolean): Promise<boolean> {
  try {
    const state = await expeditionApi()?.pause(paused)
    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/** Remove the saved key. Answers whether main did. */
export async function removeExpeditionKey(): Promise<boolean> {
  try {
    const state = await expeditionApi()?.remove()
    $expeditionTest.set({ running: false })
    setState(state)

    return isState(state)
  } catch {
    return false
  }
}

/**
 * Test the connection, with the saved key or with `key`, one the user typed: main saves it only when the workbench
 * takes it. The key goes to main once and is not kept here. Answers what main said; null when main did not answer.
 */
export async function testExpedition(key?: string): Promise<ExpeditionTestResult | null> {
  const api = expeditionApi()

  if (!api) {
    return null
  }

  $expeditionTest.set({ running: true })

  try {
    const result = await (key === undefined ? api.test() : api.test(key))

    setState(result.state)
    $expeditionTest.set(
      result.ok
        ? { outcome: 'passed', running: false, username: result.username }
        : 'failure' in result
          ? { outcome: result.failure, running: false }
          : { running: false }
    )

    return result
  } catch {
    $expeditionTest.set({ outcome: 'error', running: false })

    return null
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
      $expeditionTest.set({ running: false })
    }
  })

  return () => {
    offChanged()
    offConfig()
  }
}
