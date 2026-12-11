/**
 * Chats that used the HPC cluster, in the renderer (F26 slices 16 and 20).
 *
 * Main marks a chat when one of its HPC requests reaches the cluster (electron/athena/hpc-cluster-chats.ts). What the
 * agent read there may be in the chat from then on, so the chat stays on models the administrator allows for the
 * HPC cluster (`hpc.allowed_models`):
 *
 * - `$clusterChats`: the chats (hermes's stored ids) main says are cluster chats. The window asks main about the
 *   chats it has open (`hpcView.clusterChats`), again when main says the list changed and when the open chats change.
 * - `$activeClusterKey`: the models allowed in the active chat when it is a cluster chat (their config ids, one per
 *   line), else ''. A string, so a store that changes for another reason (a streaming turn) does not change it.
 * - The pickers list only those models in a cluster chat (model-policy.ts), the composer will not send on another
 *   model (model-switch.tsx, `clusterChatBlocked`), and a model switch moves a cluster chat only to an allowed model.
 *
 * This is for the user. The block is the plugin's and main's (athena `athena_hpc`, electron/athena/hpc-socket.ts).
 */

import { atom, computed } from 'nanostores'

import { $activeSessionId } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { hpcAllowedModelIds } from '../../../electron/athena/hpc-allowed-models'
import type { AthenaHpcViewApi } from '../../../electron/athena/hpc-view-types'
import type { ManagedModels } from '../../../electron/athena/model-policy'

import { $clientConfig } from './client-config'

/** The chats (hermes's stored ids) main says used the cluster. */
export const $clusterChats = atom<ReadonlySet<string>>(new Set())

/** The stored id of a session (its runtime id when it has none yet). */
export const storedChatOf = (sessionId: null | string): null | string =>
  sessionId ? ($sessionStates.get()[sessionId]?.storedSessionId ?? sessionId) : null

/** The allowed config ids in a cluster chat, one per line; '' when the active chat is not one. */
export const $activeClusterKey = computed(
  [$activeSessionId, $sessionStates, $clusterChats, $clientConfig],
  (active, states, chats, snapshot) => {
    const stored = active ? (states[active]?.storedSessionId ?? active) : null

    return stored && chats.has(stored) ? hpcAllowedModelIds(snapshot).join('\n') || '\n' : ''
  }
)

/** The allowed config ids of a cluster-chat key; null for '' (not a cluster chat). */
export const clusterAllowed = (key: string): null | readonly string[] => (key ? key.split('\n').filter(Boolean) : null)

/** Whether `model` (hermes's id) may be used in a cluster chat whose allowed ids are `allowed`. Pure. */
export function clusterChatAllows(models: ManagedModels | null, allowed: readonly string[], model: string): boolean {
  const id = model.trim()

  const entry = models
    ? [...models.entries, ...models.localModels.configured].find(candidate => candidate.id === id)
    : undefined

  return Boolean(entry && allowed.includes(entry.configId))
}

/** The active chat is a cluster chat on a model that may not be used there: sending is refused. */
export function clusterChatBlocked(models: ManagedModels | null, model: string): boolean {
  const allowed = clusterAllowed($activeClusterKey.get())

  return allowed !== null && Boolean(model.trim()) && !clusterChatAllows(models, allowed, model)
}

// ── Following main ──────────────────────────────────────────────────────────

const viewApi = (): AthenaHpcViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcView?: AthenaHpcViewApi } }).athenaDesktop?.hpcView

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

/** Ask main which open chats are cluster chats, whenever that may have changed. Returns the unsubscribe. */
export function connectHpcClusterChats(): () => void {
  const api = viewApi()

  if (!api?.clusterChats) {
    return () => {}
  }

  let asked = ''

  const ask = (force = false) => {
    const chats = openChats()
    const key = chats.join('\n')

    if (!force && key === asked) {
      return
    }

    asked = key
    void Promise.resolve()
      .then(() => api.clusterChats(chats))
      .then(
        marked => $clusterChats.set(new Set(Array.isArray(marked) ? marked.filter(c => typeof c === 'string') : [])),
        () => {}
      )
  }

  const offs = [
    api.onClusterChats?.(() => ask(true)) ?? (() => {}),
    $sessionStates.listen(() => ask()),
    $activeSessionId.listen(() => ask())
  ]

  ask(true)

  return () => offs.forEach(off => off())
}
