// Athena HPC cluster (F26 slice 02): which models may call the HPC tools (`hpc.allowed_models`). Pure, with no
// imports, so main (hpc-cluster-config.ts re-exports it) and the renderer (hpc-model-dialog.tsx) read the same rule.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * The ids of the models whose requests may call the HPC tools (`hpc.allowed_models`, F26), in `models.allowed`
 * order: with the key left out (or not a list), every bridge model of `models.allowed` and no other; with a list,
 * exactly its ids that are `models.allowed` ids, so an empty list means none. Read from the verified snapshot each
 * time it is asked for, so a config sync takes effect with no restart. No snapshot: none.
 *
 * The twin of athena's `athena_schemas.client_config.hpc_allowed_model_ids`; both pass the cases of
 * `fixtures/hpc-allowed-models.json`, a byte-equal copy of athena's `tests/client/fixtures/hpc-allowed-models.json`.
 */
export function hpcAllowedModelIds(snapshot: null | { config: unknown }): string[] {
  return hpcAllowedModelIdsOf(snapshot?.config ?? null)
}

/** `hpcAllowedModelIds` of a config document itself. */
export function hpcAllowedModelIdsOf(config: unknown): string[] {
  const models = isRecord(config) && isRecord(config.models) ? config.models : {}
  const listed: unknown[] = Array.isArray(models.allowed) ? models.allowed : []

  const entries = listed.filter(
    (entry): entry is Record<string, unknown> & { id: string } => isRecord(entry) && typeof entry.id === 'string'
  )

  const section = isRecord(config) && isRecord(config.hpc) ? config.hpc : {}
  const chosen = section.allowed_models

  if (!Array.isArray(chosen)) {
    return entries.filter(entry => entry.provider === 'bridge').map(entry => entry.id)
  }

  const named = new Set(chosen.filter((id): id is string => typeof id === 'string'))

  return entries.filter(entry => named.has(entry.id)).map(entry => entry.id)
}
