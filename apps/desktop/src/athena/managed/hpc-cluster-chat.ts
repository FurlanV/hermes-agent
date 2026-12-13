/**
 * Chats that used the HPC cluster, in the renderer (F26 slices 16 and 20), and chats that used Expedition (F28 slice
 * 44, decision 17: F26's second stage for the workbench, by the same code).
 *
 * Main marks a chat when one of its HPC requests reaches the cluster (electron/athena/hpc-cluster-chats.ts), and when
 * one of its Expedition requests reaches the workbench (electron/athena/expedition-chats.ts). What the agent read there
 * may be in the chat from then on, so the chat stays on models the administrator allows for the HPC cluster
 * (`hpc.allowed_models`), for Expedition (`expedition.allowed_models`), or, in a chat that used both, for both:
 *
 * - `$clusterChats` / `$expeditionChats`: the chats (hermes's stored ids) main says are marked. The window asks main
 *   about the chats it has open (`hpcView.clusterChats`, `expeditionView.chats`), again when main says the list
 *   changed and when the open chats change.
 * - `$activeClusterKey`: the models allowed in the active chat when it is a marked chat (their config ids, one per
 *   line; '\n' when none is on both lists), else ''. A string, so a store that changes for another reason (a streaming
 *   turn) does not change it.
 * - The pickers list only those models in a marked chat (model-policy.ts), the composer will not send on another
 *   model (model-switch.tsx, `clusterChatBlocked`), and a model switch moves a marked chat only to an allowed model.
 *   With no model on both lists the chat can be read and not continued.
 *
 * This is for the user. The block is the plugins' and main's (athena `athena_hpc`, `athena_expedition`;
 * electron/athena/hpc-socket.ts, expedition-socket.ts).
 */

import { atom, computed } from 'nanostores'

import { $activeSessionId } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import type { AthenaExpeditionViewApi } from '../../../electron/athena/expedition-view-types'
import { hpcAllowedModelIds, sectionAllowedModelIdsOf } from '../../../electron/athena/hpc-allowed-models'
import type { AthenaHpcViewApi } from '../../../electron/athena/hpc-view-types'
import type { ManagedModels } from '../../../electron/athena/model-policy'

import { $clientConfig, type ClientConfigSnapshot } from './client-config'
import { $expeditionOn } from './expedition'
import { clusterChatAllows, setClusterNarrowing } from './model-policy'

/** The chats (hermes's stored ids) main says used the cluster. */
export const $clusterChats = atom<ReadonlySet<string>>(new Set())

/** F28 slice 44: the chats (hermes's stored ids) main says used Expedition. */
export const $expeditionChats = atom<ReadonlySet<string>>(new Set())

/** Where a marked chat's data came from: the HPC cluster, Expedition, or both. */
export type MarkedEnvironment = 'both' | 'expedition' | 'hpc'

/** Which environments marked the chat `stored` (hermes's stored id); null when none did. */
export function markedEnvironmentOf(
  stored: null | string,
  hpc: ReadonlySet<string> = $clusterChats.get(),
  expedition: ReadonlySet<string> = $expeditionChats.get()
): MarkedEnvironment | null {
  const inHpc = Boolean(stored && hpc.has(stored))
  const inExpedition = Boolean(stored && expedition.has(stored))

  return inHpc && inExpedition ? 'both' : inHpc ? 'hpc' : inExpedition ? 'expedition' : null
}

/** The config ids allowed for an environment: its list, or, for a chat that used both, the ids on both lists. */
export function environmentAllowedIds(
  environment: MarkedEnvironment,
  snapshot: ClientConfigSnapshot | null = $clientConfig.get()
): string[] {
  const hpc = hpcAllowedModelIds(snapshot)

  if (environment === 'hpc') {
    return hpc
  }

  const expedition = sectionAllowedModelIdsOf(snapshot?.config ?? null, 'expedition')

  return environment === 'expedition' ? expedition : hpc.filter(id => expedition.includes(id))
}

/** The marked-chat key of the chat `stored`: the allowed config ids, one per line ('\n' for none); '' when unmarked. */
export function markedChatKeyOf(
  stored: null | string,
  snapshot: ClientConfigSnapshot | null = $clientConfig.get(),
  hpc: ReadonlySet<string> = $clusterChats.get(),
  expedition: ReadonlySet<string> = $expeditionChats.get()
): string {
  const environment = markedEnvironmentOf(stored, hpc, expedition)

  return environment ? environmentAllowedIds(environment, snapshot).join('\n') || '\n' : ''
}

