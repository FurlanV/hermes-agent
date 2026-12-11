/**
 * The HPC texts the settings and the session dialog show (F26 slices 07 and 14), in a module with few imports, so
 * the settings pages do not load the composer's modules. The line above the composer is hpc-model-line.tsx.
 */

import { useStore } from '@nanostores/react'

import { hpcAllowedModelIds } from '../../../electron/athena/hpc-allowed-models'

import { $clientConfig } from './client-config'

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

/** The sentence under the HPC settings' title. */
export function HpcModelNote() {
  return (
    <p className="text-xs text-(--ui-text-tertiary)" data-testid="athena-hpc-model-note">
      {HPC_MODEL_LINE.settings}
    </p>
  )
}
