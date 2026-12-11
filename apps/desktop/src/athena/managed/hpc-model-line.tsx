/**
 * Why the HPC tools do not work in a chat (F26 slice 07): one line above the composer, and one sentence in the HPC
 * settings.
 *
 * - **The rule.** The agent's HPC tools answer only a model the administrator allows for the HPC cluster
 *   (`hpc.allowed_models` in the signed client config; left out, the local models). The plugin refuses any other
 *   model's call, and main refuses it again (electron/athena/hpc-model-route.ts).
 * - **The line.** In a chat whose model is not one of those, once the chat has touched the cluster (it holds a
 *   session there, or main told the window that one of its calls was refused): "HPC tools do not work with this
 *   model. Switch to <the allowed models the picker offers now>." With none offered now (the local models need the
 *   HPC connection), "Connect to the HPC to use a model that can", with Connect. A chat that never touched the
 *   cluster shows nothing. It goes away when the chat is on an allowed model.
 * - **Main's notice.** `window.athenaDesktop.hpcView.onModelRefused` sends `{ chat }` (hermes's stored id of the chat)
 *   for every refused call; `$hpcRefusedChats` keeps them while the window is open.
 *
 * Registered like the connect line (hpc-connect-offers.tsx): a `composer.top` contribution while F20's view is on.
 */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'

import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import { useComposerSession } from '@/app/chat/composer/scope'
import { registry } from '@/contrib/registry'
import { $activeSessionId, $currentModel } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { hpcAllowedModelIds } from '../../../electron/athena/hpc-allowed-models'
import type { AthenaHpcViewApi } from '../../../electron/athena/hpc-view-types'
import type { ManagedModels } from '../../../electron/athena/model-policy'

import { $clientConfig } from './client-config'
import { $clusterChats } from './hpc-cluster-chat'
import { $hpcViewOn, connectToHpc } from './hpc-connection'
import { $hpcSessionsView, hpcSessionOfChat } from './hpc-view'
import { $managedModels, enforcedModels } from './model-policy'

export const HPC_MODEL_LINE = {
  clusterChat: 'This chat used the HPC cluster, so it continues only on a model allowed for it.',
  clusterChatNone: 'Connect to the HPC to use one, or ask your administrator.',
  connect: 'Connect',
  noModel: 'No model may use the cluster: the agent has no HPC access.',
  notLocal: 'not local',
  readsGoTo: (labels: readonly string[]) => `What the agent reads on the cluster goes only to: ${labels.join(', ')}.`,
  connectFor: 'Connect to the HPC to use a model that can.',
  notAllowed: 'HPC tools do not work with this model.',
  settings:
    'The agent uses the HPC cluster only with the models your administrator allows for it. In a chat on another model, the HPC tools refuse.',
  switchTo: (labels: readonly string[]) => `Switch to ${labels.join(', ')}.`
} as const

export const HPC_MODEL_LINE_ID = 'athena-hpc-model-line'

/** The chats (hermes's stored ids) whose HPC call main refused because of their model, since this window opened. */
export const $hpcRefusedChats = atom<ReadonlySet<string>>(new Set())

/** What the line says: the allowed models the picker offers now (none: offer Connect); null: no line. Pure. */
export function hpcModelLine(
  model: string,
  models: ManagedModels | null,
  allowedIds: readonly string[],
  touchedCluster: boolean
): { labels: string[] } | null {
  if (!touchedCluster || !models) {
    return null
  }

  const id = model.trim()
  const entry = id ? [...models.entries, ...models.localModels.configured].find(e => e.id === id) : undefined

  if (entry && allowedIds.includes(entry.configId)) {
    return null
  }

  return { labels: models.visible.filter(e => allowedIds.includes(e.configId)).map(e => e.label) }
}

/**
 * F26 slice 14: the sentence the HPC settings and the session dialog open with, from the verified client config: the
 * models that may read what the agent reads on the cluster, by their labels, a gateway model marked as not local. Pure.
 */
export function hpcReadSentence(config: unknown): string {
  const allowed = new Set(hpcAllowedModelIds(config ? { config } : null))
  const models = config && typeof config === 'object' ? (config as { models?: { allowed?: unknown } }).models : null
  const listed: unknown[] = Array.isArray(models?.allowed) ? models.allowed : []

  const labels = listed.flatMap(entry => {
    if (!entry || typeof entry !== 'object') {
      return []
    }

    const { id, label, provider } = entry as { id?: unknown; label?: unknown; provider?: unknown }

    if (typeof id !== 'string' || !allowed.has(id)) {
      return []
    }

    const name = typeof label === 'string' && label ? label : id

    return [provider === 'bridge' ? name : `${name} (${HPC_MODEL_LINE.notLocal})`]
  })

  return labels.length ? HPC_MODEL_LINE.readsGoTo(labels) : HPC_MODEL_LINE.noModel
}