/** The stored id of a session (its runtime id when it has none yet). */
export const storedChatOf = (sessionId: null | string): null | string =>
  sessionId ? ($sessionStates.get()[sessionId]?.storedSessionId ?? sessionId) : null

/** The allowed config ids in a marked chat (cluster, Expedition or both), one per line; '' when the active chat is not one. */
export const $activeClusterKey = computed(
  [$activeSessionId, $sessionStates, $clusterChats, $expeditionChats, $clientConfig],
  (active, states, chats, expeditionChats, snapshot) => {
    const stored = active ? (states[active]?.storedSessionId ?? active) : null

    return markedChatKeyOf(stored, snapshot, chats, expeditionChats)
  }
)

/** Which environments marked the active chat; null when it is not a marked chat. */
export const activeMarkedEnvironment = (): MarkedEnvironment | null =>
  markedEnvironmentOf(storedChatOf($activeSessionId.get()))

/** The allowed config ids of a cluster-chat key; null for '' (not a cluster chat). */
export const clusterAllowed = (key: string): null | readonly string[] => (key ? key.split('\n').filter(Boolean) : null)

export { clusterChatAllows }

/** The active chat is a cluster chat on a model that may not be used there: sending is refused. */
export function clusterChatBlocked(models: ManagedModels | null, model: string): boolean {
  const allowed = clusterAllowed($activeClusterKey.get())

  return allowed !== null && Boolean(model.trim()) && !clusterChatAllows(models, allowed, model)
}

// ── Following main ──────────────────────────────────────────────────────────

const desktop = (): undefined | { expeditionView?: AthenaExpeditionViewApi; hpcView?: AthenaHpcViewApi } =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { expeditionView?: AthenaExpeditionViewApi; hpcView?: AthenaHpcViewApi } })
        .athenaDesktop

/** The stored ids of the open chats. */
const openChats = (): string[] => {
  const ids = new Set<string>()

  for (const [runtime, state] of Object.entries($sessionStates.get())) {
    ids.add(state?.storedSessionId ?? runtime)
  }

  const active = storedChatOf($activeSessionId.get())

  if (active) {
    ids.add(active)
  }

  return [...ids]
}

/**
 * Keep `store` to the open chats main says are marked: ask `list` now, when `onChanged` says so, and when the open
 * chats change. Returns the unsubscribe. One for the cluster's marks and one for Expedition's.
 */
function followMarkedChats(
  store: typeof $clusterChats,
  list: (chats: readonly string[]) => Promise<string[]>,
  onChanged: ((callback: () => void) => () => void) | undefined,
  also: readonly { listen: (listener: () => void) => () => void }[] = []
): (() => void)[] {
  let asked = ''

  const ask = (force = false) => {
    const chats = openChats()
    const key = chats.join('\n')

    if (!force && key === asked) {
      return
    }

    asked = key
    void Promise.resolve()
      .then(() => list(chats))
      .then(
        marked => store.set(new Set(Array.isArray(marked) ? marked.filter(c => typeof c === 'string') : [])),
        () => {}
      )
  }

  const offs = [
    onChanged?.(() => ask(true)) ?? (() => {}),
    $sessionStates.listen(() => ask()),
    $activeSessionId.listen(() => ask()),
    ...also.map(store => store.listen(() => ask(true)))
  ]

  ask(true)

  return offs
}

/** The pickers narrow in a marked chat, and widen again when the user leaves it. Returns the unsubscribe. */
function followNarrowing(): () => void {
  setClusterNarrowing(() => clusterAllowed($activeClusterKey.get()))

  return $activeClusterKey.listen(key => setClusterNarrowing(() => clusterAllowed(key)))
}

/** Ask main which open chats are cluster chats, whenever that may have changed. Returns the unsubscribe. */
export function connectHpcClusterChats(): () => void {
  const api = desktop()?.hpcView

  if (!api?.clusterChats) {
    return () => {}
  }

  const offs = [
    followNarrowing(),
    ...followMarkedChats($clusterChats, chats => api.clusterChats(chats), api.onClusterChats)
  ]

  return () => offs.forEach(off => off())
}

/**
 * F28 slice 44: ask main which open chats are Expedition chats, whenever that may have changed (and when row F28 comes
 * on: with it off main refuses the question). Returns the unsubscribe.
 */
export function connectExpeditionChats(): () => void {
  const api = desktop()?.expeditionView

  if (!api?.chats) {
    return () => {}
  }

  const offs = [
    followNarrowing(),
    ...followMarkedChats($expeditionChats, chats => api.chats(chats), api.onChats, [$expeditionOn])
  ]

  return () => offs.forEach(off => off())
}
