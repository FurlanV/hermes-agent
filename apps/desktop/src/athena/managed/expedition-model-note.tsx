/**
 * The sentence the Expedition session dialog opens with (F28 slice 21): the models that what the agent reads on the
 * workbench may go to, from the verified client config (`expedition.allowed_models`, F28 decision 7; left out, the
 * role's local models), by their labels, a gateway model marked as not local. The HPC's twin is hpc-model-note.tsx.
 */

import { useStore } from '@nanostores/react'

import { sectionAllowedModelIdsOf } from '../../../electron/athena/hpc-allowed-models'

import { $clientConfig } from './client-config'

export const EXPEDITION_MODEL_LINE = {
  noModel: 'No model may use Expedition: the agent has no access to the workbench.',
  notLocal: 'not local',
  readsGoTo: (labels: readonly string[]) => `What the agent reads on the workbench goes only to: ${labels.join(', ')}.`
} as const

/** That sentence for a config document. Pure. */
export function expeditionReadSentence(config: unknown): string {
  const allowed = new Set(sectionAllowedModelIdsOf(config ?? null, 'expedition'))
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

    return [provider === 'bridge' ? name : `${name} (${EXPEDITION_MODEL_LINE.notLocal})`]
  })

  return labels.length ? EXPEDITION_MODEL_LINE.readsGoTo(labels) : EXPEDITION_MODEL_LINE.noModel
}

/** That sentence, kept up to date with the config. */
export function ExpeditionReadSentence() {
  const snapshot = useStore($clientConfig)

  return <>{expeditionReadSentence(snapshot?.config ?? null)}</>
}