/** That sentence, kept up to date with the config. */
export function HpcReadSentence() {
  const snapshot = useStore($clientConfig)

  return <>{hpcReadSentence(snapshot?.config ?? null)}</>
}

/** The model of a chat as the app holds it (as hpc-connect-offers.tsx reads it). */
const modelOfChat = (sessionId: null | string): string =>
  !sessionId || sessionId === $activeSessionId.get()
    ? $currentModel.get()
    : ($sessionStates.get()[sessionId]?.model ?? '')

/** The line above the composer of a chat on a model that may not use the HPC tools. */
export function HpcModelLine() {
  const { sessionId, storedSessionId } = useComposerSession()
  // Read for their changes: the line follows the chat's model, the config, the sessions and the refusals.
  useStore($currentModel)
  useStore($sessionStates)
  useStore($clientConfig)
  useStore($managedModels)
  const sessions = useStore($hpcSessionsView)
  const refused = useStore($hpcRefusedChats)
  const clusterChats = useStore($clusterChats)

  const chat = storedSessionId ?? null
  // F26 slice 20: a chat that used the cluster says so in its own words.
  const clusterChat = Boolean(chat && clusterChats.has(chat))
  const touched = Boolean(chat && (clusterChat || refused.has(chat) || hpcSessionOfChat(sessions, chat)))

  const line = hpcModelLine(
    modelOfChat(sessionId ?? null),
    enforcedModels($managedModels.get()),
    hpcAllowedModelIds($clientConfig.get()),
    touched
  )

  if (!line) {
    return null
  }

  return (
    <div
      className="mx-3 mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-(--ui-border-subtle) px-3 py-2 text-xs text-(--ui-text-secondary)"
      data-testid="athena-hpc-model-line"
      role="status"
    >
      <span className="min-w-0">
        {clusterChat ? HPC_MODEL_LINE.clusterChat : HPC_MODEL_LINE.notAllowed}{' '}
        {line.labels.length
          ? HPC_MODEL_LINE.switchTo(line.labels)
          : clusterChat
            ? HPC_MODEL_LINE.clusterChatNone
            : HPC_MODEL_LINE.connectFor}
      </span>
      {line.labels.length ? null : (
        <button
          className="cursor-pointer rounded-sm border-0 bg-transparent p-0 font-medium underline-offset-2 hover:underline"
          onClick={() => connectToHpc()}
          type="button"
        >
          {HPC_MODEL_LINE.connect}
        </button>
      )}
    </div>
  )
}

/** The sentence under the HPC settings' title. */
export function HpcModelNote() {
  return (
    <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-model-note">
      {HPC_MODEL_LINE.settings}
    </p>
  )
}

// ── Following main ──────────────────────────────────────────────────────────

const viewApi = (): AthenaHpcViewApi | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as { athenaDesktop?: { hpcView?: AthenaHpcViewApi } }).athenaDesktop?.hpcView

/** Take main's notices of refused chats. Called once at boot; a no-op outside Electron. */
export function connectHpcModelRefusals(): () => void {
  const api = viewApi()

  if (!api?.onModelRefused) {
    return () => {}
  }

  return api.onModelRefused(refusal => {
    const chat = refusal && typeof refusal === 'object' ? (refusal as { chat?: unknown }).chat : null

    if (typeof chat === 'string' && chat && !$hpcRefusedChats.get().has(chat)) {
      $hpcRefusedChats.set(new Set([...$hpcRefusedChats.get(), chat]))
    }
  })
}

/** Register the line while F20's view is on in the Athena build (boot.ts). Returns the removal. */
export function installHpcModelLine(): () => void {
  let remove: (() => void) | null = null

  const off = $hpcViewOn.subscribe(on => {
    if (on && !remove) {
      remove = registry.register({
        area: COMPOSER_AREAS.top,
        id: HPC_MODEL_LINE_ID,
        // After the connect line (-990).
        order: -980,
        render: () => <HpcModelLine />,
        source: 'athena'
      })
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    remove?.()
    remove = null
  }
}
