/**
 * Which model gets the user's text, in words (F39 slices 09 and 15): its name in the pickers, and where it runs as far
 * as this app knows. A local model runs on the HPC. Any other goes through Athena's server, and who runs it behind that
 * is not known here.
 */

import { useStore } from '@nanostores/react'

import { isBridgeProvider, type ManagedModels } from '../../../electron/athena/model-policy'
import { $managedModels } from '../managed/model-policy'

export interface ModelWords {
  name: string
  where: string
}

/** `id`: of the client config. Null for one this role has not. */
export function modelParts(models: ManagedModels | null, id: null | string): ModelWords | null {
  const entry = [...(models?.entries ?? []), ...(models?.localModels.configured ?? [])].find(
    ({ configId }) => configId === id
  )

  return entry
    ? {
        name: entry.label || entry.id,
        where: isBridgeProvider(entry.provider) ? 'a local model on the HPC' : 'through Athena’s server'
      }
    : null
}

/** "Qwen 3.8 27B, a local model on the HPC". */
export function modelWords(models: ManagedModels | null, id: null | string): null | string {
  const parts = modelParts(models, id)

  return parts && `${parts.name}, ${parts.where}`
}

export const useModelWords = (id: null | string): null | string => modelWords(useStore($managedModels), id)
